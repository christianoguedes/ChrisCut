/**
 * Auto reframe in the editor: the dialog's frame and people
 * (`/api/reframe/:clipId/frame`, `/detect`), the analysis job of a clip
 * (src/core/reframe-analyze.ts) and, when it is done, the keyframes written on
 * the clip through the server's read-modify-write of the project
 * (`applyReframe`, src/core/reframe.ts; an outside edit, so it can be undone).
 *
 * The project snapshot carries each clip's state (`reframe`: clip id →
 * working / error / ready). `ready` means the clip has `reframe` and the track
 * it was made from is cached: the interface fetches it (`/reframe/<name>.json`)
 * and works the keyframes out again when the smoothness or framing change,
 * with no new analysis. A failure stays on the clip until it is started again
 * or cleared (DELETE).
 *
 * `all: true` reframes every video clip of the same file at once: one
 * analysis over the source span the clips play (from the first one's `in` to
 * the last one's end, so the chosen person is followed across them and the
 * track is cached once, covering every clip), then the same settings written
 * on each clip in one edit (one undo step). Each clip shows the job's state.
 *
 * HTTP API (registerReframeRoutes):
 *   GET    /api/reframe/:clipId/frame?t=<source s>   image/jpeg (default t: the middle of the clip)
 *   POST   /api/reframe/:clipId/detect   {t?}       → { t, width, height, people: [{ box, score }] }
 *   POST   /api/reframe/:clipId   { target?, smoothness?, framing?, all? } → 202 { job }
 *   DELETE /api/reframe/:clipId                     cancels the clip's analysis, clears its error
 *   GET    /reframe/<name>.json                     a cached track
 * Without the model (and no injected detector) detect and start answer
 * 409 { code: "model-missing", error }.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { getAcceleration } from "../core/gpu.js";
import type { MediaInfo } from "../core/probe.js";
import {
  analyzeClip, detectFrame, findReframeTrack, frameJpeg, readReframeTrack, REFRAME_TRACK_NAME, reframeFolder, reframeTagFor, yoloxDetector,
  type ReframeDetector, type ReframeRange,
} from "../core/reframe-analyze.js";
import { applyReframe, reframeRange, reframeSettings, type ReframeSettings, type ReframeTarget, type ReframeTrack } from "../core/reframe.js";
import type { Clip, Project } from "../schema/project.js";
import type { Job, JobQueue } from "./jobs.js";
import type { ReframeStatus } from "./types.js";
import { t } from "../i18n/index.js";

export interface ReframeHost {
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  jobs: JobQueue;
  /** The detector model file (null: not downloaded). */
  modelPath(): string | null;
  /** Tests: a fake detector instead of YOLOX (the model file must still be there). */
  detector?: (modelPath: string) => ReframeDetector;
  /** The server's read-modify-write of the project. */
  updateProject(fn: (current: Project) => unknown, reason: string): Promise<void>;
  /** A state changed: send a new snapshot. */
  changed(): void;
}

/** An error with its HTTP status (and a machine-readable code). */
export class ReframeError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** Files the auto reframe can work on: videos (not animations, photos or sound). */
export function canReframe(info: MediaInfo | undefined): info is MediaInfo {
  return !!info && info.kind === "video" && !info.hyperframes && info.width > 0 && info.height > 0;
}

/** The target of a request body: `{ t, box: [x1, y1, x2, y2] }`, or undefined. */
function targetOf(v: unknown): ReframeTarget | undefined {
  const o = v as { t?: unknown; box?: unknown } | null | undefined;
  if (!o || typeof o !== "object") return undefined;
  const tt = Number(o.t);
  const box = Array.isArray(o.box) ? o.box.map(Number) : [];
  if (!Number.isFinite(tt) || box.length !== 4 || !box.every(Number.isFinite)) return undefined;
  return { t: Math.max(0, tt), box: box as [number, number, number, number] };
}

/** The settings of a request body, defaults filled in, the target clamped to the frame. */
export function settingsOf(body: unknown): ReframeSettings {
  const b = (body ?? {}) as { target?: unknown; smoothness?: unknown; framing?: unknown };
  const target = targetOf(b.target);
  const smoothness = Number(b.smoothness);
  return reframeSettings({
    ...(target ? { target } : {}),
    ...(Number.isFinite(smoothness) ? { smoothness } : {}),
    ...(typeof b.framing === "string" ? { framing: b.framing as ReframeSettings["framing"] } : {}),
  });
}

interface Working {
  job: Job;
  progress: number;
}

export class Reframes {
  private ready = new Map<string, string>();
  private working = new Map<string, Working>();
  private errors = new Map<string, string>();
  private generation = 0;
  /** The project folder the states above belong to (clip ids repeat across projects). */
  private dir: string | null = null;

  constructor(private readonly host: ReframeHost) {}

