/**
 * The text on screen on the server: which files get read and when, what was
 * read (for the footage search, the visual log and the assistant's
 * `read_screen_text` tool), and the search itself.
 *
 * Each video, photo or rendered animation gets an index of the lines read on
 * each second (screen-text-index.ts), named by the file's fingerprint (a
 * renamed or moved file keeps it). They are made in the background lane, one
 * at a time: the files something asked for first (a search, the tool, a
 * visual log), then (when `footageIndexAuto` is on) the ones on the timeline in
 * the order the edit plays them, then the rest, shortest first. A search never
 * waits: it answers from what was read so far (a partial index included) and
 * moves the files of its scope to the front; the host sends the snapshot as
 * files are done and the open list asks again.
 *
 * The model (about 0.2 GB loaded) is released after some idle minutes. Any
 * failure here leaves the search as it is without the text on screen.
 */
import path from "node:path";
import { z } from "zod";
import type { MediaInfo } from "../core/probe.js";
import { screenSegments, screenTextForModel, searchScreen, type ScreenHit, type ScreenSegment, type ScreenSource, type ScreenTextIndex } from "../core/screen-text.js";
import type { TimeRange } from "../core/footage-search.js";
import type { Project } from "../schema/project.js";
import { t } from "../i18n/index.js";
import { LaneCanceled, type BackgroundLane } from "./background-lane.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";
import { fileFingerprint } from "./file-fingerprint.js";
import { frameSource, indexedFile, readyToIndex } from "./footage-index.js";
import { readScreenIndex, readScreenText, screenTextFile, screenTextFolder } from "./screen-text-index.js";
import type { ScreenTextModelFiles } from "./screen-text-model.js";
import { ppocrReader, type ScreenTextReader } from "./screen-text-reader.js";
import type { ScreenTextFileStatus, ScreenTextModelStatus } from "./types.js";

/** The model is released after this long with nothing to read (ms). */
export const SCREEN_TEXT_IDLE_MS = 5 * 60_000;
/** Read files kept in memory (their lines and segments: a few hundred KB per hour each). */
const KEPT = 64;

export interface ScreenTextHost {
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  lane: BackgroundLane;
  /** The footageIndexAuto setting. */
  auto(): boolean;
  model: { files(): ScreenTextModelFiles | null; status(): ScreenTextModelStatus };
  /** Tests: a fake one. Default: PP-OCRv6 small over ONNX Runtime. */
  reader?: (files: ScreenTextModelFiles) => ScreenTextReader;
  /** "state": a file changed state (the snapshot should go out); "progress": only how far it is. */
  changed(what: "state" | "progress"): void;
  tuning?: { saveEvery?: number; idleMs?: number };
}

export interface ScreenTextSearch {
  hits: ScreenHit[];
  model: ScreenTextModelStatus["state"];
  /** Files in the scope that can be read. */
  files: number;
  /** How many of them were read (completely). */
  indexed: number;
}

/** What is known of a file: its lines (complete or partial) and those lines as segments. */
interface Read {
  index: ScreenTextIndex;
  segments: ScreenSegment[];
}

interface Task {
  fingerprint: string;
  key: string;
  front: boolean;
  started: boolean;
  progress: number;
}

interface FileEntry {
  fingerprint: string;
  info: MediaInfo;
}

export class ScreenText {
  private dir = "";
  private files = new Map<string, FileEntry>();
  /** Fingerprint → its stored index as last seen (null: none yet). */
  private stored = new Map<string, Read | null>();
  private errors = new Map<string, string>();
  private wanted = new Set<string>();
  private task: Task | null = null;
  private syncing: Promise<void> = Promise.resolve();
  private readerOf: { key: string; reader: ScreenTextReader } | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private modelKey = "";
  private last = "{}";
  private disposed = false;
  private warned = new Set<string>();

  constructor(private readonly host: ScreenTextHost) {}

  // ---------------------------------------------------------------------------
  // The model

  private checkModel(): ScreenTextModelFiles | null {
    const files = this.host.model.files();
    const key = files ? `${files.det}|${files.rec}|${files.dict}` : "";
    if (key === this.modelKey) return files;
    this.modelKey = key;
    this.errors.clear();
    const old = this.readerOf?.reader;
    this.readerOf = null;
    void Promise.resolve(old?.release?.()).catch(() => {});
    return files;
  }

