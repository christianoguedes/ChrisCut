/**
 * Automatic multicamera for conversations (docs/PLAN-MULTICAM.md), the pure
 * part: no Node imports, the web interface may import it.
 *
 * Several cameras recorded the same conversation, each in its own file; one
 * file (a camera or a sound file) holds the sound that is kept.
 *
 * 1. `findOffset` / `syncFiles`: where each file's first instant falls on the
 *    clock of the sound file, from the loudness envelopes (audio-envelope.ts):
 *    the cross-correlation of the levels above each file's own floor, coarse
 *    (40 ms, by FFT) then fine (5 ms), how sure it is, and the drift between
 *    two recorders' clocks.
 * 2. `talksOf`: who speaks when, from a transcript with speakers.
 * 3. `sampleSpans` / `cameraActivity` / `suggestCameras`: which camera shows
 *    whom, proposed from the mouths seen in a few seconds of each camera.
 * 4. `multicamShots`: the cutting rules (the table in the plan, 2.4).
 * 5. `applyMulticam`: the shots as ordinary muted clips on one track above the
 *    clips of the sound file (the base), in one project: one undo.
 *    `stackCameras`: the same files only lined up, when nothing says who
 *    speaks. `setCamera`: another camera over a stretch, afterwards.
 *
 * The numbers of the sync (SYNC_*) were set on synthesized conversations and
 * on files made with ffmpeg (test/multicam-core.test.ts, test/multicam.test.ts):
 * the same sound with another gain, added noise and a start cut off scores
 * 0.85 to 1.0 with a margin of 0.5 or more; two different conversations score
 * under 0.25 with a margin under 0.08; a loop that repeats every few seconds
 * scores 1.0 with a margin of 0 (several equal peaks: not sure).
 */
import { decodeEnvelope, type AudioEnvelope } from "./audio-envelope.js";
import { idMaker, nextId, snapFrame, speedOf, reversedOf, lengthOf, type Sources } from "./edit.js";
import { MOUTH_FLOOR, MOUTH_WIN_RATIO, mouthActivity, trackPeople } from "./reframe-speaker.js";
import type { ReframeTrack } from "./reframe.js";
import type { SourceInfo } from "./timeline.js";
import type { TranscriptWord } from "./transcript.js";
import { ClipSchema, type Clip, type MulticamCamera, type MulticamSet, type Project } from "../schema/project.js";
import { t } from "../i18n/index.js";

// ------------------------------------------------------------------ 1. sync

/** Envelope values per coarse bin (8 × 5 ms = 40 ms). */
const COARSE = 8;
/** Level counted from this many dB over the file's floor… */
const ACT_OVER_FLOOR = 6;
/** …and no more than this many dB above that (a shout is not a better landmark than a word). */
const ACT_MAX = 40;
/** Normalized peak a match needs. */
export const SYNC_MIN_SCORE = 0.4;
/** …and how far above the best peak more than SYNC_ELSEWHERE_S away. */
export const SYNC_MIN_MARGIN = 0.1;
const SYNC_ELSEWHERE_S = 1;
/** Overlaps are trusted in proportion: score × n / (n + this many seconds). */
const SYNC_SHRINK_S = 5;
/** Drift: windows along the overlap, each at least this long (s)… */
const DRIFT_WINDOW_S = 30;
const DRIFT_WINDOWS = 6;
/** …searched this far around the whole-file offset (s). */
const DRIFT_SEARCH_S = 0.3;
/** A drift is kept when it moves the ends of the overlap apart by more than this (s). */
const DRIFT_MIN_S = 0.01;
/** Clocks differ by parts per million; more than this is a wrong reading. */
const DRIFT_MAX = 0.001;

export interface SyncMatch {
  /** Where the file's first instant falls on the reference's clock (s; negative: it started before). */
  offset: number;
  /** Seconds the file's clock gains on the reference's per second; absent: none measured. */
  drift?: number;
  /** 0..1: the normalized correlation at the offset. */
  score: number;
  /** The score minus the best score more than a second away. */
  margin: number;
  /** Seconds the two files play together. */
  overlap: number;
  sure: boolean;
}

/** In-place radix-2 FFT (length a power of two). */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b]! * cr - im[b]! * ci;
        const xi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) ((re[i] = re[i]! / n), (im[i] = im[i]! / n));
}

const actCache = new WeakMap<AudioEnvelope, Float32Array>();

/** The level of every envelope value above the file's floor (0..ACT_MAX dB). */
function activity(e: AudioEnvelope): Float32Array {
  let a = actCache.get(e);
  if (a) return a;
  const d = decodeEnvelope(e);
  a = new Float32Array(d.length);
  const base = e.floor + ACT_OVER_FLOOR;
  for (let i = 0; i < d.length; i++) a[i] = Math.max(0, Math.min(ACT_MAX, d[i]! / 2 - 100 - base));
  actCache.set(e, a);
  return a;
}

/** Means of COARSE values, with the mean of the whole taken out. */
function coarse(a: Float32Array): Float64Array {
  const n = Math.floor(a.length / COARSE);
  const out = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < COARSE; k++) s += a[i * COARSE + k]!;
    out[i] = s / COARSE;
    mean += out[i]!;
  }
  mean /= n || 1;
  for (let i = 0; i < n; i++) out[i] = out[i]! - mean;
  return out;
}

