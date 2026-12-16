/**
 * Auto reframe, the analysis (Node only: ffmpeg, ONNX Runtime): finds the
 * people in the part of a video a clip plays and the shot cuts, then follows
 * the chosen person with the pure tracker of src/core/reframe.ts. The result
 * (a `ReframeTrack`) is cached as
 * `.chris-cache/reframe/<tag>_<startMs>_<endMs>.json`, where `tag` hashes the
 * file's content key, the target and the detector version and the numbers are
 * the source range analysed: any cached track with the same tag that covers
 * what a clip plays is reused (the web recomputes the keyframes from it when
 * the smoothness or framing change).
 *
 * Detector: YOLOX-s (Apache-2.0, Megvii; downloaded on demand, see
 * src/server/reframe-model.ts), person class only. The picture is decoded by
 * ffmpeg at ANALYSIS_FPS (or the source's rate when lower), its longest side
 * scaled to the model's 640, RGB; the model gets it letterboxed at the top
 * left of a 640×640 grey (114) square, BGR, 0–255, NCHW. Its output is decoded
 * per anchor (strides 8/16/32): xy = (o[0..1] + grid) × stride,
 * wh = exp(o[2..3]) × stride, score = objectness × person; kept above 0.3,
 * then non-maximum suppression at IoU 0.5.
 *
 * The detector is injectable (`ReframeDetector`): tests pass a fake one that
 * gives scripted boxes and never load the real model.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { isHdrTransfer, toneMapFilters, untaggedAsBt709 } from "./color.js";
import { contentKey, hashString } from "./content-key.js";
import { ffmpegPath } from "./ffmpeg.js";
import type { MediaInfo } from "./probe.js";
import { CACHE_DIR } from "./proxy.js";
import { ANALYSIS_FPS, clampBox, crowdedFraction, findCuts, followSubject, frameHistogram, histogramDistance, iou, REFRAME_TRACK_VERSION, type ReframeFrame, type ReframeTarget, type ReframeTrack } from "./reframe.js";
import { t } from "../i18n/index.js";

/** Changes when the detector or the way frames are read changes (older tracks are then made again). */
export const REFRAME_MODEL_VERSION = "yolox_s-1";

/** The model's input side (px). */
export const YOLOX_SIZE = 640;
/** Detections kept (objectness × person probability). */
export const SCORE_THRESHOLD = 0.3;
/** Non-maximum suppression: boxes overlapping a better one more than this are dropped. */
export const NMS_IOU = 0.5;

/**
 * Finds the people in one frame. `rgb`: RGB24 pixels, `width`×`height` (the
 * analysis size, see analysisSize); `t`: the frame's source seconds. Returns
 * `[x1, y1, x2, y2, score]` per person, coordinates in fractions (0..1) of the
 * frame.
 */
export type ReframeDetector = (rgb: Uint8Array, width: number, height: number, t: number) => Promise<number[][]>;

/** Source seconds analysed. */
export interface ReframeRange {
  start: number;
  end: number;
}

export function reframeFolder(projectDir: string): string {
  return path.join(projectDir, CACHE_DIR, "reframe");
}

const r4 = (v: number) => Math.round(v * 10000) / 10000;

/** Reframe tag of a media file as it is now (path, size, modification time) and a target (absent: the most prominent person). */
export function reframeTagFor(info: { path: string; size: number; mtimeMs: number }, target?: ReframeTarget): string {
  const fileKey = contentKey({ path: path.resolve(info.path), size: info.size, mtime: Math.round(info.mtimeMs) });
  const tgt = target ? { t: r4(target.t), box: clampBox(target.box).map(r4) } : null;
  return hashString(contentKey({ fileKey, target: tgt, model: REFRAME_MODEL_VERSION, track: REFRAME_TRACK_VERSION }));
}

/** File name of a cached track. */
export function reframeTrackName(tag: string, range: ReframeRange): string {
  return `${tag}_${Math.round(range.start * 1000)}_${Math.round(range.end * 1000)}.json`;
}

