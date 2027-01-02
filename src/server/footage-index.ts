/**
 * Footage search, the index of one file (Node only: ffmpeg, ONNX Runtime).
 *
 * A file is read at one frame per second: `fps=1:round=up` gives, for second
 * n, the frame shown at n (the last one at or before it), so sample n is the
 * moment n. Each frame is turned into RGB first and then squashed to 256×256
 * with the bilinear scaler, the model's own preprocessing (PIL's bilinear,
 * x/127.5 - 1). Measured on 13 frames of a 1080p video against that reference
 * (embedding cosine): RGB then bilinear 0.9997 on average (lowest 0.9993);
 * scaling the YUV picture and converting after is worse (0.991, lowest 0.960),
 * and so are bicubic (0.985), area (0.981) and lanczos (0.980).
 *
 * The frames come from the file's proxy when it exists (720p, a keyframe
 * every 10 frames: only keyframes are decoded, which is many times faster and
 * already tone mapped), else from the original. They go through the vision
 * tower in small batches, with at most half the cores, and the task gives way
 * between batches (`turn`): when the background lane holds for more than a
 * moment the reader is closed (no file stays open while the app waits) and
 * opened again at the next second when work resumes.
 *
 * The index (src/core/footage-search.ts) is written to
 * `.chris-cache/<footage index>/<file fingerprint>.ccfi`, also while it is
 * being made (every few batches, and when the work is interrupted): a closed
 * app, a paused lane or a canceled task continues from the last sample
 * instead of starting over, and a search already reads what is there. The
 * fingerprint is of the file's content (file-fingerprint.ts), so a renamed or
 * moved file keeps its index.
 *
 * The embedder is injectable (`FootageEmbedder`): tests pass a fake one and
 * never load the real model.
 */
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { isHdrTransfer, toneMapFilters, untaggedAsBt709 } from "../core/color.js";
import { ffmpegPath } from "../core/ffmpeg.js";
import { appendSamples, decodeIndex, decodeIndexHeader, emptyIndex, encodeIndex, FOOTAGE_INTERVAL, type FootageIndex, type FootageIndexHeader } from "../core/footage-search.js";
import { cpuCount, lowerPriority } from "../core/performance.js";
import type { MediaInfo } from "../core/probe.js";
import { CACHE_DIR, proxyPath } from "../core/proxy.js";
import { SentencePieceBpe, SIGLIP_TEXT_LENGTH, siglipTokens } from "../core/siglip-tokenizer.js";
import { t } from "../i18n/index.js";
import type { FootageModelFiles } from "./footage-model.js";
import { localizedPath } from "./localized-paths.js";

/** Changes when the model or the way frames are read changes (older indexes are then made again). */
export const FOOTAGE_MODEL_VERSION = "siglip2-base-patch16-256-fp16/1";
/** The model's input side (px) and its embedding's length. */
export const FOOTAGE_SIZE = 256;
export const FOOTAGE_DIM = 768;
/**
 * Frames per run of the vision tower. One: onnxruntime-node runs a batch on the
 * thread that called it (the server's, which is the desktop app's main process),
 * so a run is as long as the app stops answering; a frame is a few tenths of a
 * second, a batch of 4 was over a second. Per frame it costs about the same.
 */
export const FOOTAGE_BATCH = 1;
/** A partial index is written every this many batches. */
export const FOOTAGE_SAVE_EVERY = 32;
/** A lane that holds longer than this (ms) gets its reader closed. */
const HOLD_MS = 1500;

const FRAME_BYTES = FOOTAGE_SIZE * FOOTAGE_SIZE * 3;

/** Turns pictures and texts into vectors of the same space. */
export interface FootageEmbedder {
  /** Numbers per vector. */
  dim: number;
  /** `count` frames, RGB24, 256×256, one after the other → `count × dim` numbers (any length: the index normalises). */
  images(rgb: Uint8Array, count: number): Promise<Float32Array>;
  /** A query's vector. */
  text(query: string): Promise<Float32Array>;
  /** Frees the text side (about 1.2 GB with the real model) after some idle minutes. */
  releaseText?(): void | Promise<void>;
  /** Frees the picture side (about 0.6 GB) when nothing is left to index. */
  releaseImages?(): void | Promise<void>;
}