/** Pearson correlation of a[i + lag] and b[i] over [from, to) of b's indexes (every `stride`-th). */
function pearson(a: Float32Array, b: Float32Array, lag: number, from: number, to: number, stride = 1): number {
  let n = 0;
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sbb = 0;
  let sab = 0;
  for (let i = from; i < to; i += stride) {
    const x = a[i + lag]!;
    const y = b[i]!;
    n++;
    sa += x;
    sb += y;
    saa += x * x;
    sbb += y * y;
    sab += x * y;
  }
  if (n < 2) return 0;
  const va = saa - (sa * sa) / n;
  const vb = sbb - (sb * sb) / n;
  return va > 1e-9 && vb > 1e-9 ? (sab - (sa * sb) / n) / Math.sqrt(va * vb) : 0;
}

/** The shortest overlap (s) a match may rest on, for two files of these lengths. */
export const minOverlap = (a: number, b: number): number => {
  const shorter = Math.min(a, b);
  return Math.min(shorter * 0.5, Math.max(8, shorter * 0.1));
};

/**
 * Where `other` falls on `ref`'s clock, from their loudness envelopes.
 * `sure` is false when the best match is weak, when another place matches
 * almost as well, or when one of them has no sound to compare.
 */
export function findOffset(ref: AudioEnvelope, other: AudioEnvelope): SyncMatch {
  const hop = ref.hop;
  const none: SyncMatch = { offset: 0, score: 0, margin: 0, overlap: 0, sure: false };
  if (Math.abs(other.hop - hop) > 1e-9) return none;
  const fa = activity(ref);
  const fb = activity(other);
  const a = coarse(fa);
  const b = coarse(fb);
  const na = a.length;
  const nb = b.length;
  const step = hop * COARSE;
  const need = Math.max(2, Math.round(minOverlap(na * step, nb * step) / step));
  if (na < need || nb < need) return none;

  // c[L] = Σ a[j + L] · b[j], every L at once.
  let size = 1;
  while (size < na + nb) size <<= 1;
  const ar = new Float64Array(size);
  const ai = new Float64Array(size);
  const br = new Float64Array(size);
  const bi = new Float64Array(size);
  ar.set(a);
  br.set(b);
  fft(ar, ai, false);
  fft(br, bi, false);
  for (let i = 0; i < size; i++) {
    const r = ar[i]! * br[i]! + ai[i]! * bi[i]!;
    const im = ai[i]! * br[i]! - ar[i]! * bi[i]!;
    ar[i] = r;
    ai[i] = im;
  }
  fft(ar, ai, true);
  const pa = new Float64Array(na + 1);
  const pb = new Float64Array(nb + 1);
  for (let i = 0; i < na; i++) pa[i + 1] = pa[i]! + a[i]! * a[i]!;
  for (let i = 0; i < nb; i++) pb[i + 1] = pb[i]! + b[i]! * b[i]!;
  const shrink = SYNC_SHRINK_S / step;
  const scores = new Float64Array(na + nb - 1);
  let best = -1;
  let bestScore = -Infinity;
  for (let L = -(nb - 1); L <= na - 1; L++) {
    const a0 = Math.max(0, L);
    const a1 = Math.min(na, L + nb);
    const n = a1 - a0;
    if (n < need) continue;
    const ea = pa[a1]! - pa[a0]!;
    const eb = pb[a1 - L]! - pb[a0 - L]!;
    const c = ar[(L + size) % size]!;
    const s = ea > 1e-9 && eb > 1e-9 ? (c / Math.sqrt(ea * eb)) * (n / (n + shrink)) : 0;
    scores[L + nb - 1] = s;
    if (s > bestScore) {
      bestScore = s;
      best = L;
    }
  }
  if (best === -1 && bestScore === -Infinity) return none;
  const far = Math.round(SYNC_ELSEWHERE_S / step);
  let second = 0;
  for (let L = -(nb - 1); L <= na - 1; L++) if (Math.abs(L - best) > far) second = Math.max(second, scores[L + nb - 1]!);

  // Fine: the lags around the coarse one, at the envelope's own step.
  const span = (lag: number): [number, number] => [Math.max(0, -lag), Math.min(fb.length, fa.length - lag)];
  let lag = best * COARSE;
  let fine = -Infinity;
  for (let l = best * COARSE - COARSE - 2; l <= best * COARSE + COARSE + 2; l++) {
    const [from, to] = span(l);
    if (to - from < need * COARSE * 0.9) continue;
    const s = pearson(fa, fb, l, from, to, Math.max(1, Math.ceil((to - from) / 400_000)));
    if (s > fine) {
      fine = s;
      lag = l;
    }
  }
  const [from, to] = span(lag);
  const overlap = Math.max(0, to - from) * hop;
  const score = Math.max(0, Math.min(1, fine === -Infinity ? bestScore : fine * (overlap / (overlap + SYNC_SHRINK_S))));
  const margin = Math.max(0, bestScore - second);
  const out: SyncMatch = { offset: r4(lag * hop), score: r4(score), margin: r4(margin), overlap: r4(overlap), sure: score >= SYNC_MIN_SCORE && margin >= SYNC_MIN_MARGIN };

  // Drift: the offset of each window along the overlap, and the line through them.
  const windows = Math.min(DRIFT_WINDOWS, Math.floor(overlap / DRIFT_WINDOW_S));
  if (out.sure && windows >= 2) {
    const len = Math.floor((to - from) / windows);
    const search = Math.round(DRIFT_SEARCH_S / hop);
    const pts: { t: number; off: number }[] = [];
    for (let k = 0; k < windows; k++) {
      const w0 = from + k * len;
      const w1 = w0 + len;
      let bl = lag;
      let bs = -Infinity;
      for (let l = lag - search; l <= lag + search; l++) {
        const lo = Math.max(w0, -l);
        const hi = Math.min(w1, fa.length - l);
        if (hi - lo < len * 0.8) continue;
        const s = pearson(fa, fb, l, lo, hi, 2);
        if (s > bs) {
          bs = s;
          bl = l;
        }
      }
      // A window at the edge of the search, or with little to compare, says nothing.
      if (bs >= 0.3 && Math.abs(bl - lag) < search) pts.push({ t: ((w0 + w1) / 2 + bl) * hop, off: bl * hop });
    }
    if (pts.length >= 2) {
      const mt = pts.reduce((s, p) => s + p.t, 0) / pts.length;
      const mo = pts.reduce((s, p) => s + p.off, 0) / pts.length;
      const den = pts.reduce((s, p) => s + (p.t - mt) ** 2, 0);
      const slope = den > 0 ? pts.reduce((s, p) => s + (p.t - mt) * (p.off - mo), 0) / den : 0;
      const residual = Math.max(...pts.map((p) => Math.abs(p.off - (mo + slope * (p.t - mt)))));
      if (Math.abs(slope * overlap) > DRIFT_MIN_S && Math.abs(slope) <= DRIFT_MAX && residual <= 0.03) {
        out.drift = Math.round(slope * 1e7) / 1e7;
        out.offset = r4(mo - slope * mt);
      }
    }
  }
  return out;
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** Every file against the sound file (`sound`: offset 0). Files with no envelope are left out of the answer. */
export function syncFiles(files: readonly { id: string; envelope: AudioEnvelope | undefined }[], sound: string): Map<string, SyncMatch> {
  const out = new Map<string, SyncMatch>();
  const ref = files.find((f) => f.id === sound)?.envelope;
  if (!ref) return out;
  for (const f of files) {
    if (f.id === sound) out.set(f.id, { offset: 0, score: 1, margin: 1, overlap: decodeEnvelope(ref).length * ref.hop, sure: true });
    else if (f.envelope) out.set(f.id, findOffset(ref, f.envelope));
  }
  return out;
}

/** A camera's offset at an instant of the sound file's clock (the drift counted). */
export const offsetAt = (cam: Pick<MulticamCamera, "offset" | "drift">, master: number): number => cam.offset + (cam.drift ?? 0) * master;

/** The stretch of the sound file's clock a file has picture (or sound) for. */
export function coversOf(cam: Pick<MulticamCamera, "offset" | "drift">, duration: number): [number, number] {
  const d = cam.drift ?? 0;
  // master − offsetAt(master) = source  ⇒  master = (source + offset) / (1 − drift)
  return [cam.offset / (1 - d), (duration + cam.offset) / (1 - d)];
}

// ------------------------------------------------------------------ 2. who speaks when

/** Pauses of one person shorter than this are inside the same talk (s). */
export const TALK_GAP_S = 0.8;
/** The person of words with no speaker id. */
export const UNKNOWN_PERSON = "?";

/** A stretch one person speaks, on the sound file's clock. */
export interface Talk {
  start: number;
  end: number;
  person: string;
}

/**
 * The talks of a transcript: consecutive words of one person, pauses under
 * TALK_GAP_S joined. `personOf` turns a speaker id into a person (two ids with
 * one name are one person); `onto` moves the transcript's file onto the sound
 * file's clock. Sound events are not speech.
 */
export function talksOf(words: readonly TranscriptWord[], personOf: (speaker: string) => string = (s) => s, onto: Pick<MulticamCamera, "offset" | "drift"> = { offset: 0 }): Talk[] {
  const d = onto.drift ?? 0;
  const at = (source: number) => (source + onto.offset) / (1 - d);
  const open = new Map<string, Talk>();
  const out: Talk[] = [];
  for (const w of [...words].filter((x) => x.type !== "event" && Number.isFinite(x.start) && x.end > x.start).sort((x, y) => x.start - y.start)) {
    const person = w.speaker === undefined ? UNKNOWN_PERSON : personOf(w.speaker);
    const start = at(w.start);
    const end = at(w.end);
    const cur = open.get(person);
    if (cur && start - cur.end < TALK_GAP_S) cur.end = Math.max(cur.end, end);
    else {
      const talk = { start, end, person };
      open.set(person, talk);
      out.push(talk);
    }
  }
  return out.map((x) => ({ start: r4(x.start), end: r4(x.end), person: x.person })).sort((x, y) => x.start - y.start);
}

/** The people who speak, most speech first, with their seconds. */
export function peopleOf(talks: readonly Talk[]): { person: string; seconds: number }[] {
  const m = new Map<string, number>();
  for (const x of talks) if (x.person !== UNKNOWN_PERSON) m.set(x.person, (m.get(x.person) ?? 0) + (x.end - x.start));
  return [...m].map(([person, seconds]) => ({ person, seconds: r4(seconds) })).sort((x, y) => y.seconds - x.seconds);
}

// ------------------------------------------------------------------ 3. which camera shows whom

/** Seconds of each person read in each camera. */
export const SAMPLE_TOTAL_S = 12;
/** One stretch is at most this long (s)… */
export const SAMPLE_SPAN_S = 4;
/** …and at least this long. */
const SAMPLE_MIN_S = 1.5;
/** Nobody else speaks this close to a sampled stretch (s). */
const SAMPLE_ALONE_S = 0.3;

export interface SampleSpan {
  person: string;
  /** On the sound file's clock. */
  start: number;
  end: number;
}

/**
 * The stretches whose mouths are read to tell which camera shows whom: for
 * each person, their longest talks in which nobody else speaks, up to
 * SAMPLE_TOTAL_S. `within`: only stretches inside it (where every camera has
 * picture).
 */
export function sampleSpans(talks: readonly Talk[], within?: [number, number]): SampleSpan[] {
  const out: SampleSpan[] = [];
  for (const { person } of peopleOf(talks)) {
    // The person's talks minus everyone else's (a little wider), longest first.
    const others = talks.filter((o) => o.person !== person).map((o) => [o.start - SAMPLE_ALONE_S, o.end + SAMPLE_ALONE_S] as Span);
    let alone: { start: number; end: number }[] = talks.filter((x) => x.person === person).map((x) => ({ start: Math.max(x.start, within?.[0] ?? -Infinity), end: Math.min(x.end, within?.[1] ?? Infinity) }));
    for (const [a, b] of others) alone = alone.flatMap((x) => (b <= x.start || a >= x.end ? [x] : [{ start: x.start, end: Math.min(x.end, a) }, { start: Math.max(x.start, b), end: x.end }]));
    alone = alone.filter((x) => x.end - x.start >= SAMPLE_MIN_S).sort((x, y) => y.end - y.start - (x.end - x.start) || x.start - y.start);
    let total = 0;
    for (const x of alone) {
      if (total >= SAMPLE_TOTAL_S) break;
      const len = Math.min(SAMPLE_SPAN_S, x.end - x.start, SAMPLE_TOTAL_S - total);
      if (len < SAMPLE_MIN_S) continue;
      // The middle of the talk: its first and last words are the least clear.
      const start = (x.start + x.end - len) / 2;
      out.push({ person, start: r4(start), end: r4(start + len) });
      total += len;
    }
  }
  return out;
}

/** What was seen in one camera over the sampled stretches. */
export interface CameraReading {
  asset: string;
  /** The most people seen at once. */
  people: number;
  /** Person → how much the most active mouth moved while they spoke (null: no mouth read). */
  activity: Record<string, number | null>;
}

/**
 * One sampled stretch seen in one camera (`track`: the analysis of that
 * stretch, in the camera's own source seconds; `span` likewise): the activity
 * of the mouth that moved most, and how many people were there.
 */
export function cameraActivity(track: ReframeTrack, span: { start: number; end: number }): { activity: number | null; people: number } {
  const people = trackPeople(track.frames, track.cuts);
  let best: number | null = null;
  for (const p of people) {
    const a = mouthActivity(p, span, track.fps);
    if (a !== null && (best === null || a > best)) best = a;
  }
  const seen = Math.max(0, ...track.frames.map((f) => f.boxes.filter((b) => (b[4] ?? 1) >= 0.5).length));
  return { activity: best, people: seen };
}

export interface CameraSuggestion {
  person?: string;
  wide?: true;
}

/**
 * Which camera shows whom: a camera is given the person whose speech moves a
 * mouth there at least MOUTH_WIN_RATIO more than anyone else's; a camera with
 * two people or more and no such person is the wide shot. A camera with no
 * clear reading gets nothing (the person picks).
 */
export function suggestCameras(readings: readonly CameraReading[]): Record<string, CameraSuggestion> {
  const out: Record<string, CameraSuggestion> = {};
  for (const r of readings) {
    const ranked = Object.entries(r.activity)
      .filter((e): e is [string, number] => e[1] !== null)
      .sort((x, y) => y[1] - x[1]);
    const best = ranked[0];
    if (!best || best[1] < MOUTH_FLOOR) {
      out[r.asset] = {};
      continue;
    }
    const runner = ranked[1]?.[1] ?? 0;
    if (runner <= 0 || best[1] / runner >= MOUTH_WIN_RATIO) out[r.asset] = { person: best[0] };
    else out[r.asset] = r.people >= 2 ? { wide: true } : {};
  }
  return out;
}

// ------------------------------------------------------------------ 4. the cutting rules

/** Shortest shot (s). */
export const MIN_SHOT_S = 2;
/** The cut to a new speaker comes this long before their first word (s). */
export const LEAD_S = 0.15;
/** A talk shorter than this never gets the picture by itself (s). */
export const INTERJECTION_S = 1.2;
/** Interjections closer than this are one exchange (s). */
export const EXCHANGE_GAP_S = 1.5;
/** Interjections an exchange needs. */
const EXCHANGE_MIN = 3;
/** Two people on top of each other for this long: the wide shot (s). */
export const OVERLAP_S = 1;
/** Nobody speaks for this long: the wide shot (s)… */
export const SILENCE_S = 4;
/** …from this long after the last word. */
export const SILENCE_TAIL_S = 1;

/** A camera as the cutting rules see it. */
export interface CameraRole {
  asset: string;
  /** The person it shows. */
  person?: string;
  wide?: boolean;
  /** The stretch of the sound file's clock it has picture for. */
  covers: [number, number];
}

export type ShotWhy = "speaker" | "wide" | "hold" | "none";

export interface Shot {
  /** On the sound file's clock. */
  start: number;
  end: number;
  /** The camera's asset; null: no camera has picture here. */
  camera: string | null;
  why: ShotWhy;
  /** Seconds of this shot where the rules wanted a person's camera and had none. */
  unsure?: number;
}

type Span = [number, number];

function union(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1] + 1e-9) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}

