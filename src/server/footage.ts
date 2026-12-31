/**
 * Footage search on the server: which files get indexed and when, the search
 * itself, the routes and the assistant's tools.
 *
 *   GET    /api/footage                      FootageState: the model and each file's index
 *   POST   /api/footage/search               FootageSearchRequest → FootageSearchResponse
 *   POST   /api/footage/index  {assets?}     index these files (or every one) now, in front → 202 FootageState
 *   DELETE /api/footage/index/:assetId       forgets a file's index (and leaves it out until asked again) → FootageState
 *   GET    /api/footage/thumb/:assetId?t=    a small JPEG of the file at t seconds
 *
 * Indexing (footage-index.ts) runs in the background lane, one file at a time:
 * the files a person asked for first (in front of whatever waits in the lane),
 * then the ones on the timeline, then the rest of the library, shortest first.
 * It starts by itself when the model is downloaded and `footageIndexAuto` is on;
 * with the setting off only what is asked for is indexed. The order is looked
 * at again after every file, and a file asked for takes the place of one the
 * app was indexing on its own (which keeps what it has and goes on later).
 *
 * The search always looks in what is said (transcripts) and described (visual
 * logs, when a provider is given); with the model and an index it also looks at
 * the pictures. "More like this" (`like`) needs only the index when the moment
 * is in it. The text side of the model (about 1.2 GB) is loaded by the first
 * text query and released after some idle minutes; the picture side when there
 * is nothing left to index.
 *
 * A file is known by its content (file-fingerprint.ts): renamed, moved or used
 * by two assets, it has one index.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { existsSync } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  hitPlaces,
  mergeHits,
  searchIndexes,
  searchText,
  unit,
  usedRanges,
  vectorAt,
  visualSupport,
  type FootageIndex,
  type FootageIndexHeader,
  type SearchFile,
  type Seen,
  type TextHit,
  type TextSource,
  type TimeRange,
  type VisualHit,
} from "../core/footage-search.js";
import { withMeaning } from "../core/meaning-search.js";
import { placeWords } from "../core/screen-text.js";
import type { MediaInfo } from "../core/probe.js";
import { t } from "../i18n/index.js";
import type { Project } from "../schema/project.js";
import { LaneCanceled, type BackgroundLane } from "./background-lane.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";
import { fileFingerprint } from "./file-fingerprint.js";
import {
  canIndex,
  indexedFile,
  readyToIndex,
  expectedSamples,
  footageFolder,
  frameSource,
  indexMedia,
  readFootageHeader,
  readFootageIndex,
  readModelFrame,
  siglipEmbedder,
  thumbJpeg,
  type FootageEmbedder,
} from "./footage-index.js";
import type { FootageModelFiles } from "./footage-model.js";
import type { MeaningSearch } from "./meaning.js";
import type { ScreenTextSearch } from "./screen-text.js";
import type { FootageFileStatus, FootageModelStatus, FootageSearchHit, FootageSearchRequest, FootageSearchResponse, FootageState } from "./types.js";

/** The text side of the model is released after this long without a query (ms). */
export const FOOTAGE_TEXT_IDLE_MS = 5 * 60_000;
/**
 * "More like this" compares pictures with pictures, whose scores sit much
 * higher and closer together than a text's: on the one video measured, moments
 * with a true match elsewhere had a lift of 0.09 to 0.42 and moments without
 * one about 0.07. A rule of thumb (a text query's hits go by WEAK_SIMILARITY).
 */
export const LIKE_WEAK_LIFT = 0.08;
/** Seconds around the moment itself that "more like this" leaves out. */
const LIKE_SKIP = 2;
const LIMIT_DEFAULT = 8;
const LIMIT_MAX = 50;
/** Thumbnails kept in memory (about 15 kB each): the library's, the timeline's clips, the search's hits. */
const THUMBS = 600;
/** Thumbnails made at the same time: a timeline with many clips asks for all of them at once. */
const THUMBS_AT_ONCE = 2;
/** Indexes kept in memory between searches (bytes of their files; 5.5 MB per hour of footage). The least recently searched go first. */
const INDEX_MEMORY = 256 << 20;
const QUERIES = 32;

export class FootageError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** What a visual log gives the search (the provider is optional: the log is another feature). */
export type VisualLogProvider = (assetId: string) => Promise<{ scenes: { start: number; end: number; caption: string }[] } | null>;

