/**
 * Footage search, the pure part (no Node modules: the interface uses it too):
 * the index of a media file, the search over it, file time ↔ timeline time,
 * and the text search that always answers (transcripts, visual logs).
 *
 * The index: one vector per sampled second of a file (SigLIP 2: 768 numbers,
 * unit length), with the sample times. On disk (`encodeIndex`):
 *
 *   "CCFI" | u32 version | u32 header bytes | header (JSON, padded to 4)
 *   | times: float32 × count | vectors: float16 × count × dim      (little endian)
 *
 * Float16, not int8: measured on a real 2-minute video (121 frames) with 32
 * queries, float16 ranks like float32 (same first hit 32/32, top-5 overlap
 * 1.000, top-10 0.997, largest cosine error 5e-5), int8 with a scale per
 * vector does not (first hit 29/32, top-5 overlap 0.969, error up to 0.0045,
 * which is the size of the difference between neighbouring hits). Float16 is
 * 1536 bytes per second: 5.5 MB per hour of footage. The search reads the
 * half floats through a table, so an index is never unpacked in memory.
 *
 * The search (`searchIndexes`): the cosine of every sample against the query
 * vector (a text's or a frame's), the best ones as peaks at least
 * `minSpacing` apart, each grown into a range over the neighbours that score
 * nearly as well. There is no fixed "not found" score (measured: things that
 * are not in the video score 0.01–0.07, true hits 0.07–0.20), so every query
 * answers and a hit says how sure it is in relative terms: `score` is its
 * lift over the footage's typical score (the median of everything searched)
 * as a fraction of the best hit's, and `weak` marks a hit that is close to
 * that median (lift under `WEAK_LIFT`: on the test video 7 of 8 absent
 * queries and none of the 16 found ones).
 */
import { clipSpeed, speedApplies, type Project } from "../schema/project.js";
import { lengthOf, type Sources } from "./edit.js";

export const FOOTAGE_INDEX_VERSION = 1;
/** Seconds between two samples. */
export const FOOTAGE_INTERVAL = 1;
/** A hit whose cosine is less than this above the median of what was searched is flagged `weak`. */
export const WEAK_LIFT = 0.06;

export interface FootageIndex {
  /** The model and the way frames are read: an index made with another one is made again. */
  model: string;
  dim: number;
  /** Seconds between samples. */
  interval: number;
  /** The file's length in seconds (0: a photo, one sample). */
  duration: number;
  /** Every sample of the file is in. A partial index is searched as far as it goes. */
  complete: boolean;
  /** Sample times in file seconds, ascending. */
  times: Float32Array;
  /** `times.length × dim` half floats (IEEE 754 binary16 bits), each vector of unit length. */
  vectors: Uint16Array;
}

// ---------------------------------------------------------------------------
// Half floats

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** The binary16 bits nearest to a number (round half to even; overflow to infinity). */
export function toFloat16(x: number): number {
  f32[0] = x;
  const b = u32[0];
  const sign = (b >>> 16) & 0x8000;
  const exp = (b >>> 23) & 0xff;
  const man = b & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (man ? 0x200 : 0);
  const e = exp - 127 + 15;
  if (e >= 31) return sign | 0x7c00;
  if (e <= 0) {
    // Subnormal half (or zero): the mantissa with its hidden bit, shifted down.
    if (e < -10) return sign;
    const m = man | 0x800000;
    const shift = 14 - e;
    const half = m >>> shift;
    const rest = m & ((1 << shift) - 1);
    const mid = 1 << (shift - 1);
    return sign | (half + (rest > mid || (rest === mid && (half & 1)) ? 1 : 0));
  }
  const half = (e << 10) | (man >>> 13);
  const rest = man & 0x1fff;
  // A carry out of the mantissa goes into the exponent, as it should.
  return sign | (half + (rest > 0x1000 || (rest === 0x1000 && (half & 1)) ? 1 : 0));
}