/**
 * The shots of `range` (sound file's clock), covering it whole, by the rules
 * of the plan (2.4). `cameras` in the order of preference among equals (the
 * first camera of a person, the first wide one).
 */
export function multicamShots(talks: readonly Talk[], cameras: readonly CameraRole[], range: { start: number; end: number }): Shot[] {
  if (!(range.end > range.start)) return [];
  const ts = talks.filter((x) => x.end > range.start && x.start < range.end).sort((x, y) => x.start - y.start);
  const long = ts.filter((x) => x.end - x.start >= INTERJECTION_S);

  // Where everyone is wanted: overlaps, quick exchanges, long silences.
  const blocks: Span[] = [];
  for (let i = 0; i < long.length; i++)
    for (let j = i + 1; j < long.length && long[j]!.start < long[i]!.end; j++) {
      if (long[j]!.person === long[i]!.person) continue;
      const a = long[j]!.start;
      const b = Math.min(long[i]!.end, long[j]!.end);
      if (b - a >= OVERLAP_S) blocks.push([a, b]);
    }
  for (let i = 0; i < ts.length; ) {
    let j = i;
    if (ts[i]!.end - ts[i]!.start < INTERJECTION_S) while (j + 1 < ts.length && ts[j + 1]!.end - ts[j + 1]!.start < INTERJECTION_S && ts[j + 1]!.start - ts[j]!.end < EXCHANGE_GAP_S) j++;
    const run = ts.slice(i, j + 1);
    if (run.length >= EXCHANGE_MIN && new Set(run.map((x) => x.person)).size >= 2) blocks.push([run[0]!.start, Math.max(...run.map((x) => x.end))]);
    i = j + 1;
  }
  const spoken = union(ts.map((x) => [x.start, x.end] as Span));
  for (let i = 0; i < spoken.length; i++) {
    const from = spoken[i]![1];
    const to = i + 1 < spoken.length ? spoken[i + 1]![0] : range.end + LEAD_S;
    if (to - from >= SILENCE_S) blocks.push([from + SILENCE_TAIL_S, to - LEAD_S]);
  }
  const everyone = union(blocks.filter((b) => b[1] > b[0]));

  // The changes of who is wanted (null: everyone).
  const changes: { t: number; who: string | null }[] = [];
  const inBlock = (tt: number) => everyone.some((b) => tt >= b[0] - 1e-9 && tt < b[1]);
  for (const x of long) if (!inBlock(x.start - LEAD_S) && !inBlock(x.start)) changes.push({ t: x.start - LEAD_S, who: x.person });
  for (const b of everyone) {
    changes.push({ t: b[0], who: null });
    const speaking = long.filter((x) => x.start <= b[1] && x.end > b[1] + 1e-9).sort((x, y) => y.start - x.start)[0];
    if (speaking) changes.push({ t: b[1], who: speaking.person });
  }
  changes.sort((x, y) => x.t - y.t);

  // Wanted stretches over the range; it opens on the first one wanted.
  const wanted: { start: number; end: number; who: string | null | undefined }[] = [];
  let who: string | null | undefined = changes.length ? changes[0]!.who : undefined;
  let at = range.start;
  for (const c of changes) {
    const tt = Math.min(range.end, Math.max(range.start, c.t));
    if (tt > at) wanted.push({ start: at, end: tt, who });
    at = Math.max(at, tt);
    who = c.who;
  }
  if (range.end > at) wanted.push({ start: at, end: range.end, who });

  // Each stretch on a camera that has picture there.
  const covering = (c: CameraRole, tt: number) => tt >= c.covers[0] - 1e-6 && tt < c.covers[1] - 1e-6;
  const wide = cameras.filter((c) => c.wide);
  const shots: Shot[] = [];
  let prev: CameraRole | undefined;
  for (const w of wanted) {
    let tt = w.start;
    while (tt < w.end - 1e-9) {
      const own = typeof w.who === "string" ? cameras.filter((c) => !c.wide && c.person === w.who) : [];
      const ladder: { c: CameraRole; why: ShotWhy }[] = [
        ...own.map((c) => ({ c, why: "speaker" as const })),
        ...wide.map((c) => ({ c, why: "wide" as const })),
        ...(prev ? [{ c: prev, why: "hold" as const }] : []),
        ...cameras.map((c) => ({ c, why: "hold" as const })),
      ];
      const pick = ladder.find((l) => covering(l.c, tt));
      let end = w.end;
      if (pick) end = Math.min(end, pick.c.covers[1]);
      else {
        const next = Math.min(...cameras.map((c) => (c.covers[0] > tt ? c.covers[0] : Infinity)));
        end = Math.min(end, next);
      }
      // A better camera starts having picture inside the stretch: go on from there.
      if (pick) for (const l of ladder.slice(0, ladder.indexOf(pick))) if (l.c.covers[0] > tt && l.c.covers[0] < end && l.c.covers[1] > l.c.covers[0]) end = l.c.covers[0];
      if (!(end > tt)) break;
      const wantedPerson = typeof w.who === "string" && pick?.why !== "speaker";
      shots.push({ start: tt, end, camera: pick?.c.asset ?? null, why: pick?.why ?? "none", ...(wantedPerson ? { unsure: end - tt } : {}) });
      if (pick) prev = pick.c;
      tt = end;
    }
  }
  return tidyShots(shots, cameras);
}