export interface FootageHost {
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  lane: BackgroundLane;
  /** The `footageIndexAuto` setting. */
  auto(): boolean;
  model: { files(): FootageModelFiles | null; status(): FootageModelStatus };
  /** The embedder for the model's files (tests: a fake one). Default: SigLIP 2 through ONNX Runtime. */
  embedder?: (files: FootageModelFiles) => FootageEmbedder;
  /** The words said in a file (its transcript), when it has one. */
  words(assetId: string): Promise<{ text: string; start: number; end: number }[] | null>;
  visualLog?: VisualLogProvider;
  /** The search by meaning of what is said (meaning.ts); absent: words only. */
  meaning?: { search(q: string, sources: TextSource[]): Promise<MeaningSearch> };
  /** The text on screen (screen-text.ts); absent: not searched. */
  screenText?: { search(q: string, scope: { asset: string; ranges?: TimeRange[] }[]): Promise<ScreenTextSearch> };
  /** "state": a file's index changed state (the snapshot should go out); "progress": only how far it is. */
  changed(what: "state" | "progress"): void;
  /** Tests: smaller batches, a partial index sooner, a shorter idle time. */
  tuning?: { batch?: number; saveEvery?: number; textIdleMs?: number };
}

interface FileEntry {
  fingerprint: string;
  info: MediaInfo;
}

/** What is stored for a fingerprint, as of the index file's last change: its header always, its vectors once a search read them. */
interface Stored {
  mtimeMs: number;
  size: number;
  head: FootageIndexHeader | null;
  index?: FootageIndex | null;
}

interface Task {
  fingerprint: string;
  key: string;
  front: boolean;
  started: boolean;
  progress: number;
  seconds: number;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

export class Footage {
  private dir = "";
  /** `.chris-cache/<footage index>` of the project, as of the last look. */
  private folder = "";
  /** Asset id → the file it is, for the files the index covers. */
  private files = new Map<string, FileEntry>();
  private stored = new Map<string, Stored>();
  private errors = new Map<string, string>();
  /** Fingerprints a person asked to index now, in the order asked. */
  private wanted = new Set<string>();
  /** Fingerprints left out (their index was removed by the person). */
  private off = new Set<string>();
  private task: Task | null = null;
  private syncing: Promise<void> = Promise.resolve();
  private embedderOf: { key: string; embedder: FootageEmbedder } | null = null;
  private textTimer: NodeJS.Timeout | null = null;
  private queries = new Map<string, Float32Array>();
  private thumbs = new Map<string, Buffer>();
  /** Thumbnails being made (one ffmpeg per picture, however many ask for it) and those waiting their turn. */
  private thumbJobs = new Map<string, Promise<Buffer>>();
  private thumbRunning = 0;
  private thumbWaiting: (() => void)[] = [];
  private last = "[]";
  private lastProgress = 0;
  private disposed = false;

  constructor(private readonly host: FootageHost) {}

  // ---------------------------------------------------------------------------
  // The model

  private modelState(): FootageModelStatus["state"] {
    return this.host.model.status().state;
  }

  /** The embedder of the downloaded model (null: not downloaded). A removed or replaced model drops the old one. */
  private embedder(): FootageEmbedder | null {
    const files = this.host.model.files();
    const key = files ? `${files.tokenizer}|${files.vision}|${files.text}` : "";
    if (this.embedderOf && this.embedderOf.key !== key) {
      const old = this.embedderOf.embedder;
      this.embedderOf = null;
      this.queries.clear();
      void Promise.resolve(old.releaseText?.()).catch(() => {});
      void Promise.resolve(old.releaseImages?.()).catch(() => {});
    }
    if (!files) return null;
    this.embedderOf ??= { key, embedder: this.host.embedder ? this.host.embedder(files) : siglipEmbedder(files) };
    return this.embedderOf.embedder;
  }

  private touchText(): void {
    if (this.textTimer) clearTimeout(this.textTimer);
    this.textTimer = setTimeout(() => {
      this.textTimer = null;
      void Promise.resolve(this.embedderOf?.embedder.releaseText?.()).catch(() => {});
    }, this.host.tuning?.textIdleMs ?? FOOTAGE_TEXT_IDLE_MS);
    this.textTimer.unref?.();
  }

  // ---------------------------------------------------------------------------
  // What is stored

  private indexFile(fingerprint: string): string {
    return path.join(this.folder, `${fingerprint}.ccfi`);
  }

  private offFile(fingerprint: string): string {
    return path.join(this.folder, `${fingerprint}.off`);
  }

  /** What is stored for a fingerprint (its header: a few bytes), read again only when its file changed. */
  private async look(fingerprint: string): Promise<Stored | null> {
    const file = this.indexFile(fingerprint);
    const st = await stat(file).catch(() => null);
    if (!st) {
      this.stored.delete(fingerprint);
      return null;
    }
    const have = this.stored.get(fingerprint);
    if (have && have.mtimeMs === st.mtimeMs && have.size === st.size) return have;
    const now: Stored = { mtimeMs: st.mtimeMs, size: st.size, head: await readFootageHeader(file).catch(() => null) };
    this.stored.set(fingerprint, now);
    return now;
  }

