/**
 * Makes a file's loudness envelope (src/core/audio-envelope.ts): RMS of every
 * 5 ms of the first audio stream, mono 16 kHz, decoded by ffmpeg as a stream
 * (never the whole file in memory). Kept in `.chris-cache/envelope/<hash>.json`,
 * keyed by the file's content key (the same one transcripts store).
 *
 * The envelope is measured from the **voice alone** when DeepFilterNet's
 * `deep-filter` is on this computer (the installers ship it; a checkout gets it
 * with `npm run deepfilter`): the file's sound is cleaned into a temporary WAV,
 * measured and deleted. Music and effects then no longer look like speech, so
 * the pauses of the speaker show (docs/PLAN-AUDIO-CUTS-2.md, W1). This never
 * touches "Improve voice": nothing is played from the cleaned sound.
 *
 * Node only (ffmpeg, files).
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ENVELOPE_HOP, makeEnvelope, type AudioEnvelope } from "./audio-envelope.js";
import { hashString } from "./content-key.js";
import { ffmpegPath, run, runFfmpeg } from "./ffmpeg.js";
import { CACHE_DIR } from "./proxy.js";
import { fileKeyOf, type FileStamp } from "./speech.js";
import { deepFilterPath } from "./voice.js";

/** Bump when the way the envelope is measured changes: older ones are made again. */
export const ENVELOPE_VERSION = 2;
/** The cache folder inside `.chris-cache`. */
export const ENVELOPE_DIR = "envelope";
const RATE = 16000;
/** 80 samples at 16 kHz = 5 ms. */
const FRAME = Math.round(RATE * ENVELOPE_HOP);

export function envelopeFile(projectDir: string, info: FileStamp): string {
  return path.join(projectDir, CACHE_DIR, ENVELOPE_DIR, `${hashString(`${ENVELOPE_VERSION}:${fileKeyOf(info)}`)}.json`);
}

/** An envelope already made for the file as it is now. */
export async function cachedEnvelope(projectDir: string, info: FileStamp): Promise<AudioEnvelope | null> {
  try {
    const e = JSON.parse(await readFile(envelopeFile(projectDir, info), "utf8")) as AudioEnvelope;
    return e?.version === 2 && typeof e.db === "string" ? e : null;
  } catch {
    return null;
  }
}