/** Names the browser may fetch (/reframe/<name>). */
export const REFRAME_TRACK_NAME = /^([0-9a-f]+)_(\d+)_(\d+)\.json$/;

/** A cached track with this tag that covers `need` (the shortest one): its file and name, or null. */
export async function findReframeTrack(projectDir: string, tag: string, need: ReframeRange): Promise<{ file: string; name: string } | null> {
  const dir = reframeFolder(projectDir);
  let best: { file: string; name: string; len: number } | null = null;
  for (const n of await readdir(dir).catch(() => [] as string[])) {
    const m = REFRAME_TRACK_NAME.exec(n);
    if (!m || m[1] !== tag) continue;
    const start = Number(m[2]) / 1000;
    const end = Number(m[3]) / 1000;
    if (start > need.start + 1e-3 || end < need.end - 1e-3) continue;
    if (!best || end - start < best.len) best = { file: path.join(dir, n), name: n, len: end - start };
  }
  return best && { file: best.file, name: best.name };
}

export async function readReframeTrack(file: string): Promise<ReframeTrack> {
  return JSON.parse(await readFile(file, "utf8")) as ReframeTrack;
}

/** Size frames are read at: the longest side the model's (640), as YOLOX's letterbox scales them. */
export function analysisSize(width: number, height: number): { width: number; height: number; ratio: number } {
  const r = Math.min(YOLOX_SIZE / Math.max(1, height), YOLOX_SIZE / Math.max(1, width));
  return { width: Math.max(1, Math.floor(width * r + 1e-6)), height: Math.max(1, Math.floor(height * r + 1e-6)), ratio: r };
}

/** Analysed frames per second: ANALYSIS_FPS, or the source's rate when lower. */
export function analysisFps(info: MediaInfo): number {
  return info.fps > 0 ? Math.min(ANALYSIS_FPS, info.fps) : ANALYSIS_FPS;
}

/** The colour part of the filter graph: untagged video as BT.709, HDR tone mapped (as the proxy and the render). */
function colourFilters(info: MediaInfo): string {
  return `${untaggedAsBt709(info.colorSpace)}${isHdrTransfer(info.transfer) ? `${toneMapFilters(info.transfer)},` : ""}`;
}

// ---------------------------------------------------------------------------
// ffmpeg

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

