/**
 * The visual log's pictures (Node only, ffmpeg): where the shots of a video
 * change, and the contact sheets an assistant looks at.
 *
 * - `shotChanges`: ffmpeg's `scene` score on a small copy of the picture, read
 *   a stretch at a time (so a long file reports progress and can give way).
 * - `renderSheet`: the frames of one sheet (src/core/visual-log.ts plans which),
 *   read one by one with a seek, laid out here in a 3×3 grid, each with its
 *   label (scene index and time) drawn with a small built-in bitmap font, and
 *   encoded as a JPEG about 1280 px wide. Drawing the label here, not with
 *   ffmpeg's `drawtext`, needs no font file, no path inside a filter graph and
 *   no ffmpeg built with freetype: it is the same on Windows, Mac and Linux.
 * - `imageSheet`: an image is one frame, as it is.
 */
import { spawn } from "node:child_process";
import { isHdrTransfer, toneMapFilters, untaggedAsBt709 } from "../core/color.js";
import { ffmpegPath } from "../core/ffmpeg.js";
import { cpuCount, lowerPriority } from "../core/performance.js";
import type { MediaInfo } from "../core/probe.js";
import { cellLabel, SHEET_COLUMNS, type SheetCell } from "../core/visual-log.js";

/** `scene` score (0–1) above which two frames are different shots. */
export const SHOT_THRESHOLD = 0.3;
/** Shots are looked for a stretch of this many seconds at a time. */
const DETECT_CHUNK = 300;
/** Width of a contact sheet (px). */
export const SHEET_WIDTH = 1280;
const GAP = 4;
const BACKGROUND = [22, 23, 26] as const;
/** Largest side of an image's own sheet. */
const IMAGE_SIDE = 1280;

export interface PictureSource {
  /** The file ffmpeg reads (the proxy when there is one: small, tone mapped, a keyframe every few frames). */
  file: string;
  /** Colour filters for that file ("" or filters ending in a comma). */
  colour: string;
  /** Display size of the picture (rotation applied). */
  width: number;
  height: number;
  duration: number;
  image: boolean;
}

/** How the original file is read: untagged video as BT.709, HDR tone mapped (as the proxy and the render do). */
export function colourFilters(info: Pick<MediaInfo, "colorSpace" | "transfer">): string {
  return `${untaggedAsBt709(info.colorSpace)}${isHdrTransfer(info.transfer) ? `${toneMapFilters(info.transfer)},` : ""}`;
}

interface Run {
  stdout: Buffer;
  stderr: string;
}

/** Runs ffmpeg at a low priority; resolves with what it wrote (rejects on a non-zero exit). */
function ffmpeg(args: string[], o: { signal?: AbortSignal; stdin?: Buffer; logLevel?: string; onStderr?: (text: string) => void } = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), ["-hide_banner", "-nostdin", "-nostats", "-loglevel", o.logLevel ?? "error", "-y", ...args], {
      windowsHide: true,
      signal: o.signal,
      stdio: [o.stdin ? "pipe" : "ignore", "pipe", "pipe"],
    });
    lowerPriority(child.pid);
    const out: Buffer[] = [];
    let err = "";
    child.stdout!.on("data", (d: Buffer) => out.push(d));
    child.stderr!.on("data", (d: Buffer) => {
      const s = d.toString();
      o.onStderr?.(s);
      err = (err + s).slice(-4000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: err });
      else reject(new Error(`ffmpeg exited with code ${code}: ${err.trim().split(/\r?\n/).slice(-4).join(" ")}`));
    });
    if (o.stdin) {
      child.stdin!.on("error", () => {});
      child.stdin!.end(o.stdin);
    }
  });
}

export interface ShotOptions {
  threshold?: number;
  signal?: AbortSignal;
  /** Called between stretches: waits while the work must hold (the background lane). */
  turn?: () => Promise<void>;
  progress?: (fraction: number) => void;
}

