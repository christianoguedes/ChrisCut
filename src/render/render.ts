/** Runs a render: resolves the project, builds the plan, calls ffmpeg. */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { filterScriptArgs, runFfmpeg, ffmpegPath, shellQuote } from "../core/ffmpeg.js";
import { assetPath, resolveLoaded, type LoadedProject } from "../core/project-io.js";
import { probe, type ProbeCache } from "../core/probe.js";
import { CACHE_DIR, ensureProxy } from "../core/proxy.js";
import type { H264Encoder } from "../core/encoders.js";
import { projectFormat, withFormatExt, type RenderAdvanced, type RenderFormat } from "../core/render-format.js";
import { chooseEncoder, getAcceleration, withH264Encoder, type Acceleration } from "../core/gpu.js";
import { CpuMeter, ffmpegThreads, renderCores, renderMemoryBudget, type PerformanceMode } from "../core/performance.js";

/** Short side of draft renders (px). */
const DRAFT_SHORT_SIDE = 480;
import { buildRenderPlan, rateFraction, shiftSubtitles, type PlanQuality, type RenderPlan, type ReversedCopy } from "./plan.js";
import { clipWeight, nextPieceEnd, piecesToStart, roomForAnother, weightBetween, type PieceClip } from "./pieces.js";
import { makeReversed } from "../core/reverse.js";
import { animatedCaptions, tarjaSpans } from "../core/captions.js";
import { ensureCaptionsVideo } from "./captions.js";
import { customValues } from "../core/hf-variables.js";
import { t } from "../i18n/index.js";
import type { MediaInfo } from "../core/probe.js";
import { ducking, speaks, type Span } from "../core/ducking.js";
import { speechOf } from "../core/speech.js";
import { masterGain, parseEbur128, type LoudnessMeasure } from "../core/loudness.js";
import { CubeError, parseCube, type Cube } from "../core/color-grade.js";
import { gridFrames, sourceTimeAt, steadyFps, type ResolvedClip } from "../core/timeline.js";
import { findVoiceFile, makeVoiceFile, voiceRange, voiceTagFor, type VoiceFile } from "../core/voice.js";
import { cutoutImageTagFor, cutoutRange, cutoutTagFor, findCutoutFile, findCutoutImage, makeCutoutFile, makeCutoutImage, type CutoutFile } from "../core/cutout.js";


export interface RenderOptions {
  /** Output file. Default: project.render.output (or out/draft.mp4 for drafts). */
  output?: string;
  /**
   * Draft: renders from the proxies at preview resolution (~480p), fast x264.
   * Useful for an agent to check an edit quickly.
   */
  draft?: boolean;
  onProgress?: (fraction: number, stage: string) => void;
  signal?: AbortSignal;
  probeCache?: ProbeCache;
  /** Keep the temp folder with graph.txt / subs.ass (debugging). */
  keepTemp?: boolean;
  /** Make the reversed copies of the clips played in reverse (default true; false for a plan only printed, which reads them in its own graph). */
  reverseCopies?: boolean;
  /** Render only this part of the timeline (seconds). */
  range?: { start: number; end: number };
  /** Single image of the frame at range.start (output: .png or .jpg). */
  still?: boolean;
  /**
   * "max" (default): every core, normal priority. "balanced": about half the
   * cores and a lower priority for ffmpeg and HyperFrames, so the computer
   * stays usable.
   */
  performance?: PerformanceMode;
  /** Graphics card or processor for encoding. Default: the user's choice (core/gpu.ts). */
  acceleration?: Acceleration;
  /** Forces an H.264 encoder (tests); a hardware one still falls back to libx264. */
  encoder?: H264Encoder;
  /**
   * "Improve voice": the cleaned sound of a clip with `audio.voice` (the
   * server's, which shares its jobs and the online engine). Default: the
   * cached file, or one made here with the local engine.
   */
  voiceFile?: (c: ResolvedClip, info: MediaInfo, signal?: AbortSignal) => Promise<VoiceFile>;
  /**
   * "Remove background": the mask of a video clip with `cutout` (the
   * server's, which shares its jobs). Default: the cached one, or one made here.
   */
  cutoutFile?: (c: ResolvedClip, info: MediaInfo, signal?: AbortSignal) => Promise<CutoutFile>;
  /** "Remove background" on a photo: its cut-out PNG (the server's). Default: the cached one, or one made here. */
  cutoutImage?: (info: MediaInfo, signal?: AbortSignal) => Promise<string>;
  /** Format, frame rate, size and bitrates of this render (see core/render-format.ts). Drafts ignore them. */
  advanced?: RenderAdvanced;
  /**
   * How a long render is made in pieces (src/render/pieces.ts). Default: decided from this
   * computer's memory and cores, and from how busy the processor is while it renders.
   * false: always one ffmpeg run (also `CHRISCUT_RENDER_PIECES=off`).
   */
  pieces?: false | PiecesOptions;
  /**
   * "Standard volume": the finished mix is measured and brought to this
   * loudness (LUFS; `LOUDNESS_TARGET` is what the video sites play at) with
   * one constant gain, its peaks held under the ceiling. Default: off (the
   * mix as edited). Ignored for still images.
   */
  loudness?: number;
}