function ffmpegProcess(args: string[], signal?: AbortSignal) {
  const child = spawn(ffmpegPath(), ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", ...args], { windowsHide: true, signal, stdio: ["ignore", "pipe", "pipe"] });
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

/** A time inside the file (a frame exists there). */
function inside(info: MediaInfo, time: number): number {
  const last = info.duration > 0 ? Math.max(0, info.duration - 1 / Math.max(1, info.fps || 30)) : Infinity;
  return Math.max(0, Math.min(Number.isFinite(time) ? time : 0, last));
}

/** One frame at `time` (source seconds) at the analysis size, RGB24. */
async function readFrame(info: MediaInfo, time: number, signal?: AbortSignal): Promise<{ rgb: Buffer; width: number; height: number; t: number }> {
  const at = inside(info, time);
  const s = analysisSize(info.width, info.height);
  const dec = ffmpegProcess(
    ["-ss", String(at), "-i", info.path, "-frames:v", "1", "-an", "-sn", "-vf", `${colourFilters(info)}scale=${s.width}:${s.height}:flags=bilinear,format=rgb24`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
    signal,
  );
  let fr: Buffer | null = null;
  for await (const f of frames(dec.child.stdout, 3 * s.width * s.height)) fr ??= Buffer.from(f);
  await dec.done;
  if (!fr) throw new Error(t("reframe.noFrames"));
  return { rgb: fr, width: s.width, height: s.height, t: at };
}

/** A JPEG of the frame at `time` (source seconds), its longest side at most `maxSide`: the picture the dialog shows. */
export async function frameJpeg(info: MediaInfo, time: number, maxSide = 960, signal?: AbortSignal): Promise<Buffer> {
  const at = inside(info, time);
  const k = Math.min(1, maxSide / Math.max(1, info.width, info.height));
  const ev = (x: number) => Math.max(2, Math.round((x * k) / 2) * 2);
  const enc = ffmpegProcess(
    [
      "-ss", String(at), "-i", info.path, "-frames:v", "1", "-an", "-sn",
      "-vf", `${colourFilters(info)}scale=${ev(info.width)}:${ev(info.height)}:flags=bicubic:out_range=full,format=yuv420p`,
      "-color_range", "pc", "-strict", "unofficial", "-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe", "pipe:1",
    ],
    signal,
  );
  const chunks: Buffer[] = [];
  for await (const c of enc.child.stdout as AsyncIterable<Buffer>) chunks.push(c);
  await enc.done;
  const out = Buffer.concat(chunks);
  if (!out.length) throw new Error(t("reframe.noFrames"));
  return out;
}

/** The frame at `time` (source seconds) as RGB24, its longest side at most `maxSide`: a picture to draw on. */
export async function frameRgb(info: MediaInfo, time: number, maxSide = 960, signal?: AbortSignal): Promise<{ data: Buffer; width: number; height: number; t: number }> {
  const at = inside(info, time);
  const k = Math.min(1, maxSide / Math.max(1, info.width, info.height));
  const ev = (x: number) => Math.max(2, Math.round((x * k) / 2) * 2);
  const width = ev(info.width);
  const height = ev(info.height);
  const dec = ffmpegProcess(
    ["-ss", String(at), "-i", info.path, "-frames:v", "1", "-an", "-sn", "-vf", `${colourFilters(info)}scale=${width}:${height}:flags=bicubic,format=rgb24`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
    signal,
  );
  let fr: Buffer | null = null;
  for await (const f of frames(dec.child.stdout, 3 * width * height)) fr ??= Buffer.from(f);
  await dec.done;
  if (!fr) throw new Error(t("reframe.noFrames"));
  return { data: fr, width, height, t: at };
}

// ---------------------------------------------------------------------------
// YOLOX

type Ort = typeof import("onnxruntime-node");
type Session = import("onnxruntime-node").InferenceSession;
const sessions = new Map<string, Promise<{ ort: Ort; session: Session }>>();

/** Execution providers to try: the graphics card's (Windows: DirectML; Mac: Core ML) when asked, then the processor (as cutout.ts). */
function providers(gpu: boolean): string[] {
  if (gpu && process.platform === "win32") return ["dml", "cpu"];
  if (gpu && process.platform === "darwin") return ["coreml", "cpu"];
  return ["cpu"];
}

async function session(model: string, gpu: boolean): Promise<{ ort: Ort; session: Session }> {
  const key = `${model}|${gpu}`;
  let s = sessions.get(key);
  if (!s) {
    s = (async () => {
      if (!existsSync(model)) throw new Error(t("reframe.modelMissing"));
      let ort: Ort;
      try {
        const mod = (await import("onnxruntime-node")) as Ort & { default?: Ort };
        ort = mod.InferenceSession ? mod : mod.default!;
      } catch (e) {
        throw new Error(t("reframe.noRuntime", { message: String((e as Error).message).slice(0, 300) }));
      }
      try {
        return { ort, session: await ort.InferenceSession.create(model, { executionProviders: providers(gpu) }) };
      } catch (e) {
        // The graphics card's provider may be missing or fail: the processor always works.
        if (!gpu) throw new Error(t("reframe.noRuntime", { message: String((e as Error).message).slice(0, 300) }));
        try {
          return { ort, session: await ort.InferenceSession.create(model, { executionProviders: ["cpu"] }) };
        } catch (e2) {
          throw new Error(t("reframe.noRuntime", { message: String((e2 as Error).message).slice(0, 300) }));
        }
      }
    })();
    s.catch(() => sessions.delete(key));
    sessions.set(key, s);
  }
  return s;
}

/** Forgets the loaded model (it was removed or downloaded again). */
export function forgetYolox(model?: string): void {
  for (const k of [...sessions.keys()]) if (!model || k.startsWith(`${model}|`)) sessions.delete(k);
}

/** Grid cell and stride of every anchor of the 640 input (strides 8, 16, 32, row by row). */
let anchors: { gx: Float32Array; gy: Float32Array; stride: Float32Array } | null = null;
function yoloxAnchors() {
  if (anchors) return anchors;
  const gx: number[] = [];
  const gy: number[] = [];
  const st: number[] = [];
  for (const s of [8, 16, 32]) {
    const n = YOLOX_SIZE / s;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        gx.push(x);
        gy.push(y);
        st.push(s);
      }
    }
  }
  anchors = { gx: Float32Array.from(gx), gy: Float32Array.from(gy), stride: Float32Array.from(st) };
  return anchors;
}

/** Greedy non-maximum suppression of `[x1, y1, x2, y2, score]` boxes (any units). */
export function nms(boxes: number[][], threshold = NMS_IOU): number[][] {
  const sorted = [...boxes].sort((a, b) => b[4] - a[4]);
  const kept: number[][] = [];
  for (const b of sorted) if (kept.every((k) => iou(k, b) <= threshold)) kept.push(b);
  return kept;
}

/**
 * People in YOLOX's raw output (`[anchors × (5 + classes)]`, for a 640×640
 * input whose picture, `width`×`height` px, sits at the top left): boxes
 * `[x1, y1, x2, y2, score]` in fractions of the picture, after NMS.
 */
export function decodeYolox(out: Float32Array, stride: number, width: number, height: number): number[][] {
  const a = yoloxAnchors();
  const n = Math.min(a.gx.length, Math.floor(out.length / stride));
  const found: number[][] = [];
  for (let i = 0; i < n; i++) {
    const o = i * stride;
    const score = out[o + 4] * out[o + 5]; // objectness × person
    if (!(score > SCORE_THRESHOLD)) continue;
    const s = a.stride[i];
    const cx = (out[o] + a.gx[i]) * s;
    const cy = (out[o + 1] + a.gy[i]) * s;
    const w = Math.exp(out[o + 2]) * s;
    const h = Math.exp(out[o + 3]) * s;
    found.push([(cx - w / 2) / width, (cy - h / 2) / height, (cx + w / 2) / width, (cy + h / 2) / height, score]);
  }
  return nms(found);
}

/** The YOLOX-s detector of a model file (loaded once per file; `gpu`: try the graphics card first). */
export function yoloxDetector(modelPath: string, opts: { gpu?: boolean } = {}): ReframeDetector {
  const size = YOLOX_SIZE;
  const plane = size * size;
  return async (rgb, width, height) => {
    const { ort, session: s } = await session(modelPath, !!opts.gpu);
    // Letterbox: the picture at the top left, the rest grey (114); BGR, 0–255, NCHW.
    const input = new Float32Array(3 * plane).fill(114);
    for (let y = 0; y < height && y < size; y++) {
      for (let x = 0; x < width && x < size; x++) {
        const j = (y * width + x) * 3;
        const i = y * size + x;
        input[i] = rgb[j + 2];
        input[plane + i] = rgb[j + 1];
        input[2 * plane + i] = rgb[j];
      }
    }
    const res = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, size, size]) });
    const t0 = res[s.outputNames[0]];
    const dims = t0.dims;
    return decodeYolox(t0.data as Float32Array, Number(dims[dims.length - 1]), width, height);
  };
}