/** Threads the model and the decoder may use: at most half the cores (playback must not stutter), at most 4. */
export function footageThreads(cpus = cpuCount()): number {
  return Math.max(1, Math.min(4, Math.floor(cpus / 2)));
}

// ---------------------------------------------------------------------------
// The cache

/** `.chris-cache/<footage index>` of a project, in whatever language it was made. */
export function footageFolder(projectDir: string): string {
  return localizedPath(path.join(projectDir, CACHE_DIR), "footageIndex");
}

/** The index file of a media file's fingerprint. */
export function footageIndexFile(projectDir: string, fingerprint: string): string {
  return path.join(footageFolder(projectDir), `${fingerprint}.ccfi`);
}

/** The stored index (complete or partial) made with today's model; null when there is none. */
export async function readFootageIndex(file: string): Promise<FootageIndex | null> {
  const bytes = await readFile(file).catch(() => null);
  const index = bytes && decodeIndex(bytes);
  return index && index.model === FOOTAGE_MODEL_VERSION ? index : null;
}

/** What a stored index holds, from its first bytes only (null: none, or not made with today's model, or cut short). */
export async function readFootageHeader(file: string): Promise<FootageIndexHeader | null> {
  const fh = await open(file, "r").catch(() => null);
  if (!fh) return null;
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const head = decodeIndexHeader(buf.subarray(0, bytesRead));
    return head && head.model === FOOTAGE_MODEL_VERSION && (await fh.stat()).size === head.bytes ? head : null;
  } finally {
    await fh.close();
  }
}

async function writeFootageIndex(file: string, index: FootageIndex): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeFile(tmp, encodeIndex(index));
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Frames

/** Files the index covers: videos, photos and animations (from their render; not sound). */
export function canIndex(info: MediaInfo | undefined): info is MediaInfo {
  return !!info && (info.kind === "video" || info.kind === "image") && info.width > 0 && info.height > 0;
}

/**
 * The file whose pictures are indexed: an animation's render (made by the editor
 * when it is idle; a new version of the animation is a new render, so a new index),
 * else the file itself.
 */
export function indexedFile(projectDir: string, info: MediaInfo): string {
  return info.hyperframes ? proxyPath(projectDir, info) : info.path;
}

/** It can be read now: an animation only once its render exists. */
export function readyToIndex(projectDir: string, info: MediaInfo | undefined): info is MediaInfo {
  return canIndex(info) && (!info.hyperframes || existsSync(proxyPath(projectDir, info)));
}

/** Where a file's frames are read from. */
export interface FrameSource {
  file: string;
  image: boolean;
  /** Decode only keyframes (our proxy: one every 10 frames). */
  keyframes: boolean;
  /** The colour part of the filter graph (ends with a comma, or empty). */
  colour: string;
  /** Seconds of the file (0: a photo). */
  duration: number;
}

export function frameSource(projectDir: string, info: MediaInfo): FrameSource {
  if (info.kind === "image") return { file: info.path, image: true, keyframes: false, colour: "", duration: 0 };
  // An animation: its render (WebM, every frame decoded: its keyframes are few), drawn in BT.709 by the browser.
  if (info.hyperframes) return { file: proxyPath(projectDir, info), image: false, keyframes: false, colour: untaggedAsBt709("bt709"), duration: info.duration };
  const tone = isHdrTransfer(info.transfer) ? `${toneMapFilters(info.transfer)},` : "";
  const proxy = proxyPath(projectDir, info);
  // The proxy of an HDR file is already tone mapped and tagged BT.709; any other keeps its source's tags.
  if (existsSync(proxy)) return { file: proxy, image: false, keyframes: true, colour: untaggedAsBt709(tone ? "bt709" : info.colorSpace), duration: info.duration };
  return { file: info.path, image: false, keyframes: false, colour: `${untaggedAsBt709(info.colorSpace)}${tone}`, duration: info.duration };
}

/** The picture as the model wants it: RGB first, then squashed with the bilinear scaler (see the top of this file). */
const MODEL_PICTURE = `format=rgb24,scale=${FOOTAGE_SIZE}:${FOOTAGE_SIZE}:flags=bilinear`;