export interface PiecesOptions {
  /** Bytes every piece running may hold together. Default: `renderMemoryBudget()`. */
  memory?: number;
  /** Bytes one piece may hold. Default: a share of `memory`, between 1 and 3 GB. */
  pieceMemory?: number;
  /** Exactly this many pieces at once (no measuring). Default: as many as the processor has room for. */
  atOnce?: number;
  /** Shortest and longest piece (seconds). Default 1 and 10 (the longest only when pieces can run side by side). */
  minSeconds?: number;
  maxSeconds?: number;
  /** Cores the pieces may keep busy. Default: every core, half of them in "balanced". */
  cores?: number;
  /** How busy the processor is (tests): the cores in use since the last reading, how often it is read and how long the same number of pieces runs before one more starts (ms). */
  cpu?: { read: () => number | undefined; everyMs?: number; settleMs?: number };
  /** Tells how the render went (tests, benches). */
  onDone?: (r: { pieces: number; peak: number }) => void;
}

/** A part of a render with a plan of its own: a piece's picture, or the sound. */
interface PlanPart {
  only: "picture" | "sound";
  /** The sound reports its loudness ("only": measured, nothing written). */
  probe?: boolean | "only";
  range: { start: number; end: number };
  /** The folder ffmpeg runs in (its graph.txt, subs.ass and command files). */
  dir: string;
  output: string;
  frames?: number;
  captionsLead?: number;
}

const CODEC: Record<RenderFormat, PlanQuality["videoCodec"]> = { mp4: "h264", hevc: "hevc", prores: "prores", webm: "vp9", audio: "none" };

/** Codec, rate control, frame rate and size scale of a render. */
function outputSettings(lp: LoadedProject, timeline: { width: number; height: number }, opts: RenderOptions): { quality: PlanQuality; scale: number; fps?: number; format: RenderFormat } {
  const short = Math.min(timeline.width, timeline.height);
  if (opts.draft) return { quality: { videoCodec: "h264", crf: 28, preset: "veryfast", audioBitrate: "128k" }, scale: DRAFT_SHORT_SIDE / short, format: "mp4" };
  const a = opts.advanced ?? {};
  const r = lp.project.render;
  const format = a.format ?? projectFormat(r.videoCodec);
  const quality: PlanQuality = {
    videoCodec: CODEC[format],
    crf: r.crf,
    preset: r.preset,
    audioBitrate: a.audioKbps ? `${a.audioKbps}k` : r.audioBitrate,
    videoKbps: a.videoKbps,
  };
  // Sound only: the picture is still composed (it is never written), as small as it gets.
  const scale = format === "audio" ? 64 / short : a.shortSide ? a.shortSide / short : 1;
  return { quality, scale, fps: a.fps, format };
}

export interface RenderResult {
  output: string;
  duration: number;
  width: number;
  height: number;
  warnings: string[];
  /** Copy-pasteable command (run from `workDir`). */
  command: string;
  workDir: string;
  /** H.264 encoder that made the video (libx264 = processor). */
  encoder: H264Encoder;
  performance: PerformanceMode;
  /**
   * "Standard volume": what the mix measured (LUFS; null: silence), the gain
   * it got (dB) and what the finished sound measures. Absent: not asked for.
   * `capped`: the mix was too quiet to reach the target (`MAX_MASTER_BOOST`).
   */
  loudness?: { target: number; measured: number | null; gain: number; final: number | null; capped?: true };
}

