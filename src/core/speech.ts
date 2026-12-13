/**
 * Where people speak in a media file (source seconds), for the automatic
 * ducking (src/core/ducking.ts).
 *
 * 1. The transcript's words, when the file was transcribed and has not
 *    changed since (`.chris-cache/<transcripts>/<assetId>.json`).
 * 2. Otherwise a voice detector: the WebRTC VAD (libfvad compiled to
 *    WebAssembly, `@echogarden/fvad-wasm`, a few kilobytes, no model download)
 *    over the file's sound at 16 kHz, run once per file and kept in
 *    `.chris-cache/speech/<hash>.json` (keyed by the file's content key).
 *
 * Node only (ffmpeg, files).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { contentKey, hashString } from "./content-key.js";
import { mergeSpans, wordsToSpeech, type Span } from "./ducking.js";
import { ffmpegPath } from "./ffmpeg.js";
import { folderNames } from "./folder-names.js";
import { lowerPriority } from "./performance.js";
import { CACHE_DIR } from "./proxy.js";

/** Bump when the detector or its settings change: older results are made again. */
const VAD_VERSION = 1;
const RATE = 16000;
/** 30 ms frames (libfvad takes 10, 20 or 30 ms). */
const FRAME = 480;
/** 3: the strictest mode, the one that least takes steady noise or tones for speech. */
const MODE = 3;

export interface FileStamp {
  path: string;
  size: number;
  mtimeMs: number;
}

/** Content key of a media file as it is now (the same one transcripts store). */
export function fileKeyOf(info: FileStamp): string {
  return contentKey({ path: path.resolve(info.path), size: info.size, mtime: Math.round(info.mtimeMs) });
}

/** The transcript's speech, when the file was transcribed as it is now. */
export async function transcriptSpeech(projectDir: string, assetId: string, info: FileStamp): Promise<Span[] | null> {
  for (const name of folderNames("transcripts")) {
    const f = path.join(projectDir, CACHE_DIR, name, `${assetId}.json`);
    if (!existsSync(f)) continue;
    try {
      const b = JSON.parse(await readFile(f, "utf8")) as { transcript?: { words?: { start: number; end: number; type: string }[]; contentKey?: string } };
      const tr = b.transcript;
      if (!tr?.words || (tr.contentKey && tr.contentKey !== fileKeyOf(info))) continue;
      return wordsToSpeech(tr.words);
    } catch {
      /* unreadable: try the next */
    }
  }
  return null;
}

function vadFile(projectDir: string, info: FileStamp): string {
  return path.join(projectDir, CACHE_DIR, "speech", `${hashString(`${VAD_VERSION}:${fileKeyOf(info)}`)}.json`);
}

/** A voice detection already made for the file as it is now. */
export async function cachedVad(projectDir: string, info: FileStamp): Promise<Span[] | null> {
  try {
    const v = JSON.parse(await readFile(vadFile(projectDir, info), "utf8")) as { speech?: Span[] };
    return Array.isArray(v.speech) ? v.speech : null;
  } catch {
    return null;
  }
}

interface Fvad {
  _fvad_new(): number;
  _fvad_set_mode(inst: number, mode: number): number;
  _fvad_set_sample_rate(inst: number, rate: number): number;
  _fvad_process(inst: number, ptr: number, n: number): number;
  _fvad_free(inst: number): void;
  _malloc(n: number): number;
  _free(ptr: number): void;
  HEAP16: Int16Array;
}
let fvadModule: Promise<Fvad> | undefined;
function loadFvad(): Promise<Fvad> {
  fvadModule ??= import("@echogarden/fvad-wasm").then((m) => (m.default as unknown as () => Promise<Fvad>)());
  return fvadModule;
}

/** Speech frames → spans: short pauses (< 0.3 s) joined, blips (< 0.2 s) dropped. */
export function framesToSpeech(voiced: boolean[], frameSeconds = FRAME / RATE): Span[] {
  const raw: Span[] = [];
  let from = -1;
  voiced.forEach((v, i) => {
    if (v && from < 0) from = i;
    if (!v && from >= 0) {
      raw.push([from * frameSeconds, i * frameSeconds]);
      from = -1;
    }
  });
  if (from >= 0) raw.push([from * frameSeconds, voiced.length * frameSeconds]);
  const r = (n: number) => Number(n.toFixed(3));
  return mergeSpans(raw, 0.3)
    .filter(([a, b]) => b - a >= 0.2)
    .map(([a, b]) => [r(a), r(b)] as Span);
}

/** Runs the voice detector over the file's first audio stream. */
export async function detectSpeech(file: string, signal?: AbortSignal): Promise<Span[]> {
  const m = await loadFvad();
  const inst = m._fvad_new();
  const ptr = m._malloc(FRAME * 2);
  try {
    m._fvad_set_mode(inst, MODE);
    m._fvad_set_sample_rate(inst, RATE);
    const voiced: boolean[] = [];
    await new Promise<void>((resolve, reject) => {
      const p = spawn(ffmpegPath(), ["-hide_banner", "-nostdin", "-loglevel", "error", "-i", file, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"], { windowsHide: true, signal });
      // A quiet background job: the decode yields to the preview.
      lowerPriority(p.pid);
      let rest = Buffer.alloc(0);
      let err = "";
      p.stdout.on("data", (d: Buffer) => {
        let buf = rest.length ? Buffer.concat([rest, d]) : d;
        const bytes = FRAME * 2;
        let i = 0;
        for (; i + bytes <= buf.length; i += bytes) {
          const frame = new Int16Array(buf.buffer.slice(buf.byteOffset + i, buf.byteOffset + i + bytes));
          m.HEAP16.set(frame, ptr >> 1);
          voiced.push(m._fvad_process(inst, ptr, FRAME) === 1);
        }
        rest = Buffer.from(buf.subarray(i));
        buf = Buffer.alloc(0);
      });
      p.stderr.on("data", (d: Buffer) => (err += d.toString()).length > 20000 && (err = err.slice(-10000)));
      p.on("error", reject);
      p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with code ${code}: ${err.trim().split("\n").slice(-3).join(" ")}`))));
    });
    return framesToSpeech(voiced);
  } finally {
    m._free(ptr);
    m._fvad_free(inst);
  }
}

/** Runs the detector and keeps its result for this file. */
export async function vadSpeech(projectDir: string, info: FileStamp, signal?: AbortSignal): Promise<Span[]> {
  const speech = await detectSpeech(info.path, signal);
  const f = vadFile(projectDir, info);
  await mkdir(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify({ version: VAD_VERSION, speech }), "utf8");
  await rename(tmp, f);
  return speech;
}

/**
 * The file's speech: the transcript, else a cached detection, else (with
 * `detect`) a new detection; null when there is none yet.
 */
export async function speechOf(projectDir: string, assetId: string, info: FileStamp, o: { detect?: boolean; signal?: AbortSignal } = {}): Promise<Span[] | null> {
  return (await transcriptSpeech(projectDir, assetId, info)) ?? (await cachedVad(projectDir, info)) ?? (o.detect ? await vadSpeech(projectDir, info, o.signal) : null);
}
