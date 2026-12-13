/**
 * "Remove background": a transparency mask of the person in a video clip,
 * made by MODNet (a small portrait matting model, Apache-2.0, shipped in
 * assets/models/modnet) run on this computer through ONNX Runtime. The source
 * file is never changed; two files are kept in `.chris-cache/cutout/`:
 *
 * - `<tag>_<startMs>_<endMs>.mkv`: the mask (lossless grey video, at the
 *   model's working size and the proxy's frame rate). The render scales it to
 *   the clip's picture and uses it as its alpha (`alphamerge`, render/plan.ts).
 * - `<tag>_<startMs>_<endMs>.webm`: the preview copy, the picture with the mask
 *   as its alpha (VP9 with transparency, at the proxy's size), which the
 *   preview plays instead of the proxy.
 *
 * For a still image there is one file, `<tag>.png`: the photo at its own size
 * with the mask (worked out at a larger size than for video, upscaled
 * smoothly) as its alpha. Preview and render use it instead of the photo, and
 * the person can save it.
 *
 * Each pair covers a part of the source (whole seconds around the clip, with
 * a second to spare on each side, like "Improve voice") and `tag` hashes the
 * file's content key and the model, so any cached pair that covers what a
 * clip plays is reused.
 *
 * Node only (ffmpeg, ONNX Runtime).
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Readable, Writable } from "node:stream";
import { BT709_TAGS, isHdrTransfer, toneMapFilters, untaggedAsBt709 } from "./color.js";
import { contentKey, hashString } from "./content-key.js";
import { ffmpegPath, runFfmpeg, runFfprobe } from "./ffmpeg.js";
import { ffmpegThreads, lowerPriority } from "./performance.js";
import type { MediaInfo } from "./probe.js";
import { CACHE_DIR, getProxyShortSide, proxyFps } from "./proxy.js";
import { unpackedPath } from "./unpacked.js";
import { voiceRange, type VoiceRange } from "./voice.js";
import { t } from "../i18n/index.js";

/** Changes when the model or the way the mask is made changes (old masks are then made again). */
const MODEL_VERSION = "modnet-photo-1";

export type CutoutRange = VoiceRange;

