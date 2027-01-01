/**
 * Automatic multicamera on the server (docs/PLAN-MULTICAM.md; the rules are
 * pure, src/core/multicam.ts).
 *
 * `analyze` (the `multicam` job): the loudness of each chosen file (the mix,
 * measured once per file and kept in memory: the room's sound, a clap and
 * music are what the recorders have in common), where each falls on the sound
 * file's clock and how sure that is; who speaks, from a transcript with
 * speakers of the sound file or of another chosen file; and a proposal of
 * which camera shows whom: the roles a set already stored for the same sound
 * file, else the mouths seen in a few seconds of each camera (the models of
 * "Who speaks": src/core/reframe-analyze.ts with mouths; only when both are
 * downloaded).
 *
 * `apply`: the edit in ONE `updateProject` (one undo): the shots over the
 * clips of the sound file (`applyMulticam`), or, when nothing says who
 * speaks, the cameras only lined up and stacked (`stackCameras`). A camera
 * whose offset is not sure is left out unless named in `force`.
 *
 * HTTP API (registerMulticamRoutes):
 *   POST /api/multicam/analyze { assets: [id…], sound? }                 → 202 { job } (result: MulticamAnalysis)
 *   POST /api/multicam/apply   { assets, sound?, cameras?: [{ asset, shows?, wide? }], force?: [id…], at? } → MulticamReport
 *
 * The assistant's tools (`extension()`): `multicam` (analyze, then apply
 * unless told to only look) and `switch_camera` (`setCamera` over a stretch).
 */
import type { Express, NextFunction, Request, Response } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { AudioEnvelope } from "../core/audio-envelope.js";
import { measureEnvelope } from "../core/audio-envelope-node.js";
import { getAcceleration } from "../core/gpu.js";
import {
  applyMulticam, cameraActivity, coversOf, offsetAt, peopleOf, sampleSpans, setCamera, stackCameras, suggestCameras, syncFiles, talksOf,
  type CameraReading, type SyncMatch, type Talk,
} from "../core/multicam.js";
import type { MediaInfo } from "../core/probe.js";
import { analyzeClip, yoloxDetector, type ReframeDetector } from "../core/reframe-analyze.js";
import { faceMouthReader, type MouthReaderFactory } from "../core/reframe-face.js";
import { speakerLabel } from "../core/speakers.js";
import { fileKeyOf } from "../core/speech.js";
import type { TranscriptBundle } from "../core/transcript.js";
import { isAnimationAsset, type MulticamCamera, type Project } from "../schema/project.js";
import { t } from "../i18n/index.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";
import type { Job, JobQueue } from "./jobs.js";
import type { MulticamAnalysis, MulticamReport } from "./types.js";

export interface MulticamHost {
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  jobs: JobQueue;
  transcript(assetId: string): Promise<TranscriptBundle | null>;
  /** The person detector's model file (null: not downloaded). */
  modelPath(): string | null;
  /** Tests: a fake detector (the model file must still be there). */
  detector?: (modelPath: string) => ReframeDetector;
  /** The face model's two files (null: not downloaded). */
  faceModel(): { detector: string; landmarks: string } | null;
  /** Tests: a scripted mouth reader (the model's files must still be there). */
  mouthReader?: MouthReaderFactory;
  /** The server's read-modify-write of the project. */
  updateProject(fn: (current: Project) => unknown, reason: string): Promise<void>;
}

export class MulticamError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** The fewest and the most files of one set. */
const MIN_FILES = 2;
const MAX_FILES = 16;

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Who a speaker id is: a named person is their name (two ids with one name are one person), else the id. */
const personOf = (speakers: Record<string, string> | undefined) => (id: string): string => {
  const name = speakers?.[id]?.trim();
  return name ? `n:${name.toLocaleLowerCase()}` : id;
};

interface Analysed extends MulticamAnalysis {
  /** Who speaks when, on the sound file's clock (empty: nothing says). */
  talks: Talk[];
  key: string;
}

export class Multicams {
  /** The loudness of the files measured so far, by the file's content key. */
  private envelopes = new Map<string, AudioEnvelope>();
  /** The last analysis of each choice of files (see `keyOf`). */
  private analyses = new Map<string, Analysed>();