/** Neighbours on the same camera joined; shots under MIN_SHOT_S taken by the one before (the first: by the next) when that camera has picture there. */
function tidyShots(list: Shot[], cameras: readonly CameraRole[]): Shot[] {
  const shots = list.map((s) => ({ ...s }));
  const covers = (camera: string | null, a: number, b: number) => {
    if (camera === null) return false;
    const c = cameras.find((x) => x.asset === camera);
    return !!c && a >= c.covers[0] - 1e-6 && b <= c.covers[1] + 1e-6;
  };
  const join = () => {
    for (let i = 1; i < shots.length; ) {
      const a = shots[i - 1]!;
      const b = shots[i]!;
      if (a.camera === b.camera) {
        a.end = b.end;
        const unsure = (a.unsure ?? 0) + (b.unsure ?? 0);
        if (unsure) a.unsure = unsure;
        if (a.why !== b.why && a.why === "hold") a.why = b.why;
        shots.splice(i, 1);
      } else i++;
    }
  };
  join();
  const stuck = new Set<Shot>();
  for (;;) {
    const i = shots.findIndex((s) => s.end - s.start < MIN_SHOT_S - 1e-6 && !stuck.has(s));
    if (i < 0 || shots.length < 2) break;
    const s = shots[i]!;
    const before = shots[i - 1];
    const after = shots[i + 1];
    if (before && covers(before.camera, s.start, s.end)) {
      before.end = s.end;
      shots.splice(i, 1);
    } else if (after && covers(after.camera, s.start, s.end)) {
      after.start = s.start;
      shots.splice(i, 1);
    } else stuck.add(s);
    join();
  }
  return shots.map((s) => ({ ...s, start: r4(s.start), end: r4(s.end), ...(s.unsure ? { unsure: r4(Math.min(s.unsure, s.end - s.start)) } : {}) }));
}