export async function prepareRender(lp: LoadedProject, opts: RenderOptions = {}) {
  const { timeline, media } = await resolveLoaded(lp, opts.probeCache);
  if (timeline.duration <= 0) throw new Error(t("renderSrv.nothing"));

  const out = outputSettings(lp, timeline, opts);
  const output = path.resolve(
    lp.dir,
    opts.output ?? (opts.still ? "out/frame.png" : opts.draft ? "out/draft.mp4" : opts.advanced?.format ? withFormatExt(lp.project.render.output, out.format) : lp.project.render.output),
  );
  const inputs = new Map<string, string>();
  const warnings: string[] = [];
  const perf = { performance: opts.performance, acceleration: opts.acceleration };
  // Animation clips with their own variable values render separately (below);
  // an animation whose clips all have their own values needs no shared render.
  const clipVars = new Map(timeline.clips.map((c) => [c.clip.id, media.get(c.asset.id)?.hyperframes ? customValues(c.clip.variables, media.get(c.asset.id)!.hyperframes!.variables) : undefined]));
  const videoAssets = [...new Set(timeline.clips.filter((c) => !clipVars.get(c.clip.id)).map((c) => c.asset.id))];

  for (const [i, id] of videoAssets.entries()) {
    const info = media.get(id)!;
    let file = info.path;
    // Animations always play from their render (WebM with alpha); videos use proxies in drafts.
    if ((opts.draft && info.kind === "video") || info.hyperframes) {
      file =
        (await ensureProxy(
          lp.dir,
          info,
          (p) => opts.onProgress?.((i + p) / videoAssets.length, "proxies"),
          opts.signal,
          { ...perf, onWarning: (w) => warnings.push(w) },
        )) ?? file;
    }
    inputs.set(id, file);
  }

  // Animation clips with their own variable values: one render per set of values (cached by them).
  const clipInputs = new Map<string, string>();
  for (const c of timeline.clips) {
    const info = media.get(c.asset.id);
    const vars = clipVars.get(c.clip.id);
    if (!info || !vars) continue;

    opts.onProgress?.(0, t("renderSrv.stageAnimations"));
    const file = await ensureProxy(lp.dir, info, undefined, opts.signal, { ...perf, variables: vars });
    if (file) clipInputs.set(c.clip.id, file);
  }

  // Colour: the LUT files of the clips (read once; a file that is missing or is not a LUT stops the render, by name).
  const lutFiles = new Map<string, { cube: Cube; id: string }>();
  for (const c of timeline.clips) {
    const lut = c.clip.color?.lut;
    if (!lut || lutFiles.has(lut)) continue;
    try {
      const text = await readFile(assetPath(lp.dir, lut), "utf8");
      lutFiles.set(lut, { cube: parseCube(text), id: createHash("sha1").update(text).digest("hex").slice(0, 16) });
    } catch (e) {
      throw new Error(t(e instanceof CubeError ? "renderSrv.lutBad" : "renderSrv.lutMissing", { file: lut }));
    }
  }

  // "Improve voice": the cleaned sound of the clips that play in the rendered part.
  const voiceInputs = new Map<string, VoiceFile>();
  if (!opts.still) {
    const R0 = Math.max(0, opts.range?.start ?? 0);
    const R1 = Math.min(timeline.duration, opts.range?.end ?? timeline.duration);
    for (const c of timeline.clips) {
      const info = media.get(c.asset.id);
      if (!c.clip.audio.voice || c.reverse || !c.audible || !info?.hasAudio || info.hyperframes || c.end <= R0 || c.start >= R1) continue;
      opts.onProgress?.(0, t("renderSrv.stageVoice"));
      voiceInputs.set(c.clip.id, await (opts.voiceFile ?? defaultVoiceFile(lp.dir))(c, info, opts.signal));
    }
  }

  // "Remove background": the mask of the visible video clips in the rendered part, and the size of
  // the picture it goes on (the original, or the proxy in drafts).
  const cutoutInputs = new Map<string, { file: string; start: number; width: number; height: number }>();
  const cutoutImages = new Map<string, string>();
  {
    const R0 = Math.max(0, opts.range?.start ?? 0);
    const R1 = Math.min(timeline.duration, opts.range?.end ?? timeline.duration);
    const sizes = new Map<string, { width: number; height: number }>();
    for (const c of timeline.clips) {
      const info = media.get(c.asset.id);
      if (!c.clip.cutout || c.reverse || !c.visible || !info || info.hyperframes || c.end <= R0 || c.start >= R1) continue;
      if (info.kind === "image") {
        opts.onProgress?.(0, t("renderSrv.stageCutout"));
        cutoutImages.set(c.clip.id, await (opts.cutoutImage ?? defaultCutoutImage(lp.dir))(info, opts.signal));
        continue;
      }
      if (info.kind !== "video") continue;
      opts.onProgress?.(0, t("renderSrv.stageCutout"));
      const m = await (opts.cutoutFile ?? defaultCutoutFile(lp.dir))(c, info, opts.signal);
      const file = inputs.get(c.asset.id) ?? info.path;
      let size = sizes.get(file);
      if (!size) {
        const p = file === info.path ? info : await probe(file);
        size = { width: p.width, height: p.height };
        sizes.set(file, size);
      }
      cutoutInputs.set(c.clip.id, { file: m.matte, start: m.start, ...size });
    }
  }

  // Unique per render: two renders of the same project can start in the same millisecond.
  const workDir = path.join(lp.dir, CACHE_DIR, `render-${Date.now()}-${process.pid}-${randomUUID().slice(0, 8)}`);

  // Clips played in reverse: the frames each one plays, reversed beforehand in chunks (src/core/reverse.ts)
  // into the render's folder, so memory stays bounded however long the clip. Not for a plan only printed.
  const reversedInputs = new Map<string, ReversedCopy>();
  if (opts.reverseCopies !== false) {
    const R0 = Math.max(0, opts.range?.start ?? 0);
    const R1 = opts.still ? R0 + 2 / timeline.fps : Math.min(timeline.duration, opts.range?.end ?? timeline.duration);
    const visible = timeline.clips.filter((c) => c.reverse && c.visible && c.source.kind === "video" && c.end > R0 && c.start < R1);
    try {
      for (const [i, c] of visible.entries()) {
        const rate = steadyFps(c.source.fps);
        // The part of the clip in the range, a frame wider on each side (the plan picks its own frames from it).
        const top = sourceTimeAt(c, Math.max(c.start, R0)) + 1 / rate;
        const bottom = Math.max(0, sourceTimeAt(c, Math.min(c.end, R1)) - 1 / rate);
        const { lo, hi } = gridFrames(top, bottom, rate);
        const file = path.join(workDir, `reversed-${i}.mkv`);
        await mkdir(workDir, { recursive: true });
        opts.onProgress?.(0, t("renderSrv.stageReverse"));
        await makeReversed(inputs.get(c.asset.id) ?? assetPath(lp.dir, c.asset.path), file, {
          lo, hi, rate, width: c.source.width, height: c.source.height, kind: "lossless",
          signal: opts.signal, performance: opts.performance,
          onProgress: (p) => opts.onProgress?.((i + p) / visible.length, t("renderSrv.stageReverse")),
        });
        reversedInputs.set(c.clip.id, { file, lo, hi });
      }
    } catch (e) {
      await rm(workDir, { recursive: true, force: true });
      throw e;
    }
  }

  // Automatic ducking: the speech of the files that speak (transcript, or the voice detector, kept in the cache).
  const speech = new Map<string, Span[]>();
  if (!opts.still && timeline.clips.some((c) => ducking(c.clip))) {
    for (const c of timeline.clips) {
      const info = media.get(c.asset.id);
      if (!info || speech.has(c.asset.id) || !speaks(c)) continue;
      opts.onProgress?.(0, t("renderSrv.stageSpeech"));
      speech.set(c.asset.id, (await speechOf(lp.dir, c.asset.id, info, { detect: true, signal: opts.signal })) ?? []);
    }
  }

  // Animated subtitles: rendered by HyperFrames for exactly the rendered part.
  let captionsVideo: string | undefined;
  if (animatedCaptions(lp.project) && out.format !== "audio") {
    const scale = out.scale;
    const R0 = Math.max(0, opts.range?.start ?? 0);
    const R1 = Math.min(timeline.duration, opts.range?.end ?? timeline.duration);
    const D = opts.still ? 2 / timeline.fps : R1 - R0;
    if (shiftSubtitles(lp.project, R0, D).subtitles.items.length) {
      opts.onProgress?.(0, "legendas");
      const whole = R0 === 0 && D >= timeline.duration - 1e-6;
      captionsVideo = await ensureCaptionsVideo(lp.project, {
        dir: lp.dir,
        duration: timeline.duration,
        range: whole ? undefined : { start: R0, end: R0 + D },
        scale,
        // The editor shows the same animation: drafts and still frames animate too.
        animate: true,
        tarjas: tarjaSpans(timeline.clips),
        signal: opts.signal,
        // This stage alone can take minutes: it reports its own progress.
        onProgress: (f) => opts.onProgress?.(f, "legendas"),
        ...perf,
      });
    }
  }

  const fontsDir = path.join(lp.dir, "fonts");
  const encoder = opts.encoder ?? (opts.still ? "libx264" : await chooseEncoder(opts.acceleration));
  const scriptArgs = await filterScriptArgs("graph.txt");
  /** "Standard volume": the gain of the finished mix, once measured. */
  const master: { value?: { gain: number; limit: boolean; capped?: true } } = {};
  /** The plan of the whole render, or of one part of it (run in the part's own folder). */
  const planFor = (enc: H264Encoder, part?: PlanPart): RenderPlan => {
    const dir = part?.dir ?? workDir;
    const plan = buildRenderPlan(lp.project, timeline, {
      inputFor: (id, clipId) => (clipId && clipInputs.get(clipId)) || inputs.get(id) || assetPath(lp.dir, lp.project.assets.find((a) => a.id === id)!.path),
      output: part?.output ?? output,
      outputScale: out.scale,
      proxyInputs: opts.draft,
      quality: out.quality,
      fps: out.fps,
      fontsDir: existsSync(fontsDir) ? path.relative(dir, fontsDir) : undefined,
      filterScriptArgs: scriptArgs,
      range: part?.range ?? opts.range,
      still: opts.still,
      only: part?.only,
      // "Standard volume": measured by `measureMix` before the render's own plans are made.
      master: master.value,
      probe: part ? part.probe : master.value ? true : undefined,
      frames: part?.frames,
      captionsLead: part?.captionsLead,
      captionsVideo,
      lutFile: (lut) => lutFiles.get(lut),
      voiceInput: (clipId) => voiceInputs.get(clipId),
      cutoutInput: (clipId) => cutoutInputs.get(clipId),
      cutoutImage: (clipId) => cutoutImages.get(clipId),
      reversedInput: (clipId) => {
        const r = reversedInputs.get(clipId);
        return r && { ...r, file: path.relative(dir, r.file) };
      },
      speech: (id) => speech.get(id),
      soundInput: (id, i) => {
        const s = media.get(id)?.sounds?.[i];
        return s && existsSync(s.file) ? s.file : undefined;
      },
      encoder: enc,
      threads: ffmpegThreads(opts.performance),
    });
    if (!part) plan.warnings.push(...warnings);
    return plan;
  };
  return { plan: planFor(encoder), planFor, master, encoder, workDir, output, codec: out.quality.videoCodec, timeline, fps: out.fps ?? timeline.fps };
}

