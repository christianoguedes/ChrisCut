/**
 * Preview proxies: light copies of the video sources used only by the preview.
 *
 * - shortest side 720 px by default (never upscaled; setting "proxyHeight")
 * - a keyframe every 10 frames, so seeking/jumping between clips is instant
 * - HDR (phones) tone mapped to SDR BT.709, with the same filters as the render
 * - constant frame rate: phone video is often variable (VFR), which makes the
 *   browser's seeks and audio sync drift. The `fps` filter picks frames by
 *   timestamp, so every time in the project file still means the same frame in
 *   the proxy and in the original.
 * - cached in <project>/.chris-cache/proxies/<hash>.mp4, keyed by path+size+mtime
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { BT709_TAGS, isHdrTransfer, TONE_MAP_VERSION, toneMapFilters } from "./color.js";
import { h264CodecArgs, encoderPixFmt, type H264Encoder } from "./encoders.js";
import { runFfmpeg } from "./ffmpeg.js";
import { withH264Encoder, type Acceleration } from "./gpu.js";
import { renderHyperframes } from "./hyperframes.js";
import { markerEntry, readMarker, renderRemotion } from "./remotion.js";
import { encoderThreadArgs, ffmpegGlobalThreadArgs, type PerformanceMode } from "./performance.js";
import type { MediaInfo } from "./probe.js";
import { valuesKey, type VariableValues } from "./hf-variables.js";
import { t } from "../i18n/index.js";


export const PROXY_SHORT_SIDES = [480, 720, 1080] as const;
export type ProxySize = (typeof PROXY_SHORT_SIDES)[number];
let proxyShortSide: ProxySize = 720;
/** Size of new proxies (user setting). Existing proxies of other sizes are kept and reused. */
export function setProxyShortSide(s: ProxySize): void {
  proxyShortSide = s;
}
export function getProxyShortSide(): ProxySize {
  return proxyShortSide;
}
export const CACHE_DIR = ".chris-cache";

/**
 * Where the preview copy / render of a media file is cached. An animation
 * rendered with a clip's own variable values (`variables`, already reduced
 * to the values that differ from the defaults) gets its own file per set of
 * values; without values it is the animation's shared render.
 */
export function proxyPath(projectDir: string, info: Pick<MediaInfo, "path" | "size" | "mtimeMs" | "hyperframes" | "transfer">, variables?: VariableValues): string {
  if (info.hyperframes) {
    const name = path.basename(path.dirname(info.hyperframes.entry)).slice(0, 40) || "animacao";
    const vars = variables && Object.keys(variables).length ? `-v${valuesKey(variables)}` : "";
    return path.join(projectDir, CACHE_DIR, "hyperframes", `${name}-${info.hyperframes.key}${vars}.webm`);
  }
  const hash = createHash("sha1")
    .update(`${info.path}|${info.size}|${Math.round(info.mtimeMs)}|v2|${proxyShortSide}${isHdrTransfer(info.transfer) ? `|${TONE_MAP_VERSION}` : ""}`)
    .digest("hex")
    .slice(0, 16);
  return path.join(projectDir, CACHE_DIR, "proxies", `${path.basename(info.path, path.extname(info.path)).slice(0, 40)}-${hash}.mp4`);
}

export function hasProxy(projectDir: string, info: MediaInfo): boolean {
  return info.kind !== "video" || existsSync(proxyPath(projectDir, info));
}

/** Frame rate of the proxy: the source's average, snapped to the usual rates. */
export function proxyFps(info: Pick<MediaInfo, "fps">): number {
  const common = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60];
  const fps = info.fps || 30;
  const near = common.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a));
  return Math.abs(near - fps) / near < 0.03 ? near : Math.min(120, Math.max(1, Math.round(fps)));
}

export interface ProxyEncodeOptions {
  /** H.264 encoder (default libx264). */
  encoder?: H264Encoder;
  performance?: PerformanceMode;
}

export function proxyArgs(input: string, output: string, info: MediaInfo, shortSide: number = proxyShortSide, o: ProxyEncodeOptions = {}): string[] {
  const enc = o.encoder ?? "libx264";
  const s = shortSide;
  const scale = `scale=w='if(gte(iw,ih),-2,min(${s},iw))':h='if(gte(iw,ih),min(${s},ih),-2)':flags=bilinear`;
  const fps = proxyFps(info);
  const rate = Number.isInteger(fps) ? String(fps) : `${Math.round(fps * 1001)}/1001`;
  const tone = isHdrTransfer(info.transfer) ? `${toneMapFilters(info.transfer)},` : "";
  return [
    ...ffmpegGlobalThreadArgs(o.performance, false),
    "-i", input,
    "-map", "0:v:0",
    ...(info.hasAudio ? ["-map", "0:a:0"] : []),
    "-vf", `${tone}fps=${rate},${scale},format=yuv420p${tone ? `,${BT709_TAGS}` : ""}`,
    "-pix_fmt", encoderPixFmt(enc),
    ...(tone ? ["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"] : []),
    ...h264CodecArgs(enc, { crf: 26, preset: "veryfast" }),
    ...encoderThreadArgs(o.performance),
    "-g", "10", "-keyint_min", "10", "-sc_threshold", "0", "-bf", "0",
    ...(info.hasAudio ? ["-af", "aresample=async=1:first_pts=0", "-c:a", "aac", "-b:a", "128k", "-ac", "2"] : []),
    "-movflags", "+faststart",
    "-map_metadata", "-1",
    output,
  ];
}

export interface EnsureProxyOptions {
  performance?: PerformanceMode;
  /** Default: the user's choice (setAcceleration). */
  acceleration?: Acceleration;
  /** The graphics card failed and the processor made the proxy. */
  onWarning?: (message: string) => void;
  /** Animations: a clip's custom variable values (see `customValues`). */
  variables?: VariableValues;
}