/** A cached mask and preview copy, and the part of the source they cover. */
export interface CutoutFile extends CutoutRange {
  /** The mask (grey video). */
  matte: string;
  /** The preview copy (VP9 with alpha). */
  preview: string;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The MODNet model: CHRIS_MODNET, else the one in assets/models/modnet (unpacked in the app: onnxruntime reads it itself). */
export function modnetPath(): string {
  return process.env.CHRIS_MODNET || unpackedPath(path.join(repoRoot, "assets", "models", "modnet", "modnet_photographic_portrait_matting.onnx"));
}

export function cutoutFolder(projectDir: string): string {
  return path.join(projectDir, CACHE_DIR, "cutout");
}

/** cutout tag of a media file as it is now (path, size, modification time). */
export function cutoutTagFor(info: { path: string; size: number; mtimeMs: number }): string {
  return hashString(contentKey({ fileKey: contentKey({ path: path.resolve(info.path), size: info.size, mtime: Math.round(info.mtimeMs) }), model: MODEL_VERSION }));
}

/** What to make for a clip playing [srcIn, srcIn + duration] of a source `sourceDuration` long. */
export const cutoutRange = voiceRange;

const NAME = /^([0-9a-f]+)_(\d+)_(\d+)\.(mkv|webm)$/;

/** A cached pair with this tag that covers `need` (the shortest one), or null. */
export async function findCutoutFile(projectDir: string, tag: string, need: CutoutRange): Promise<CutoutFile | null> {
  const dir = cutoutFolder(projectDir);
  const names = new Set(await readdir(dir).catch(() => [] as string[]));
  let best: CutoutFile | null = null;
  for (const n of names) {
    const m = NAME.exec(n);
    if (!m || m[1] !== tag || m[4] !== "mkv") continue;
    const preview = n.replace(/\.mkv$/, ".webm");
    if (!names.has(preview)) continue;
    const start = Number(m[2]) / 1000;
    const end = Number(m[3]) / 1000;
    if (start > need.start + 1e-3 || end < need.end - 1e-3) continue;
    if (!best || end - start < best.end - best.start) best = { matte: path.join(dir, n), preview: path.join(dir, preview), start, end };
  }
  return best;
}

/**
 * Size the model works at: shortest side 384 (never more than the source),
 * both sides multiples of 32. MODNet's own examples use 512; 384 keeps the
 * hair almost as fine at half the work (a vertical 1080×1920 video is read at
 * 384×672, about 7 frames a second on a 4-core processor alone).
 */
export function modelSize(width: number, height: number, side = 384): { width: number; height: number } {
  const r32 = (x: number) => Math.max(32, Math.round(x / 32) * 32);
  const short = Math.min(width, height);
  const s = r32(Math.min(side, short));
  const l = r32((s * Math.max(width, height)) / Math.max(1, short));
  return width >= height ? { width: l, height: s } : { width: s, height: l };
}

/** Size of the preview copy: the proxy's (shortest side 720 by default, never upscaled), even. */
function previewSize(width: number, height: number): { width: number; height: number } {
  const ev = (x: number) => Math.max(2, Math.round(x / 2) * 2);
  const short = Math.min(width, height);
  const s = Math.min(getProxyShortSide(), short);
  const k = s / Math.max(1, short);
  return { width: ev(width * k), height: ev(height * k) };
}

// ---------------------------------------------------------------------------
// ONNX Runtime

type Ort = typeof import("onnxruntime-node");
type Session = import("onnxruntime-node").InferenceSession;
const sessions = new Map<string, Promise<{ ort: Ort; session: Session }>>();

/** Execution providers to try: the graphics card's (Windows: DirectML; Mac: Core ML) when asked, then the processor. */
function providers(gpu: boolean): string[] {
  if (gpu && process.platform === "win32") return ["dml", "cpu"];
  if (gpu && process.platform === "darwin") return ["coreml", "cpu"];
  return ["cpu"];
}

async function session(gpu: boolean): Promise<{ ort: Ort; session: Session }> {
  const model = modnetPath();
  const key = `${model}|${gpu}`;
  let s = sessions.get(key);
  if (!s) {
    s = (async () => {
      if (!existsSync(model)) throw new Error(t("cutout.noModel"));
      let ort: Ort;
      try {
        const mod = (await import("onnxruntime-node")) as Ort & { default?: Ort };
        ort = mod.InferenceSession ? mod : mod.default!;
      } catch (e) {
        throw new Error(t("cutout.noRuntime", { message: String((e as Error).message).slice(0, 300) }));
      }
      // The model runs inside the app's own process, for minutes on a long clip: half the cores (the
      // "balanced" rule of core/performance.ts) instead of onnxruntime's default of all of them, so the
      // preview and the server keep the rest. The session is shared, so this bounds every cutout together.
      const threads = { intraOpNumThreads: ffmpegThreads("balanced")! };
      try {
        return { ort, session: await ort.InferenceSession.create(model, { executionProviders: providers(gpu), ...threads }) };
      } catch (e) {
        // The graphics card's provider may be missing or fail: the processor always works.
        if (!gpu) throw new Error(t("cutout.noRuntime", { message: String((e as Error).message).slice(0, 300) }));
        return { ort, session: await ort.InferenceSession.create(model, { executionProviders: ["cpu"], ...threads }) };
      }
    })();
    s.catch(() => sessions.delete(key));
    sessions.set(key, s);
  }
  return s;
}

// ---------------------------------------------------------------------------
// Making the mask

export interface MakeCutoutOptions {
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  /** Use the graphics card when it can (settings: Performance). */
  gpu?: boolean;
}

/** Frames of `bytes` each from a stream (backpressure: the next chunk is read when the caller asks). */
async function* frames(stream: Readable, bytes: number): AsyncGenerator<Buffer> {
  let parts: Buffer[] = [];
  let have = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    parts.push(chunk);
    have += chunk.length;
    while (have >= bytes) {
      const all = parts.length === 1 ? parts[0] : Buffer.concat(parts);
      yield all.subarray(0, bytes);
      const rest = all.subarray(bytes);
      parts = rest.length ? [Buffer.from(rest)] : [];
      have = rest.length;
    }
  }
}

function write(w: Writable, b: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = w.write(b, (e) => (e ? reject(e) : undefined));
    if (ok) resolve();
    else w.once("drain", resolve);
  });
}