type Child = ChildProcessByStdio<null, Readable, Readable>;

export function ffmpegProcess(args: string[], signal?: AbortSignal): { child: Child; done: Promise<void> } {
  const child = spawn(ffmpegPath(), ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", ...args], { windowsHide: true, signal, stdio: ["ignore", "pipe", "pipe"] });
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
 * A file's frames from second `from` on, one per second, each 256×256 RGB24 (or
 * `picture` → `bytes` per frame: the text on screen reads them larger): pulled
 * one at a time, closed at any moment.
 */
export class FrameReader {
  private readonly proc: { child: Child; done: Promise<void> };
  private readonly it: AsyncIterator<Buffer>;
  private parts: Buffer[] = [];
  private have = 0;
  private ended = false;

  private readonly bytes: number;

  constructor(src: FrameSource, from: number, signal?: AbortSignal, shape: { picture: string; bytes: number } = { picture: MODEL_PICTURE, bytes: FRAME_BYTES }) {
    this.bytes = shape.bytes;
    const picture = shape.picture;
    const args = src.image
      ? ["-i", src.file, "-frames:v", "1", "-an", "-sn", "-vf", `${src.colour}${picture}`]
      : [
          "-threads", String(footageThreads()),
          ...(src.keyframes ? ["-skip_frame", "nokey"] : []),
          ...(from > 0 ? ["-ss", String(from)] : []),
          "-i", src.file, "-an", "-sn",
          "-vf", `fps=${1 / FOOTAGE_INTERVAL}:round=up,${src.colour}${picture}`,
        ];
    this.proc = ffmpegProcess([...args, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], signal);
    this.it = (this.proc.child.stdout as AsyncIterable<Buffer>)[Symbol.asyncIterator]();
  }

  /** The next frame (a copy), or null at the end of the file. Throws when ffmpeg failed or was stopped. */
  async next(): Promise<Buffer | null> {
    const FRAME_BYTES = this.bytes;
    while (this.have < FRAME_BYTES && !this.ended) {
      const r = await this.it.next();
      if (r.done) this.ended = true;
      else {
        this.parts.push(r.value);
        this.have += r.value.length;
      }
    }
    if (this.have < FRAME_BYTES) {
      await this.proc.done;
      return null;
    }
    const all = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts);
    const frame = Buffer.from(all.subarray(0, FRAME_BYTES));
    const rest = all.subarray(FRAME_BYTES);
    this.parts = rest.length ? [rest] : [];
    this.have = rest.length;
    return frame;
  }

  close(): void {
    this.ended = true;
    this.proc.child.stdout.destroy();
    this.proc.child.kill();
  }
}

