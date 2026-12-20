/**
 * The search by meaning on the server: which transcripts get read and when,
 * and the search itself (the footage search asks it, footage.ts).
 *
 * Each transcribed file gets an index of its passages (meaning-index.ts),
 * named by the hash of its words' text: a transcript that changes gets a new
 * one. They are made in the background lane, one at a time: the files a search
 * asked for first, then (when `footageIndexAuto` is on) the ones on the
 * timeline in the order the edit plays them, then the rest with fewer words
 * first. A search never waits for an index: it answers from those that are
 * complete and moves the files of its scope to the front; when one of them is
 * done the host sends the snapshot and the open list asks again.
 *
 * The model (about 0.3 to 0.5 GB loaded) is released after some idle minutes.
 * Any failure of the meaning side leaves the search as it is without it.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { unit, type TextSource } from "../core/footage-search.js";
import { searchMeaning, type MeaningFile, type MeaningHit, type MeaningIndex, type SpokenWord } from "../core/meaning-search.js";
import type { Project } from "../schema/project.js";
import { LaneCanceled, type BackgroundLane } from "./background-lane.js";
import { gteEmbedder, indexFileName, indexTranscript, meaningFolder, readMeaningIndex, sourceHash, type MeaningEmbedder } from "./meaning-index.js";
import type { MeaningModelFiles } from "./meaning-model.js";
import type { MeaningFileStatus, MeaningModelStatus } from "./types.js";

/** The model is released after this long with nothing to index and no query (ms). */
export const MEANING_IDLE_MS = 5 * 60_000;
const QUERIES = 32;
/** Decoded indexes kept in memory (a few MB per hour of speech each). */
const INDEXES = 64;

export interface MeaningHost {
  dir(): string;
  project(): Project;
  lane: BackgroundLane;
  /** The footageIndexAuto setting. */
  auto(): boolean;
  model: { files(): MeaningModelFiles | null; status(): MeaningModelStatus };
  /** Tests: a fake one. Default: gteEmbedder. */
  embedder?: (files: MeaningModelFiles) => MeaningEmbedder;
  /** The words said in a file (its transcript), when it has one. The same function Footage gets. */
  words(assetId: string): Promise<SpokenWord[] | null>;
  /** An index was finished or failed: the snapshot should go out. */
  changed(): void;
  tuning?: { saveEvery?: number; idleMs?: number };
}

export interface MeaningSearch {
  hits: MeaningHit[];
  model: MeaningModelStatus["state"];
  /** Files in the scope with a transcript. */
  files: number;
  /** How many of them were searched by meaning. */
  indexed: number;
}

/** What is remembered of an asset's transcript: null when it has none. */
interface Known {
  source: string;
  words: SpokenWord[];
}

interface Task {
  source: string;
  key: string;
  front: boolean;
  started: boolean;
  progress: number;
}

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

export class Meaning {
  private dir = "";
  private folder = "";
  /** Asset id → its transcript (null: none), read once until it changes. */
  private known = new Map<string, Known | null>();
  /** Source hash → whether its index file is complete (as of the last look). */
  private complete = new Map<string, boolean>();
  private indexes = new Map<string, MeaningIndex>();
  private errors = new Map<string, string>();
  /** Source hashes a search asked for, in the order asked. */
  private wanted = new Set<string>();
  private task: Task | null = null;
  private syncing: Promise<void> = Promise.resolve();
  private embedderOf: { key: string; embedder: MeaningEmbedder } | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private queries = new Map<string, Float32Array>();
  private warned = new Set<string>();
  private last = "{}";
  private disposed = false;

  constructor(private readonly host: MeaningHost) {}

  // ---------------------------------------------------------------------------
  // The model

  /** The model's files as last seen ("": none). */
  private modelKey = "";

  /** A removed or replaced model drops the embedder; what failed with the old one may work with the new one. */
  private checkModel(): MeaningModelFiles | null {
    const files = this.host.model.files();
    const key = files ? `${files.tokenizer}|${files.model}` : "";
    if (key === this.modelKey) return files;
    this.modelKey = key;
    this.errors.clear();
    this.queries.clear();
    const old = this.embedderOf?.embedder;
    this.embedderOf = null;
    void Promise.resolve(old?.release?.()).catch(() => {});
    return files;
  }

  private embedder(): MeaningEmbedder | null {
    const files = this.checkModel();
    if (!files) return null;
    this.embedderOf ??= { key: this.modelKey, embedder: this.host.embedder ? this.host.embedder(files) : gteEmbedder(files) };
    return this.embedderOf.embedder;
  }