function ffmpegProcess(args: string[], signal?: AbortSignal) {
  const child = spawn(ffmpegPath(), ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", ...args], { windowsHide: true, signal, stdio: ["pipe", "pipe", "pipe"] });
  // Background work (see `session`): the decode and the encode around the model yield to the preview too.
  lowerPriority(child.pid);
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-4000);
  });
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with code ${code}: ${stderr.trim().split(/\r?\n/).slice(-5).join(" ")}`))));
  });
  done.catch(() => {});
  return { child, done };
}

/**
 * Makes the mask and the preview copy of `range` of `info`'s file and returns
 * them. Throws a clear message when the model or ONNX Runtime is missing.
 */
export async function makeCutoutFile(projectDir: string, info: MediaInfo, tag: string, range: CutoutRange, opts: MakeCutoutOptions = {}): Promise<CutoutFile> {
  const dir = cutoutFolder(projectDir);
  const work = path.join(dir, `work-${process.pid}-${randomUUID().slice(0, 8)}`);
  await mkdir(work, { recursive: true });
  const len = range.end - range.start;
  const rate = proxyFps(info);
  const total = Math.max(1, Math.round(len * rate));
  const p = (f: number) => opts.onProgress?.(Math.max(0, Math.min(1, f)));
  const ms = modelSize(info.width, info.height);
  const tone = isHdrTransfer(info.transfer) ? `${toneMapFilters(info.transfer)},` : "";
  const base = `${work}${path.sep}`;
  try {
    const { ort, session: s } = await session(!!opts.gpu);
    // The picture at the model's size, RGB, one frame after the other.
    const dec = ffmpegProcess(
      ["-ss", String(range.start), "-t", String(len), "-i", info.path, "-an", "-sn", "-vf", `${untaggedAsBt709(info.colorSpace)}${tone}fps=${rate},scale=${ms.width}:${ms.height}:flags=area,format=rgb24`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
      opts.signal,
    );
    // The mask, lossless.
    const matteTmp = `${base}matte.mkv`;
    const enc = ffmpegProcess(["-f", "rawvideo", "-pix_fmt", "gray", "-s", `${ms.width}x${ms.height}`, "-framerate", String(rate), "-i", "pipe:0", "-c:v", "ffv1", matteTmp], opts.signal);
    const n = ms.width * ms.height;
    const input = new Float32Array(3 * n);
    let prev: Float32Array | null = null;
    let count = 0;
    try {
      for await (const fr of frames(dec.child.stdout, 3 * n)) {
        // NCHW, scaled to -1..1 (how MODNet was trained).
        for (let i = 0, j = 0; i < n; i++, j += 3) {
          input[i] = fr[j] / 127.5 - 1;
          input[n + i] = fr[j + 1] / 127.5 - 1;
          input[2 * n + i] = fr[j + 2] / 127.5 - 1;
        }
        const out = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, ms.height, ms.width]) });
        const m = out[s.outputNames[0]].data as Float32Array;
        // Steadier edges: where the mask barely changed since the last frame, the two are averaged
        // (small flicker goes away; real movement, a bigger change, is kept as it is).
        const g = Buffer.allocUnsafe(n);
        for (let i = 0; i < n; i++) {
          let v = m[i];
          if (prev && Math.abs(v - prev[i]) < 0.1) v = (v + prev[i]) / 2;
          m[i] = v;
          g[i] = Math.max(0, Math.min(255, Math.round(v * 255)));
        }
        prev = m;
        await write(enc.child.stdin, g);
        count++;
        p((count / total) * 0.85);
      }
    } finally {
      enc.child.stdin.end();
    }
    await dec.done;
    await enc.done;
    if (!count) throw new Error(t("cutout.noFrames"));

    // The preview copy: the picture with the mask as its alpha.
    const ps = previewSize(info.width, info.height);
    const previewTmp = `${base}preview.webm`;
    await runFfmpeg(
      [
        "-ss", String(range.start), "-t", String(len), "-i", info.path,
        "-i", matteTmp,
        "-filter_complex",
        `[0:v]${untaggedAsBt709(info.colorSpace)}${tone}fps=${rate},scale=${ps.width}:${ps.height}:flags=bilinear,format=yuv420p${tone ? `,${BT709_TAGS}` : ""}[v];` +
          `[1:v]scale=${ps.width}:${ps.height}:flags=bilinear,format=gray[m];[v][m]alphamerge,format=yuva420p[out]`,
        "-map", "[out]", "-an",
        "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1",
        "-crf", "30", "-b:v", "0", "-auto-alt-ref", "0", "-g", String(Math.max(1, Math.round(rate))),
        previewTmp,
      ],
      { signal: opts.signal, totalSeconds: len, onProgress: (f) => p(0.85 + f * 0.15), lowPriority: true },
    );
    const stem = `${tag}_${Math.round(range.start * 1000)}_${Math.round(range.end * 1000)}`;
    const matte = path.join(dir, `${stem}.mkv`);
    const preview = path.join(dir, `${stem}.webm`);
    await rename(previewTmp, preview);
    await rename(matteTmp, matte);
    p(1);
    return { matte, preview, start: range.start, end: range.end };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Still images

/** For a photo the model runs once: at 512, the size MODNet was trained at (finer hair than video's 384). */
const IMAGE_SIDE = 512;
const IMAGE_NAME = /^([0-9a-f]+)\.png$/;

/** cutout tag of an image file as it is now. */
export function cutoutImageTagFor(info: { path: string; size: number; mtimeMs: number }): string {
  return hashString(`${cutoutTagFor(info)}|image-${IMAGE_SIDE}`);
}

/** The cached cut-out photo with this tag, or null. */
export function findCutoutImage(projectDir: string, tag: string): string | null {
  const file = path.join(cutoutFolder(projectDir), `${tag}.png`);
  return existsSync(file) ? file : null;
}

/** Pixel format of the image's first picture (to keep 16-bit photos 16-bit). */
async function pixelFormat(file: string): Promise<string> {
  const out = await runFfprobe(["-select_streams", "v:0", "-show_entries", "stream=pix_fmt", "-of", "csv=p=0", file]).catch(() => "");
  return out.trim();
}

/**
 * Makes the cut-out of a photo: a PNG at the photo's own size and depth, its
 * colours untouched, with the person's mask as alpha. Returns its path.
 */
export async function makeCutoutImage(projectDir: string, info: MediaInfo, tag: string, opts: MakeCutoutOptions = {}): Promise<string> {
  const dir = cutoutFolder(projectDir);
  const work = path.join(dir, `work-${process.pid}-${randomUUID().slice(0, 8)}`);
  await mkdir(work, { recursive: true });
  const p = (f: number) => opts.onProgress?.(Math.max(0, Math.min(1, f)));
  const ms = modelSize(info.width, info.height, IMAGE_SIDE);
  const base = `${work}${path.sep}`;
  try {
    const { ort, session: s } = await session(!!opts.gpu);
    p(0.05);
    const dec = ffmpegProcess(["-i", info.path, "-frames:v", "1", "-an", "-sn", "-vf", `scale=${ms.width}:${ms.height}:flags=area,format=rgb24`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], opts.signal);
    const n = ms.width * ms.height;
    let fr: Buffer | null = null;
    for await (const f of frames(dec.child.stdout, 3 * n)) {
      fr ??= Buffer.from(f);
    }
    await dec.done;
    if (!fr) throw new Error(t("cutout.noFrames"));
    p(0.3);
    const input = new Float32Array(3 * n);
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      input[i] = fr[j] / 127.5 - 1;
      input[n + i] = fr[j + 1] / 127.5 - 1;
      input[2 * n + i] = fr[j + 2] / 127.5 - 1;
    }
    const out = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, ms.height, ms.width]) });
    const m = out[s.outputNames[0]].data as Float32Array;
    const g = Buffer.allocUnsafe(n);
    for (let i = 0; i < n; i++) g[i] = Math.max(0, Math.min(255, Math.round(m[i] * 255)));
    p(0.7);
    const maskTmp = `${base}mask.png`;
    const enc = ffmpegProcess(["-f", "rawvideo", "-pix_fmt", "gray", "-s", `${ms.width}x${ms.height}`, "-i", "pipe:0", "-frames:v", "1", maskTmp], opts.signal);
    enc.child.stdin.end(g);
    await enc.done;
    // The photo at its own size, with the mask scaled up smoothly as its alpha.
    // mergeplanes (not alphamerge, which is 8-bit only in ffmpeg 6) puts the
    // mask in as the fourth plane of planar RGB: the photo's pixels are copied
    // as they are, 16-bit ones included.
    const deep = /(48|64|16)(le|be)$/.test(await pixelFormat(info.path));
    const fmt = deep ? "rgba64be" : "rgba";
    const rgb = deep ? "gbrp16le" : "gbrp";
    const pngTmp = `${base}cut.png`;
    await runFfmpeg(
      [
        "-i", info.path, "-i", maskTmp,
        "-filter_complex",
        `[0:v]format=${rgb},setsar=1[v];[1:v]scale=${info.width}:${info.height}:flags=bicubic,setsar=1,format=${deep ? "gray16le" : "gray"}[m];` +
          `[v][m]mergeplanes=map0s=0:map0p=0:map1s=0:map1p=1:map2s=0:map2p=2:map3s=1:map3p=0:format=${deep ? "gbrap16le" : "gbrap"},format=${fmt}[out]`,
        "-map", "[out]", "-frames:v", "1", "-c:v", "png", "-pix_fmt", fmt,
        pngTmp,
      ],
      { signal: opts.signal },
    );
    const file = path.join(dir, `${tag}.png`);
    await rename(pngTmp, file);
    p(1);
    return file;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Cached pairs (and cut-out photos) not in `keep` (mask or PNG paths), e.g. of clips that no longer remove their background. */
export async function pruneCutoutFiles(projectDir: string, keep: Set<string>): Promise<void> {
  const dir = cutoutFolder(projectDir);
  for (const n of await readdir(dir).catch(() => [] as string[])) {
    if (IMAGE_NAME.test(n)) {
      if (!keep.has(path.join(dir, n))) await rm(path.join(dir, n), { force: true });
      continue;
    }
    const m = NAME.exec(n);
    if (!m) continue;
    const matte = path.join(dir, n.replace(/\.webm$/, ".mkv"));
    if (!keep.has(matte)) await rm(path.join(dir, n), { force: true });
  }
}