let halfTable: Float32Array | null = null;
/** The value of every binary16 bit pattern. */
export function float16Table(): Float32Array {
  if (halfTable) return halfTable;
  const t = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const s = h & 0x8000 ? -1 : 1;
    const e = (h >> 10) & 31;
    const m = h & 1023;
    t[h] = e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
  }
  return (halfTable = t);
}

// ---------------------------------------------------------------------------
// The index

export function emptyIndex(model: string, dim: number, duration: number, interval = FOOTAGE_INTERVAL): FootageIndex {
  return { model, dim, interval, duration, complete: false, times: new Float32Array(0), vectors: new Uint16Array(0) };
}

/** A copy of a vector with length 1 (a zero vector stays zero). */
export function unit(v: ArrayLike<number>): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n);
  const out = new Float32Array(v.length);
  if (n > 0 && Number.isFinite(n)) for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/**
 * The index with more samples at its end: `vectors` holds `times.length`
 * embeddings of `index.dim` numbers (any length: they are normalised here).
 */
export function appendSamples(index: FootageIndex, times: ArrayLike<number>, vectors: ArrayLike<number>): FootageIndex {
  const { dim } = index;
  const n = times.length;
  if (vectors.length !== n * dim) throw new Error(`footage index: ${vectors.length} numbers for ${n} samples of ${dim}`);
  const count = index.times.length;
  const outTimes = new Float32Array(count + n);
  outTimes.set(index.times);
  const out = new Uint16Array((count + n) * dim);
  out.set(index.vectors);
  for (let i = 0; i < n; i++) {
    outTimes[count + i] = times[i];
    let norm = 0;
    for (let k = 0; k < dim; k++) norm += vectors[i * dim + k] * vectors[i * dim + k];
    norm = Math.sqrt(norm) || 1;
    for (let k = 0; k < dim; k++) out[(count + i) * dim + k] = toFloat16(vectors[i * dim + k] / norm);
  }
  return { ...index, times: outTimes, vectors: out };
}

/** The vector of the sample nearest to `time`, as numbers (null: no sample within `within` seconds). */
export function vectorAt(index: FootageIndex, time: number, within = index.interval): Float32Array | null {
  let best = -1;
  for (let i = 0; i < index.times.length; i++) if (best < 0 || Math.abs(index.times[i] - time) < Math.abs(index.times[best] - time)) best = i;
  if (best < 0 || Math.abs(index.times[best] - time) > within) return null;
  const table = float16Table();
  const out = new Float32Array(index.dim);
  for (let k = 0; k < index.dim; k++) out[k] = table[index.vectors[best * index.dim + k]];
  return out;
}

const MAGIC = [0x43, 0x43, 0x46, 0x49]; // "CCFI"

/** The index as the bytes of its file. */
export function encodeIndex(index: FootageIndex): Uint8Array {
  const count = index.times.length;
  const head = new TextEncoder().encode(
    JSON.stringify({ model: index.model, dim: index.dim, count, interval: index.interval, duration: index.duration, complete: index.complete }),
  );
  const headLen = Math.ceil(head.length / 4) * 4;
  const out = new Uint8Array(12 + headLen + count * 4 + count * index.dim * 2);
  const view = new DataView(out.buffer);
  out.set(MAGIC);
  view.setUint32(4, FOOTAGE_INDEX_VERSION, true);
  view.setUint32(8, headLen, true);
  out.fill(0x20, 12, 12 + headLen);
  out.set(head, 12);
  let at = 12 + headLen;
  for (let i = 0; i < count; i++, at += 4) view.setFloat32(at, index.times[i], true);
  for (let i = 0; i < count * index.dim; i++, at += 2) view.setUint16(at, index.vectors[i], true);
  return out;
}

/** What the start of an index file says about it. */
export interface FootageIndexHeader {
  model: string;
  dim: number;
  /** Samples in the file. */
  count: number;
  interval: number;
  duration: number;
  complete: boolean;
  /** Where the samples start, and the size the whole file must have. */
  offset: number;
  bytes: number;
}

/**
 * Reads the header from the first bytes of an index file (a few hundred are
 * enough): what a file holds without reading its vectors. Null when it is not
 * an index, is of another version, or the bytes given stop before the header ends.
 */