// ------------------------------------------------------------------ 5. on the timeline

export interface MulticamInput {
  /** The asset whose sound is kept. */
  sound: string;
  /** The asset whose transcript gave `talks` (absent: `sound`). */
  who?: string;
  /** Every camera to use (the sound file too, with offset 0, when it is a video with a role). */
  cameras: MulticamCamera[];
  /** Who speaks when, on the sound file's clock. */
  talks: readonly Talk[];
  /** A speaker id of `cameras[].shows` as the person of `talks`. */
  personOf?: (speaker: string) => string;
  /** Where the sound file is placed when it is not on the timeline (default: its end). */
  at?: number;
}

export interface MulticamResult {
  project: Project;
  /** The camera set's id. */
  set: string;
  /** Shot clips made. */
  clips: string[];
  /** Picture cuts (changes of camera inside the base clips). */
  cuts: number;
  /** Seconds of picture by camera asset. */
  seconds: Record<string, number>;
  /** Seconds where the rules wanted a person's camera and had none. */
  unsure: number;
  /** Seconds no camera had picture for. */
  empty: number;
  /** Base clips left alone (another speed, or backwards). */
  skipped: string[];
  /** The sound file was placed on the timeline by this run. */
  placed: boolean;
}

const src = (sources: Sources, id: string): SourceInfo | undefined => (sources instanceof Map ? sources.get(id) : sources[id]);