/** The detector to use: the given one (tests), else YOLOX from `modelPath`. */
function detectorOf(opts: { detector?: ReframeDetector; modelPath?: string | null; gpu?: boolean }): ReframeDetector {
  if (opts.detector) return opts.detector;
  if (!opts.modelPath) throw new Error(t("reframe.modelMissing"));
  return yoloxDetector(opts.modelPath, { gpu: opts.gpu });
}

// ---------------------------------------------------------------------------
// One frame (the dialog)

export interface DetectedPeople {
  /** Source seconds of the frame. */
  t: number;
  /** Source size (px). */
  width: number;
  height: number;
  /** Boxes in fractions of the source frame, best first. */
  people: { box: [number, number, number, number]; score: number }[];
}

export interface ReframeDetectOptions {
  detector?: ReframeDetector;
  modelPath?: string | null;
  gpu?: boolean;
  signal?: AbortSignal;
}

/** The people in the frame at `time` (source seconds): what the dialog draws to choose from. */
export async function detectFrame(info: MediaInfo, time: number, opts: ReframeDetectOptions): Promise<DetectedPeople> {
  const detect = detectorOf(opts);
  const fr = await readFrame(info, time, opts.signal);
  const boxes = await detect(new Uint8Array(fr.rgb.buffer, fr.rgb.byteOffset, fr.rgb.length), fr.width, fr.height, fr.t);
  const r4b = (v: number) => Math.round(v * 10000) / 10000;
  return {
    t: fr.t,
    width: info.width,
    height: info.height,
    people: [...boxes]
      .sort((a, b) => b[4] - a[4])
      .map((b) => ({ box: clampBox(b).map(r4b) as [number, number, number, number], score: Math.round(b[4] * 1000) / 1000 })),
  };
}

