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
 * `follow: "speaker"` ("Who speaks", docs/PLAN-SPEAKER-REFRAME.md): the
 * analysis also reads the mouths on the frames inside speech (the face model,
 * src/core/reframe-face.ts; the speech from the transcript or the voice
 * detector, `ReframeHost.speech`), then the clip is cut at every change of
 * speaker and each piece follows its person (src/core/reframe-speaker.ts),
 * all in one edit (one undo restores the uncut clip). The job's result lists
 * the pieces and the unsure ones; the interface (or the assistant) checks
 * those. `follow` and `transition` are request options, never stored.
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
 *   GET    /api/reframe/asset/:assetId/frame?t=     the same by file (the journey's Framing step)
 *   POST   /api/reframe/asset/:assetId/detect {t?}  the same by file
 *   POST   /api/reframe/:clipId   { target?, smoothness?, framing?, center?, offset?, all?, follow?, transition? } → 202 { job }
 *   DELETE /api/reframe/:clipId                     cancels the clip's analysis, clears its error
 *   GET    /reframe/<name>.json                     a cached track
 * Without the model (and no injected detector) detect and start answer
 * 409 { code: "model-missing", error }; "Who speaks" without the face model
 * 409 { code: "face-model-missing", error }.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { getAcceleration } from "../core/gpu.js";
import type { MediaInfo } from "../core/probe.js";
import {
  analyzeClip, detectFrame, findReframeTrack, frameJpeg, readReframeTrack, REFRAME_TRACK_NAME, reframeFolder, yoloxDetector,
  type ReframeDetector, type ReframeRange,
} from "../core/reframe-analyze.js";
import { faceMouthReader, type MouthReaderFactory } from "../core/reframe-face.js";
import { applySpeakerReframe, speakerPieces, speakerTurns, type SpeakerPiece } from "../core/reframe-speaker.js";
import { applyReframe, reframeRange, reframeSettings, type ReframeSettings, type ReframeSpeech, type ReframeTarget, type ReframeTrack } from "../core/reframe.js";
import type { Clip, Project } from "../schema/project.js";
import type { Job, JobQueue } from "./jobs.js";
import type { ReframeSpeakerResult, ReframeStatus } from "./types.js";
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
  /** The face model's two files ("Who speaks"; null: not downloaded). */
  faceModel(): { detector: string; landmarks: string } | null;
  /** Tests: a scripted mouth reader instead of the face model (the model's files must still be there). */
  mouthReader?: MouthReaderFactory;
  /** The speech of a file over a source range: the transcript's words, else the voice detector; empty when none. */
  speech(assetId: string, info: MediaInfo, range: ReframeRange): Promise<ReframeSpeech[]>;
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
  const b = (body ?? {}) as { target?: unknown; smoothness?: unknown; framing?: unknown; center?: unknown; offset?: unknown };
  const o = b.offset && typeof b.offset === "object" ? (b.offset as { x?: unknown; y?: unknown }) : undefined;
  const target = targetOf(b.target);
  const smoothness = Number(b.smoothness);
  return reframeSettings({
    ...(target ? { target } : {}),
    ...(Number.isFinite(smoothness) ? { smoothness } : {}),
    ...(typeof b.framing === "string" ? { framing: b.framing as ReframeSettings["framing"] } : {}),
    ...(b.center === true ? { center: true } : {}),
    ...(o ? { offset: { x: Number(o.x) || 0, y: Number(o.y) || 0 } } : {}),
  });
}

interface Working {
  job: Job;
  progress: number;
}

/** "Who speaks" options of a start request (never stored on the clip). */
export interface StartOptions {
  follow: "person" | "speaker";
  transition: "cut" | "smooth";
}

/** `follow` and `transition` of a request body, with their defaults. */
export function startOptionsOf(body: unknown): StartOptions {
  const b = (body ?? {}) as { follow?: unknown; transition?: unknown };
  return { follow: b.follow === "speaker" ? "speaker" : "person", transition: b.transition === "smooth" ? "smooth" : "cut" };
}

export class Reframes {
  private ready = new Map<string, string>();
  private working = new Map<string, Working>();
  private errors = new Map<string, string>();
  /** The last "Who speaks" run's piece of each piece clip (doubt, text: for the assistant's check). */
  private pieces = new Map<string, SpeakerPiece>();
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
      this.pieces.clear();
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

  /** The cached track that covers a clip (a reframed one, or any with `any`); null when there is none. */
  async trackOf(clipId: string, o: { any?: boolean } = {}): Promise<ReframeTrack | null> {
    const { clip, info, range } = this.clipOf(clipId);
    if (!clip.reframe && !o.any) return null;
    const found = await findReframeTrack(this.host.dir(), info, range);
    return found ? readReframeTrack(found.file).catch(() => null) : null;
  }