  /** The stored index of a fingerprint (complete or partial) with its vectors, for a search. */
  private async index(fingerprint: string): Promise<FootageIndex | null> {
    const have = await this.look(fingerprint);
    if (!have?.head) return null;
    if (have.index === undefined) have.index = await readFootageIndex(this.indexFile(fingerprint));
    // Most recently used last; the oldest vectors are let go when there are too many.
    this.stored.delete(fingerprint);
    this.stored.set(fingerprint, have);
    let bytes = 0;
    for (const s of this.stored.values()) if (s.index) bytes += s.size;
    for (const [fp, s] of this.stored) {
      if (bytes <= INDEX_MEMORY) break;
      if (!s.index || fp === fingerprint) continue;
      bytes -= s.size;
      delete s.index;
    }
    return have.index;
  }

  private known(fingerprint: string): FootageIndexHeader | null {
    return this.stored.get(fingerprint)?.head ?? null;
  }

  // ---------------------------------------------------------------------------
  // The queue

  /**
   * Looks at the project again: which files there are, what is stored for
   * them, what to index next. Cheap (a stat per file), called on every project
   * change, when the model or the setting changes and after every file.
   */
  sync(): Promise<void> {
    const run = this.syncing.then(() => this.syncNow());
    this.syncing = run.catch(() => {});
    return run;
  }

  /**
   * The cache folder was cleaned (Settings › Performance): looks again, and
   * writes back the marks of the files the person took out of the search, so
   * they are not indexed again by themselves.
   */
  async forget(): Promise<void> {
    await this.syncing;
    if (this.off.size) {
      await mkdir(this.folder, { recursive: true }).catch(() => {});
      for (const fp of this.off) await writeFile(this.offFile(fp), "").catch(() => {});
    }
    this.stored.clear();
    this.thumbs.clear();
    await this.sync();
  }

  private async syncNow(): Promise<void> {
    if (this.disposed) return;
    const dir = this.host.dir();
    if (dir !== this.dir) {
      // Another project: nothing of the last one applies.
      if (this.task) this.host.lane.cancel(this.task.key);
      this.dir = dir;
      this.stored.clear();
      this.errors.clear();
      this.wanted.clear();
      this.off.clear();
      this.thumbs.clear();
    }
    this.folder = footageFolder(dir);
    const media = this.host.media();
    const files = new Map<string, FileEntry>();
    for (const a of this.host.project().assets) {
      const info = media.get(a.id);
      // An animation waits for its render (the editor makes it when idle; the sync runs again then).
      if (!readyToIndex(dir, info)) continue;
      const fingerprint = await fileFingerprint(indexedFile(dir, info)).catch(() => null);
      if (fingerprint) files.set(a.id, { fingerprint, info });
    }
    this.files = files;
    const prints = new Set([...files.values()].map((f) => f.fingerprint));
    for (const fp of prints) {
      await this.look(fp);
      if (existsSync(this.offFile(fp))) this.off.add(fp);
      else this.off.delete(fp);
    }
    this.schedule();
    this.emit();
  }

  /** The files still to index, in the order they will be. */
  private queue(): { fingerprint: string; info: MediaInfo; front: boolean }[] {
    if (!this.host.model.files()) return [];
    const byPrint = new Map<string, { info: MediaInfo; assets: string[] }>();
    for (const [id, f] of this.files) {
      if (this.known(f.fingerprint)?.complete || this.errors.has(f.fingerprint)) continue;
      const e = byPrint.get(f.fingerprint);
      if (e) e.assets.push(id);
      else byPrint.set(f.fingerprint, { info: f.info, assets: [id] });
    }
    const out: { fingerprint: string; info: MediaInfo; front: boolean }[] = [];
    for (const fp of this.wanted) {
      const e = byPrint.get(fp);
      if (!e) continue;
      out.push({ fingerprint: fp, info: e.info, front: true });
      byPrint.delete(fp);
    }
    if (!this.host.auto()) return out;
    // On the timeline first (in the order the edit plays them), then the rest, shortest first.
    const firstUse = new Map<string, number>();
    for (const c of this.host.project().clips) firstUse.set(c.asset, Math.min(firstUse.get(c.asset) ?? Infinity, c.start));
    const rest = [...byPrint]
      .filter(([fp]) => !this.off.has(fp))
      .map(([fingerprint, e]) => ({ fingerprint, info: e.info, front: false, use: Math.min(...e.assets.map((id) => firstUse.get(id) ?? Infinity)) }));
    rest.sort((a, b) => (a.use === b.use ? a.info.duration - b.info.duration || a.fingerprint.localeCompare(b.fingerprint) : a.use - b.use));
    for (const r of rest) out.push({ fingerprint: r.fingerprint, info: r.info, front: r.front });
    return out;
  }