  /**
   * Another project was opened: its clips may have the same ids (c1, c2…), so
   * the previous project's analyses are stopped and its states forgotten.
   */
  private checkProject(): void {
    const dir = this.host.dir();
    if (this.dir === dir) return;
    if (this.dir !== null) {
      for (const w of this.working.values()) this.host.jobs.cancel(w.job.id);
      this.working.clear();
      this.errors.clear();
      this.ready.clear();
      this.generation++;
    }
    this.dir = dir;
  }

  /** Clip id → state, for the snapshot. */
  snapshot(): Record<string, ReframeStatus> {
    this.checkProject();
    const out: Record<string, ReframeStatus> = {};
    for (const [id, track] of this.ready) out[id] = { state: "ready", track };
    for (const [id, error] of this.errors) out[id] = { state: "error", error };
    for (const [id, w] of this.working) out[id] = { state: "working", progress: w.progress };
    return out;
  }

  /** The clip, its file and the source range it plays; throws a ReframeError when it cannot be reframed. */
  private clipOf(clipId: string): { clip: Clip; info: MediaInfo; range: ReframeRange } {
    const project = this.host.project();
    const clip = project.clips.find((c) => c.id === clipId);
    if (!clip) throw new ReframeError(404, t("reframe.noClip"));
    const asset = project.assets.find((a) => a.id === clip.asset);
    const info = asset ? this.host.media().get(asset.id) : undefined;
    if (!asset || asset.type !== "video" || !canReframe(info)) throw new ReframeError(400, t("reframe.notVideo"));
    return { clip, info, range: reframeRange(clip, info.duration) };
  }

  /**
   * The clip and, with `all`, every other video clip of the same file (in the
   * project's order, the clip itself first); the source span they play.
   */
  private clipsOf(clipId: string, all: boolean): { clip: Clip; info: MediaInfo; ids: string[]; range: ReframeRange } {
    const { clip, info, range } = this.clipOf(clipId);
    if (!all) return { clip, info, ids: [clip.id], range };
    const others = this.host.project().clips.filter((c) => c.asset === clip.asset && c.id !== clip.id);
    const ranges = [range, ...others.map((c) => reframeRange(c, info.duration))];
    return {
      clip,
      info,
      ids: [clip.id, ...others.map((c) => c.id)],
      range: { start: Math.min(...ranges.map((r) => r.start)), end: Math.max(...ranges.map((r) => r.end)) },
    };
  }

  /** The clip, its file and the source range it plays (the assistant's tools, reframe-chat.ts); throws a ReframeError. */
  source(clipId: string): { clip: Clip; info: MediaInfo; range: ReframeRange } {
    this.checkProject();
    return this.clipOf(clipId);
  }

  /** The clips an analysis started on `clipId` writes: itself and, with `all`, the other clips of its file. */
  group(clipId: string, all: boolean): string[] {
    return this.clipsOf(clipId, all).ids;
  }

  /** The cached track a reframed clip was made from; null when the clip has no reframe or its track is gone. */
  async trackOf(clipId: string): Promise<ReframeTrack | null> {
    const { clip, info, range } = this.clipOf(clipId);
    if (!clip.reframe) return null;
    const found = await findReframeTrack(this.host.dir(), reframeTagFor(info, clip.reframe.target), range);
    return found ? readReframeTrack(found.file).catch(() => null) : null;
  }

  /** The state of a clip, as in the snapshot. */
  stateOf(clipId: string): ReframeStatus | undefined {
    return this.snapshot()[clipId];
  }

  /** The detector to use, or a 409 when the model is not downloaded. */
  private detector(): ReframeDetector {
    const model = this.host.modelPath();
    if (!model || !existsSync(model)) throw new ReframeError(409, t("reframe.modelMissing"), "model-missing");
    return this.host.detector ? this.host.detector(model) : yoloxDetector(model, { gpu: getAcceleration() === "gpu" });
  }

  /** Source seconds of a request (`t`), else the middle of the clip. */
  private timeOf(v: unknown, range: ReframeRange): number {
    if (v === undefined || v === null || v === "") return (range.start + range.end) / 2;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new ReframeError(400, t("reframe.badTime"));
    return n;
  }

  async frame(clipId: string, time: unknown): Promise<Buffer> {
    const { info, range } = this.clipOf(clipId);
    return frameJpeg(info, this.timeOf(time, range));
  }

  async detect(clipId: string, time: unknown) {
    const { info, range } = this.clipOf(clipId);
    const detector = this.detector();
    return detectFrame(info, this.timeOf(time, range), { detector });
  }

  /** Brings the clips' states up to date (after every change of the project or its media). */
  async sync(): Promise<void> {
    this.checkProject();
    const gen = ++this.generation;
    const dir = this.host.dir();
    const project = this.host.project();
    const media = this.host.media();
    const next = new Map<string, string>();
    for (const clip of project.clips) {
      if (!clip.reframe) continue;
      const info = media.get(clip.asset);
      if (!canReframe(info)) continue;
      const found = await findReframeTrack(dir, reframeTagFor(info, clip.reframe.target), reframeRange(clip, info.duration));
      if (gen !== this.generation) return;
      if (found) next.set(clip.id, `/reframe/${encodeURIComponent(found.name)}`);
    }
    this.ready = next;
    // Errors of clips that are gone go with them.
    const ids = new Set(project.clips.map((c) => c.id));
    for (const id of [...this.errors.keys()]) if (!ids.has(id)) this.errors.delete(id);
  }