  constructor(private readonly host: MulticamHost) {}

  /** The chosen files, checked: videos and sound files of the project with sound, no animation, 2 to 16. */
  private files(body: unknown): { assets: string[]; sound: string } {
    const b = (body ?? {}) as { assets?: unknown; sound?: unknown };
    const ids = [...new Set(Array.isArray(b.assets) ? b.assets.map(String) : [])];
    const project = this.host.project();
    const media = this.host.media();
    if (ids.length < MIN_FILES) throw new MulticamError(400, t("multicam.needTwo"));
    if (ids.length > MAX_FILES) throw new MulticamError(400, t("multicam.tooMany", { max: MAX_FILES }));
    for (const id of ids) {
      const asset = project.assets.find((a) => a.id === id);
      const info = media.get(id);
      const name = asset?.name ?? (asset ? path.basename(asset.path) : id);
      if (!asset || !info || isAnimationAsset(asset) || (asset.type !== "video" && asset.type !== "audio")) throw new MulticamError(400, t("multicam.badFile", { name }));
      if (!info.hasAudio) throw new MulticamError(400, t("multicam.noSound", { name }));
    }
    if (!ids.some((id) => project.assets.find((a) => a.id === id)?.type === "video")) throw new MulticamError(400, t("multicam.needVideo"));
    const asked = typeof b.sound === "string" && b.sound ? b.sound : undefined;
    if (asked && !ids.includes(asked)) throw new MulticamError(400, t("multicam.soundNotChosen"));
    // The sound: what was asked; else a sound file among them (a recorder); else the first file.
    const sound = asked ?? ids.find((id) => project.assets.find((a) => a.id === id)?.type === "audio") ?? ids[0]!;
    return { assets: ids, sound };
  }

  private keyOf(assets: readonly string[], sound: string): string {
    const media = this.host.media();
    return `${this.host.dir()}|${sound}|${[...assets].sort().map((id) => `${id}:${fileKeyOf(media.get(id)!)}`).join("|")}`;
  }

  private async envelope(info: MediaInfo, signal: AbortSignal): Promise<AudioEnvelope> {
    const key = fileKeyOf(info);
    let env = this.envelopes.get(key);
    if (!env) {
      env = await measureEnvelope(info.path, signal);
      this.envelopes.set(key, env);
    }
    return env;
  }

  /** The detector and the mouth reader, or null when a model is missing. */
  private models(): { detector: ReframeDetector; reader: () => ReturnType<MouthReaderFactory> } | null {
    const model = this.host.modelPath();
    const face = this.host.faceModel();
    if (!model || !existsSync(model) || !face || !existsSync(face.detector) || !existsSync(face.landmarks)) return null;
    const gpu = getAcceleration() === "gpu";
    return {
      detector: this.host.detector ? this.host.detector(model) : yoloxDetector(model, { gpu }),
      reader: () => (this.host.mouthReader ?? faceMouthReader)(face, { gpu }),
    };
  }

  /** Starts the analysis of a choice of files (the `multicam` job; its result is a MulticamAnalysis). */
  start(body: unknown): Job {
    const { assets, sound } = this.files(body);
    const label = path.basename(this.host.media().get(sound)!.path);
    return this.host.jobs.add("multicam", label, ({ progress, signal }) => this.analyze(assets, sound, progress, signal).then(publicOf));
  }