function timelineEnd(p: Project, sources: Sources): number {
  let end = 0;
  for (const c of p.clips) {
    try {
      end = Math.max(end, c.start + lengthOf(c, sources, p.assets));
    } catch {
      /* a clip of unknown length does not count */
    }
  }
  return end;
}

/** The set for this sound file (an existing one is reused), its earlier shots and the tracks that held only them removed. */
function openSet(p: Project, sound: string): { next: Project; id: string } {
  const next = structuredClone(p);
  const old = next.multicam?.find((m) => m.sound === sound);
  const id = old?.id ?? nextId("m", (next.multicam ?? []).map((m) => m.id));
  if (old) {
    const mine = new Set(next.clips.filter((c) => c.multicam === id).map((c) => c.track));
    next.clips = next.clips.filter((c) => c.multicam !== id);
    next.tracks = next.tracks.filter((tr) => !mine.has(tr.id) || next.clips.some((c) => c.track === tr.id));
    next.subtitles.items = next.subtitles.items.filter((it) => !it.clip || next.clips.some((c) => c.id === it.clip));
  }
  return { next, id };
}

/** The clips of the sound file the shots are made over; it is placed whole when none is there. */
function baseClips(next: Project, sources: Sources, sound: string, at: number | undefined): { base: Clip[]; skipped: string[]; placed: boolean } {
  const fps = next.format.fps;
  let placed = false;
  if (!next.clips.some((c) => c.asset === sound && !c.multicam)) {
    const info = src(sources, sound);
    if (!info) throw new Error(t("edit.noAsset", { assetId: sound }));
    let track = next.tracks.find((tr) => !tr.locked && !tr.hidden && !next.clips.some((c) => c.track === tr.id))?.id;
    if (!track) {
      track = nextId("v", next.tracks.map((tr) => tr.id));
      next.tracks.push({ id: track, name: t("edit.trackN", { n: next.tracks.length + 1 }), hidden: false, muted: false, locked: false });
    }
    next.clips.push(
      ClipSchema.parse({ id: nextId("c", next.clips.map((c) => c.id)), asset: sound, track, start: snapFrame(Math.max(0, at ?? timelineEnd(next, sources)), fps), in: 0, out: r6(info.duration) }),
    );
    placed = true;
  }
  const all = next.clips.filter((c) => c.asset === sound && !c.multicam).sort((a, b) => a.start - b.start);
  const ok = (c: Clip) => Math.abs(speedOf(c, next.assets) - 1) < 1e-9 && !reversedOf(c, next.assets);
  return { base: all.filter(ok), skipped: all.filter((c) => !ok(c)).map((c) => c.id), placed };
}