type Prepared = Awaited<ReturnType<typeof prepareRender>>;

/** Writes what a plan's ffmpeg run reads from its folder. */
async function writePlanFiles(dir: string, plan: RenderPlan): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "graph.txt"), plan.filterGraph, "utf8");
  if (plan.ass) await writeFile(path.join(dir, "subs.ass"), plan.ass, "utf8");
  for (const [name, text] of Object.entries(plan.files)) await writeFile(path.join(dir, name), text, "utf8");
}

const GB = 1024 ** 3;
/** Seconds of a piece: the shortest, and the longest while pieces can run side by side. */
const PIECE_MIN_SECONDS = 1;
const PIECE_MAX_SECONDS = 10;
/** The processor is read this often, and one more piece starts only after this long with the same number running. */
const CPU_READ_MS = 1000;
const CPU_SETTLE_MS = 4000;
const CPU_READINGS = 3;
/** Pieces at once on a graphics card's encoder with a limit of sessions (older NVIDIA drivers allow two). */
const SESSION_LIMITED: ReadonlySet<H264Encoder> = new Set<H264Encoder>(["h264_nvenc", "h264_qsv", "h264_amf"]);

/** A render that goes in pieces: where they are cut and what may run together. */
interface PiecesSetup {
  frames: number;
  fps: number;
  start: number;
  end: number;
  clips: PieceClip[];
  memory: number;
  limits: { budget: number; min: number; max: number };
  /** Pieces may run side by side on this computer (else they are only as short as memory asks). */
  side: boolean;
  cores: number;
  strict: boolean;
  fixed?: number;
  /** The sound of the whole range, made once beside the pieces. */
  sound?: { file: string; done: Promise<void>; stop: AbortController; command: string };
  /** Gets the log of the sound's run ("Standard volume": the loudness it ended with). */
  onSoundLog?: (log: string) => void;
}