  private schedule(): void {
    if (this.disposed) return;
    const queue = this.queue();
    const next = queue[0];
    const cur = this.task;
    if (cur) {
      const mine = queue.find((q) => q.fingerprint === cur.fingerprint);
      // The task in the lane is no longer the one to do: its file left the project, the model was
      // removed, the setting was turned off, or a person asked for another file. It keeps what it
      // has; when it ends (`finally` below) the queue is looked at again.
      if (!mine || (next.front && !mine.front)) this.host.lane.cancel(cur.key);
      return;
    }
    if (!next) {
      // Nothing left to index: the picture side of the model is not needed.
      void Promise.resolve(this.embedderOf?.embedder.releaseImages?.()).catch(() => {});
      return;
    }
    const embedder = this.embedder();
    if (!embedder) return;
    const { fingerprint, info, front } = next;
    const have = this.known(fingerprint);
    const expected = expectedSamples(info.kind === "image" ? 0 : info.duration);
    const task: Task = {
      fingerprint,
      key: `footage:${fingerprint}`,
      front,
      started: false,
      progress: have ? Math.min(1, have.count / expected) : 0,
      seconds: have ? Math.min(info.duration, have.count * have.interval) : 0,
    };
    this.task = task;
    const dir = this.dir;
    const file = this.indexFile(fingerprint);
    const run = this.host.lane.add(
      task.key,
      "footage",
      path.basename(info.path),
      async (ctx) => {
        task.started = true;
        this.emit();
        return indexMedia({
          file,
          source: frameSource(dir, info),
          embedder,
          signal: ctx.signal,
          turn: ctx.turn,
          batch: this.host.tuning?.batch,
          saveEvery: this.host.tuning?.saveEvery,
          onProgress: (fraction, seconds) => {
            task.progress = fraction;
            task.seconds = seconds;
            ctx.progress(fraction);
            const now = Date.now();
            if (now - this.lastProgress > 1000) {
              this.lastProgress = now;
              this.host.changed("progress");
            }
          },
        });
      },
      { front },
    );
    run
      .then(
        () => void this.wanted.delete(fingerprint),
        (e) => {
          if (e instanceof LaneCanceled || this.disposed || dir !== this.dir) return;
          this.errors.set(fingerprint, String((e as Error)?.message ?? e));
          this.wanted.delete(fingerprint);
        },
      )
      .finally(() => {
        if (this.task === task) this.task = null;
        void this.sync().catch(() => {});
      });
  }

  // ---------------------------------------------------------------------------
  // State

  /** Each file's index: waiting, being made, made or failed. A file nobody will index has no entry. */
  snapshot(): Record<string, FootageFileStatus> {
    const out: Record<string, FootageFileStatus> = {};
    const queued = new Set(this.queue().map((q) => q.fingerprint));
    for (const [id, f] of this.files) {
      const fp = f.fingerprint;
      const have = this.known(fp);
      const task = this.task?.fingerprint === fp ? this.task : null;
      if (have?.complete) out[id] = { state: "ready", seconds: r3(f.info.kind === "image" ? 0 : have.duration) };
      else if (task?.started) out[id] = { state: "running", progress: r3(task.progress), seconds: r3(task.seconds) };
      else if (this.errors.has(fp)) out[id] = { state: "error", error: this.errors.get(fp) };
      else if (queued.has(fp)) {
        const count = have?.count ?? 0;
        out[id] = count
          ? { state: "queued", progress: r3(Math.min(1, count / expectedSamples(f.info.duration))), seconds: r3(Math.min(f.info.duration, count * have!.interval)) }
          : { state: "queued" };
      }
    }
    return out;
  }

  state(): FootageState {
    return { model: this.modelState(), files: this.snapshot() };
  }

  /** Tells the host when the states changed (progress goes out on its own, less often). */
  private emit(): void {
    if (this.disposed) return;
    const snap = this.snapshot();
    const now = JSON.stringify(Object.entries(snap).map(([id, s]) => [id, s.state, s.error]));
    if (now === this.last) return;
    this.last = now;
    this.host.changed("state");
  }

  // ---------------------------------------------------------------------------
  // Index now, forget

  /** Indexes these files (default: every file of the project) now, in front of whatever waits. */
  async indexNow(assets?: string[]): Promise<FootageState> {
    await this.sync();
    if (!this.host.model.files()) throw new FootageError(409, t("footage.modelMissing"), "model-missing");
    const ids = assets ?? [...this.files.keys()];
    for (const id of ids) {
      const f = this.files.get(id);
      if (!f) {
        if (!assets) continue;
        if (!this.host.project().assets.some((a) => a.id === id)) throw new FootageError(404, t("footage.noAsset"));
        throw new FootageError(400, t("footage.notIndexable"));
      }
      this.errors.delete(f.fingerprint);
      if (this.off.delete(f.fingerprint)) await rm(this.offFile(f.fingerprint), { force: true }).catch(() => {});
      if (!this.known(f.fingerprint)?.complete) this.wanted.add(f.fingerprint);
    }
    this.schedule();
    this.emit();
    return this.state();
  }