/** A new track right above the highest of `under`. */
function trackAbove(next: Project, under: readonly Clip[], name: string): string {
  const id = nextId("v", next.tracks.map((tr) => tr.id));
  const top = Math.max(-1, ...under.map((c) => next.tracks.findIndex((tr) => tr.id === c.track)));
  next.tracks.splice(top + 1, 0, { id, name, hidden: false, muted: false, locked: false });
  return id;
}

/** A muted picture clip of a camera playing the same instants as the base under it. */
function shotClip(id: string, set: string, track: string, cam: MulticamCamera, duration: number, start: number, master: number, len: number): Clip | null {
  let from = master - offsetAt(cam, master);
  let tl = start;
  let n = len;
  if (from < 0) {
    tl -= from;
    n += from;
    from = 0;
  }
  n = Math.min(n, duration - from);
  if (!(n > 1e-3)) return null;
  return ClipSchema.parse({ id, asset: cam.asset, track, start: r6(tl), in: r6(from), out: r6(from + n), audio: { muted: true }, multicam: set });
}

function saveSet(next: Project, id: string, input: Pick<MulticamInput, "sound" | "who" | "cameras">, track: string | undefined): void {
  const set: MulticamSet = {
    id,
    sound: input.sound,
    ...(input.who && input.who !== input.sound ? { who: input.who } : {}),
    ...(track ? { track } : {}),
    cameras: input.cameras.map((c) => ({ asset: c.asset, offset: r4(c.offset), ...(c.drift ? { drift: c.drift } : {}), ...(c.shows ? { shows: c.shows } : {}), ...(c.wide ? { wide: true } : {}) })),
  };
  next.multicam = [...(next.multicam ?? []).filter((m) => m.id !== id), set];
}

/** The cameras as the cutting rules see them. */
export function cameraRoles(cameras: readonly MulticamCamera[], sources: Sources, personOf: (speaker: string) => string = (s) => s): CameraRole[] {
  const out: CameraRole[] = [];
  for (const c of cameras) {
    const info = src(sources, c.asset);
    if (!info || info.kind !== "video" || !(c.wide || c.shows)) continue;
    out.push({ asset: c.asset, ...(c.wide ? { wide: true } : { person: personOf(c.shows!) }), covers: coversOf(c, info.duration) });
  }
  return out;
}

/**
 * The multicam edit: over every clip of the sound file (placed whole when it
 * is not on the timeline), the shots of the other cameras as muted clips on
 * one track right above; where the sound file's own picture is the one to
 * show, nothing above it. Shots an earlier run made for the same sound file
 * are replaced. One project: one undo.
 */
export function applyMulticam(p: Project, sources: Sources, input: MulticamInput): MulticamResult {
  const { next, id } = openSet(p, input.sound);
  const { base, skipped, placed } = baseClips(next, sources, input.sound, input.at);
  const roles = cameraRoles(input.cameras, sources, input.personOf);
  const fps = next.format.fps;
  const newId = idMaker("c", next.clips.map((c) => c.id));
  const result: MulticamResult = { project: next, set: id, clips: [], cuts: 0, seconds: {}, unsure: 0, empty: 0, skipped, placed };
  const made: Clip[] = [];
  let track: string | undefined;
  for (const b of base) {
    const len = lengthOf(b, sources, next.assets);
    const shots = multicamShots(input.talks, roles, { start: b.in, end: b.in + len });
    // Cuts on whole frames of the timeline; the base clip's own ends as they are.
    const edges = shots.map((s, i) => (i === 0 ? b.start : Math.min(b.start + len, Math.max(b.start, snapFrame(b.start + (s.start - b.in), fps)))));
    edges.push(b.start + len);
    let last: string | null | undefined;
    shots.forEach((s, i) => {
      const from = edges[i]!;
      const n = edges[i + 1]! - from;
      if (!(n > 1e-6)) return;
      if (last !== undefined && s.camera !== last) result.cuts++;
      last = s.camera;
      result.unsure += Math.min(n, s.unsure ?? 0);
      if (s.camera === null) {
        if (src(sources, input.sound)?.kind !== "video") result.empty += n;
        else result.seconds[input.sound] = (result.seconds[input.sound] ?? 0) + n;
        return;
      }
      result.seconds[s.camera] = (result.seconds[s.camera] ?? 0) + n;
      if (s.camera === input.sound) return;
      const cam = input.cameras.find((c) => c.asset === s.camera)!;
      track ??= trackAbove(next, base, t("multicam.track"));
      const clip = shotClip(newId(), id, track, cam, src(sources, cam.asset)!.duration, from, b.in + (from - b.start), n);
      if (clip) made.push(clip);
    });
  }
  next.clips.push(...made);
  result.clips = made.map((c) => c.id);
  result.unsure = r4(result.unsure);
  result.empty = r4(result.empty);
  for (const k of Object.keys(result.seconds)) result.seconds[k] = r4(result.seconds[k]!);
  saveSet(next, id, input, track);
  return result;
}