/** The times (s) where the shot changes. */
export async function shotChanges(src: PictureSource, o: ShotOptions = {}): Promise<number[]> {
  if (src.image || !(src.duration > 0)) return [];
  const threshold = o.threshold ?? SHOT_THRESHOLD;
  const cuts: number[] = [];
  for (let from = 0; from < src.duration; from += DETECT_CHUNK) {
    await o.turn?.();
    // One second before the stretch, so a cut on its first frame has a frame to differ from.
    const seek = Math.max(0, from - 1);
    const length = Math.min(src.duration, from + DETECT_CHUNK) - seek;
    let buf = "";
    const found: number[] = [];
    const read = (text: string) => {
      buf += text;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const m = /showinfo.*\bpts_time:\s*(-?[\d.]+)/.exec(line);
        if (m) found.push(seek + Number(m[1]));
      }
    };
    await ffmpeg(
      [
        "-ss", seek.toFixed(3), "-t", length.toFixed(3), "-i", src.file, "-map", "0:v:0", "-an", "-sn", "-dn",
        "-vf", `scale=160:-2:flags=fast_bilinear,select='gt(scene,${threshold})',showinfo`,
        "-f", "null", "-",
      ],
      { signal: o.signal, logLevel: "info", onStderr: read },
    );
    read("\n");
    for (const t of found) if (Number.isFinite(t) && t >= from && t < src.duration) cuts.push(Math.round(t * 1000) / 1000);
    o.progress?.(Math.min(1, (from + DETECT_CHUNK) / src.duration));
  }
  return [...new Set(cuts)].sort((a, b) => a - b);
}

// ------------------------------------------------------------------ the label's font