  /** What the last "Who speaks" run said about a piece clip (absent after a restart). */
  pieceInfo(clipId: string): SpeakerPiece | undefined {
    this.checkProject();
    return this.pieces.get(clipId);
  }

  /**
   * A new person for a clip whose track is cached, at once (no job): the
   * keyframes worked out again, `by` and `unsure` removed (someone decided),
   * one edit. False when the track is not cached (start an analysis then).
   */
  async retarget(clipId: string, target: ReframeTarget, settings: Partial<ReframeSettings> = {}): Promise<boolean> {
    this.checkProject();
    const { clip } = this.clipOf(clipId);
    const track = await this.trackOf(clipId, { any: true });
    if (!track) return false;
    const base = clip.reframe ?? reframeSettings();
    const next: Partial<ReframeSettings> = {
      smoothness: settings.smoothness ?? base.smoothness,
      framing: settings.framing ?? base.framing,
      // Where the person sits in the frame: what is asked now, else what the clip had.
      ...("center" in settings || "offset" in settings ? { center: settings.center, offset: settings.offset } : { center: base.center, offset: base.offset }),
      target,
      ...(base.enter ? { enter: base.enter } : {}),
    };
    const dir = this.host.dir();
    await this.host.updateProject((current) => (this.host.dir() !== dir || !current.clips.some((c) => c.id === clipId) ? current : applyReframe(current, clipId, track, next)), "reframe");
    await this.sync().catch(() => {});
    this.host.changed();
    return true;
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

  /** A video file of the library and its whole length (the journey's Framing step: before the build there is no clip). */
  private assetOf(assetId: string): { info: MediaInfo; range: ReframeRange } {
    const asset = this.host.project().assets.find((a) => a.id === assetId);
    const info = asset ? this.host.media().get(asset.id) : undefined;
    if (!asset) throw new ReframeError(404, t("reframe.noClip"));
    if (asset.type !== "video" || !canReframe(info)) throw new ReframeError(400, t("reframe.notVideo"));
    return { info, range: { start: 0, end: info.duration } };
  }

  async assetFrame(assetId: string, time: unknown): Promise<Buffer> {
    const { info, range } = this.assetOf(assetId);
    return frameJpeg(info, this.timeOf(time, range));
  }

  async assetDetect(assetId: string, time: unknown) {
    const { info, range } = this.assetOf(assetId);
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
      const found = await findReframeTrack(dir, info, reframeRange(clip, info.duration));
      if (gen !== this.generation) return;
      if (found) next.set(clip.id, `/reframe/${encodeURIComponent(found.name)}`);
    }
    this.ready = next;
    // Errors of clips that are gone go with them.
    const ids = new Set(project.clips.map((c) => c.id));
    for (const id of [...this.errors.keys()]) if (!ids.has(id)) this.errors.delete(id);
    for (const id of [...this.pieces.keys()]) if (!ids.has(id)) this.pieces.delete(id);
  }

  /** The mouth reader to use, or a 409 when the face model is not downloaded. */
  private mouthReader(): () => ReturnType<MouthReaderFactory> {
    const files = this.host.faceModel();
    if (!files || !existsSync(files.detector) || !existsSync(files.landmarks)) throw new ReframeError(409, t("reframe.faceModelMissing"), "face-model-missing");
    const make = this.host.mouthReader ?? faceMouthReader;
    return () => make(files, { gpu: getAcceleration() === "gpu" });
  }