export function decodeIndexHeader(bytes: Uint8Array): FootageIndexHeader | null {
  if (bytes.length < 12 || MAGIC.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== FOOTAGE_INDEX_VERSION) return null;
  const headLen = view.getUint32(8, true);
  if (12 + headLen > bytes.length) return null;
  let h: { model?: unknown; dim?: unknown; count?: unknown; interval?: unknown; duration?: unknown; complete?: unknown };
  try {
    h = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + headLen)));
  } catch {
    return null;
  }
  const dim = Number(h.dim);
  const count = Number(h.count);
  if (typeof h.model !== "string" || !Number.isInteger(dim) || dim <= 0 || !Number.isInteger(count) || count < 0) return null;
  const offset = 12 + headLen;
  return {
    model: h.model,
    dim,
    count,
    interval: Number(h.interval) > 0 ? Number(h.interval) : FOOTAGE_INTERVAL,
    duration: Number(h.duration) || 0,
    complete: h.complete === true,
    offset,
    bytes: offset + count * 4 + count * dim * 2,
  };
}

/** Reads an index file; null when it is not one (another version, cut short, damaged). */
export function decodeIndex(bytes: Uint8Array): FootageIndex | null {
  const h = decodeIndexHeader(bytes);
  if (!h || bytes.length !== h.bytes) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { dim, count } = h;
  let at = h.offset;
  const times = new Float32Array(count);
  for (let i = 0; i < count; i++, at += 4) times[i] = view.getFloat32(at, true);
  const vectors = new Uint16Array(count * dim);
  for (let i = 0; i < vectors.length; i++, at += 2) vectors[i] = view.getUint16(at, true);
  return { model: h.model, dim, interval: h.interval, duration: h.duration, complete: h.complete, times, vectors };
}

// ---------------------------------------------------------------------------
// Search

/** Source seconds, `[from, to]`. */
export type TimeRange = [number, number];

export interface SearchFile {
  asset: string;
  index: FootageIndex;
  /** Search only these parts of the file (the timeline's scope: what the clips play). Absent: all of it. */
  ranges?: TimeRange[];
  /** Leave these parts out ("more like this": not the moment itself). */
  skip?: TimeRange[];
}

export interface SearchOptions {
  /** Most hits returned (default 8). */
  limit?: number;
  /** Seconds kept free around a hit before another one of the same file may start (default 3). */
  minSpacing?: number;
  /** A neighbour belongs to a hit's range while its lift is at least this fraction of the peak's (default 0.7). */
  rangeKeep?: number;
  /** Most seconds a range reaches on each side of its peak (default 15). */
  maxRange?: number;
  /** Lift under which a hit is `weak` (default WEAK_LIFT). */
  weakLift?: number;
}

export interface VisualHit {
  asset: string;
  /** The range, file seconds. */
  start: number;
  end: number;
  /** The best moment of the range. */
  peak: number;
  /** Cosine of the peak against the query. */
  similarity: number;
  /** 0..1: the peak's lift over the footage's typical score, as a fraction of the best hit's. */
  score: number;
  /** Close to the typical score: maybe not there at all. */
  weak?: boolean;
}

export interface VisualSearch {
  hits: VisualHit[];
  /** The median cosine of everything searched (the "typical" score hits are measured against). */
  baseline: number;
  /** Samples and seconds of footage the query was compared with. */
  samples: number;
  seconds: number;
}

const inAny = (t: number, ranges: TimeRange[] | undefined, pad: number) => !!ranges && ranges.some(([a, b]) => t >= a - pad && t <= b + pad);