/** 5×7 glyphs of what a cell's label is written with (`cellLabel`: "#12 65.3s"). */
const GLYPHS: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  "#": ["01010", "01010", "11111", "01010", "11111", "01010", "01010"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ":": ["00000", "01100", "01100", "00000", "01100", "01100", "00000"],
  s: ["00000", "00000", "01111", "10000", "01110", "00001", "11110"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};
const FONT_SCALE = 3;
const GLYPH_W = 5 * FONT_SCALE;
const GLYPH_H = 7 * FONT_SCALE;
const ADVANCE = GLYPH_W + FONT_SCALE;
const LABEL_PAD = 5;

/** A frame buffer (RGB24). */
export interface Canvas {
  data: Buffer;
  width: number;
  height: number;
}

export function fill(c: Canvas, x0: number, y0: number, w: number, h: number, rgb: readonly [number, number, number]): void {
  const x1 = Math.min(c.width, x0 + w);
  const y1 = Math.min(c.height, y0 + h);
  for (let y = Math.max(0, y0); y < y1; y++) {
    let p = (y * c.width + Math.max(0, x0)) * 3;
    for (let x = Math.max(0, x0); x < x1; x++) {
      c.data[p++] = rgb[0];
      c.data[p++] = rgb[1];
      c.data[p++] = rgb[2];
    }
  }
}

/** White text on a black box, its top left corner at (x, y). */
export function drawLabel(c: Canvas, x: number, y: number, text: string): void {
  const chars = [...text].filter((ch) => GLYPHS[ch]);
  fill(c, x, y, chars.length * ADVANCE - FONT_SCALE + LABEL_PAD * 2, GLYPH_H + LABEL_PAD * 2, [0, 0, 0]);
  chars.forEach((ch, i) => {
    const g = GLYPHS[ch];
    for (let row = 0; row < 7; row++)
      for (let col = 0; col < 5; col++)
        if (g[row][col] === "1") fill(c, x + LABEL_PAD + i * ADVANCE + col * FONT_SCALE, y + LABEL_PAD + row * FONT_SCALE, FONT_SCALE, FONT_SCALE, [255, 255, 255]);
  });
}

// ------------------------------------------------------------------ contact sheets

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Size of a sheet with `cells` frames of a picture of this shape, and of each cell. */
export function sheetLayout(width: number, height: number, cells: number): { width: number; height: number; cellW: number; cellH: number; rows: number } {
  const cellW = Math.floor((SHEET_WIDTH - GAP * (SHEET_COLUMNS - 1)) / SHEET_COLUMNS);
  const aspect = width > 0 && height > 0 ? height / width : 9 / 16;
  // A tall picture (a phone's) keeps cells of at most 3:4: the frame is fitted inside.
  const cellH = even(Math.max(120, Math.min(cellW * aspect, (cellW * 4) / 3)));
  const rows = Math.max(1, Math.ceil(cells / SHEET_COLUMNS));
  return { width: cellW * SHEET_COLUMNS + GAP * (SHEET_COLUMNS - 1), height: rows * cellH + GAP * (rows - 1), cellW, cellH, rows };
}

/** One frame at `time`, fitted in w×h (black bars), RGB24; null when the file has no picture there. */
async function frameAt(src: PictureSource, time: number, w: number, h: number, signal?: AbortSignal): Promise<Buffer | null> {
  const r = await ffmpeg(
    [
      ...(src.image ? [] : ["-ss", Math.max(0, time).toFixed(3)]),
      "-i", src.file, "-map", "0:v:0", "-frames:v", "1", "-an", "-sn", "-dn",
      "-vf", `${src.colour}scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=bilinear,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,format=rgb24`,
      "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
    ],
    { signal },
  ).catch((e) => {
    if (signal?.aborted) throw e;
    return null;
  });
  return r && r.stdout.length >= w * h * 3 ? r.stdout.subarray(0, w * h * 3) : null;
}

/** RGB24 → JPEG. */
export async function jpeg(c: Canvas, signal?: AbortSignal): Promise<Buffer> {
  const r = await ffmpeg(
    [
      "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", `${c.width}x${c.height}`, "-i", "pipe:0", "-frames:v", "1",
      "-vf", "scale=out_range=full:out_color_matrix=bt601,format=yuv420p",
      "-color_range", "pc", "-strict", "unofficial", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "pipe:1",
    ],
    { signal, stdin: c.data },
  );
  if (!r.stdout.length) throw new Error("ffmpeg wrote no picture");
  return r.stdout;
}

/**
 * One contact sheet as a JPEG: the cells' frames in a grid of three columns,
 * each labelled with its scene and time. `frames` is how many of them could be
 * read (a cell whose frame is missing stays dark, with its label).
 */
export async function renderSheet(src: PictureSource, cells: SheetCell[], signal?: AbortSignal): Promise<{ jpeg: Buffer; width: number; height: number; frames: number }> {
  const L = sheetLayout(src.width, src.height, cells.length);
  const canvas: Canvas = { data: Buffer.alloc(L.width * L.height * 3), width: L.width, height: L.height };
  fill(canvas, 0, 0, L.width, L.height, BACKGROUND);
  let frames = 0;
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= cells.length) return;
      const cell = cells[i];
      // A frame the seek cannot give (the last instants of some files): a little earlier.
      const rgb = (await frameAt(src, cell.time, L.cellW, L.cellH, signal)) ?? (cell.time > 0.3 ? await frameAt(src, cell.time - 0.3, L.cellW, L.cellH, signal) : null);
      const x = (i % SHEET_COLUMNS) * (L.cellW + GAP);
      const y = Math.floor(i / SHEET_COLUMNS) * (L.cellH + GAP);
      if (rgb) {
        frames++;
        for (let row = 0; row < L.cellH; row++) rgb.copy(canvas.data, ((y + row) * L.width + x) * 3, row * L.cellW * 3, (row + 1) * L.cellW * 3);
      } else fill(canvas, x, y, L.cellW, L.cellH, [0, 0, 0]);
      drawLabel(canvas, x, y, cellLabel(cell));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(3, Math.floor(cpuCount() / 2), cells.length)) }, worker));
  return { jpeg: await jpeg(canvas, signal), width: L.width, height: L.height, frames };
}

/** An image's own sheet: the picture itself, its largest side at most IMAGE_SIDE, no label. */
export async function imageSheet(src: PictureSource, signal?: AbortSignal): Promise<{ jpeg: Buffer; width: number; height: number; frames: number }> {
  const k = Math.min(1, IMAGE_SIDE / Math.max(1, src.width, src.height));
  const width = even(src.width * k);
  const height = even(src.height * k);
  const r = await ffmpeg(
    [
      "-i", src.file, "-map", "0:v:0", "-frames:v", "1", "-an", "-sn",
      "-vf", `${src.colour}scale=${width}:${height}:flags=bicubic:out_range=full,format=yuv420p`,
      "-color_range", "pc", "-strict", "unofficial", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "pipe:1",
    ],
    { signal },
  );
  if (!r.stdout.length) throw new Error("ffmpeg wrote no picture");
  return { jpeg: r.stdout, width, height, frames: 1 };
}
