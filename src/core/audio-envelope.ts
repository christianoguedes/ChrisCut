/**
 * The loudness of a file's sound over time, to place cuts where it is quiet
 * (src/core/cut-refine.ts). One byte per 5 ms; made once per file by
 * src/core/audio-envelope-node.ts and kept in `.chris-cache/envelope`.
 *
 * Pure (no Node): the browser's Text screen cuts with it too.
 */

/** Loudness of a file's sound, one value every `hop` seconds. */
export interface AudioEnvelope {
  /** 2: may be measured from the voice alone (`voice`). Version 1 (round 1) envelopes are made again. */
  version: 2;
  /**
   * Measured from the voice alone (the file's sound cleaned by DeepFilterNet,
   * src/core/audio-envelope-node.ts): music and effects are gone, so its quiet
   * stretches are the pauses of the speaker. Absent: the loudness of the whole mix.
   */
  voice?: true;
  /** Why a mix envelope (no `voice`): the cleaner is not on this computer, or it failed on this file. A "missing" one is made again once the cleaner is there. */
  cleaner?: "missing" | "failed";
  /** Seconds per value: 0.005. */
  hop: number;
  /** Base64 of one byte per value: round((dBFS + 100) * 2) clamped to 0..200. 0 = silence (-100 dB or less), 200 = 0 dBFS. */
  db: string;
  /** Noise floor, dBFS: the 10th percentile of the values above -90 dB. */
  floor: number;
  /** Speech level, dBFS: the 95th percentile of the same values. */
  speech: number;
}

export const ENVELOPE_HOP = 0.005;
/** Values at or under this (dBFS) are digital silence: left out of the floor and speech levels. */
const SILENT_DB = -90;

/** One byte of the envelope for a level in dBFS. */
export const dbByte = (db: number): number => Math.max(0, Math.min(200, Math.round((db + 100) * 2)));
const byteDb = (b: number): number => b / 2 - 100;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** Base64 without Node's Buffer or the browser's btoa (the same code everywhere). */
export function bytesToBase64(b: Uint8Array): string {
  let out = "";
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < b.length ? B64[(n >> 6) & 63]! : "=") + (i + 2 < b.length ? B64[n & 63]! : "=");
  }
  return out;
}

function base64ToBytes(s: string): Uint8Array {
  const clean = s.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = ((B64_INDEX.get(clean[i]!) ?? 0) << 18) | ((B64_INDEX.get(clean[i + 1]!) ?? 0) << 12) | ((B64_INDEX.get(clean[i + 2]!) ?? 0) << 6) | (B64_INDEX.get(clean[i + 3]!) ?? 0);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

const percentile = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))]!;

/** An envelope from levels in dBFS, one per `hop` seconds (floor and speech levels computed here). */
export function makeEnvelope(levels: ArrayLike<number>, hop = ENVELOPE_HOP): AudioEnvelope {
  const bytes = new Uint8Array(levels.length);
  for (let i = 0; i < levels.length; i++) bytes[i] = dbByte(levels[i]!);
  const heard: number[] = [];
  for (const b of bytes) {
    const db = byteDb(b);
    if (db > SILENT_DB) heard.push(db);
  }
  heard.sort((a, b) => a - b);
  const enough = heard.length >= 20;
  return {
    version: 2,
    hop,
    db: bytesToBase64(bytes),
    floor: enough ? percentile(heard, 0.1) : -100,
    speech: enough ? percentile(heard, 0.95) : -100,
  };
}

const decoded = new WeakMap<AudioEnvelope, Uint8Array>();

/** The envelope's values as bytes (decoded once per envelope object). */
export function decodeEnvelope(e: AudioEnvelope): Uint8Array {
  let d = decoded.get(e);
  if (!d) {
    d = base64ToBytes(e.db);
    decoded.set(e, d);
  }
  return d;
}

/** Seconds of sound the envelope covers. */
export const envelopeDuration = (e: AudioEnvelope): number => decodeEnvelope(e).length * e.hop;

/** Level (dBFS) at source time t; outside the file: the noise floor. */
export function dbAt(e: AudioEnvelope, t: number): number {
  const d = decodeEnvelope(e);
  const i = Math.floor(t / e.hop + 1e-9);
  return i < 0 || i >= d.length ? e.floor : byteDb(d[i]!);
}

/**
 * The loudest level (dBFS) in [from, to) source seconds: every value whose
 * 5 ms slot overlaps the range. The part of the range outside the file counts
 * as the noise floor.
 */
export function maxDb(e: AudioEnvelope, from: number, to: number): number {
  const d = decodeEnvelope(e);
  // A slot touched by less than a thousandth of it (5 µs: the rounding of times stored to the microsecond) is not heard.
  const a = Math.floor(from / e.hop + 1e-3);
  const b = Math.max(a + 1, Math.ceil(to / e.hop - 1e-3));
  let m = -Infinity;
  if (a < 0 || b > d.length) m = e.floor;
  for (let i = Math.max(0, a); i < Math.min(d.length, b); i++) m = Math.max(m, byteDb(d[i]!));
  return m === -Infinity ? e.floor : m;
}

// ------------------------------------------------------------------ speech islands

/** A stretch where the voice sounds, source seconds. */
export type Island = [start: number, end: number];

/** Silences shorter than this (seconds) inside speech are joined to it. */
export const ISLAND_JOIN = 0.04;
/** Runs of sound shorter than this (seconds) are not speech (a click, a breath). */
export const ISLAND_MIN = 0.03;

/** Level over which a value counts as voice: 12 dB over the floor, and never more than 30 dB under the speech level. */
export const islandThreshold = (e: AudioEnvelope): number => Math.max(e.floor + 12, e.speech - 30);

const islandCache = new WeakMap<AudioEnvelope, Island[]>();

/**
 * Where the voice sounds: runs of values over `islandThreshold`; silences
 * shorter than ISLAND_JOIN are joined, then runs shorter than ISLAND_MIN are
 * dropped. Meaningful as speech only for a `voice` envelope; on a mix it finds
 * the sound of everything. Cached per envelope.
 */
export function speechIslands(e: AudioEnvelope): Island[] {
  const hit = islandCache.get(e);
  if (hit) return hit;
  const d = decodeEnvelope(e);
  const th = dbByte(islandThreshold(e));
  const runs: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= d.length; i++) {
    const on = i < d.length && d[i]! > th;
    if (on && start < 0) start = i;
    else if (!on && start >= 0) {
      runs.push([start, i]);
      start = -1;
    }
  }
  const joinHops = ISLAND_JOIN / e.hop - 1e-6;
  const joined: [number, number][] = [];
  for (const r of runs) {
    const last = joined[joined.length - 1];
    if (last && r[0] - last[1] < joinHops) last[1] = r[1];
    else joined.push([r[0], r[1]]);
  }
  const minHops = ISLAND_MIN / e.hop - 1e-6;
  const out: Island[] = joined.filter(([a, b]) => b - a >= minHops).map(([a, b]) => [a * e.hop, b * e.hop]);
  islandCache.set(e, out);
  return out;
}

/** The silences (no island) inside [lo, hi], clipped to it, in time order. */
export function silencesBetween(e: AudioEnvelope, lo: number, hi: number): Island[] {
  if (!(hi > lo)) return [];
  const out: Island[] = [];
  let at = lo;
  for (const [a, b] of speechIslands(e)) {
    if (b <= lo) continue;
    if (a >= hi) break;
    if (a > at) out.push([at, a]);
    at = Math.max(at, b);
    if (at >= hi) break;
  }
  if (at < hi) out.push([at, hi]);
  return out;
}