/** How this render is cut in pieces, or undefined when one ffmpeg run does it (a short timeline with few clips). */
function piecesSetup(prep: Prepared, opts: RenderOptions): PiecesSetup | undefined {
  if (opts.pieces === false || opts.still || prep.codec === "none" || process.env.CHRISCUT_RENDER_PIECES === "off") return undefined;
  const o = opts.pieces ?? {};
  const fps = prep.fps;
  const start = Math.max(0, opts.range?.start ?? 0);
  const end = start + prep.plan.duration;
  // What one ffmpeg run cut by `-t` holds: a last frame is kept when half of it or more is before the end (measured on ffmpeg 6.1 and 7.0).
  const frames = Math.max(1, Math.round(prep.plan.duration * fps));
  const cores = o.cores ?? renderCores(opts.performance);
  const memory = o.memory ?? renderMemoryBudget();
  // Small enough that about one piece for every two cores fits the memory.
  const budget = o.pieceMemory ?? Math.min(3 * GB, Math.max(GB, memory / Math.max(3, Math.ceil(cores / 2))));
  const clips = prep.timeline.clips.map((c) => ({
    from: (c.start - start) * fps,
    to: (c.end - start) * fps,
    weight: clipWeight(c, { proxy: opts.draft, cutout: !!c.clip.cutout }),
  }));
  // Side by side: asked for, or enough cores for a second piece to find room.
  const side = o.maxSeconds !== undefined || (o.atOnce !== undefined ? o.atOnce > 1 : cores >= 3);
  const limits = { budget, min: (o.minSeconds ?? PIECE_MIN_SECONDS) * fps, max: (o.maxSeconds ?? PIECE_MAX_SECONDS) * fps };
  if (nextPieceEnd(clips, 0, frames, { ...limits, max: side ? limits.max : undefined }) >= frames) return undefined;
  return { frames, fps, start, end, clips, memory, limits, side, cores, strict: opts.performance === "balanced", fixed: o.atOnce };
}