  private async analyze(assets: string[], sound: string, progress: (f: number) => void, signal: AbortSignal): Promise<Analysed> {
    const dir = this.host.dir();
    const project = this.host.project();
    const media = this.host.media();
    const key = this.keyOf(assets, sound);

    // 1. The loudness of each file, and where each falls on the sound file's clock.
    const envs: { id: string; envelope: AudioEnvelope }[] = [];
    for (const [i, id] of assets.entries()) {
      envs.push({ id, envelope: await this.envelope(media.get(id)!, signal) });
      progress(((i + 1) / assets.length) * 0.5);
    }
    signal.throwIfAborted();
    const sync = syncFiles(envs, sound);
    const files = assets.map((id) => {
      const m = sync.get(id) as SyncMatch;
      const info = media.get(id)!;
      return { asset: id, kind: info.kind === "audio" ? ("audio" as const) : ("video" as const), duration: r2(info.duration), offset: m.offset, ...(m.drift ? { drift: m.drift } : {}), score: r2(m.score), margin: r2(m.margin), overlap: r2(m.overlap), sure: m.sure };
    });
    progress(0.6);

    // 2. Who speaks: a transcript with speakers of the sound file, else of another file that is lined up.
    let who: string | undefined;
    let talks: Talk[] = [];
    let people: MulticamAnalysis["people"] = [];
    let transcribed = false;
    for (const id of [sound, ...assets.filter((a) => a !== sound)]) {
      const f = files.find((x) => x.asset === id)!;
      if (!f.sure) continue;
      const words = (await this.host.transcript(id).catch(() => null))?.transcript?.words;
      if (!words?.length) continue;
      transcribed = true;
      if (!words.some((w) => w.type === "word" && w.speaker !== undefined)) continue;
      const asset = project.assets.find((a) => a.id === id);
      const as = personOf(asset?.speakers);
      who = id;
      talks = talksOf(words, as, f);
      const ids = new Map<string, string>();
      for (const w of words) if (w.speaker !== undefined && !ids.has(as(w.speaker))) ids.set(as(w.speaker), w.speaker);
      people = peopleOf(talks).map((p) => ({ speaker: ids.get(p.person) ?? p.person, name: speakerLabel(asset, ids.get(p.person) ?? p.person), seconds: r2(p.seconds) }));
      break;
    }
    signal.throwIfAborted();

    // 3. Which camera shows whom: what a set already says, else the mouths.
    const suggestion: MulticamAnalysis["suggestion"] = {};
    let proposed: MulticamAnalysis["proposed"] = "none";
    const stored = project.multicam?.find((m) => m.sound === sound);
    const cameras = files.filter((f) => f.kind === "video" && f.sure);
    for (const f of cameras) {
      const c = stored?.cameras.find((x) => x.asset === f.asset);
      if (c?.wide) suggestion[f.asset] = { wide: true };
      else if (c?.shows && people.some((p) => p.speaker === c.shows)) suggestion[f.asset] = { shows: c.shows };
      if (suggestion[f.asset]) proposed = "stored";
    }
    const models = this.models();
    const unread = cameras.filter((f) => !suggestion[f.asset]);
    if (models && who && people.length && unread.length) {
      try {
        const as = personOf(project.assets.find((a) => a.id === who)?.speakers);
        const reader = models.reader();
        const readings: CameraReading[] = [];
        const steps = unread.length;
        for (const [i, f] of unread.entries()) {
          const info = media.get(f.asset)!;
          const spans = sampleSpans(talks, coversOf(f, info.duration).map((v, k) => v + (k ? -0.5 : 0.5)) as [number, number]);
          const sums = new Map<string, { sum: number; n: number }>();
          let seen = 0;
          for (const s of spans) {
            signal.throwIfAborted();
            // The stretch in the camera's own seconds.
            const start = Math.max(0, s.start - offsetAt(f, s.start));
            const span = { start, end: Math.min(info.duration, start + (s.end - s.start)) };
            const { track } = await analyzeClip(dir, info, { start: Math.max(0, span.start - 0.3), end: Math.min(info.duration, span.end + 0.3) }, { detector: models.detector, signal, mouth: { reader, speech: [span] } });
            const got = cameraActivity(track, span);
            seen = Math.max(seen, got.people);
            if (got.activity !== null) {
              const x = sums.get(s.person) ?? { sum: 0, n: 0 };
              sums.set(s.person, { sum: x.sum + got.activity, n: x.n + 1 });
            }
          }
          const activity: Record<string, number | null> = {};
          for (const p of people) {
            const x = sums.get(as(p.speaker));
            activity[p.speaker] = x ? x.sum / x.n : null;
          }
          readings.push({ asset: f.asset, people: seen, activity });
          progress(0.6 + ((i + 1) / steps) * 0.38);
        }
        for (const [asset, s] of Object.entries(suggestCameras(readings))) {
          if (s.wide) suggestion[asset] = { wide: true };
          else if (s.person) suggestion[asset] = { shows: s.person };
          if (s.wide || s.person) proposed = proposed === "stored" ? "stored" : "mouths";
        }
      } catch (e) {
        if (signal.aborted) throw e;
        // The proposal is a help: without it the person picks.
      }
    }
    const out: Analysed = { sound, ...(who ? { who } : {}), files, people, transcribed, suggestion, proposed, models: !!models, talks, key };
    this.analyses.set(key, out);
    if (this.analyses.size > 8) this.analyses.delete(this.analyses.keys().next().value as string);
    progress(1);
    return out;
  }

