/**
 * Is a sound file music rather than someone speaking? Asked before the app
 * transcribes by itself (Edit with AI's Text step, the assistant's
 * `ensure_transcripts`): a transcriber given music invents words ("Thank you",
 * again and again), and those became lines of the script. The person can still
 * transcribe any file by hand (the library's menu, Text mode's Sources).
 *
 * How, on a sample of the file (`MUSIC_SAMPLE` seconds from a third in):
 *   1. the voice alone (DeepFilterNet's `deep-filter`, the one "Improve voice"
 *      and the cuts use) against the mix: `kept` is the share of the sounding
 *      time whose level stays within `KEPT_WITHIN` dB after cleaning. Speech is
 *      kept, instruments are taken out.
 *   2. the beat (`core/beats.ts`): a steady one says music, also for a song
 *      with a singer, whose voice the cleaner keeps.
 * Music when `kept` < `MUSIC_VOICE_KEPT`; speech when `kept` >= `SPEECH_VOICE_KEPT`;
 * in between, and without the cleaner, the beat decides (`BEAT_MIN_CONFIDENCE`).
 *
 * Measured on 2026-12-31 (60 s of each, deep-filter 0.5.6):
 *   music    kept    beat     speech            kept    beat
 *   pop      0.068   0.41     podcast (2 m.)    0.920   0.03
 *   piano    0.012   0.46     podcast (later)   0.973   0.03
 *   comedy   0.020   0.70     talk + music bed  0.869   0.09
 *   action   0.015   0.56
 *   lounge   0.001   0.69
 *   ambient  0.000   0.04   (no beat: only the cleaner tells)
 *   sneaky   0.001   0.46
 *   synth    0.000   0.18
 * The simpler signals do not tell them apart (WebRTC VAD: 1.00 of the music is
 * "voice"; low-energy and zero-crossing ratios overlap). A song with a singer
 * was not measured: the beat rule for it is a reasoned guess. Redo the
 * measurement before changing a number.
 *
 * The answer is kept next to the voice detection (`.chris-cache/speech/`), by
 * the file's content. Node only.
 */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { decodeEnvelope } from "../core/audio-envelope.js";
import { deepFilterAvailable, deepFilterVoice, measureEnvelope, type VoiceCleaner } from "../core/audio-envelope-node.js";
import { BEAT_MIN_CONFIDENCE } from "../core/beats.js";
import { hashString } from "../core/content-key.js";
import { runFfmpeg } from "../core/ffmpeg.js";
import { CACHE_DIR } from "../core/proxy.js";
import { fileKeyOf, type FileStamp } from "../core/speech.js";
import { analyzeBeats } from "./beats.js";

/** Bump when the rule or its numbers change: older answers are made again. */
export const MUSIC_CHECK_VERSION = 1;
/** Seconds of the file that are listened to. */
export const MUSIC_SAMPLE = 30;
/** Under this share of the sound kept by the voice cleaner: music. */
export const MUSIC_VOICE_KEPT = 0.4;
/** From this share on: someone speaks, whatever the beat. */
export const SPEECH_VOICE_KEPT = 0.75;
/** A moment counts as kept when the cleaned level is within this of the mix (dB). */
const KEPT_WITHIN = 12;
/** Only the moments this close to the sample's mean level are counted (dB). */
const SOUNDING = 15;

export interface MusicCheck {
  music: boolean;
  /** What decided. "none": nothing could be measured (said to be no music). */
  by: "voice" | "beat" | "none";
  /** 0..1, when the voice cleaner ran. */
  kept?: number;
  /** The beat's confidence, when it was looked for. */
  beat?: number;
}

/** The decision from the two measurements (pure). */
export function musicVerdict(kept: number | undefined, beat: number | undefined): MusicCheck {
  const out = { ...(kept !== undefined ? { kept: Math.round(kept * 1000) / 1000 } : {}), ...(beat !== undefined ? { beat: Math.round(beat * 1000) / 1000 } : {}) };
  if (kept !== undefined && kept < MUSIC_VOICE_KEPT) return { music: true, by: "voice", ...out };
  if (kept !== undefined && kept >= SPEECH_VOICE_KEPT) return { music: false, by: "voice", ...out };
  if (beat !== undefined) return { music: beat >= BEAT_MIN_CONFIDENCE, by: "beat", ...out };
  return { music: false, by: kept !== undefined ? "voice" : "none", ...out };
}