/** Cosine of every sample against a unit query vector (NaN where the file's `ranges`/`skip` leave a sample out). */
export function scoreIndex(file: Pick<SearchFile, "index" | "ranges" | "skip">, query: ArrayLike<number>): Float32Array {
  const { index } = file;
  const { dim } = index;
  if (query.length !== dim) throw new Error(`footage search: a query of ${query.length} numbers against an index of ${dim}`);
  const table = float16Table();
  const count = index.times.length;
  const out = new Float32Array(count);
  const v = index.vectors;
  // A sample stands for the half interval around it.
  const pad = index.interval / 2;
  for (let i = 0; i < count; i++) {
    const t = index.times[i];
    if ((file.ranges && !inAny(t, file.ranges, pad)) || inAny(t, file.skip, 0)) {
      out[i] = NaN;
      continue;
    }
    let dot = 0;
    const o = i * dim;
    for (let k = 0; k < dim; k++) dot += table[v[o + k]] * query[k];
    out[i] = dot;
  }
  return out;
}

function median(values: Float32Array): number {
  if (!values.length) return 0;
  const s = Float32Array.from(values).sort();
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

/** The best moments of several files for a query vector (see the top of this file). */
export function searchIndexes(files: SearchFile[], query: ArrayLike<number>, opts: SearchOptions = {}): VisualSearch {
  const limit = opts.limit ?? 8;
  const minSpacing = opts.minSpacing ?? 3;
  const rangeKeep = opts.rangeKeep ?? 0.7;
  const maxRange = opts.maxRange ?? 15;
  const weakLift = opts.weakLift ?? WEAK_LIFT;
  const q = unit(query);
  const scored = files.map((f) => ({ f, scores: scoreIndex(f, q), taken: new Uint8Array(f.index.times.length) }));
  // Every sample searched, pooled: the typical score, and the candidates best first.
  const all: { file: number; i: number; s: number }[] = [];
  let seconds = 0;
  scored.forEach(({ f, scores }, file) => {
    let n = 0;
    for (let i = 0; i < scores.length; i++) {
      if (Number.isNaN(scores[i])) continue;
      all.push({ file, i, s: scores[i] });
      n++;
    }
    seconds += f.index.duration > 0 ? Math.min(f.index.duration, n * f.index.interval) : 0;
  });
  const baseline = median(Float32Array.from(all, (c) => c.s));
  all.sort((a, b) => b.s - a.s || a.file - b.file || a.i - b.i);
  const hits: VisualHit[] = [];
  let bestLift = 0;
  for (const c of all) {
    if (hits.length >= limit) break;
    const { f, scores, taken } = scored[c.file];
    if (taken[c.i]) continue;
    const lift = c.s - baseline;
    // Nothing left above the typical score. The best moment is always given, even when all the footage scores alike.
    if (lift <= 0 && hits.length) break;
    const { times, interval } = f.index;
    const peak = times[c.i];
    const belongs = (j: number, from: number) =>
      !taken[j] && !Number.isNaN(scores[j]) && scores[j] - baseline >= rangeKeep * lift && Math.abs(times[j] - peak) <= maxRange && Math.abs(times[j] - times[from]) <= interval * 1.5;
    let lo = c.i;
    let hi = c.i;
    while (lo > 0 && belongs(lo - 1, lo)) lo--;
    while (hi < times.length - 1 && belongs(hi + 1, hi)) hi++;
    for (let j = 0; j < times.length; j++) if (times[j] >= times[lo] - minSpacing && times[j] <= times[hi] + minSpacing) taken[j] = 1;
    if (!hits.length) bestLift = lift;
    // A sample stands for the half interval on each side of it; the last one of a file, for the rest of the file.
    const last = hi === times.length - 1 && f.index.complete;
    const end = f.index.duration > 0 ? (last ? f.index.duration : Math.min(f.index.duration, times[hi] + interval / 2)) : times[hi];
    hits.push({
      asset: f.asset,
      start: r3(Math.max(0, times[lo] - interval / 2)),
      end: r3(Math.max(end, times[lo])),
      peak: r3(peak),
      similarity: r4(c.s),
      score: r3(bestLift > 0 ? Math.max(0, Math.min(1, lift / bestLift)) : 1),
      ...(lift < weakLift ? { weak: true } : {}),
    });
  }
  return { hits, baseline: r4(baseline), samples: all.length, seconds: r3(seconds) };
}

/** The best moments of one file. */
export function searchIndex(index: FootageIndex, query: ArrayLike<number>, opts: SearchOptions & { ranges?: TimeRange[]; skip?: TimeRange[] } = {}): VisualSearch {
  return searchIndexes([{ asset: "", index, ranges: opts.ranges, skip: opts.skip }], query, opts);
}

// ---------------------------------------------------------------------------
// File time ↔ timeline time

export interface TimelinePlace {
  clip: string;
  /** Timeline seconds. */
  time: number;
}

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** Source seconds a clip plays, `[from, to)`, its speed and its timeline length (null when its length cannot be known). */
function clipSource(project: Project, clipId: string, sources: Sources): { from: number; to: number; speed: number; length: number } | null {
  const c = project.clips.find((x) => x.id === clipId)!;
  const asset = project.assets.find((a) => a.id === c.asset);
  const speed = speedApplies(asset?.type) ? clipSpeed(c) : 1;
  let length: number;
  try {
    length = lengthOf(c, sources, project.assets);
  } catch {
    return null;
  }
  return { from: c.in, to: c.in + length * speed, speed, length };
}

/**
 * Where a moment of a file shows on the timeline: one place per clip that
 * plays that part of the file (none: the moment is not in the edit). A clip
 * that plays faster or slower maps through its speed; a photo's clip shows
 * the photo from its start.
 */
export function fileTimeToTimeline(project: Project, assetId: string, t: number, sources: Sources = {}): TimelinePlace[] {
  const asset = project.assets.find((a) => a.id === assetId);
  if (!asset) return [];
  const out: TimelinePlace[] = [];
  for (const c of project.clips) {
    if (c.asset !== assetId) continue;
    if (asset.type === "image") {
      out.push({ clip: c.id, time: r6(c.start) });
      continue;
    }
    const s = clipSource(project, c.id, sources);
    // The last instant belongs to the clip that follows (a cut at `to`).
    if (!s || t < s.from - 1e-6 || t >= s.to - 1e-6) continue;
    out.push({ clip: c.id, time: r6(c.start + (Math.max(t, s.from) - s.from) / s.speed) });
  }
  return out.sort((a, b) => a.time - b.time);
}

/** The file moments shown at a timeline time: one per clip playing then (the reverse of fileTimeToTimeline). */
export function timelineToFileTime(project: Project, time: number, sources: Sources = {}): { clip: string; asset: string; time: number }[] {
  const out: { clip: string; asset: string; time: number }[] = [];
  for (const c of project.clips) {
    const asset = project.assets.find((a) => a.id === c.asset);
    const s = asset ? clipSource(project, c.id, sources) : null;
    if (!asset || !s || time < c.start - 1e-6 || time >= c.start + s.length - 1e-6) continue;
    out.push({ clip: c.id, asset: c.asset, time: asset.type === "image" ? 0 : r6(s.from + (Math.max(time, c.start) - c.start) * s.speed) });
  }
  return out;
}

/** The parts of a file its clips play, merged (the timeline's search scope). */
export function usedRanges(project: Project, assetId: string, sources: Sources = {}): TimeRange[] {
  const asset = project.assets.find((a) => a.id === assetId);
  const ranges: TimeRange[] = [];
  for (const c of project.clips) {
    if (c.asset !== assetId) continue;
    if (asset?.type === "image") {
      ranges.push([0, 0]);
      continue;
    }
    const s = clipSource(project, c.id, sources);
    if (s && s.to > s.from) ranges.push([s.from, s.to]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const out: TimeRange[] = [];
  for (const r of ranges) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Text search (always there: transcripts and visual logs)

/** What is said in a file and what its visual log describes (either may be absent). */
export interface TextSource {
  asset: string;
  /** The transcript's words, in order (file seconds). */
  words?: { text: string; start: number; end: number }[];
  /** The visual log's scenes. */
  scenes?: { start: number; end: number; caption: string }[];
  /** Search only these parts of the file. */
  ranges?: TimeRange[];
}

export interface TextHit {
  asset: string;
  start: number;
  end: number;
  /** Where to jump: the first matching word, or the scene's start. */
  peak: number;
  /** 1: every word of the query, in a row. Less: some of them, or not in a row. */
  score: number;
  source: "speech" | "log";
  /** The words around the match, or the scene's description. */
  text: string;
}

/** Scripts written without spaces between words (Chinese, Japanese, Thai…): matched as one run of characters. */
const unspaced = (s: string) => /[\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/.test(s);

/** Lower case, no accents, punctuation as spaces. */
export function foldText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The words of a query that count: short ones ("de", "a", "of") only when there is nothing else. */
export function queryWords(query: string): string[] {
  const all = [...new Set(foldText(query).split(" ").filter(Boolean))];
  const long = all.filter((w) => w.length > 2 || unspaced(w));
  return long.length ? long : all;
}

/** A spoken or written word matches a query word: the same, or starting with it (plurals, verb endings) when it is long enough. */
const wordMatches = (word: string, q: string) => word === q || (q.length >= 4 && word.startsWith(q)) || (word.length >= 4 && q.startsWith(word) && q.length - word.length <= 2);

/** Words a speech hit may span, and the words of context shown around it. */
const SPEECH_WINDOW = 12;
const SPEECH_CONTEXT = 4;
/** Fraction of the query's words a partial match needs. */
const MIN_FRACTION = 0.5;

/**
 * Where `phrase` (folded) is in a list of folded tokens, as `[first, last]`
 * token indexes: starting at a word, ending at one (or inside one when the
 * phrase's last word is long: "skate" finds "skates"); `tight`: tokens joined
 * with nothing between, any position.
 */
function findPhrase(tokens: string[], phrase: string, tight: boolean): [number, number][] {
  const needle = tight ? phrase.replace(/ /g, "") : phrase;
  if (!needle) return [];
  const starts: number[] = [];
  let text = "";
  for (const tok of tokens) {
    if (text && !tight) text += " ";
    starts.push(text.length);
    text += tight ? tok.replace(/ /g, "") : tok;
  }
  const at = (pos: number) => {
    let i = starts.length - 1;
    while (i > 0 && starts[i] > pos) i--;
    return i;
  };
  const open = needle.length - needle.lastIndexOf(" ") - 1 >= 4;
  const out: [number, number][] = [];
  for (let pos = text.indexOf(needle); pos >= 0; pos = text.indexOf(needle, pos + 1)) {
    const end = pos + needle.length;
    if (!tight && ((pos > 0 && text[pos - 1] !== " ") || (!open && end < text.length && text[end] !== " "))) continue;
    const pair: [number, number] = [at(pos), at(end - 1)];
    if (!out.length || pair[0] > out[out.length - 1][1]) out.push(pair);
  }
  return out;
}

function speechHits(src: TextSource, q: string[], phrase: string): TextHit[] {
  const words = (src.words ?? []).filter((w) => foldText(w.text));
  if (!words.length) return [];
  const pad = FOOTAGE_INTERVAL / 2;
  const folded = words.map((w) => foldText(w.text));
  const allowed = (i: number) => !src.ranges || inAny(words[i].start, src.ranges, pad);
  const hits: (TextHit & { from: number; to: number })[] = [];
  const add = (from: number, to: number, score: number) => {
    const a = Math.max(0, from - SPEECH_CONTEXT);
    const b = Math.min(words.length - 1, to + SPEECH_CONTEXT);
    hits.push({
      asset: src.asset, start: r3(words[from].start), end: r3(Math.max(words[to].end, words[from].start)), peak: r3(words[from].start), score: r3(score), source: "speech",
      text: `${a > 0 ? "… " : ""}${words.slice(a, b + 1).map((w) => w.text.trim()).join(" ")}${b < words.length - 1 ? " …" : ""}`,
      from, to,
    });
  };
  // The whole query said in a row.
  for (const [from, to] of findPhrase(folded, phrase, unspaced(phrase))) if (allowed(from)) add(from, to, 1);
  const covered = (i: number) => hits.some((h) => i >= h.from && i <= h.to);
  // Else the best windows: as many different words of the query as possible, close together.
  /** Which query word (index) each spoken word matches, or -1. */
  const match = folded.map((w, i) => (allowed(i) && !covered(i) ? q.findIndex((x) => w.split(" ").some((part) => wordMatches(part, x))) : -1));
  const windows: { from: number; to: number; n: number }[] = [];
  for (let i = 0; i < words.length; i++) {
    if (match[i] < 0) continue;
    const seen = new Set<number>();
    let to = i;
    for (let j = i; j < words.length && j < i + SPEECH_WINDOW && words[j].start - words[i].start <= 15; j++) {
      if (match[j] < 0 || seen.has(match[j])) continue;
      seen.add(match[j]);
      to = j;
    }
    windows.push({ from: i, to, n: seen.size });
  }
  windows.sort((a, b) => b.n - a.n || a.to - a.from - (b.to - b.from) || a.from - b.from);
  const used: [number, number][] = [];
  for (const w of windows) {
    if (w.n / q.length < MIN_FRACTION) break;
    if (used.some(([a, b]) => w.from <= b && w.to >= a)) continue;
    used.push([w.from, w.to]);
    // Not in a row (or another form of the word): a little under a phrase.
    add(w.from, w.to, (w.n / q.length) * 0.9);
  }
  return hits.map(({ from: _from, to: _to, ...h }) => h);
}

function logHits(src: TextSource, q: string[], phrase: string): TextHit[] {
  const pad = FOOTAGE_INTERVAL / 2;
  const hits: TextHit[] = [];
  for (const scene of src.scenes ?? []) {
    if (src.ranges && !src.ranges.some(([a, b]) => scene.start <= b + pad && scene.end >= a - pad)) continue;
    const text = foldText(scene.caption);
    if (!text) continue;
    const parts = text.split(" ");
    const whole = findPhrase(parts, phrase, unspaced(phrase)).length > 0;
    const n = q.filter((x) => parts.some((p) => wordMatches(p, x))).length;
    const score = whole ? 1 : (n / q.length) * 0.9;
    if (!whole && n / q.length < MIN_FRACTION) continue;
    hits.push({ asset: src.asset, start: r3(scene.start), end: r3(Math.max(scene.end, scene.start)), peak: r3(scene.start), score: r3(score), source: "log", text: scene.caption.trim() });
  }
  return hits;
}

/**
 * Where the query's words are said (transcripts) or described (visual logs),
 * accents and case ignored: best first, then in file order.
 */
export function searchText(sources: TextSource[], query: string, opts: { limit?: number } = {}): TextHit[] {
  const q = queryWords(query);
  const phrase = foldText(query);
  if (!q.length) return [];
  const hits = sources.flatMap((s) => [...speechHits(s, q, phrase), ...logHits(s, q, phrase)]);
  const order = new Map(sources.map((s, i) => [s.asset, i]));
  hits.sort((a, b) => b.score - a.score || order.get(a.asset)! - order.get(b.asset)! || a.start - b.start);
  return hits.slice(0, opts.limit ?? 8);
}

// ---------------------------------------------------------------------------
// One list

export interface FootageHit {
  asset: string;
  start: number;
  end: number;
  peak: number;
  score: number;
  weak?: boolean;
  source: "visual" | "speech" | "log";
  /** Speech: the words around the match. Log: the scene's description. */
  text?: string;
  /** Visual: cosine against the query. */
  similarity?: number;
  /** Where the peak shows on the timeline (absent: not in the edit). */
  timeline?: TimelinePlace[];
}

/**
 * Visual and text hits in one list, best first. Text matches are exact and
 * visual ones relative, so on the same score the text one comes first; a weak
 * visual hit goes under every sure one.
 */
export function mergeHits(visual: VisualHit[], text: TextHit[], limit = 8): FootageHit[] {
  const rank = (h: FootageHit) => (h.source === "visual" ? (h.weak ? h.score * 0.4 : h.score) : h.score);
  const all: FootageHit[] = [...text.map((h) => ({ ...h })), ...visual.map((h) => ({ ...h, source: "visual" as const }))];
  return all
    .map((h, i) => ({ h, i }))
    .sort((a, b) => rank(b.h) - rank(a.h) || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.h);
}