  /** The analysis of a choice of files: the one made last for them as they are, else made now (awaited, as a job). */
  async analysis(body: unknown): Promise<Analysed> {
    const { assets, sound } = this.files(body);
    const key = this.keyOf(assets, sound);
    const hit = this.analyses.get(key);
    if (hit) return hit;
    const job = this.start({ assets, sound });
    await new Promise<void>((resolve, reject) => {
      const on = (j: Job) => {
        if (j.id !== job.id || (j.status !== "done" && j.status !== "error" && j.status !== "canceled")) return;
        this.host.jobs.off("job", on);
        if (j.status === "done") resolve();
        else reject(new MulticamError(500, j.error ?? t("multicam.canceled")));
      };
      this.host.jobs.on("job", on);
      on(this.host.jobs.get(job.id) ?? job);
    });
    const got = this.analyses.get(key);
    if (!got) throw new MulticamError(500, t("multicam.canceled"));
    return got;
  }

  /**
   * The edit, one `updateProject`. `cameras`: the role of each camera (absent:
   * the analysis' proposal); a file not named there, or with no role, is not
   * shown by choice. `force`: files used although their offset is not sure.
   */
  async apply(body: unknown): Promise<MulticamReport> {
    const a = await this.analysis(body);
    const b = (body ?? {}) as { cameras?: unknown; force?: unknown; at?: unknown };
    const force = new Set(Array.isArray(b.force) ? b.force.map(String) : []);
    const asked = Array.isArray(b.cameras) ? (b.cameras as { asset?: unknown; shows?: unknown; wide?: unknown }[]) : undefined;
    const project = this.host.project();
    const speakers = project.assets.find((x) => x.id === (a.who ?? a.sound))?.speakers;
    // A role given by the person's name instead of the speaker id.
    const speakerOf = (v: string): string | undefined => a.people.find((p) => p.speaker === v)?.speaker ?? a.people.find((p) => p.name.toLocaleLowerCase() === v.trim().toLocaleLowerCase())?.speaker;
    const left: MulticamReport["left"] = [];
    const cameras: MulticamCamera[] = [];
    for (const f of a.files) {
      if (!f.sure && !force.has(f.asset)) {
        if (f.asset !== a.sound) left.push({ asset: f.asset, why: "unsure" });
        continue;
      }
      const role = asked ? asked.find((c) => String(c?.asset) === f.asset) : a.suggestion[f.asset];
      const shows = role && typeof role.shows === "string" && role.shows ? speakerOf(role.shows) : undefined;
      if (asked && role && typeof role.shows === "string" && role.shows && !shows) throw new MulticamError(400, t("multicam.noPerson", { name: role.shows }));
      const wide = role?.wide === true;
      if (f.kind === "video" && !wide && !shows && f.asset !== a.sound) left.push({ asset: f.asset, why: "no-role" });
      cameras.push({ asset: f.asset, offset: f.offset, ...(f.drift ? { drift: f.drift } : {}), ...(wide ? { wide: true } : shows ? { shows } : {}) });
    }
    const video = cameras.filter((c) => a.files.find((f) => f.asset === c.asset)?.kind === "video");
    const roles = video.filter((c) => c.wide || c.shows);
    const canCut = a.talks.length > 0 && roles.some((c) => c.shows) && roles.length >= 2;
    const at = Number.isFinite(Number(b.at)) && b.at !== undefined && b.at !== null && b.at !== "" ? Math.max(0, Number(b.at)) : undefined;
    const dir = this.host.dir();
    let report: MulticamReport | undefined;
    await this.host.updateProject((current) => {
      if (this.host.dir() !== dir) return current;
      const sources = this.host.media();
      const r = canCut
        ? applyMulticam(current, sources, { sound: a.sound, ...(a.who ? { who: a.who } : {}), cameras, talks: a.talks, personOf: personOf(speakers), ...(at !== undefined ? { at } : {}) })
        : stackCameras(current, sources, { sound: a.sound, cameras: video, ...(at !== undefined ? { at } : {}) });
      const clips = r.project.clips.filter((c) => r.clips.includes(c.id)).sort((x, y) => x.start - y.start);
      report = {
        mode: canCut ? "cut" : "stack",
        ...(canCut ? {} : { why: !a.talks.length ? (a.transcribed ? "no-speakers" : "no-transcript") : "no-roles" }),
        set: r.set,
        clips: r.clips,
        cuts: r.cuts,
        seconds: r.seconds,
        unsure: r.unsure,
        empty: r.empty,
        skipped: r.skipped,
        placed: r.placed,
        left,
        // A few cuts to look at: the first frames of the first shots, and of the longest ones.
        check: [...new Set([...clips.slice(0, 3), ...[...clips].sort((x, y) => (y.out ?? 0) - y.in - ((x.out ?? 0) - x.in)).slice(0, 3)].map((c) => r2(c.start + 0.5)))].sort((x, y) => x - y),
      };
      return r.project;
    }, "multicam");
    if (!report) throw new MulticamError(409, t("multicam.canceled"));
    return report;
  }