  /** Forgets a file's index. The app does not index it again on its own until it is asked for (`indexNow`). */
  async remove(assetId: string): Promise<FootageState> {
    await this.sync();
    const f = this.files.get(assetId);
    if (!f) throw new FootageError(404, t("footage.noAsset"));
    const fp = f.fingerprint;
    this.wanted.delete(fp);
    this.errors.delete(fp);
    this.off.add(fp);
    await mkdir(this.folder, { recursive: true });
    await writeFile(this.offFile(fp), "");
    const running = this.task?.fingerprint === fp ? this.task : null;
    if (running) {
      // The running task writes what it has when it stops: wait for it, then remove.
      this.host.lane.cancel(running.key);
      for (let i = 0; i < 200 && this.task === running; i++) await new Promise((r) => setTimeout(r, 25));
    }
    await rm(this.indexFile(fp), { force: true });
    this.stored.delete(fp);
    await this.sync();
    return this.state();
  }

  // ---------------------------------------------------------------------------
  // Search

  private async textVector(embedder: FootageEmbedder, q: string): Promise<Float32Array> {
    const hit = this.queries.get(q);
    if (hit) {
      this.queries.delete(q);
      this.queries.set(q, hit);
    }
    const v = hit ?? unit(await embedder.text(q));
    this.touchText();
    if (!hit) {
      this.queries.set(q, v);
      if (this.queries.size > QUERIES) this.queries.delete(this.queries.keys().next().value!);
    }
    return v;
  }