  /** Releases the model after a while with nothing to do. */
  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.task) return this.touch();
      void Promise.resolve(this.embedderOf?.embedder.release?.()).catch(() => {});
    }, this.host.tuning?.idleMs ?? MEANING_IDLE_MS);
    this.idleTimer.unref?.();
  }

  // ---------------------------------------------------------------------------
  // What is stored

  private indexFile(source: string): string {
    return path.join(this.folder, indexFileName(source));
  }

  /** The stored index of a transcript (complete or partial), kept in memory once read. */
  private async index(source: string): Promise<MeaningIndex | null> {
    const have = this.indexes.get(source);
    if (have) {
      this.indexes.delete(source);
      this.indexes.set(source, have);
      return have;
    }
    const index = await readMeaningIndex(this.indexFile(source)).catch(() => null);
    const ok = index && index.source === source ? index : null;
    this.complete.set(source, !!ok?.complete);
    if (ok?.complete) {
      this.indexes.set(source, ok);
      if (this.indexes.size > INDEXES) this.indexes.delete(this.indexes.keys().next().value!);
    }
    return ok;
  }

  // ---------------------------------------------------------------------------
  // The queue

  /** Looks at the project again (cheap: only assets not seen yet are read). Called on every project change. */
  sync(): Promise<void> {
    const run = this.syncing.then(() => this.syncNow());
    this.syncing = run.catch(() => {});
    return run;
  }

  /** A transcript was written, replaced or removed. */
  transcriptChanged(assetId: string): void {
    this.known.delete(assetId);
    void this.sync().catch(() => {});
  }

  /** The cache folder was cleaned: the indexes are made again. */
  async forget(): Promise<void> {
    await this.syncing;
    this.indexes.clear();
    this.complete.clear();
    this.known.clear();
    this.errors.clear();
    await this.sync();
  }

  private async syncNow(): Promise<void> {
    if (this.disposed) return;
    const dir = this.host.dir();
    if (dir !== this.dir) {
      if (this.task) this.host.lane.cancel(this.task.key);
      this.dir = dir;
      this.known.clear();
      this.complete.clear();
      this.indexes.clear();
      this.errors.clear();
      this.wanted.clear();
    }
    this.folder = meaningFolder(dir);
    this.checkModel();
    const ids = new Set(this.host.project().assets.map((a) => a.id));
    for (const id of [...this.known.keys()]) if (!ids.has(id)) this.known.delete(id);
    for (const id of ids) {
      if (this.known.has(id)) continue;
      const words = await this.host.words(id).catch(() => null);
      this.known.set(id, words?.length ? { source: sourceHash(words), words } : null);
    }
    for (const k of this.known.values()) {
      if (!k || this.complete.has(k.source)) continue;
      // A look at the file only (decoded when a search needs it).
      if (!existsSync(this.indexFile(k.source))) this.complete.set(k.source, false);
      else await this.index(k.source);
    }
    this.schedule();
    this.emit();
  }

  private queue(): { source: string; known: Known; asset: string; front: boolean }[] {
    if (!this.host.model.files()) return [];
    const bySource = new Map<string, { known: Known; assets: string[] }>();
    for (const [id, k] of this.known) {
      if (!k || this.complete.get(k.source) || this.errors.has(k.source)) continue;
      const e = bySource.get(k.source);
      if (e) e.assets.push(id);
      else bySource.set(k.source, { known: k, assets: [id] });
    }
    const out: { source: string; known: Known; asset: string; front: boolean }[] = [];
    for (const s of this.wanted) {
      const e = bySource.get(s);
      if (!e) continue;
      out.push({ source: s, known: e.known, asset: e.assets[0], front: true });
      bySource.delete(s);
    }
    if (!this.host.auto()) return out;
    const firstUse = new Map<string, number>();
    for (const c of this.host.project().clips) firstUse.set(c.asset, Math.min(firstUse.get(c.asset) ?? Infinity, c.start));
    const rest = [...bySource].map(([source, e]) => ({ source, known: e.known, asset: e.assets[0], front: false, use: Math.min(...e.assets.map((id) => firstUse.get(id) ?? Infinity)) }));
    rest.sort((a, b) => (a.use === b.use ? a.known.words.length - b.known.words.length || a.source.localeCompare(b.source) : a.use - b.use));
    for (const r of rest) out.push({ source: r.source, known: r.known, asset: r.asset, front: false });
    return out;
  }

  private schedule(): void {
    if (this.disposed) return;
    const queue = this.queue();
    const next = queue[0];
    const cur = this.task;
    if (cur) {
      const mine = queue.find((q) => q.source === cur.source);
      if (!mine || (next.front && !mine.front)) this.host.lane.cancel(cur.key);
      return;
    }
    if (!next) return;
    const embedder = this.embedder();
    if (!embedder) return;
    const { source, known, asset, front } = next;
    const task: Task = { source, key: `meaning:${source}`, front, started: false, progress: 0 };
    this.task = task;
    const dir = this.dir;
    const file = this.indexFile(source);
    const a = this.host.project().assets.find((x) => x.id === asset);
    const run = this.host.lane.add(
      task.key,
      "meaning",
      a ? path.basename(a.path) : asset,
      async (ctx) => {
        task.started = true;
        this.emit();
        return indexTranscript({
          file,
          words: known.words,
          source,
          embedder,
          signal: ctx.signal,
          turn: ctx.turn,
          saveEvery: this.host.tuning?.saveEvery,
          onProgress: (f) => {
            task.progress = f;
            ctx.progress(f);
          },
        });
      },
      { front },
    );
    run
      .then(
        (index) => {
          this.wanted.delete(source);
          if (dir !== this.dir) return;
          this.complete.set(source, true);
          this.indexes.set(source, index);
        },
        (e) => {
          if (e instanceof LaneCanceled || this.disposed || dir !== this.dir) return;
          this.errors.set(source, String((e as Error)?.message ?? e));
          this.wanted.delete(source);
        },
      )
      .finally(() => {
        if (this.task === task) this.task = null;
        this.touch();
        if (!this.disposed) this.host.changed();
        void this.sync().catch(() => {});
      });
  }

  // ---------------------------------------------------------------------------
  // State

  /** By asset id: queued, being read, ready or failed. A file with no transcript, or that nobody will index, has no entry. */
  snapshot(): Record<string, MeaningFileStatus> {
    const out: Record<string, MeaningFileStatus> = {};
    const queued = new Set(this.queue().map((q) => q.source));
    for (const [id, k] of this.known) {
      if (!k) continue;
      const task = this.task?.source === k.source ? this.task : null;
      if (this.complete.get(k.source)) out[id] = { state: "ready" };
      else if (task?.started) out[id] = { state: "running", progress: Math.round(task.progress * 1000) / 1000 };
      else if (this.errors.has(k.source)) out[id] = { state: "error", error: this.errors.get(k.source) };
      else if (queued.has(k.source)) out[id] = { state: "queued" };
    }
    return out;
  }

  private emit(): void {
    if (this.disposed) return;
    const now = JSON.stringify(Object.entries(this.snapshot()).map(([id, s]) => [id, s.state, s.error]));
    if (now === this.last) return;
    this.last = now;
    this.host.changed();
  }

  // ---------------------------------------------------------------------------
  // Search

  private warn(kind: string, e: unknown): void {
    if (this.warned.has(kind)) return;
    this.warned.add(kind);
    console.warn(`[meaning] ${kind}: ${String((e as Error)?.message ?? e)}`);
  }

  private async queryVector(embedder: MeaningEmbedder, q: string): Promise<Float32Array> {
    const hit = this.queries.get(q);
    if (hit) {
      this.queries.delete(q);
      this.queries.set(q, hit);
    }
    const v = hit ?? unit(await embedder.embed(q));
    this.touch();
    if (!hit) {
      this.queries.set(q, v);
      if (this.queries.size > QUERIES) this.queries.delete(this.queries.keys().next().value!);
    }
    return v;
  }

  /** What is said in `sources`, by meaning: at most a few hits; never throws. */
  async search(q: string, sources: TextSource[]): Promise<MeaningSearch> {
    const model = this.host.model.status().state;
    const spoken = sources.filter((s) => s.words?.length);
    const none = { hits: [], model, files: spoken.length, indexed: 0 };
    const query = q.trim();
    if (!this.host.model.files() || !spoken.length || query.length < (CJK.test(query) ? 2 : 3)) return none;
    try {
      await this.sync();
      const files: MeaningFile[] = [];
      const seen = new Set<string>();
      let indexed = 0;
      let asked = false;
      for (const s of spoken) {
        const k = this.known.get(s.asset);
        if (!k) continue;
        const index = this.complete.get(k.source) ? await this.index(k.source) : null;
        if (!index?.complete) {
          if (!this.errors.has(k.source) && !this.wanted.has(k.source)) {
            this.wanted.add(k.source);
            asked = true;
          }
          continue;
        }
        indexed++;
        // Two assets of one file: the first one in scope answers for it.
        if (seen.has(k.source)) continue;
        seen.add(k.source);
        files.push({ asset: s.asset, index, words: s.words as SpokenWord[], ranges: s.ranges });
      }
      if (asked) {
        this.schedule();
        this.emit();
      }
      if (!files.length) return { ...none, indexed };
      const embedder = this.embedder();
      if (!embedder) return { ...none, indexed };
      const vector = await this.queryVector(embedder, query);
      return { hits: searchMeaning(files, vector), model, files: spoken.length, indexed };
    } catch (e) {
      this.warn("search", e);
      return none;
    }
  }

  /** The app closes: the running file keeps what it has, the model is released. */
  dispose(): void {
    this.disposed = true;
    if (this.task) this.host.lane.cancel(this.task.key);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const e = this.embedderOf?.embedder;
    this.embedderOf = null;
    void Promise.resolve(e?.release?.()).catch(() => {});
  }
}
