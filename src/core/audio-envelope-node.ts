/**
 * Makes a file's loudness envelope (src/core/audio-envelope.ts): RMS of every
 * 5 ms of the first audio stream, mono 16 kHz, decoded by ffmpeg as a stream
 * (never the whole file in memory). Kept in `.chris-cache/envelope/<hash>.json`,
 * keyed by the file's content key (the same one transcripts store).
 *
 * Node only (ffmpeg, files).
 */
import { spawn } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { ENVELOPE_HOP, makeEnvelope, type AudioEnvelope } from "./audio-envelope.js";
import { hashString } from "./content-key.js";
import { ffmpegPath } from "./ffmpeg.js";
import { CACHE_DIR } from "./proxy.js";
import { fileKeyOf, type FileStamp } from "./speech.js";

/** Bump when the way the envelope is measured changes: older ones are made again. */
export const ENVELOPE_VERSION = 1;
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
    return e?.version === 1 && typeof e.db === "string" ? e : null;
  } catch {
    return null;
  }
}

/** Measures the loudness of the file's first audio stream. */
export async function measureEnvelope(file: string, signal?: AbortSignal): Promise<AudioEnvelope> {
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
  return makeEnvelope(levels, ENVELOPE_HOP);
}

const running = new Map<string, Promise<AudioEnvelope>>();

/** The file's envelope: cached, else measured now (one measurement per file at a time). */
export async function ensureEnvelope(projectDir: string, info: FileStamp, signal?: AbortSignal): Promise<AudioEnvelope> {
  const cached = await cachedEnvelope(projectDir, info);
  if (cached) return cached;
  const f = envelopeFile(projectDir, info);
  let job = running.get(f);
  if (!job) {
    job = (async () => {
      const e = await measureEnvelope(info.path, signal);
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