/** Levels (dBFS) of every 5 ms of the file's first audio stream. */
async function measureLevels(file: string, signal?: AbortSignal): Promise<number[]> {
  const levels: number[] = [];
  await new Promise<void>((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-hide_banner", "-nostdin", "-loglevel", "error", "-i", file, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"], { windowsHide: true, signal });
    let rest = Buffer.alloc(0);
    let err = "";
    const frame = (buf: Buffer, at: number, n: number) => {
      let sum = 0;
      for (let j = 0; j < n; j++) {
        const v = buf.readInt16LE(at + j * 2);
        sum += v * v;
      }
      const rms = Math.sqrt(sum / n);
      levels.push(rms > 0 ? 20 * Math.log10(rms / 32768) : -100);
    };
    p.stdout.on("data", (d: Buffer) => {
      const buf = rest.length ? Buffer.concat([rest, d]) : d;
      const bytes = FRAME * 2;
      let i = 0;
      for (; i + bytes <= buf.length; i += bytes) frame(buf, i, FRAME);
      rest = Buffer.from(buf.subarray(i));
    });
    p.stderr.on("data", (d: Buffer) => (err += d.toString()).length > 20000 && (err = err.slice(-10000)));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg exited with code ${code}: ${err.trim().split("\n").slice(-3).join(" ")}`));
      if (rest.length >= 2) frame(rest, 0, Math.floor(rest.length / 2));
      resolve();
    });
  });
  return levels;
}

/**
 * Cleans a mono 48 kHz WAV down to the voice, into `outDir`; the cleaned
 * WAV's path, or null when it cannot (no cleaner, it failed).
 */
export type VoiceCleaner = (wav48: string, outDir: string, signal?: AbortSignal) => Promise<string | null>;

/**
 * Whether `deep-filter` can be run: the app's or the checkout's copy exists, or a path was given.
 * CHRISCUT_ENVELOPE_VOICE=off (the tests' setup) measures the mix only.
 */
export function deepFilterAvailable(): boolean {
  if (process.env.CHRISCUT_ENVELOPE_VOICE === "off") return false;
  const bin = deepFilterPath();
  return (!!process.env.CHRIS_DEEPFILTER || path.isAbsolute(bin)) && existsSync(bin);
}

/**
 * DeepFilterNet as the cleaner, as "Improve voice" runs it (`-D`: the model's
 * delay compensated, so the times line up) but with no attenuation limit: the
 * result is only measured, never played.
 */
export const deepFilterVoice: VoiceCleaner = async (wav48, outDir, signal) => {
  try {
    await run(deepFilterPath(), ["-D", "-o", outDir, wav48], { signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    return null;
  }
  const f = path.join(outDir, path.basename(wav48));
  return existsSync(f) ? f : null;
};

export interface MeasureOptions {
  /** Measure the voice alone with this cleaner (null result: the mix is measured). */
  voice?: VoiceCleaner;
  /** Folder for the temporary files (removed when done). Default: next to the file. */
  workDir?: string;
  /** 0..1 */
  onProgress?: (f: number) => void;
}

/** Files longer than this are cleaned in pieces (memory and a cancel stay bounded). */
export const VOICE_PIECE_FROM = 20 * 60;
const PIECE = 10 * 60;
const OVERLAP = 1;

/**
 * Measures the loudness of the file's first audio stream; of its voice alone
 * when `o.voice` cleans it. A cleaner that fails gives the mix (`cleaner:
 * "failed"`): the cut never fails because of it.
 */
export async function measureEnvelope(file: string, signal?: AbortSignal, o: MeasureOptions = {}): Promise<AudioEnvelope> {
  const mix = await measureLevels(file, signal);
  if (!o.voice) return makeEnvelope(mix, ENVELOPE_HOP);
  o.onProgress?.(0.05);
  const duration = mix.length * ENVELOPE_HOP;
  const work = path.join(o.workDir ?? path.dirname(file), `envelope-work-${process.pid}-${randomUUID().slice(0, 8)}`);
  await mkdir(work, { recursive: true });
  try {
    // Pieces [k·PIECE − OVERLAP/2, (k+1)·PIECE + OVERLAP/2]; each keeps only its own [k·PIECE, (k+1)·PIECE).
    const pieces = duration > VOICE_PIECE_FROM ? Math.ceil(duration / PIECE) : 1;
    const levels: number[] = [];
    for (let k = 0; k < pieces; k++) {
      const own = pieces === 1 ? 0 : k * PIECE;
      const from = pieces === 1 ? 0 : Math.max(0, own - OVERLAP / 2);
      const to = pieces === 1 ? duration : Math.min(duration, (k + 1) * PIECE + OVERLAP / 2);
      const input = path.join(work, `piece-${k}.wav`);
      const out = path.join(work, `out-${k}`);
      await mkdir(out, { recursive: true });
      await runFfmpeg([...(pieces === 1 ? [] : ["-ss", String(from), "-t", String(to - from)]), "-i", file, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", input], { signal });
      const cleaned = await o.voice(input, out, signal);
      if (!cleaned) return { ...makeEnvelope(mix, ENVELOPE_HOP), cleaner: "failed" };
      const got = await measureLevels(cleaned, signal);
      await rm(input, { force: true });
      await rm(out, { recursive: true, force: true });
      // This piece's own values: from `own`, until the next piece's own start (or the end).
      const skip = Math.round((own - from) / ENVELOPE_HOP);
      const want = Math.round(((pieces === 1 ? duration : Math.min(duration, (k + 1) * PIECE)) - own) / ENVELOPE_HOP);
      for (let i = 0; i < want; i++) levels.push(got[skip + i] ?? -100);
      o.onProgress?.(0.05 + (0.95 * (k + 1)) / pieces);
    }
    // Exactly as long as the mix (the cleaner may pad or trim a few samples).
    levels.length = mix.length;
    for (let i = 0; i < levels.length; i++) if (levels[i] === undefined) levels[i] = -100;
    return { ...makeEnvelope(levels, ENVELOPE_HOP), voice: true };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

const running = new Map<string, Promise<AudioEnvelope>>();

/** A cached envelope that is still good: a mix made for want of the cleaner is made again once the cleaner is there. */
export const envelopeCurrent = (e: AudioEnvelope, cleanerThere = deepFilterAvailable()): boolean => !(e.cleaner === "missing" && cleanerThere);

/**
 * The file's envelope: cached, else measured now (one measurement per file at
 * a time), of the voice alone when `deep-filter` is there.
 */
export async function ensureEnvelope(projectDir: string, info: FileStamp, signal?: AbortSignal, o: { onProgress?: (f: number) => void } = {}): Promise<AudioEnvelope> {
  const cached = await cachedEnvelope(projectDir, info);
  const cleaner = deepFilterAvailable();
  if (cached && envelopeCurrent(cached, cleaner)) return cached;
  const f = envelopeFile(projectDir, info);
  let job = running.get(f);
  if (!job) {
    job = (async () => {
      const e = cleaner
        ? await measureEnvelope(info.path, signal, { voice: deepFilterVoice, workDir: path.dirname(f), onProgress: o.onProgress })
        : { ...(await measureEnvelope(info.path, signal)), cleaner: "missing" as const };
      await mkdir(path.dirname(f), { recursive: true });
      const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, JSON.stringify(e), "utf8");
      await rename(tmp, f);
      return e;
    })().finally(() => running.delete(f));
    running.set(f, job);
  }
  return job;
}
