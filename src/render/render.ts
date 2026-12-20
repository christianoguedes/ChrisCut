/** Runs a render: resolves the project, builds the plan, calls ffmpeg. */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { filterScriptArgs, runFfmpeg, ffmpegPath, shellQuote } from "../core/ffmpeg.js";
import { assetPath, resolveLoaded, type LoadedProject } from "../core/project-io.js";
import { probe, type ProbeCache } from "../core/probe.js";
import { CACHE_DIR, ensureProxy } from "../core/proxy.js";
import type { H264Encoder } from "../core/encoders.js";
import { projectFormat, withFormatExt, type RenderAdvanced, type RenderFormat } from "../core/render-format.js";
import { chooseEncoder, getAcceleration, withH264Encoder, type Acceleration } from "../core/gpu.js";
import { ffmpegThreads, type PerformanceMode } from "../core/performance.js";

/** Short side of draft renders (px). */
const DRAFT_SHORT_SIDE = 480;
import { buildRenderPlan, shiftSubtitles, type PlanQuality, type RenderPlan, type ReversedCopy } from "./plan.js";
import { makeReversed } from "../core/reverse.js";
import { animatedCaptions, tarjaSpans } from "../core/captions.js";
import { ensureCaptionsVideo } from "./captions.js";
import { customValues } from "../core/hf-variables.js";
import { t } from "../i18n/index.js";
import type { MediaInfo } from "../core/probe.js";
import { ducking, speaks, type Span } from "../core/ducking.js";
import { speechOf } from "../core/speech.js";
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
        reversedInputs.set(c.clip.id, { file: path.relative(workDir, file), lo, hi });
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
        ...perf,
      });
    }
  }

  const fontsDir = path.join(lp.dir, "fonts");
  const encoder = opts.encoder ?? (opts.still ? "libx264" : await chooseEncoder(opts.acceleration));
  const scriptArgs = await filterScriptArgs("graph.txt");
  const planFor = (enc: H264Encoder): RenderPlan => {
    const plan = buildRenderPlan(lp.project, timeline, {
      inputFor: (id, clipId) => (clipId && clipInputs.get(clipId)) || inputs.get(id) || assetPath(lp.dir, lp.project.assets.find((a) => a.id === id)!.path),
      output,
      outputScale: out.scale,
      proxyInputs: opts.draft,
      quality: out.quality,
      fps: out.fps,
      fontsDir: existsSync(fontsDir) ? path.relative(workDir, fontsDir) : undefined,
      filterScriptArgs: scriptArgs,
      range: opts.range,
      still: opts.still,
      captionsVideo,
      voiceInput: (clipId) => voiceInputs.get(clipId),
      cutoutInput: (clipId) => cutoutInputs.get(clipId),
      cutoutImage: (clipId) => cutoutImages.get(clipId),
      reversedInput: (clipId) => reversedInputs.get(clipId),
      speech: (id) => speech.get(id),
      soundInput: (id, i) => {
        const s = media.get(id)?.sounds?.[i];
        return s && existsSync(s.file) ? s.file : undefined;
      },
      encoder: enc,
      threads: ffmpegThreads(opts.performance),
    });
    plan.warnings.push(...warnings);
    return plan;
  };
  return { plan: planFor(encoder), planFor, encoder, workDir, output, codec: out.quality.videoCodec };
}

export async function render(lp: LoadedProject, opts: RenderOptions = {}): Promise<RenderResult> {
  const { plan, planFor, encoder, workDir, output, codec } = await prepareRender(lp, opts);
  await mkdir(workDir, { recursive: true });
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(path.join(workDir, "graph.txt"), plan.filterGraph, "utf8");
  if (plan.ass) await writeFile(path.join(workDir, "subs.ass"), plan.ass, "utf8");
  for (const [name, text] of Object.entries(plan.files)) await writeFile(path.join(workDir, name), text, "utf8");

  // Only H.264 uses the graphics card (not ProRes, H.265, VP9, sound only or still images).
  const h264 = !opts.still && codec === "h264";
  let used = plan;
  let r;
  try {
    r = await withH264Encoder({ encoder: h264 ? encoder : "libx264", signal: opts.signal }, async (enc) => {
      used = enc === encoder ? plan : planFor(enc);
      await runFfmpeg(used.args, {
        cwd: workDir,
        totalSeconds: used.duration,
        onProgress: (p) => opts.onProgress?.(p, "render"),
        signal: opts.signal,
        lowPriority: opts.performance === "balanced",
      });
    });
  } finally {
    if (!opts.keepTemp) await rm(workDir, { recursive: true, force: true });
  }
  const warnings = r.warning ? [...used.warnings, r.warning] : used.warnings;
  return {
    output,
    duration: used.duration,
    width: used.width,
    height: used.height,
    warnings,
    command: commandLine(used),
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
