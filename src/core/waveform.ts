/**
 * Audio waveforms for the timeline: the loudest sample of each 1/50 s, 0..255,
 * cached in <project>/.chris-cache/waveforms/. A HyperFrames animation's
 * waveform is the mix of the sounds inside it, in composition time.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { clampedFades } from "./composition-audio.js";
import { runFfmpeg } from "./ffmpeg.js";
import { limiter } from "./limit.js";
import type { MediaInfo } from "./probe.js";
import { CACHE_DIR } from "./proxy.js";

export const WAVEFORM_RATE = 50;
const SAMPLE_RATE = 2000;

export interface Waveform {
  /** Peaks per second. */
  rate: number;
  /** Base64 of one byte per peak (0..255). */
  peaks: string;
}

function cachePath(projectDir: string, info: Pick<MediaInfo, "path" | "size" | "mtimeMs" | "hyperframes">): string {
  const hf = info.hyperframes ? `|hf${info.hyperframes.key}` : "";
  const hash = createHash("sha1").update(`${info.path}|${info.size}|${Math.round(info.mtimeMs)}|w1${hf}`).digest("hex").slice(0, 16);
  return path.join(projectDir, CACHE_DIR, "waveforms", `${hash}.json`);
}

const running = new Map<string, Promise<Waveform>>();

/**
 * Waveforms are background work: the timeline asks for every file's at once
 * when a project opens, and each one decodes a whole file. Two at a time, at
 * a lower OS priority, so they do not compete with the preview.
 */
export const WAVEFORM_CONCURRENCY = 2;
const slot = limiter(WAVEFORM_CONCURRENCY);
/** Counters for tests: ffmpeg runs started, running now, and the most at once. */
export const waveformStats = { runs: 0, running: 0, peak: 0 };

/** The waveform of a file's first audio stream (null if it has none). */
export async function ensureWaveform(projectDir: string, info: MediaInfo): Promise<Waveform | null> {
  if (!info.hasAudio) return null;
  const file = cachePath(projectDir, info);
  if (existsSync(file)) return JSON.parse(await readFile(file, "utf8")) as Waveform;
  // One run per file, whoever asks (the timeline and the sequence editor may both ask).
  let job = running.get(file);
  if (!job) {
    job = slot(() => compute(info, file)).finally(() => running.delete(file));
    running.set(file, job);
  }
  return job;
}

async function compute(info: MediaInfo, file: string): Promise<Waveform> {
  await mkdir(path.dirname(file), { recursive: true });
  const raw = `${file}.${process.pid}.raw`;
  waveformStats.runs++;
  waveformStats.peak = Math.max(waveformStats.peak, ++waveformStats.running);
  try {
    await runFfmpeg(info.hyperframes ? compositionMixArgs(info, raw) : ["-y", "-i", info.path, "-map", "0:a:0", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "-c:a", "pcm_s16le", raw], { lowPriority: true });
    const pcm = await readFile(raw);
    const per = SAMPLE_RATE / WAVEFORM_RATE;
    const n = Math.ceil(pcm.length / 2 / per);
    const peaks = Buffer.alloc(n);
    for (let i = 0; i < n; i++) {
      let max = 0;
      const end = Math.min(pcm.length / 2, (i + 1) * per);
      for (let j = i * per; j < end; j++) max = Math.max(max, Math.abs(pcm.readInt16LE(j * 2)));
      // Square root: quiet speech stays visible next to loud music.
      peaks[i] = Math.round(Math.sqrt(max / 32768) * 255);
    }
    const w: Waveform = { rate: WAVEFORM_RATE, peaks: peaks.toString("base64") };
    await writeFile(file, JSON.stringify(w));
    return w;
  } finally {
    waveformStats.running--;
    await rm(raw, { force: true });
  }
}

/** ffmpeg arguments that mix an animation's sounds (volume, fades, start) into one mono track of the composition's length. */
function compositionMixArgs(info: MediaInfo, raw: string): string[] {
  const n = (x: number) => Number(x.toFixed(6)).toString();
  const inputs: string[] = [];
  const graph: string[] = [];
  const sounds = info.sounds ?? [];
  sounds.forEach((s, i) => {
    inputs.push(...(s.loop ? ["-stream_loop", "-1"] : []), "-ss", n(s.mediaStart), "-t", n(s.duration * s.rate), "-i", s.file);
    const { fadeIn, fadeOut } = clampedFades(s);
    const parts = [`[${i}:a]asetpts=PTS-STARTPTS`, `aresample=${SAMPLE_RATE}`, "aformat=sample_fmts=fltp:channel_layouts=mono"];
    if (s.rate !== 1) parts.push(`atempo=${n(Math.max(0.5, Math.min(2, s.rate)))}`);
    parts.push(`volume=${n(s.volume)}`);
    if (fadeIn > 0) parts.push(`afade=t=in:st=0:d=${n(fadeIn)}`);
    if (fadeOut > 0) parts.push(`afade=t=out:st=${n(Math.max(0, s.duration - fadeOut))}:d=${n(fadeOut)}`);
    const ms = Math.round(s.start * 1000);
    if (ms > 0) parts.push(`adelay=delays=${ms}:all=1`);
    graph.push(`${parts.join(",")}[s${i}]`);
  });
  graph.push(`anullsrc=r=${SAMPLE_RATE}:cl=mono,atrim=duration=${n(info.duration)},aformat=sample_fmts=fltp[sil]`);
  graph.push(`[sil]${sounds.map((_, i) => `[s${i}]`).join("")}amix=inputs=${sounds.length + 1}:duration=first:dropout_transition=0:normalize=0[out]`);
  return ["-y", ...inputs, "-filter_complex", graph.join(";"), "-map", "[out]", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "-c:a", "pcm_s16le", raw];
}