/**
 * The files only lined up (nothing says who speaks): over every clip of the
 * sound file, each other camera whole on a track of its own above it, muted.
 * The cuts are then the person's.
 */
export function stackCameras(p: Project, sources: Sources, input: Pick<MulticamInput, "sound" | "cameras" | "at">): MulticamResult {
  const { next, id } = openSet(p, input.sound);
  const { base, skipped, placed } = baseClips(next, sources, input.sound, input.at);
  const newId = idMaker("c", next.clips.map((c) => c.id));
  const result: MulticamResult = { project: next, set: id, clips: [], cuts: 0, seconds: {}, unsure: 0, empty: 0, skipped, placed };
  for (const cam of input.cameras) {
    const info = src(sources, cam.asset);
    if (cam.asset === input.sound || !info || info.kind !== "video") continue;
    const [c0, c1] = coversOf(cam, info.duration);
    let track: string | undefined;
    for (const b of base) {
      const len = lengthOf(b, sources, next.assets);
      const from = Math.max(b.in, c0);
      const to = Math.min(b.in + len, c1);
      if (!(to - from > 1 / next.format.fps)) continue;
      const asset = next.assets.find((a) => a.id === cam.asset);
      track ??= trackAbove(next, [...base, ...next.clips.filter((c) => c.multicam === id)], asset?.name ?? t("multicam.track"));
      const clip = shotClip(newId(), id, track, cam, info.duration, b.start + (from - b.in), from, to - from);
      if (!clip) continue;
      next.clips.push(clip);
      result.clips.push(clip.id);
      result.seconds[cam.asset] = r4((result.seconds[cam.asset] ?? 0) + (to - from));
    }
  }
  saveSet(next, id, input, undefined);
  return result;
}

/** The set a clip is a shot of, or the set whose sound file it plays. */
export function setOfClip(p: Project, clip: Pick<Clip, "asset" | "multicam">): MulticamSet | undefined {
  return clip.multicam ? p.multicam?.find((m) => m.id === clip.multicam) : p.multicam?.find((m) => m.sound === clip.asset);
}

/**
 * Another camera over a stretch of the timeline: the set's shots there are
 * cut away and, unless `camera` is the sound file itself (its own picture
 * shows), one shot of `camera` is put over each base clip in the stretch.
 * Throws when the camera is not in the set. Returns the project untouched
 * when the stretch holds no base clip.
 */
export function setCamera(p: Project, sources: Sources, setId: string, from: number, to: number, camera: string): Project {
  const set = p.multicam?.find((m) => m.id === setId);
  if (!set) throw new Error(t("multicam.noSet"));
  const cam = camera === set.sound ? undefined : set.cameras.find((c) => c.asset === camera);
  if (camera !== set.sound && (!cam || src(sources, camera)?.kind !== "video")) throw new Error(t("multicam.notInSet"));
  const fps = p.format.fps;
  const a = snapFrame(Math.max(0, from), fps);
  const b = snapFrame(to, fps);
  if (!(b > a)) return p;
  const base = p.clips.filter((c) => c.asset === set.sound && !c.multicam && Math.abs(speedOf(c, p.assets) - 1) < 1e-9 && !reversedOf(c, p.assets));
  const spans = base.map((c) => ({ c, from: Math.max(a, c.start), to: Math.min(b, c.start + lengthOf(c, sources, p.assets)) })).filter((s) => s.to - s.from > 1e-6);
  if (!spans.length) return p;
  const next = structuredClone(p);
  const newId = idMaker("c", next.clips.map((c) => c.id));
  // The set's shots inside the stretch go; one across an end is trimmed, one across both is split.
  const kept: Clip[] = [];
  for (const c of next.clips) {
    if (c.multicam !== setId) {
      kept.push(c);
      continue;
    }
    const len = lengthOf(c, sources, next.assets);
    const end = c.start + len;
    let pieces: [number, number][] = [[c.start, end]];
    for (const s of spans) pieces = pieces.flatMap(([x, y]) => (s.to <= x || s.from >= y ? [[x, y] as [number, number]] : ([[x, Math.min(y, s.from)], [Math.max(x, s.to), y]] as [number, number][]).filter(([u, v]) => v - u > 1e-6)));
    pieces.forEach(([x, y], i) => kept.push({ ...structuredClone(c), id: i === 0 ? c.id : newId(), start: r6(x), in: r6(c.in + (x - c.start)), out: r6(c.in + (y - c.start)) }));
  }
  next.clips = kept;
  if (cam) {
    const info = src(sources, camera)!;
    let track = set.track && next.tracks.some((tr) => tr.id === set.track) ? set.track : next.clips.find((c) => c.multicam === setId)?.track;
    if (!track) {
      track = trackAbove(next, base, t("multicam.track"));
      const rec = next.multicam!.find((m) => m.id === setId)!;
      rec.track = track;
    }
    for (const s of spans) {
      const clip = shotClip(newId(), setId, track, cam, info.duration, s.from, s.c.in + (s.from - s.c.start), s.to - s.from);
      if (clip) next.clips.push(clip);
    }
  }
  return next;
}