  /** Another camera over a stretch of the timeline (`setCamera`), one edit. */
  async switchCamera(o: { set?: string; from: number; to: number; camera: string }): Promise<{ set: string }> {
    const project = this.host.project();
    const sets = project.multicam ?? [];
    const set = o.set ? sets.find((m) => m.id === o.set) : sets.find((m) => m.sound === o.camera || m.cameras.some((c) => c.asset === o.camera));
    if (!set) throw new MulticamError(404, t("multicam.noSet"));
    if (!(o.to > o.from)) throw new MulticamError(400, t("multicam.badRange"));
    const dir = this.host.dir();
    let changed = false;
    await this.host.updateProject((current) => {
      if (this.host.dir() !== dir) return current;
      const next = setCamera(current, this.host.media(), set.id, o.from, o.to, o.camera);
      changed = next !== current;
      return next;
    }, "multicam");
    if (!changed) throw new MulticamError(400, t("multicam.nothingThere"));
    return { set: set.id };
  }

  /** The assistant's tools. */
  extension(): ChatExtension {
    const name = (id: string) => {
      const a = this.host.project().assets.find((x) => x.id === id);
      return a?.name ?? (a ? path.basename(a.path) : id);
    };
    const fail = (e: unknown) => errorResult(e instanceof MulticamError ? e.message : `multicam failed: ${(e as Error).message}`);
    return {
      tools: {
        multicam: {
          description:
            "Automatic multicamera for a conversation (a podcast, an interview) recorded by two or more cameras at the same time, each a file of the library; one file (a camera or a separate sound file) has the sound to keep. Lines the files up in time by their sound, then builds the edit: over the clips of the sound file (placed whole on the timeline when it is not there; cut the talk first and the shots follow what is left), muted picture clips of the other cameras on one track above, each playing the same instant, so the picture follows who speaks and the sound is never cut: cuts where the speaker changes (shots of 2 s or more, an interjection does not cut), the wide shot for overlaps, quick exchanges, long silences and whoever has no camera. One undo. " +
            "Who speaks comes from a transcript WITH speakers (the online transcription) of the sound file or another of the files: without one the files are only lined up and stacked on tracks, and the answer says so (`mode: \"stack\"`). " +
            "`files`: asset ids (2 to 16). `sound`: the asset whose sound is kept (default: a sound file among them, else the first). `cameras`: which person each camera shows, `{ asset, shows }` with a speaker id (\"speaker_0\") or the person's name, or `{ asset, wide: true }` for the shot with everyone; leave it out to use the proposal (`suggestion`: read from the mouths when the two models of \"Who speaks\" are downloaded, or what an earlier run stored). ALWAYS call first with `apply: false`, look at `people`, `suggestion` and each file's `sure`, tell the person what you found and, when the proposal is empty or a file is not sure, ask which camera shows whom (a visual log or `reframe_people` on a clip can tell you who is in a file), then call again with `cameras`. " +
            "A file whose `sure` is false could not be lined up reliably (no sound in common, or a sound that repeats): it is left out unless named in `force`; tell the person. Running it again for the same sound file replaces the shots it made before. After applying, look at the `check` times with `screenshot` (is the person on screen the one who speaks there?) and fix a wrong shot with `switch_camera`. Times are timeline seconds.",
          shape: {
            files: z.array(z.string()).min(2).max(MAX_FILES).describe("asset ids of the cameras (and the sound file)"),
            sound: z.string().optional().describe("asset id whose sound is kept"),
            cameras: z
              .array(z.object({ asset: z.string(), shows: z.string().optional().describe("speaker id or the person's name"), wide: z.boolean().optional() }))
              .optional()
              .describe("which person each camera shows; absent: the proposal"),
            force: z.array(z.string()).optional().describe("asset ids to use although not sure"),
            at: z.number().min(0).optional().describe("where the sound file goes when it is not on the timeline (default: the end)"),
            apply: z.boolean().optional().describe("false: only line up and propose, change nothing"),
          },
          run: async (input) => {
            try {
              const body = { assets: input.files, sound: input.sound, cameras: input.cameras, force: input.force, at: input.at };
              const a = await this.analysis(body);
              const analysis = {
                sound: a.sound,
                files: a.files.map((f) => ({ asset: f.asset, name: name(f.asset), kind: f.kind, starts: f.offset, sure: f.sure, score: f.score, ...(f.drift ? { drift_ppm: Math.round(f.drift * 1e6) } : {}) })),
                people: a.people,
                ...(a.who ? { who_from: a.who } : { note: a.transcribed ? "The transcript has no speakers (a local one): transcribe the sound file online (ensure_transcripts with engine \"elevenlabs\", which spends the person's credits: ask first) to get the cuts." : "No transcript of these files: transcribe the sound file online (with speakers) to get the cuts." }),
                suggestion: a.suggestion,
                proposed_from: a.proposed,
                ...(a.models ? {} : { models: "The two models that read the mouths are not both downloaded (Settings › Performance): nothing is proposed, ask the person which camera shows whom." }),
              };
              if (input.apply === false) return textResult({ applied: false, ...analysis });
              const r = await this.apply(body);
              return textResult({
                applied: true,
                ...r,
                ...analysis,
                next: r.mode === "cut" ? "Look at the `check` times with screenshot: the person on screen must be the one who speaks there. Fix a wrong stretch with switch_camera." : "The files are lined up and stacked, with no cuts: the top track is what shows.",
              });
            } catch (e) {
              return fail(e);
            }
          },
        },
        switch_camera: {
          description:
            "Multicam: shows another camera of a multicam set over a stretch of the timeline (`from`, `to` in timeline seconds). `camera`: the asset id of one of the set's cameras, or of the sound file itself to show its own picture (the shots above it are removed there). The sound does not change. One undo. Use it to fix a shot that shows the wrong person after `multicam`.",
          shape: {
            from: z.number().min(0),
            to: z.number().min(0),
            camera: z.string().describe("asset id of the camera to show"),
            set: z.string().optional().describe("the multicam set's id, when the project has more than one"),
          },
          run: async (input) => {
            try {
              const r = await this.switchCamera({ set: input.set as string | undefined, from: Number(input.from), to: Number(input.to), camera: String(input.camera) });
              return textResult({ ok: true, ...r });
            } catch (e) {
              return fail(e);
            }
          },
        },
      },
      label: (tool) => (tool === "multicam" ? t("multicam.toolMulticam") : tool === "switch_camera" ? t("multicam.toolSwitch") : undefined),
    };
  }
}

/** The analysis as the interface and the job's result get it (no talks). */
function publicOf(a: Analysed): MulticamAnalysis {
  const { talks: _talks, key: _key, ...rest } = a;
  return rest;
}

export function registerMulticamRoutes(app: Express, multicams: Multicams): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e) => {
      if (e instanceof MulticamError) return void res.status(e.status).json({ error: e.message });
      next(e);
    });
  app.post(
    "/api/multicam/analyze",
    wrap(async (req, res) => {
      res.status(202).json({ job: multicams.start(req.body) });
    }),
  );
  app.post(
    "/api/multicam/apply",
    wrap(async (req, res) => {
      res.json(await multicams.apply(req.body));
    }),
  );
}