/**
 * The frames at `rate` from the seek point, picked as the preview and the
 * render pick them (the last frame at or before each time), so the frame
 * analysed at t is the one shown at t. Frame k is at seek point + k / rate
 * (`start_time=0`: the first one even when the seek lands between frames).
 */
function frameGrid(rate: number): string {
  return `setpts=PTS-0.0005/TB,fps=${rate}:round=up:start_time=0`;
}

/**
 * The time of the first frame of a new shot, found between two analysed
 * frames (`before` shows the old shot, `cut` the new one): the frames in
 * between are read at the source's own rate, tiny, and the cut is the biggest
 * change of colours. A camera jump placed there lands on the very frame the
 * picture changes. On any failure, `cut` as it was.
 */
async function refineCut(info: MediaInfo, before: number, cut: number, signal?: AbortSignal): Promise<number> {
  const rate = info.fps;
  if (!(rate > 0) || cut - before <= 1.5 / rate) return cut;
  const W = 64;
  const H = 36;
  const count = Math.round((cut - before) * rate) + 1;
  try {
    const dec = ffmpegProcess(
      ["-ss", String(before), "-t", String(cut - before + 2 / rate), "-i", info.path, "-an", "-sn", "-vf", `${colourFilters(info)}${frameGrid(rate)},scale=${W}:${H}:flags=area,format=rgb24`, "-frames:v", String(count), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
      signal,
    );
    const hists: Float64Array[] = [];
    for await (const fr of frames(dec.child.stdout, W * H * 3)) hists.push(frameHistogram(new Uint8Array(fr.buffer, fr.byteOffset, fr.length), W, H));
    await dec.done;
    if (hists.length < 2) return cut;
    let best = 1;
    let most = -1;
    for (let j = 1; j < hists.length; j++) {
      const d = histogramDistance(hists[j - 1], hists[j]);
      if (d > most) {
        most = d;
        best = j;
      }
    }
    // Frame `best` is the last one at or before before + best / rate: the source frame's own time.
    const at = Math.floor((before + best / rate) * rate + 1e-3) / rate;
    return Math.min(cut, Math.max(before + 1e-4, Math.round(at * 10000) / 10000));
  } catch (e) {
    if (signal?.aborted) throw e;
    return cut;
  }
}

// ---------------------------------------------------------------------------
// The whole range (the job)

export interface AnalyzeOptions extends ReframeDetectOptions {
  onProgress?: (fraction: number) => void;
}

/**
 * The followed subject over `range` of `info`'s file: a cached track when one
 * covers it, else ffmpeg reads the frames, the detector finds the people, the
 * colour histograms find the shot cuts and the tracker follows `target` (or
 * the most prominent person). The track is written to the cache.
 */
export async function analyzeClip(
  projectDir: string,
  info: MediaInfo,
  range: ReframeRange,
  target: ReframeTarget | undefined,
  opts: AnalyzeOptions,
): Promise<{ track: ReframeTrack; file: string; name: string; cached: boolean }> {
  const tag = reframeTagFor(info, target);
  const cached = await findReframeTrack(projectDir, tag, range);
  if (cached) {
    try {
      const track = await readReframeTrack(cached.file);
      if (track.version === REFRAME_TRACK_VERSION) {
        opts.onProgress?.(1);
        return { track, ...cached, cached: true };
      }
    } catch {
      /* damaged: made again below */
    }
  }
  const detect = detectorOf(opts);
  const p = (f: number) => opts.onProgress?.(Math.max(0, Math.min(1, f)));
  const start = Math.max(0, range.start);
  const len = Math.max(0, range.end - start);
  const rate = analysisFps(info);
  const total = Math.max(1, Math.ceil(len * rate - 1e-6));
  const s = analysisSize(info.width, info.height);
  const bytes = 3 * s.width * s.height;
  p(0);

  const dec = ffmpegProcess(
    ["-ss", String(start), "-t", String(len), "-i", info.path, "-an", "-sn", "-vf", `${colourFilters(info)}${frameGrid(rate)},scale=${s.width}:${s.height}:flags=bilinear,format=rgb24`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
    opts.signal,
  );
  const found: ReframeFrame[] = [];
  const hists: Float64Array[] = [];
  const times: number[] = [];
  let count = 0;
  for await (const fr of frames(dec.child.stdout, bytes)) {
    opts.signal?.throwIfAborted();
    const time = Math.round((start + count / rate) * 10000) / 10000;
    const rgb = new Uint8Array(fr.buffer, fr.byteOffset, fr.length);
    hists.push(frameHistogram(rgb, s.width, s.height));
    times.push(time);
    found.push({ t: time, boxes: (await detect(rgb, s.width, s.height, time)).map((b) => [...clampBox(b), b[4]]) });
    count++;
    p((count / total) * 0.97);
  }
  await dec.done;
  opts.signal?.throwIfAborted();
  if (!count) throw new Error(t("reframe.noFrames"));

  // Found between two analysed frames (0.1 s apart): moved to the first frame of the new shot.
  const cuts: number[] = [];
  for (const cut of findCuts(times, hists)) {
    opts.signal?.throwIfAborted();
    const i = times.indexOf(cut);
    cuts.push(i > 0 ? await refineCut(info, times[i - 1], cut, opts.signal) : cut);
  }
  opts.signal?.throwIfAborted();
  const follow = followSubject(found, cuts, target, { fps: rate });
  const track: ReframeTrack = {
    version: REFRAME_TRACK_VERSION,
    source: { width: info.width, height: info.height },
    range: { start, end: start + len },
    fps: rate,
    samples: follow.samples,
    cuts,
    ...(target ? { target: { t: target.t, box: clampBox(target.box) }, targetFound: follow.targetFound } : {}),
    crowded: crowdedFraction(found),
  };
  const dir = reframeFolder(projectDir);
  await mkdir(dir, { recursive: true });
  const name = reframeTrackName(tag, track.range);
  const file = path.join(dir, name);
  const tmp = path.join(dir, `work-${process.pid}-${randomUUID().slice(0, 8)}.tmp`);
  try {
    await writeFile(tmp, JSON.stringify(track));
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
  p(1);
  return { track, file, name, cached: false };
}