/** File extensions of a piece and of the sound made beside them, by the output's codec (joined by stream copy). */
function partFiles(codec: PlanQuality["videoCodec"]): { piece: string; sound: string } {
  // Opus in Ogg and PCM in QuickTime keep the timing they have when encoded straight into the output.
  return codec === "prores" ? { piece: "mov", sound: "mov" } : codec === "vp9" ? { piece: "webm", sound: "ogg" } : { piece: "mp4", sound: "m4a" };
}

/**
 * Renders the picture in pieces, as many at once as memory and the processor allow, the sound
 * in one run beside them, and joins everything by stream copy. Returns the commands it ran.
 */
async function renderPieces(prep: Prepared, setup: PiecesSetup, enc: H264Encoder, opts: RenderOptions, stats: { peak: number }, atOnce?: number): Promise<string[]> {
  const { workDir, planFor, codec } = prep;
  const ext = partFiles(codec);
  const low = opts.performance === "balanced";
  const commands: string[] = [];
  const stop = new AbortController();
  const abort = () => stop.abort();
  if (opts.signal?.aborted) stop.abort();
  opts.signal?.addEventListener("abort", abort, { once: true });

  // The sound: once, whatever happens to the pieces (an encoder that fails makes them again).
  if (!setup.sound) {
    const dir = path.join(workDir, "sound");
    const file = path.join(dir, `sound.${ext.sound}`);
    const plan = planFor(enc, { only: "sound", probe: !!prep.master.value, range: { start: setup.start, end: setup.end }, dir, output: file });
    const soundStop = new AbortController();
    const done = writePlanFiles(dir, plan)
      .then(() => runFfmpeg(plan.args, { cwd: dir, signal: soundStop.signal, lowPriority: low, ...(prep.master.value ? { onLog: setup.onSoundLog } : {}) }))
      .then(() => undefined);
    done.catch(() => undefined);
    setup.sound = { file, done, stop: soundStop, command: commandLine(plan) };
  }

  const { frames, fps, clips, limits } = setup;
  const fixed = atOnce ?? setup.fixed;
  const most = Math.max(1, Math.min(fixed ?? Infinity, SESSION_LIMITED.has(enc) ? 2 : Infinity));
  let target = Math.min(most, fixed ?? piecesToStart(setup.cores));
  /** One piece alone fills the processor: the rest is cut only where memory asks. */
  let alone = false;
  let next = 0;
  let finished = 0;
  let failure: unknown;
  stats.peak = 0;
  const live = new Map<number, { weight: number; frames: number; progress: number }>();
  const files: string[] = [];
  const report = () => {
    let n = finished;
    for (const p of live.values()) n += p.progress * p.frames;
    // The join is the last bit.
    opts.onProgress?.(Math.min(0.99, (n / frames) * 0.99), "render");
  };

  const runPiece = async (index: number, a: number, b: number): Promise<void> => {
    const dir = path.join(workDir, `piece-${String(index).padStart(4, "0")}`);
    const name = `piece-${String(index).padStart(4, "0")}.${ext.piece}`;
    files[index] = name;
    const plan = planFor(enc, {
      only: "picture",
      range: { start: setup.start + a / fps, end: b >= frames ? setup.end : setup.start + b / fps },
      dir,
      output: path.join(workDir, name),
      frames: b - a,
      captionsLead: a / fps,
    });
    commands[index] = commandLine(plan);
    await writePlanFiles(dir, plan);
    await runFfmpeg(plan.args, {
      cwd: dir,
      totalSeconds: plan.duration,
      onProgress: (p) => {
        const mine = live.get(index);
        if (mine) mine.progress = p;
        report();
      },
      signal: stop.signal,
      lowPriority: low,
    });
  };

  const cpu = (opts.pieces || undefined)?.cpu;
  const meter = cpu ?? new CpuMeter();
  const busy: number[] = [];
  let settled = Date.now();
  await new Promise<void>((resolve, reject) => {
    const end = () => {
      clearInterval(timer);
      if (failure) reject(failure);
      else resolve();
    };
    const pump = () => {
      while (!failure && next < frames && live.size < target) {
        const to = nextPieceEnd(clips, next, frames, { ...limits, max: setup.side && !alone ? limits.max : undefined });
        const weight = weightBetween(clips, next, to);
        // Memory: what runs together fits the budget (one piece always runs).
        if (live.size && [...live.values()].reduce((s, p) => s + p.weight, weight) > setup.memory) break;
        const index = files.length;
        const from = next;
        live.set(index, { weight, frames: to - from, progress: 0 });
        stats.peak = Math.max(stats.peak, live.size);
        next = to;
        runPiece(index, from, to)
          .then(
            () => void (finished += to - from),
            (e) => {
              if (!failure) failure = e;
              stop.abort();
            },
          )
          .finally(() => {
            live.delete(index);
            report();
            pump();
          });
      }
      if (!live.size && (failure || next >= frames)) end();
    };
    const timer = setInterval(() => {
      const b = meter.read();
      if (b === undefined) return;
      busy.push(b);
      if (busy.length > CPU_READINGS) busy.shift();
      if (fixed !== undefined || failure || next >= frames || live.size < target || busy.length < CPU_READINGS || Date.now() - settled < (cpu?.settleMs ?? CPU_SETTLE_MS)) return;
      if (target < most && roomForAnother({ busy, running: live.size, limit: setup.cores, strict: setup.strict })) {
        target++;
        alone = false;
        busy.length = 0;
        settled = Date.now();
        pump();
      } else if (target === 1) alone = true;
    }, cpu?.everyMs ?? CPU_READ_MS);
    pump();
  }).finally(() => opts.signal?.removeEventListener("abort", abort));

  await setup.sound.done;
  // The join: the pieces one after the other and the sound, both copied as they are.
  await writeFile(path.join(workDir, "list.txt"), files.map((f) => `file '${f}'\n`).join(""), "utf8");
  const [num, den] = rateFraction(fps);
  const join = [
    "-f", "concat", "-safe", "0", "-i", "list.txt",
    "-i", path.relative(workDir, setup.sound.file),
    "-map", "0:v:0", "-map", "1:a:0", "-c", "copy",
    // WebM counts in milliseconds, each piece from its own start: every frame gets the time it has in a render in one go.
    ...(codec === "vp9" ? ["-bsf:v", `setts=ts=round(N*${den}/${num}/TB)`] : []),
    ...(codec === "h264" || codec === "hevc" ? ["-movflags", "+faststart"] : []),
    prep.output,
  ];
  await runFfmpeg(join, { cwd: workDir, signal: opts.signal, lowPriority: low });
  opts.onProgress?.(1, "render");
  return [...commands, setup.sound.command, [ffmpegPath(), "-y", ...join].map(shellQuote).join(" ")];
}

