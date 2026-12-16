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

/** Proxies being encoded by this process, by output file. */
const encoding = new Map<string, Promise<void>>();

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
  await mkdir(path.dirname(out), { recursive: true });
  // Two callers may want the same proxy at once (the queued job and a draft render or a
  // screenshot): the second waits for the first's encode instead of writing the same file.
  // Nothing is awaited between the last look at `encoding` and `encoding.set` below, so two
  // callers woken together never both start.
  for (let running = encoding.get(out); running; running = encoding.get(out)) {
    await running;
    if (existsSync(out)) {
      onProgress?.(1);
      return out;
    }
    signal?.throwIfAborted();
  }
  const tmp = out.replace(/\.mp4$/, `.part-${process.pid}.mp4`);
  const work = (async () => {
    try {
      const r = await withH264Encoder({ acceleration: o.acceleration, signal }, (encoder) =>
        runFfmpeg(proxyArgs(info.path, tmp, info, proxyShortSide, { encoder, performance: o.performance }), {
          onProgress,
          totalSeconds: info.duration,
          signal,
          lowPriority: o.performance === "balanced",
        }),
      );
      if (r.warning) o.onWarning?.(t("proxy.warning", { name: path.basename(info.path), warning: r.warning }));
      await rename(tmp, out);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  })();
  // What waiters see never rejects: a failed or canceled encode makes them try themselves.
  const settled = work.then(
    () => {},
    () => {},
  );
  encoding.set(out, settled);
  try {
    await work;
  } finally {
    if (encoding.get(out) === settled) encoding.delete(out);
  }
  return out;
}