  async search(req: FootageSearchRequest): Promise<FootageSearchResponse> {
    const q = typeof req?.q === "string" ? req.q.trim().slice(0, 500) : "";
    const like = req?.like && typeof req.like === "object" ? req.like : null;
    if (!q && !like) throw new FootageError(400, t("footage.badQuery"));
    if (like && (typeof like.asset !== "string" || typeof like.time !== "number" || !Number.isFinite(like.time) || like.time < 0)) throw new FootageError(400, t("footage.badTime"));
    const limit = Math.max(1, Math.min(LIMIT_MAX, Math.round(Number(req.limit) || LIMIT_DEFAULT)));
    const timeline = req.scope === "timeline";
    const only = Array.isArray(req.assets) ? new Set(req.assets.map(String)) : null;
    await this.sync();
    const project = this.host.project();
    const media = this.host.media();
    const scope: { asset: string; ranges?: TimeRange[] }[] = [];
    for (const a of project.assets) {
      if (only && !only.has(a.id)) continue;
      if (!media.has(a.id)) continue;
      if (!timeline) scope.push({ asset: a.id });
      else {
        const ranges = usedRanges(project, a.id, media);
        if (ranges.length) scope.push({ asset: a.id, ranges });
      }
    }

    // The pictures.
    const files: SearchFile[] = [];
    const looked = { files: 0, indexed: 0, seconds: 0, total: 0 };
    let indexed = 0;
    for (const s of scope) {
      const f = this.files.get(s.asset);
      if (!f) continue;
      looked.files++;
      const length = f.info.kind === "image" ? 0 : f.info.duration;
      looked.total += s.ranges ? s.ranges.reduce((n, [a, b]) => n + Math.min(length, b) - Math.min(length, a), 0) : length;
      const index = await this.index(f.fingerprint);
      if (!index?.times.length) continue;
      looked.indexed++;
      // How much of this file's part of the scope the index reaches (a partial index: up to its last sample).
      const reach = index.complete ? length : Math.min(length, index.times.length * index.interval);
      indexed += s.ranges ? s.ranges.reduce((n, [a, b]) => n + Math.min(reach, b) - Math.min(reach, a), 0) : reach;
      files.push({ asset: s.asset, index, ranges: s.ranges });
    }
    let visual: VisualHit[] = [];
    let vector: Float32Array | null = null;
    let picture: ((hit: TextHit) => Seen | null) | undefined;
    const embedder = this.embedder();
    if (like && !q) {
      const f = this.files.get(like.asset);
      if (!f) {
        if (!project.assets.some((a) => a.id === like.asset)) throw new FootageError(404, t("footage.noAsset"));
        throw new FootageError(400, t("footage.notIndexable"));
      }
      // The moment's own vector when the index has it; else its frame through the model.
      const index = await this.index(f.fingerprint);
      vector = index && vectorAt(index, f.info.kind === "image" ? 0 : like.time);
      if (!vector && embedder) vector = unit(await embedder.images(await readModelFrame(frameSource(this.dir, f.info), like.time), 1));
      if (!vector) throw new FootageError(409, t("footage.modelMissing"), "model-missing");
      // Every asset of the same file leaves the moment itself out.
      for (const file of files) if (this.files.get(file.asset)?.fingerprint === f.fingerprint) file.skip = [[like.time - LIKE_SKIP, like.time + LIKE_SKIP]];
    } else if (embedder && files.length) vector = await this.textVector(embedder, q);
    if (vector && files.length) {
      // Two assets of one file would give every hit twice: the first one in scope answers for it.
      const seen = new Set<string>();
      const unique = files.filter((f) => {
        const fp = this.files.get(f.asset)!.fingerprint;
        return seen.has(fp) ? false : (seen.add(fp), true);
      });
      const found = searchIndexes(unique, vector, { limit, ...(like && !q ? { weakLift: LIKE_WEAK_LIFT, weakSimilarity: 0 } : {}) });
      visual = found.hits;
      // A described scene that matches the words is shown at its frame that looks most like them.
      if (q) picture = visualSupport(files, vector, found);
      looked.seconds = indexed;
    }

    // What is said and described.
    const sources: TextSource[] = [];
    if (q) {
      for (const s of scope) {
        const words = await this.host.words(s.asset).catch(() => null);
        const log = this.host.visualLog ? await this.host.visualLog(s.asset).catch(() => null) : null;
        if (words?.length || log?.scenes.length) sources.push({ asset: s.asset, ...(words?.length ? { words } : {}), ...(log?.scenes.length ? { scenes: log.scenes } : {}), ranges: s.ranges });
      }
    }
    // Every text hit, so that the pictures order them before the list is cut.
    const lexical = q ? searchText(sources, q, { limit: Infinity }) : [];
    // And by its meaning, when that model is there (it never fails the search, nor waits for an index).
    const meant = q && this.host.meaning ? await this.host.meaning.search(q, sources).catch(() => null) : null;
    const said = meant?.hits.length ? withMeaning(lexical, meant.hits) : lexical;
    // And where it is written on screen (what was read so far; it never fails the search either).
    const written = q && this.host.screenText ? await this.host.screenText.search(q, scope).catch(() => null) : null;
    const text = written?.hits.length ? [...said, ...written.hits] : said;

    // "More like this" compares pictures with a picture: their scores stay relative to the best one.
    const hits: FootageSearchHit[] = mergeHits(visual, text, limit, picture, { pictures: like && !q ? "relative" : "calibrated" }).map((h) => {
      // Its best moment was cut out but another part of it plays: that part is where it is in the edit.
      const { peak, places } = hitPlaces(project, h.asset, h, media);
      return {
        asset: h.asset,
        start: r3(h.start),
        end: r3(h.end),
        peak: r3(peak),
        score: h.score,
        ...(h.weak ? { weak: true } : {}),
        source: h.source,
        ...(h.text !== undefined ? { text: h.text } : {}),
        ...(h.similarity !== undefined ? { similarity: h.similarity } : {}),
        ...(h.match ? { match: h.match } : {}),
        ...(h.also?.length ? { also: h.also } : {}),
        ...(h.box ? { box: h.box } : {}),
        ...(places.length ? { timeline: places.map((p) => ({ clip: p.clip, time: r3(p.time) })) } : {}),
      };
    });
    return {
      hits,
      looked: { files: looked.files, indexed: looked.indexed, seconds: r3(looked.seconds), total: r3(looked.total) },
      model: this.modelState(),
      ...(meant ? { meaning: { model: meant.model, files: meant.files, indexed: meant.indexed } } : {}),
      ...(written ? { screenText: { model: written.model, files: written.files, indexed: written.indexed } } : {}),
    };
  }

  // ---------------------------------------------------------------------------
  // Thumbnails

  /** A small JPEG of a file at `time` (kept in memory: a result list asks for the same ones again). */
  async thumb(assetId: string, time: unknown): Promise<Buffer> {
    const info = this.host.media().get(assetId);
    if (!canIndex(info)) throw new FootageError(404, t("footage.noAsset"));
    const at = Number(time ?? 0);
    if (!Number.isFinite(at) || at < 0) throw new FootageError(400, t("footage.badTime"));
    const second = info.kind === "image" ? 0 : Math.round(Math.min(at, info.duration) * 10) / 10;
    if (!readyToIndex(this.host.dir(), info)) throw new FootageError(404, t("footage.noAsset"));
    const fp = this.files.get(assetId)?.fingerprint ?? (await fileFingerprint(indexedFile(this.host.dir(), info)));
    const key = `${fp}@${second}`;
    const hit = this.thumbs.get(key);
    if (hit) {
      this.thumbs.delete(key);
      this.thumbs.set(key, hit);
      return hit;
    }
    let job = this.thumbJobs.get(key);
    if (!job) {
      job = (async () => {
        if (this.thumbRunning >= THUMBS_AT_ONCE) await new Promise<void>((go) => this.thumbWaiting.push(go));
        this.thumbRunning++;
        try {
          const jpeg = await thumbJpeg(frameSource(this.host.dir(), info), second);
          this.thumbs.set(key, jpeg);
          if (this.thumbs.size > THUMBS) this.thumbs.delete(this.thumbs.keys().next().value!);
          return jpeg;
        } finally {
          this.thumbRunning--;
          this.thumbJobs.delete(key);
          this.thumbWaiting.shift()?.();
        }
      })();
      this.thumbJobs.set(key, job);
    }
    return job;
  }