  private reader(): ScreenTextReader | null {
    const files = this.checkModel();
    if (!files) return null;
    this.readerOf ??= { key: this.modelKey, reader: this.host.reader ? this.host.reader(files) : ppocrReader(files) };
    return this.readerOf.reader;
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.task) return this.touch();
      void Promise.resolve(this.readerOf?.reader.release?.()).catch(() => {});
    }, this.host.tuning?.idleMs ?? SCREEN_TEXT_IDLE_MS);
    this.idleTimer.unref?.();
  }

  // ---------------------------------------------------------------------------
  // What is stored

  private file(fingerprint: string): string {
    return screenTextFile(this.dir, fingerprint);
  }

  /** The stored lines of a fingerprint (read once, kept in memory). */
  private async look(fingerprint: string): Promise<Read | null> {
    if (this.stored.has(fingerprint)) {
      const have = this.stored.get(fingerprint)!;
      if (have) {
        this.stored.delete(fingerprint);
        this.stored.set(fingerprint, have);
      }
      return have;
    }
    const index = await readScreenIndex(this.file(fingerprint)).catch(() => null);
    const read = index ? { index, segments: screenSegments(index) } : null;
    this.keep(fingerprint, read);
    return read;
  }

  private keep(fingerprint: string, read: Read | null): void {
    this.stored.set(fingerprint, read);
    const full = [...this.stored].filter(([, r]) => r);
    if (full.length > KEPT) this.stored.delete(full[0][0]);
  }

  // ---------------------------------------------------------------------------
  // The queue

  sync(): Promise<void> {
    const run = this.syncing.then(() => this.syncNow());
    this.syncing = run.catch(() => {});
    return run;
  }

  /** The cache folder was cleaned: the files are read again. */
  async forget(): Promise<void> {
    await this.syncing;
    if (this.task) this.host.lane.cancel(this.task.key);
    this.stored.clear();
    this.errors.clear();
    await this.sync();
  }

  private async syncNow(): Promise<void> {
    if (this.disposed) return;
    const dir = this.host.dir();
    if (dir !== this.dir) {
      if (this.task) this.host.lane.cancel(this.task.key);
      this.dir = dir;
      this.stored.clear();
      this.errors.clear();
      this.wanted.clear();
    }
    screenTextFolder(dir);
    this.checkModel();
    const media = this.host.media();
    const files = new Map<string, FileEntry>();
    for (const a of this.host.project().assets) {
      const info = media.get(a.id);
      if (!readyToIndex(dir, info)) continue;
      const fingerprint = await fileFingerprint(indexedFile(dir, info)).catch(() => null);
      if (fingerprint) files.set(a.id, { fingerprint, info });
    }
    this.files = files;
    for (const f of files.values()) await this.look(f.fingerprint);
    this.schedule();
    this.emit();
  }

  private queue(): { fingerprint: string; info: MediaInfo; asset: string; front: boolean }[] {
    if (!this.host.model.files()) return [];
    const byPrint = new Map<string, { info: MediaInfo; assets: string[] }>();
    for (const [id, f] of this.files) {
      if (this.stored.get(f.fingerprint)?.index.complete || this.errors.has(f.fingerprint)) continue;
      const e = byPrint.get(f.fingerprint);
      if (e) e.assets.push(id);
      else byPrint.set(f.fingerprint, { info: f.info, assets: [id] });
    }
    const out: { fingerprint: string; info: MediaInfo; asset: string; front: boolean }[] = [];
    for (const fp of this.wanted) {
      const e = byPrint.get(fp);
      if (!e) continue;
      out.push({ fingerprint: fp, info: e.info, asset: e.assets[0], front: true });
      byPrint.delete(fp);
    }
    if (!this.host.auto()) return out;
    const firstUse = new Map<string, number>();
    for (const c of this.host.project().clips) firstUse.set(c.asset, Math.min(firstUse.get(c.asset) ?? Infinity, c.start));
    const rest = [...byPrint].map(([fingerprint, e]) => ({ fingerprint, info: e.info, asset: e.assets[0], front: false, use: Math.min(...e.assets.map((id) => firstUse.get(id) ?? Infinity)) }));
    rest.sort((a, b) => (a.use === b.use ? a.info.duration - b.info.duration || a.fingerprint.localeCompare(b.fingerprint) : a.use - b.use));
    for (const r of rest) out.push({ fingerprint: r.fingerprint, info: r.info, asset: r.asset, front: false });
    return out;
  }

  private schedule(): void {
    if (this.disposed) return;
    const queue = this.queue();
    const next = queue[0];
    const cur = this.task;
    if (cur) {
      const mine = queue.find((q) => q.fingerprint === cur.fingerprint);
      if (!mine || (next.front && !mine.front)) this.host.lane.cancel(cur.key);
      return;
    }
    if (!next) return;
    const reader = this.reader();
    if (!reader) return;
    const { fingerprint, info, asset, front } = next;
    const task: Task = { fingerprint, key: `screen-text:${fingerprint}`, front, started: false, progress: 0 };
    this.task = task;
    const dir = this.dir;
    const a = this.host.project().assets.find((x) => x.id === asset);
    const run = this.host.lane.add(
      task.key,
      "screen-text",
      a ? path.basename(a.path) : asset,
      async (ctx) => {
        task.started = true;
        this.emit();
        return readScreenText({
          file: screenTextFile(dir, fingerprint),
          source: frameSource(dir, info),
          info,
          reader,
          signal: ctx.signal,
          turn: ctx.turn,
          saveEvery: this.host.tuning?.saveEvery,
          onProgress: (f) => {
            task.progress = f;
            ctx.progress(f);
            this.host.changed("progress");
          },
        });
      },
      { front },
    );
    run
      .then(
        (index) => {
          this.wanted.delete(fingerprint);
          if (dir !== this.dir) return;
          this.keep(fingerprint, { index, segments: screenSegments(index) });
        },
        (e) => {
          if (dir === this.dir) this.stored.delete(fingerprint);
          if (e instanceof LaneCanceled || this.disposed || dir !== this.dir) return;
          this.errors.set(fingerprint, String((e as Error)?.message ?? e));
          this.wanted.delete(fingerprint);
        },
      )
      .finally(() => {
        if (this.task === task) this.task = null;
        this.touch();
        if (!this.disposed) this.host.changed("state");
        void this.sync().catch(() => {});
      });
  }

  // ---------------------------------------------------------------------------
  // State

  /** By asset id: queued, being read, ready or failed. A file nobody will read has no entry. */
  snapshot(): Record<string, ScreenTextFileStatus> {
    const out: Record<string, ScreenTextFileStatus> = {};
    const queued = new Set(this.queue().map((q) => q.fingerprint));
    for (const [id, f] of this.files) {
      const task = this.task?.fingerprint === f.fingerprint ? this.task : null;
      if (this.stored.get(f.fingerprint)?.index.complete) out[id] = { state: "ready" };
      else if (task?.started) out[id] = { state: "running", progress: Math.round(task.progress * 1000) / 1000 };
      else if (this.errors.has(f.fingerprint)) out[id] = { state: "error", error: this.errors.get(f.fingerprint) };
      else if (queued.has(f.fingerprint)) out[id] = { state: "queued" };
    }
    return out;
  }

  private emit(): void {
    if (this.disposed) return;
    const now = JSON.stringify(Object.entries(this.snapshot()).map(([id, s]) => [id, s.state, s.error]));
    if (now === this.last) return;
    this.last = now;
    this.host.changed("state");
  }

  /** Asks for files to be read first (a search, a visual log, the tool). */
  private want(fingerprints: string[]): void {
    let asked = false;
    for (const fp of fingerprints) {
      if (this.stored.get(fp)?.index.complete || this.errors.has(fp) || this.wanted.has(fp)) continue;
      this.wanted.add(fp);
      asked = true;
    }
    if (asked) {
      this.schedule();
      this.emit();
    }
  }

  /** The partial lines being written by the running task are read again from disk on the next look. */
  private async fresh(fingerprint: string): Promise<Read | null> {
    const have = this.stored.get(fingerprint);
    if (have?.index.complete) return this.look(fingerprint);
    this.stored.delete(fingerprint);
    return this.look(fingerprint);
  }

  // ---------------------------------------------------------------------------
  // What was read

  /**
   * The lines that stay on screen in a file (what was read so far), and
   * whether all of it was read. Asks for the file when it was not (unless
   * `ask` is false). Null: the file cannot be read (sound, an animation not
   * rendered yet) or is not in the project.
   */
  async lines(assetId: string, o: { ask?: boolean } = {}): Promise<{ segments: ScreenSegment[]; complete: boolean; seconds: number; duration: number; state: ScreenTextFileStatus["state"] | "missing"; error?: string; model: ScreenTextModelStatus["state"] } | null> {
    await this.sync();
    const f = this.files.get(assetId);
    if (!f) return null;
    const read = await this.fresh(f.fingerprint);
    if (o.ask !== false && this.host.model.files()) this.want([f.fingerprint]);
    const state = this.snapshot()[assetId];
    return {
      segments: read?.segments ?? [],
      complete: !!read?.index.complete,
      seconds: read?.index.frames.length ?? 0,
      duration: f.info.duration,
      state: state?.state ?? "missing",
      model: this.host.model.status().state,
      ...(state?.error ? { error: state.error } : {}),
    };
  }

  /** Where the query is written on screen in `scope`; never throws. */
  async search(q: string, scope: { asset: string; ranges?: TimeRange[] }[]): Promise<ScreenTextSearch> {
    const model = this.host.model.status().state;
    try {
      await this.sync();
      const sources: ScreenSource[] = [];
      const ask: string[] = [];
      const seen = new Set<string>();
      let files = 0;
      let indexed = 0;
      for (const s of scope) {
        const f = this.files.get(s.asset);
        if (!f) continue;
        files++;
        const read = await this.fresh(f.fingerprint);
        if (read?.index.complete) indexed++;
        else ask.push(f.fingerprint);
        // Two assets of one file: the first one in scope answers for it.
        if (!read?.segments.length || seen.has(f.fingerprint)) continue;
        seen.add(f.fingerprint);
        sources.push({ asset: s.asset, segments: read.segments, ranges: s.ranges });
      }
      if (this.host.model.files()) this.want(ask);
      const hits = q.trim() ? searchScreen(sources, q, { limit: Infinity }) : [];
      return { hits, model, files, indexed };
    } catch (e) {
      if (!this.warned.has("search")) {
        this.warned.add("search");
        console.warn(`[screen-text] search: ${String((e as Error)?.message ?? e)}`);
      }
      return { hits: [], model, files: 0, indexed: 0 };
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.task) this.host.lane.cancel(this.task.key);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const r = this.readerOf?.reader;
    this.readerOf = null;
    void Promise.resolve(r?.release?.()).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// The assistant's tool

/** Lines given at most in one answer (a long video with a ticker can have thousands). */
const TOOL_LINES = 400;

/** `read_screen_text`, for the chat (pushed to the server's `chatExtensions`). */
export function screenTextChatExtension(screen: ScreenText, project: () => Project): ChatExtension {
  return {
    tools: {
      read_screen_text: {
        description:
          "Reads what is WRITTEN on screen in a video, photo or rendered animation of the project: titles, lower thirds and name tags, captions burnt into the picture, signs, slides, credits, stickers. The text is read on each second of the file by a model on the person's computer (optional, downloaded in Settings). asset: an asset id; from/to: only that part of the file (seconds in the file). Returns `lines`, one per line of text that stays on screen: \"[start-end s, place] text\" (seconds in the file, end excluded; place: top, middle, bottom, left, right, center), the most frequent reading, sometimes with another one (the reader can get a letter wrong: trust the meaning, check names with `screenshot` before writing them somewhere); `read` says how much of the file was read (\"all\", or the seconds read so far while it is being read in the background: ask again later) and `note` why nothing could be read. Use it to know who is on screen (name tags), what a slide or a sign says, to avoid putting captions or titles over text that is already there, and to describe a moment. To find WHERE something is written, use `search_footage` instead.",
        shape: { asset: z.string().min(1), from: z.number().min(0).optional(), to: z.number().min(0).optional() },
        run: async (i) => {
          const id = i.asset as string;
          const a = project().assets.find((x) => x.id === id);
          if (!a) return errorResult(`No asset with id ${id}.`);
          const got = await screen.lines(id);
          if (!got) return errorResult("This file has no pictures to read (sound, or an animation not rendered yet).");
          const lines = screenTextForModel(got.segments, { from: i.from as number | undefined, to: i.to as number | undefined, max: TOOL_LINES });
          const notes: string[] = [];
          if (got.model !== "ready" && !got.complete) notes.push("The model that reads the text on screen is not downloaded: the person can download it in Settings › Performance (about 31 MB).");
          else if (got.state === "error") notes.push(`Reading this file failed: ${got.error}`);
          else if (!got.complete) notes.push("This file is being read in the background (it was moved to the front): ask again shortly for the rest.");
          if (got.complete && !lines.length) notes.push("No text was read on screen in this part of the file.");
          if (lines.length >= TOOL_LINES) notes.push(`Only the first ${TOOL_LINES} lines: ask for a shorter part with from/to.`);
          return textResult({
            asset: id,
            file: path.basename(a.path),
            read: got.complete ? "all" : `${got.seconds} of ${Math.round(got.duration)} s`,
            lines,
            ...(notes.length ? { note: notes.join(" ") } : {}),
          });
        },
      },
    },
    label: (name, input) => (name === "read_screen_text" ? t("screenText.toolRead", { file: fileLabel(project(), String(input.asset ?? "")) }) : undefined),
  };
}

const fileLabel = (p: Project, id: string) => {
  const a = p.assets.find((x) => x.id === id);
  return a ? path.basename(a.path) : id;
};