/** The share of the mix's sounding time that is still there in the voice alone (both as envelope bytes). */
export function voiceKept(mix: Uint8Array, voice: Uint8Array): number | undefined {
  const n = Math.min(mix.length, voice.length);
  if (!n) return undefined;
  let power = 0;
  for (let i = 0; i < n; i++) power += Math.pow(10, (mix[i]! / 2 - 100) / 10);
  const mean = 10 * Math.log10(power / n + 1e-12);
  let on = 0;
  let kept = 0;
  for (let i = 0; i < n; i++) {
    const m = mix[i]! / 2 - 100;
    if (m <= mean - SOUNDING) continue;
    on++;
    if (voice[i]! / 2 - 100 > m - KEPT_WITHIN) kept++;
  }
  // Under a second of sound: nothing to judge.
  return on * 0.005 < 1 ? undefined : kept / on;
}

export interface MusicCheckOptions {
  /** The voice cleaner; null: none (the beat alone). Default: `deep-filter` when it is there. */
  voice?: VoiceCleaner | null;
  /** Folder for the temporary sample (removed when done). */
  workDir: string;
  signal?: AbortSignal;
}

/** Listens to a sample of the file. Never throws for a file it cannot read: "none". */
export async function checkMusic(file: string, duration: number, o: MusicCheckOptions): Promise<MusicCheck> {
  const from = duration > MUSIC_SAMPLE * 2 ? Math.round(duration / 3) : 0;
  const cleaner = o.voice === undefined ? (deepFilterAvailable() ? deepFilterVoice : null) : o.voice;
  let kept: number | undefined;
  let beat: number | undefined;
  if (cleaner) {
    const work = path.join(o.workDir, `music-check-${process.pid}-${randomUUID().slice(0, 8)}`);
    try {
      await mkdir(work, { recursive: true });
      const sample = path.join(work, "sample.wav");
      await runFfmpeg([...(from > 0 ? ["-ss", String(from)] : []), "-t", String(MUSIC_SAMPLE), "-i", file, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", sample], { signal: o.signal });
      const mix = await measureEnvelope(sample, o.signal);
      const voice = await measureEnvelope(sample, o.signal, { voice: cleaner, workDir: work });
      if (voice.voice) kept = voiceKept(decodeEnvelope(mix), decodeEnvelope(voice));
    } catch (e) {
      if (o.signal?.aborted) throw e;
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => {});
    }
  }
  // The beat is only asked when the voice did not settle it.
  if (kept === undefined || (kept >= MUSIC_VOICE_KEPT && kept < SPEECH_VOICE_KEPT)) {
    try {
      beat = (await analyzeBeats(file, { from, to: from + MUSIC_SAMPLE * 3 }, o.signal)).confidence;
    } catch (e) {
      if (o.signal?.aborted) throw e;
    }
  }
  return musicVerdict(kept, beat);
}

export function musicCheckFile(projectDir: string, info: FileStamp): string {
  return path.join(projectDir, CACHE_DIR, "speech", `${hashString(`music:${MUSIC_CHECK_VERSION}:${fileKeyOf(info)}`)}.music.json`);
}

const running = new Map<string, Promise<MusicCheck>>();

/** The file's answer: kept from before, else listened to now (once per file at a time). */
export async function musicCheckOf(projectDir: string, info: FileStamp & { duration?: number }, o: { voice?: VoiceCleaner | null; signal?: AbortSignal } = {}): Promise<MusicCheck> {
  const f = musicCheckFile(projectDir, info);
  try {
    const hit = JSON.parse(await readFile(f, "utf8")) as MusicCheck;
    // An answer made without the cleaner is made again once the cleaner is there.
    if (typeof hit.music === "boolean" && !(hit.kept === undefined && o.voice !== null && deepFilterAvailable())) return hit;
  } catch {
    /* not there yet */
  }
  let job = running.get(f);
  if (!job) {
    job = (async () => {
      await mkdir(path.dirname(f), { recursive: true });
      const r = await checkMusic(info.path, info.duration ?? 0, { voice: o.voice, workDir: path.dirname(f), signal: o.signal });
      if (r.by !== "none") {
        const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(tmp, JSON.stringify(r), "utf8");
        await rename(tmp, f);
      }
      return r;
    })().finally(() => running.delete(f));
    running.set(f, job);
  }
  return job;
}