  /**
   * Starts the analysis of a clip (cancelling one already running for it);
   * with `all` in the body, of every video clip of its file (see the top of
   * this file). When it is done the keyframes are written on the clip(s),
   * with `clip.reframe` = the settings; with `follow: "speaker"` the clip(s)
   * are cut at every change of speaker first. `by: "assistant"` marks a job
   * the assistant started (its result says so: the interface then sends no
   * check of its own).
   */
  start(clipId: string, body: unknown, o: { by?: "assistant" } = {}): Job {
    this.checkProject();
    const all = (body as { all?: unknown } | null | undefined)?.all === true;
    const { clip, info, ids, range } = this.clipsOf(clipId, all);
    const detector = this.detector();
    const options = startOptionsOf(body);
    // Speech played backwards has no speaker turns to cut at.
    if (options.follow === "speaker" && clip.reverse) throw new ReframeError(400, t("reframe.speakerReversed"));
    const reader = options.follow === "speaker" ? this.mouthReader() : null;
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
    const onProgress = (p: number, progress: (f: number) => void) => {
      entry.progress = p;
      progress(p);
      // The inspector shows the percentage: a new snapshot every 5%.
      if (p - lastSent >= 0.05 && ids.some(mine)) {
        lastSent = p;
        this.host.changed();
      }
    };
    // The interface writes "Auto reframe: <file>" in its language.
    const job = this.host.jobs.add("reframe", path.basename(info.path), async ({ progress, signal }) => {
      try {
        if (reader) return await this.runSpeaker({ dir, info, ids, range, assetId, settings, options, reader, signal, mine, by: o.by, onProgress: (p) => onProgress(p, progress) });
        const res = await analyzeClip(dir, info, range, { detector, signal, onProgress: (p) => onProgress(p, progress) });
        signal.throwIfAborted();
        await this.host.updateProject((current) => {
          // The project changed meanwhile (another one opened, a clip removed or given another file): nothing to write there.
          if (this.host.dir() !== dir) return current;
          let next = current;
          for (const id of ids) {
            const c = next.clips.find((x) => x.id === id);
            // A clip handed to a newer analysis since is left to it.
            if (!c || c.asset !== assetId || !mine(id)) continue;
            // A person was chosen: `by` and `unsure` go; a piece keeps how it enters.
            next = applyReframe(next, id, res.track, { ...settings, ...(c.reframe?.enter ? { enter: c.reframe.enter } : {}) });
            this.pieces.delete(id);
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

  /** "Who speaks" inside the job: speech, the analysis with mouths, the turns, the pieces, one edit. */
  private async runSpeaker(o: {
    dir: string;
    info: MediaInfo;
    ids: string[];
    range: ReframeRange;
    assetId: string;
    settings: ReframeSettings;
    options: StartOptions;
    reader: () => ReturnType<MouthReaderFactory>;
    signal: AbortSignal;
    mine: (id: string) => boolean;
    by?: "assistant";
    onProgress: (p: number) => void;
  }): Promise<ReframeSpeakerResult> {
    const speech = await this.host.speech(o.assetId, o.info, o.range);
    o.signal.throwIfAborted();
    if (!speech.length) throw new Error(t("reframe.noSpeech"));
    const res = await analyzeClip(o.dir, o.info, o.range, { detector: this.detector(), signal: o.signal, onProgress: o.onProgress, mouth: { reader: o.reader(), speech } });
    o.signal.throwIfAborted();
    const track = res.track;
    const { turns, readable } = speakerTurns(track, track.speech ?? speech);
    if (!readable) throw new Error(t("reframe.facesUnreadable"));
    const out: ReframeSpeakerResult = { track: `/reframe/${encodeURIComponent(res.name)}`, pieces: [], unsure: [], ...(o.by ? { by: o.by } : {}) };
    const info: Record<string, SpeakerPiece> = {};
    await this.host.updateProject((current) => {
      if (this.host.dir() !== o.dir) return current;
      let next = current;
      for (const id of o.ids) {
        const c = next.clips.find((x) => x.id === id);
        if (!c || c.asset !== o.assetId || !o.mine(id)) continue;
        const pieces = speakerPieces(track, turns, reframeRange(c, o.info.duration), { transition: o.options.transition });
        if (!pieces.length || pieces.every((p) => p.person < 0)) throw new Error(t("reframe.facesUnreadable"));
        const applied = applySpeakerReframe(next, this.host.media(), id, track, pieces, { smoothness: o.settings.smoothness, framing: o.settings.framing, center: o.settings.center, offset: o.settings.offset, transition: o.options.transition });
        next = applied.project;
        out.pieces.push(...applied.pieces);
        out.unsure.push(...applied.unsure);
        Object.assign(info, applied.info);
      }
      return next;
    }, "reframe");
    for (const [id, piece] of Object.entries(info)) this.pieces.set(id, piece);
    return out;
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
    // The clip goes back to what its cache says (a track may have been written or removed meanwhile).
    void this.sync().then(() => this.host.changed(), () => undefined);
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
  // By file (docs/AI-JOURNEY.md 13): the same answers, for material that has no clip yet.
  app.get(
    "/api/reframe/asset/:assetId/frame",
    wrap(async (req, res) => {
      const jpeg = await reframes.assetFrame(String(req.params.assetId), req.query.t);
      res.set("Cache-Control", "no-store").type("image/jpeg").send(jpeg);
    }),
  );
  app.post(
    "/api/reframe/asset/:assetId/detect",
    wrap(async (req, res) => {
      res.json(await reframes.assetDetect(String(req.params.assetId), req.body?.t));
    }),
  );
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