/**
 * "Standard volume": measures the mix of the part being rendered (its sound
 * alone, nothing written) and returns what it measured. The gain it gives is
 * then part of every plan made (`prep.master`).
 */
async function measureMix(prep: Prepared, opts: RenderOptions, target: number): Promise<LoudnessMeasure | null> {
  const start = Math.max(0, opts.range?.start ?? 0);
  const dir = path.join(prep.workDir, "loudness");
  const plan = prep.planFor(prep.encoder, { only: "sound", probe: "only", range: { start, end: start + prep.plan.duration }, dir, output: "-" });
  let log = "";
  opts.onProgress?.(0, t("renderSrv.stageLoudness"));
  await writePlanFiles(dir, plan);
  await runFfmpeg(plan.args, { cwd: dir, signal: opts.signal, lowPriority: opts.performance === "balanced", onLog: (text) => (log = text) });
  const measured = parseEbur128(log);
  if (measured) prep.master.value = masterGain(measured, target);
  return measured;
}

export async function render(lp: LoadedProject, opts: RenderOptions = {}): Promise<RenderResult> {
  const prep = await prepareRender(lp, opts);
  const { planFor, encoder, workDir, output, codec } = prep;
  await mkdir(path.dirname(output), { recursive: true });
  let loudness: RenderResult["loudness"];
  let soundLog = "";
  if (opts.loudness !== undefined && !opts.still) {
    try {
      const measured = await measureMix(prep, opts, opts.loudness);
      // Silence, or a mix already there: nothing to do, the render runs as without it.
      if (prep.master.value && !prep.master.value.gain && !prep.master.value.limit) prep.master.value = undefined;
      if (measured) loudness = { target: opts.loudness, measured: measured.lufs, gain: prep.master.value?.gain ?? 0, final: measured.lufs, ...(prep.master.value?.capped ? { capped: true as const } : {}) };
    } catch (e) {
      if (opts.signal?.aborted) {
        if (!opts.keepTemp) await rm(workDir, { recursive: true, force: true });
        throw e;
      }
      // The measurement failed: the video is still made, at the volume it was edited at.
      prep.master.value = undefined;
    }
  }
  const plan = prep.master.value ? planFor(encoder) : prep.plan;
  await writePlanFiles(workDir, plan);
  const pieces = piecesSetup(prep, opts);
  if (pieces) pieces.onSoundLog = (text) => (soundLog = text);

  // Only H.264 uses the graphics card (not ProRes, H.265, VP9, sound only or still images).
  const h264 = !opts.still && codec === "h264";
  let used = plan;
  let commands: string[] | undefined;
  let r;
  try {
    r = await withH264Encoder({ encoder: h264 ? encoder : "libx264", signal: opts.signal }, async (enc) => {
      used = enc === encoder ? plan : planFor(enc);
      if (!pieces) {
        await runFfmpeg(used.args, {
          cwd: workDir,
          totalSeconds: used.duration,
          onProgress: (p) => opts.onProgress?.(p, "render"),
          signal: opts.signal,
          lowPriority: opts.performance === "balanced",
          ...(prep.master.value ? { onLog: (text: string) => (soundLog = text) } : {}),
        });
        return;
      }
      const stats = { peak: 0 };
      try {
        commands = await renderPieces(prep, pieces, enc, opts, stats);
      } catch (e) {
        // A graphics card that refuses several encodes at once still takes them one by one.
        if (enc === "libx264" || opts.signal?.aborted || stats.peak < 2) throw e;
        commands = await renderPieces(prep, pieces, enc, opts, stats, 1);
      }
      (opts.pieces || undefined)?.onDone?.({ pieces: commands.length - 2, peak: stats.peak });
    });
  } finally {
    if (pieces?.sound) {
      pieces.sound.stop.abort();
      await pieces.sound.done.catch(() => undefined);
    }
    if (!opts.keepTemp) await rm(workDir, { recursive: true, force: true });
  }
  const warnings = r.warning ? [...used.warnings, r.warning] : used.warnings;
  // What the finished sound measures (after the gain and the limiter).
  const final = prep.master.value ? parseEbur128(soundLog) : null;
  if (loudness && final && final.lufs !== null) loudness.final = final.lufs;
  return {
    ...(loudness ? { loudness } : {}),
    output,
    duration: used.duration,
    width: used.width,
    height: used.height,
    warnings,
    command: commands ? commands.join("\n") : commandLine(used),
    workDir,
    encoder: h264 ? r.encoder : "libx264",
    performance: opts.performance ?? "max",
  };
}

