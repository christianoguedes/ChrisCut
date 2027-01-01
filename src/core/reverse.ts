/**
 * Reversed copies of a video (clips played in reverse): the frames of a range of the source,
 * put on the grid of its steady rate (`steadyFps`), last first.
 *
 * Grid frame m stands for the source interval (m·d, (m+1)·d] (d = 1/rate): a clip played in
 * reverse shows it while its source time runs down through that interval. File frame j of a
 * copy of the grid frames lo..hi is grid frame hi − j, at time j·d.
 *
 * ffmpeg's `reverse`/`areverse` keep everything they reverse in memory, and one ffmpeg run
 * with several inputs reads them all at once: so each chunk of at most `chunkFrames` frames
 * is reversed by its own run into a segment, and the segments are joined (last chunk first)
 * by the concat demuxer without encoding again. Memory stays bounded whatever the length.
 *
 * - The render: a lossless copy (FFV1, the source's pixel format and colour tags) of the
 *   frames the clip plays, read like a forward input (render.ts → `reversedInput`).
 * - The preview: the stretch of the proxy a clip plays (and a margin around it) reversed,
 *   with its sound (src/server/reversed.ts); the preview plays it forwards at element time
 *   D − p for source time p (D = (hi + 1) · d).
 *
 * Node only.
 */
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "./ffmpeg.js";
import { encoderThreadArgs, ffmpegGlobalThreadArgs, type PerformanceMode } from "./performance.js";
import { chunkFrames, fpsFraction, fpsValue } from "./timeline.js";

/** Seconds a chunk's input is opened before its first frame (a seek lands on a keyframe before it). */
const SEEK_LEAD = 0.5;
/** Frames are taken as starting this much earlier (as the render's forward inputs). */
const FRAME_SLACK = 1e-4;
const f = (n: number) => Number(n.toFixed(6)).toString();

export interface ReverseOptions {
  /** Grid frames copied, lo..hi (both included). */
  lo: number;
  hi: number;
  /** The grid's rate (`steadyFps` of the source). */
  rate: number;
  width: number;
  height: number;
  /** "lossless": FFV1 in Matroska, picture only (the render). "preview": H.264 like the proxies, with the sound reversed (AAC, MP4). */
  kind: "lossless" | "preview";
  /** The source has sound (preview only). */
  audio?: boolean;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  performance?: PerformanceMode;
}

/**
 * Writes `output`: the grid frames lo..hi of `input`, last first (always exactly hi − lo + 1
 * frames: past the file's end the last frame is held, so file frame j is always grid frame hi − j).
 */
export async function makeReversed(input: string, output: string, o: ReverseOptions): Promise<void> {
  input = path.resolve(input);
  output = path.resolve(output);
  const d = 1 / fpsValue(o.rate);
  const per = chunkFrames(o.width, o.height);
  const parts = `${output}.parts-${process.pid}`;
  await rm(parts, { recursive: true, force: true });
  await mkdir(parts, { recursive: true });
  const sound = o.kind === "preview" && !!o.audio;
  const ext = o.kind === "lossless" ? ".mkv" : ".mov";
  const names: string[] = [];
  const total = o.hi - o.lo + 1;
  try {
    // From the top: the first segment holds the last frames, so the segments join in order.
    let done = 0;
    for (let b = o.hi + 1, i = 0; b > o.lo; b -= per, i++) {
      const a = Math.max(o.lo, b - per);
      const n = b - a;
      const g = a * d;
      const ss = Math.max(0, g - SEEK_LEAD);
      const name = `p${String(i).padStart(5, "0")}${ext}`;
      const video =
        // Held at 0: the file's first frame would start a hair before it with nothing earlier, and `fps` would drop it.
        `setpts='max(0,PTS-${f(g - ss + FRAME_SLACK)}/TB)',fps=${fpsFraction(o.rate)}:start_time=0:round=up,` +
        // Exactly n frames: past the end of the file the last one is held.
        `tpad=stop_mode=clone:stop=${n},trim=end_frame=${n},setpts=PTS-STARTPTS,reverse`;
      await runFfmpeg(
        [
          ...ffmpegGlobalThreadArgs(o.performance, false),
          "-ss", f(ss), "-t", f((n + 1) * d + (g - ss)), "-i", input,
          "-map", "0:v:0",
          ...(sound ? ["-map", "0:a:0"] : []),
          "-vf", video,
          ...(o.kind === "lossless"
            ? ["-c:v", "ffv1", "-level", "3", "-slices", "4", "-g", "1"]
            : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-g", "10", "-keyint_min", "10", "-sc_threshold", "0", "-bf", "0", "-r", fpsFraction(o.rate)]),
          ...encoderThreadArgs(o.performance),
          ...(sound
            ? ["-af", `atrim=start=${f(g - ss)},asetpts=PTS-STARTPTS,apad=whole_dur=${f(n * d)},atrim=duration=${f(n * d)},areverse`, "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2"]
            : []),
          "-map_metadata", "-1",
          name,
        ],
        { cwd: parts, signal: o.signal, lowPriority: o.performance === "balanced" },
      );
      names.push(name);
      done += n;
      o.onProgress?.(Math.min(0.99, done / total));
    }
    const list = names.map((n, i) => `file '${n}'\nduration ${f((i === names.length - 1 ? lastChunk(total, per) : per) * d)}`).join("\n");
    await writeFile(path.join(parts, "list.txt"), `ffconcat version 1.0\n${list}\n`, "utf8");
    const joined = `joined${path.extname(output)}`;
    await runFfmpeg(
      [
        "-f", "concat", "-safe", "0", "-i", "list.txt",
        "-map", "0:v:0", "-c:v", "copy",
        ...(sound ? ["-map", "0:a:0", "-c:a", "aac", "-b:a", "128k"] : []),
        ...(o.kind === "preview" ? ["-movflags", "+faststart"] : []),
        joined,
      ],
      { cwd: parts, signal: o.signal },
    );
    await rename(path.join(parts, joined), output);
    o.onProgress?.(1);
  } finally {
    await rm(parts, { recursive: true, force: true });
  }
}

/** Frames of the last segment (the lowest chunk). */
function lastChunk(total: number, per: number): number {
  return total - per * Math.floor((total - 1) / per);
}

/** Leftover segment folders of runs that never finished (a crash): removed. */
export async function pruneReverseParts(dir: string): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const n of names) if (/\.parts-\d+$/.test(n)) await rm(path.join(dir, n), { recursive: true, force: true });
}