  // ---------------------------------------------------------------------------

  /** The app closes: the running file keeps what it has, the model is released. */
  dispose(): void {
    this.disposed = true;
    if (this.task) this.host.lane.cancel(this.task.key);
    if (this.textTimer) clearTimeout(this.textTimer);
    this.textTimer = null;
    const e = this.embedderOf?.embedder;
    this.embedderOf = null;
    void Promise.resolve(e?.releaseText?.()).catch(() => {});
    void Promise.resolve(e?.releaseImages?.()).catch(() => {});
  }
}

export function registerFootageRoutes(app: Express, footage: Footage): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e) => {
      if (e instanceof FootageError) return void res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
      next(e);
    });
  app.get(
    "/api/footage",
    wrap(async (_req, res) => {
      await footage.sync();
      res.json(footage.state());
    }),
  );
  app.post(
    "/api/footage/search",
    wrap(async (req, res) => {
      res.json(await footage.search((req.body ?? {}) as FootageSearchRequest));
    }),
  );
  app.post(
    "/api/footage/index",
    wrap(async (req, res) => {
      const assets = (req.body as { assets?: unknown } | undefined)?.assets;
      res.status(202).json(await footage.indexNow(Array.isArray(assets) ? assets.map(String) : undefined));
    }),
  );
  app.delete(
    "/api/footage/index/:assetId",
    wrap(async (req, res) => {
      res.json(await footage.remove(String(req.params.assetId)));
    }),
  );
  app.get(
    "/api/footage/thumb/:assetId",
    wrap(async (req, res) => {
      const jpeg = await footage.thumb(String(req.params.assetId), req.query.t);
      res.set("Cache-Control", "private, max-age=600").type("image/jpeg").send(jpeg);
    }),
  );
}

// ---------------------------------------------------------------------------
// The assistant's tools

/** Hits as the assistant reads them: short keys, the file's name, where each one is on the timeline. */
function hitsForModel(res: FootageSearchResponse, project: Project, picture: boolean): Record<string, unknown> {
  const name = (id: string) => {
    const a = project.assets.find((x) => x.id === id);
    return a ? path.basename(a.path) : id;
  };
  const hits = res.hits.map((h) => ({
    asset: h.asset,
    file: name(h.asset),
    at: h.peak,
    range: [h.start, h.end],
    by: h.source,
    ...(h.match ? { match: h.match } : {}),
    ...(h.also?.length ? { also: h.also } : {}),
    score: h.score,
    ...(h.weak ? { weak: true } : {}),
    ...(h.text ? { text: h.text } : {}),
    ...(h.box ? { where: placeWords(h.box) } : {}),
    timeline: (h.timeline ?? []).map((p) => ({ clip: p.clip, at: p.time })),
  }));
  const l = res.looked;
  const notes: string[] = [];
  if (res.model !== "ready") notes.push(picture ? "The semantic search model is not downloaded (the person can download it in Settings): this only works for moments already indexed." : "Semantic search is not downloaded (the person can download it in Settings): only what is said in transcribed files was searched, not what the pictures show.");
  else if (l.files && l.indexed < l.files) notes.push(`Only ${l.indexed} of ${l.files} files are indexed so far (the index is made in the background): moments in the others cannot be found by picture yet.`);
  else if (l.total > 0 && l.seconds < l.total * 0.98) notes.push(`The index is still being made (${Math.round((100 * l.seconds) / l.total)}% of this footage searched by picture): try again later for the rest.`);
  const m = res.meaning;
  if (m && m.files > 0 && m.model !== "ready") notes.push("What is said was searched by its words only: the model that finds it by meaning is not downloaded (the person can download it in Settings › Performance).");
  else if (m && m.model === "ready" && m.indexed < m.files) notes.push(`What is said in ${m.files - m.indexed} of ${m.files} transcribed files has not been read for the search by meaning yet (it is being done in the background): try again shortly.`);
  const w = res.screenText;
  if (w && w.files > 0 && w.model !== "ready") notes.push("The text written on screen was not searched: the model that reads it is not downloaded (the person can download it in Settings › Performance).");
  else if (w && w.model === "ready" && w.indexed < w.files) notes.push(`The text on screen of ${w.files - w.indexed} of ${w.files} files has not been read completely yet (it is being done in the background): try again shortly.`);
  if (!hits.length) notes.push("Nothing found.");
  return { hits, searched: { files: l.files, indexed: l.indexed, seconds: l.seconds, of: l.total }, ...(notes.length ? { note: notes.join(" ") } : {}) };
}