export function commandLine(plan: RenderPlan): string {
  return [ffmpegPath(), "-y", ...plan.args].map(shellQuote).join(" ");
}

/** Outside the editor (the command line): the cached cleaned sound, or one made with the local engine. */
function defaultCutoutFile(dir: string) {
  return async (c: ResolvedClip, info: MediaInfo, signal?: AbortSignal): Promise<CutoutFile> => {
    const tag = cutoutTagFor(info);
    const range = cutoutRange(c.srcIn, c.duration * c.speed, info.duration);
    return (await findCutoutFile(dir, tag, range)) ?? (await makeCutoutFile(dir, info, tag, range, { signal, gpu: getAcceleration() === "gpu" }));
  };
}

function defaultCutoutImage(dir: string) {
  return async (info: MediaInfo, signal?: AbortSignal): Promise<string> => {
    const tag = cutoutImageTagFor(info);
    return findCutoutImage(dir, tag) ?? (await makeCutoutImage(dir, info, tag, { signal, gpu: getAcceleration() === "gpu" }));
  };
}

function defaultVoiceFile(dir: string) {
  return async (c: ResolvedClip, info: MediaInfo, signal?: AbortSignal): Promise<VoiceFile> => {
    const voice = c.clip.audio.voice!;
    const tag = voiceTagFor(info, voice);
    const range = voiceRange(c.srcIn, c.duration * c.speed, info.duration);
    return (await findVoiceFile(dir, tag, range)) ?? (await makeVoiceFile(dir, info.path, tag, voice, range, { signal }));
  };
}