/** Creates the proxy if missing. Returns its path (or null for non-video media). */
export async function ensureProxy(
  projectDir: string,
  info: MediaInfo,
  onProgress?: (f: number) => void,
  signal?: AbortSignal,
  o: EnsureProxyOptions = {},
): Promise<string | null> {
  if (info.kind !== "video") return null;
  const out = proxyPath(projectDir, info, info.hyperframes ? o.variables : undefined);
  if (existsSync(out)) {
    onProgress?.(1);
    return out;
  }
  if (info.hyperframes?.engine === "remotion") {
    const marker = info.hyperframes.entry;
    const m = await readMarker(marker);
    await renderRemotion({ marker, entry: markerEntry(marker, m), composition: info.hyperframes.composition ?? m.composition, key: info.hyperframes.key }, out, { width: info.width, height: info.height, props: o.variables, signal });
    onProgress?.(1);
    return out;
  }
  if (info.hyperframes) {
    // Animations are rendered whole, at their own size, keeping the transparency.
    await renderHyperframes(info.hyperframes.entry, out, { fps: info.fps, signal, variables: o.variables, performance: o.performance, acceleration: o.acceleration, onProgress });
    onProgress?.(1);
    return out;
  }
  // One encode per proxy file, whoever asks: the queued background copy and a draft render that
  // needs the same file share it (two ffmpeg writing the same .part file would ruin it).
  if (signal?.aborted) throw abortError(signal);
  let run = encoding.get(out);
  // An encode everyone gave up on is being stopped: wait until its ffmpeg and .part file are gone, then start over.
  while (run?.stop.signal.aborted) {
    await run.done.catch(() => {});
    if (signal?.aborted) throw abortError(signal);
    if (existsSync(out)) {
      onProgress?.(1);
      return out;
    }
    run = encoding.get(out);
  }
  if (!run) {
    const created: SharedEncode = { callers: new Set(), stop: new AbortController(), done: Promise.resolve(out) };
    created.done = encodeProxy(out, info, created, o).finally(() => encoding.delete(out));
    encoding.set(out, created);
    run = created;
  }
  return joinEncode(run, { onProgress, onWarning: o.onWarning }, signal);
}

interface EncodeCaller {
  onProgress?: (f: number) => void;
  onWarning?: (message: string) => void;
}

interface SharedEncode {
  callers: Set<EncodeCaller>;
  /** Stops ffmpeg: only when every caller gave up. */
  stop: AbortController;
  done: Promise<string>;
}

/** Proxy encodes running now, by output file. */
const encoding = new Map<string, SharedEncode>();

/** How many proxy encodes ffmpeg was started for (tests: a second caller must not start one). */
export const proxyStats = { encodes: 0 };

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : Object.assign(new Error("aborted"), { name: "AbortError" });
}

/**
 * Waits for a shared encode as one of its callers. A caller that cancels
 * stops waiting at once; the encode itself goes on for the others and is
 * stopped only when the last one cancels.
 */
function joinEncode(run: SharedEncode, caller: EncodeCaller, signal?: AbortSignal): Promise<string> {
  run.callers.add(caller);
  return new Promise<string>((resolve, reject) => {
    const leave = () => {
      run.callers.delete(caller);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      leave();
      if (!run.callers.size) run.stop.abort();
      reject(abortError(signal!));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    run.done.then(
      (file) => {
        leave();
        resolve(file);
      },
      (e) => {
        leave();
        reject(e);
      },
    );
  });
}

async function encodeProxy(out: string, info: MediaInfo, run: SharedEncode, o: EnsureProxyOptions): Promise<string> {
  await mkdir(path.dirname(out), { recursive: true });
  const tmp = out.replace(/\.mp4$/, `.part-${process.pid}.mp4`);
  const signal = run.stop.signal;
  try {
    const r = await withH264Encoder({ acceleration: o.acceleration, signal }, (encoder) => {
      proxyStats.encodes++;
      return runFfmpeg(proxyArgs(info.path, tmp, info, proxyShortSide, { encoder, performance: o.performance }), {
        onProgress: (f) => {
          for (const c of run.callers) c.onProgress?.(f);
        },
        totalSeconds: info.duration,
        signal,
        lowPriority: o.performance === "balanced",
      });
    });
    if (r.warning) for (const c of run.callers) c.onWarning?.(t("proxy.warning", { name: path.basename(info.path), warning: r.warning }));
    await rename(tmp, out);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  return out;
}

/**
 * The order the preview needs the copies in: the file under the playhead
 * first (-1), then by where each file is first used on the timeline (its
 * first clip's start); a file no clip uses comes last (no entry: Infinity).
 * Asset id → rank; the lowest is made first.
 */
export function proxyRanks(
  project: { clips: { asset: string; start: number; in?: number; out?: number; duration?: number; speed?: number }[]; editor?: { playhead?: number } },
  sourceDuration: (assetId: string) => number | undefined,
): Map<string, number> {
  const playhead = project.editor?.playhead ?? 0;
  const ranks = new Map<string, number>();
  for (const c of project.clips) {
    // The clip's length on the timeline, as near as needed to tell whether the playhead is on it.
    const speed = c.speed && c.speed > 0 ? c.speed : 1;
    const length = c.duration ?? (c.out !== undefined ? (c.out - (c.in ?? 0)) / speed : Math.max(0, (sourceDuration(c.asset) ?? 0) - (c.in ?? 0)) / speed);
    const rank = c.start <= playhead && playhead < c.start + length ? -1 : c.start;
    if (rank < (ranks.get(c.asset) ?? Infinity)) ranks.set(c.asset, rank);
  }
  return ranks;
}