/** `search_footage` and `find_similar`, for the chat (pushed to the server's `chatExtensions`). */
export function footageChatExtension(footage: Footage, project: () => Project): ChatExtension {
  const scope = z.enum(["timeline", "library"]).optional();
  const fail = (e: unknown) => {
    if (e instanceof FootageError) return errorResult(e.message);
    throw e;
  };
  return {
    tools: {
      search_footage: {
        description:
          "Finds moments in the project's media by a description of what is SEEN (semantic search over the footage index: one picture per second), by what is SAID (the transcripts' words; also the visual logs' descriptions when there are any) and by what is WRITTEN on screen (titles, captions burnt into the picture, signs, name tags, slides: the text read on each second, when its model is there). With the speech meaning model (optional), what is said is also found by its meaning: a query like \"where the price is explained\" finds the passage even when none of its words were used, in any language; such a hit has by \"speech\" and match \"meaning\", its text is the passage, and its range is the whole passage (several sentences), so read the script there before cutting. query: a short descriptive phrase of what the picture shows (\"two people sitting on rocks by the sea\", \"aerial view of a street\"), in any language, or words that were spoken or written. scope: \"library\" (default, every file of the project) or \"timeline\" (only the parts the clips play). assets: only these asset ids. Returns hits best first: asset, file, at (the best moment, seconds IN THE FILE; for a \"log\" hit, the frame of the described scene that looks most like the query; for a \"screen\" hit, a second the text is on screen), range [start, end] in the file (for \"screen\": while the text stays on screen), by (\"visual\", \"speech\", \"log\" or \"screen\"), score (0..1: how likely the hit is what was asked, comparable between hits found by picture, by words, by meaning and on screen; under 0.3 it is marked weak and is usually not it: check before relying on it), also (the other ways that found the same moment: \"screen\" on a speech hit means the words are also written there), text (the words, the description, or the lines read on screen, which may have a wrong letter), where (screen hits: where the text is in the frame) and timeline (where that moment is in the edit: clip id and timeline seconds; empty when that part of the file is not on the timeline). `searched` says how much footage was looked at; `note` says when an index or a model is missing.",
        shape: { query: z.string().min(1), scope, assets: z.array(z.string()).optional(), limit: z.number().int().min(1).max(LIMIT_MAX).optional() },
        run: async (i) => {
          try {
            const res = await footage.search({ q: i.query as string, scope: i.scope as "timeline" | "library" | undefined, assets: i.assets as string[] | undefined, limit: i.limit as number | undefined });
            return textResult(hitsForModel(res, project(), false));
          } catch (e) {
            return fail(e);
          }
        },
      },
      find_similar: {
        description:
          "Finds moments that LOOK like a given moment (\"more like this\"): asset (an asset id) and time (seconds in that file; 0 for a photo). The moment itself is left out. scope, limit and the result are as in search_footage (every hit is \"visual\"; here score is relative to the best hit of this search).",
        shape: { asset: z.string().min(1), time: z.number().min(0), scope, limit: z.number().int().min(1).max(LIMIT_MAX).optional() },
        run: async (i) => {
          try {
            const res = await footage.search({ like: { asset: i.asset as string, time: i.time as number }, scope: i.scope as "timeline" | "library" | undefined, limit: i.limit as number | undefined });
            return textResult(hitsForModel(res, project(), true));
          } catch (e) {
            return fail(e);
          }
        },
      },
    },
    label: (name, input) => (name === "search_footage" ? t("footage.toolSearch", { query: String(input.query ?? "").slice(0, 80) }) : name === "find_similar" ? t("footage.toolSimilar") : undefined),
    prompt: () =>
      [
        "## Finding moments in the footage",
        "",
        "`search_footage` finds where something is shown or said in the project's media, and `find_similar` finds moments that look like one you already have. Use them instead of guessing times or asking the person to scrub. Write the query as a short descriptive phrase of the picture (\"a dog running on the beach\"), not a question or a list of keywords.",
        "What is said is found by its words and, when the meaning model is there, by its meaning: ask in plain words what the passage is about.",
        "What is written on screen (titles, captions, signs, name tags) is found by the text read on each second, when that model is there; `read_screen_text` gives all of it for a file, with times and where it is.",
        "The picture search is good at scenes, people, actions and places; it is weak on colours, visual style and small objects, and it always returns its best guess: treat `weak` hits as maybe absent and, for a moment that is on the timeline, look at it (`screenshot` at its timeline time) before relying on it. Hit times are seconds in the file; `timeline` gives the same moment in the edit.",
      ].join("\n"),
  };
}