  /**
   * Starts the analysis of a clip (cancelling one already running for it);
   * with `all` in the body, of every video clip of its file (see the top of
   * this file). When it is done the keyframes are written on the clip(s),
   * with `clip.reframe` = the settings.
   */
  start(clipId: string, body: unknown): Job {
    this.checkProject();
    const all = (body as { all?: unknown } | null | undefined)?.all === true;
    const { clip, info, ids, range } = this.clipsOf(clipId, all);
    const detector = this.detector();
    const settings = settingsOf(body);
    for (const id of ids) {
      this.detach(id);
      this.errors.delete(id);
    }
    const dir = this.host.dir();
    const assetId = clip.asset;
    const entry: Working = { job: null as unknown as Job, progress: 0 };
    for (const id of ids) this.working.set(id, entry);
    const mine = (id: string) => this.working.get(id) === entry;
    let lastSent = 0;
    // The interface writes "Auto reframe: <file>" in its language.
    const job = this.host.jobs.add("reframe", path.basename(info.path), async ({ progress, signal }) => {
      try {
        const res = await analyzeClip(dir, info, range, settings.target, {
          detector,
          signal,
          onProgress: (p) => {
            entry.progress = p;
            progress(p);
            // The inspector shows the percentage: a new snapshot every 5%.
            if (p - lastSent >= 0.05 && ids.some(mine)) {
              lastSent = p;
              this.host.changed();
            }
          },
        });
        signal.throwIfAborted();
        await this.host.updateProject((current) => {
          // The project changed meanwhile (another one opened, a clip removed or given another file): nothing to write there.
          if (this.host.dir() !== dir) return current;
          let next = current;
          for (const id of ids) {
            const c = next.clips.find((x) => x.id === id);
            // A clip handed to a newer analysis since is left to it.
            if (!c || c.asset !== assetId || !mine(id)) continue;
            next = applyReframe(next, id, res.track, settings);
          }
          return next;
        }, "reframe");
        return { track: `/reframe/${encodeURIComponent(res.name)}` };
      } catch (e) {
        if (!signal.aborted) for (const id of ids) if (mine(id)) this.errors.set(id, (e as Error).message);
        throw e;
      } finally {
        for (const id of ids) if (mine(id)) this.working.delete(id);
        await this.sync().catch(() => {});
        this.host.changed();
      }
    });
    entry.job = job;
    this.host.changed();
    return job;
  }

  /** The clip leaves the analysis running for it, which stops when no other clip waits for it. */
  private detach(clipId: string): void {
    const w = this.working.get(clipId);
    if (!w) return;
    this.working.delete(clipId);
    if (![...this.working.values()].includes(w)) this.host.jobs.cancel(w.job.id);
  }

  /** Stops the analysis running for a clip (and for the other clips it was started with). */
  private cancelJob(clipId: string): boolean {
    const w = this.working.get(clipId);
    if (!w) return false;
    for (const [id, x] of this.working) if (x === w) this.working.delete(id);
    this.host.jobs.cancel(w.job.id);
    return true;
  }

  /** Cancels the clip's analysis and clears its error. */
  cancel(clipId: string): boolean {
    this.checkProject();
    const had = this.cancelJob(clipId) || this.errors.delete(clipId);
    this.host.changed();
    return had;
  }
}

export function registerReframeRoutes(app: Express, reframes: Reframes, dir: () => string): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e) => {
      if (e instanceof ReframeError) return void res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
      next(e);
    });
  app.get("/reframe/:name", (req, res) => {
    const name = String(req.params.name);
    const file = path.join(reframeFolder(dir()), name);
    if (!REFRAME_TRACK_NAME.test(name) || !existsSync(file)) return void res.status(404).end();
    // The cache folder starts with a dot: allow it (the name was checked above).
    res.sendFile(file, { dotfiles: "allow", headers: { "Cache-Control": "no-cache" } });
  });
  app.get(
    "/api/reframe/:clipId/frame",
    wrap(async (req, res) => {
      const jpeg = await reframes.frame(String(req.params.clipId), req.query.t);
      res.set("Cache-Control", "no-store").type("image/jpeg").send(jpeg);
    }),
  );
  app.post(
    "/api/reframe/:clipId/detect",
    wrap(async (req, res) => {
      res.json(await reframes.detect(String(req.params.clipId), req.body?.t));
    }),
  );
  app.post(
    "/api/reframe/:clipId",
    wrap(async (req, res) => {
      const job = reframes.start(String(req.params.clipId), req.body);
      res.status(202).json({ job });
    }),
  );
  app.delete(
    "/api/reframe/:clipId",
    wrap(async (req, res) => {
      reframes.cancel(String(req.params.clipId));
      res.json({ ok: true });
    }),
  );
}