/** One frame of a file at `time` (seconds), as the model wants it. */
export async function readModelFrame(src: FrameSource, time: number, signal?: AbortSignal): Promise<Buffer> {
  const at = src.image ? 0 : Math.max(0, Math.min(time, Math.max(0, src.duration - 0.05)));
  const proc = ffmpegProcess(
    [...(src.image ? [] : ["-ss", String(at)]), "-i", src.file, "-frames:v", "1", "-an", "-sn", "-vf", `${src.colour}${MODEL_PICTURE}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
    signal,
  );
  const chunks: Buffer[] = [];
  for await (const c of proc.child.stdout as AsyncIterable<Buffer>) chunks.push(c);
  await proc.done;
  const out = Buffer.concat(chunks);
  if (out.length < FRAME_BYTES) throw new Error(t("footage.noFrames"));
  return out.subarray(0, FRAME_BYTES);
}

/**
 * A small JPEG of a file at `time` (a search result's picture): at most `side` px on its longer side.
 * A file's sound often runs a little past its last picture (its length is the longer of the two), so a time
 * near the end may hold no frame: the picture is then the last one before it.
 */
export async function thumbJpeg(src: FrameSource, time: number, side = 320, signal?: AbortSignal): Promise<Buffer> {
  const at = src.image ? 0 : Math.max(0, Math.min(time, Math.max(0, src.duration - 0.05)));
  const scale = `scale=w='if(gte(iw,ih),min(iw,${side}),-2)':h='if(gte(iw,ih),-2,min(ih,${side}))':flags=bicubic:out_range=full,format=yuv420p`;
  const tries = src.image ? [0] : [...new Set([at, Math.max(0, at - 0.5), Math.max(0, at - 2), 0])];
  for (const second of tries) {
    const proc = ffmpegProcess(
      [
        ...(src.image ? [] : ["-ss", String(second)]),
        "-i", src.file, "-frames:v", "1", "-an", "-sn",
        "-vf", `${src.colour}${scale}`,
        "-color_range", "pc", "-strict", "unofficial", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "pipe:1",
      ],
      signal,
    );
    const chunks: Buffer[] = [];
    for await (const c of proc.child.stdout as AsyncIterable<Buffer>) chunks.push(c);
    await proc.done;
    const out = Buffer.concat(chunks);
    if (out.length) return out;
    signal?.throwIfAborted();
  }
  throw new Error(t("footage.noFrames"));
}

// ---------------------------------------------------------------------------
// Indexing

export interface IndexRun {
  /** The index file (footageIndexFile). */
  file: string;
  source: FrameSource;
  embedder: FootageEmbedder;
  signal?: AbortSignal;
  /** Called between batches: waits while the work must hold, throws when it was canceled. */
  turn?: () => Promise<void>;
  /** The fraction done and the seconds of the file indexed so far. */
  onProgress?: (fraction: number, seconds: number) => void;
  batch?: number;
  saveEvery?: number;
}

/** Samples a file will have: one per second from 0 (a photo: one). */
export function expectedSamples(duration: number): number {
  return duration > 0 ? Math.max(1, Math.ceil(duration / FOOTAGE_INTERVAL - 1e-6)) : 1;
}

/**
 * Makes (or finishes) the index of a file and returns it, complete. What is
 * already in the index file is kept and the work goes on from there.
 */
export async function indexMedia(o: IndexRun): Promise<FootageIndex> {
  const { source, embedder } = o;
  const batch = Math.max(1, o.batch ?? FOOTAGE_BATCH);
  const saveEvery = Math.max(1, o.saveEvery ?? FOOTAGE_SAVE_EVERY);
  const expected = expectedSamples(source.duration);
  let index = await readFootageIndex(o.file);
  if (index && (index.dim !== embedder.dim || Math.abs(index.duration - source.duration) > 0.5)) index = null;
  if (index?.complete) return index;
  index ??= emptyIndex(FOOTAGE_MODEL_VERSION, embedder.dim, source.duration);
  let dirty = false;
  const save = async () => {
    if (!dirty) return;
    dirty = false;
    await writeFootageIndex(o.file, index!);
  };
  const report = () => o.onProgress?.(Math.min(1, index!.times.length / expected), Math.min(source.duration, index!.times.length * FOOTAGE_INTERVAL));
  let reader: FrameReader | null = null;
  try {
    report();
    for (let batches = 0; ; batches++) {
      if (o.turn) {
        // Give way. A hold that lasts closes the reader: nothing stays open while the app waits.
        const turn = o.turn();
        let waited: NodeJS.Timeout | undefined;
        const held = await Promise.race([turn.then(() => false), new Promise<boolean>((r) => (waited = setTimeout(() => r(true), HOLD_MS)))]);
        clearTimeout(waited);
        if (held) {
          reader?.close();
          reader = null;
          await save();
          await turn;
        }
      }
      o.signal?.throwIfAborted();
      const count: number = index.times.length;
      reader ??= new FrameReader(source, count * FOOTAGE_INTERVAL, o.signal);
      const frames: Buffer[] = [];
      while (frames.length < batch) {
        const f = await reader.next();
        if (!f) break;
        frames.push(f);
      }
      o.signal?.throwIfAborted();
      if (frames.length) {
        const vectors = await embedder.images(frames.length === 1 ? frames[0] : Buffer.concat(frames), frames.length);
        o.signal?.throwIfAborted();
        index = appendSamples(index, frames.map((_, i) => (count + i) * FOOTAGE_INTERVAL), vectors);
        dirty = true;
        report();
      }
      if (frames.length < batch) break;
      if ((batches + 1) % saveEvery === 0) await save();
    }
    if (!index.times.length) throw new Error(t("footage.noFrames"));
    index = { ...index, complete: true };
    dirty = true;
    await save();
    return index;
  } catch (e) {
    // Interrupted (the app closes, the task was canceled) or failed half way: what was done is kept.
    await save().catch(() => {});
    throw e;
  } finally {
    reader?.close();
  }
}

// ---------------------------------------------------------------------------
// SigLIP 2

export type Ort = typeof import("onnxruntime-node");
type Session = import("onnxruntime-node").InferenceSession;

export async function loadOrt(): Promise<Ort> {
  try {
    const mod = (await import("onnxruntime-node")) as Ort & { default?: Ort };
    return mod.InferenceSession ? mod : mod.default!;
  } catch (e) {
    throw new Error(t("footage.noRuntime", { message: String((e as Error).message).slice(0, 300) }));
  }
}

/**
 * The real embedder: the model's three files (footage-model.ts). Each tower
 * is loaded when first used and can be released; they run on the processor
 * with `threads` threads (the graphics card's providers were not measured
 * with this model).
 */
export function siglipEmbedder(files: FootageModelFiles, opts: { threads?: number } = {}): FootageEmbedder {
  const threads = opts.threads ?? footageThreads();
  let vision: Promise<{ ort: Ort; session: Session }> | null = null;
  let text: Promise<{ ort: Ort; session: Session; tokenizer: SentencePieceBpe }> | null = null;
  const create = async (file: string) => {
    if (!existsSync(file)) throw new Error(t("footage.modelMissing"));
    const ort = await loadOrt();
    try {
      return { ort, session: await ort.InferenceSession.create(file, { executionProviders: ["cpu"], intraOpNumThreads: threads, interOpNumThreads: 1 }) };
    } catch (e) {
      throw new Error(t("footage.noRuntime", { message: String((e as Error).message).slice(0, 300) }));
    }
  };
  /** The pooled embedding of a run: `pooler_output` (the other output is the token grid). */
  const pooled = (session: Session, res: Record<string, import("onnxruntime-node").Tensor>) => res[session.outputNames.includes("pooler_output") ? "pooler_output" : session.outputNames[session.outputNames.length - 1]];
  const release = async (p: Promise<{ session: Session }> | null) => {
    await p?.then((s) => s.session.release()).catch(() => {});
  };
  return {
    dim: FOOTAGE_DIM,
    async images(rgb, count) {
      vision ??= create(files.vision);
      vision.catch(() => (vision = null));
      const { ort, session } = await vision;
      const plane = FOOTAGE_SIZE * FOOTAGE_SIZE;
      // NCHW, x/127.5 - 1.
      const px = new Float32Array(count * 3 * plane);
      for (let f = 0; f < count; f++) {
        const src = f * FRAME_BYTES;
        const dst = f * 3 * plane;
        for (let i = 0; i < plane; i++) {
          px[dst + i] = rgb[src + i * 3] / 127.5 - 1;
          px[dst + plane + i] = rgb[src + i * 3 + 1] / 127.5 - 1;
          px[dst + 2 * plane + i] = rgb[src + i * 3 + 2] / 127.5 - 1;
        }
      }
      const res = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", px, [count, 3, FOOTAGE_SIZE, FOOTAGE_SIZE]) });
      return Float32Array.from(pooled(session, res).data as Float32Array);
    },
    async text(query) {
      text ??= (async () => ({ ...(await create(files.text)), tokenizer: new SentencePieceBpe(await readFile(files.tokenizer)) }))();
      text.catch(() => (text = null));
      const { ort, session, tokenizer } = await text;
      const ids = BigInt64Array.from(siglipTokens(tokenizer, query), (n) => BigInt(n));
      const res = await session.run({ [session.inputNames[0]]: new ort.Tensor("int64", ids, [1, SIGLIP_TEXT_LENGTH]) });
      return Float32Array.from(pooled(session, res).data as Float32Array);
    },
    async releaseText() {
      const p = text;
      text = null;
      await release(p);
    },
    async releaseImages() {
      const p = vision;
      vision = null;
      await release(p);
    },
  };
}
