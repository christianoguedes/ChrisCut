/**
 * Search what is said by its meaning (pure, no Node: the web reuses it).
 *
 * A transcript is cut into passages (`chunkWords`): one per sentence, that
 * sentence and the next ones while they fit in `CHUNK_WORDS`, so wherever a
 * subject starts some passage starts there. The speech meaning model
 * (gte-multilingual-base int8, `src/server/meaning-index.ts`) turns each
 * passage and the query into unit vectors; `searchMeaning` keeps the
 * passages close enough to the query, at most `MEANING_HITS`, and
 * `withMeaning` puts them in the list of word hits (a moment found both ways
 * is one row).
 *
 * The numbers. The model and the passage size were chosen on made-up
 * transcripts (`docs/meaning-search/bench.mjs`: six transcripts, 109 queries;
 * 24 / 40 / 60 / 80-word passages gave 76 / 77 / 84 / 81% at a strict noise
 * limit). The thresholds were measured again on real transcripts
 * (`docs/meaning-search/compare/`: five real videos in Portuguese and
 * English, about 21 minutes, Whisper transcripts, every hit judged blind):
 *
 *   cosine        hits judged   right   right or partly
 *   0.545–0.600        31          2         5
 *   0.600–0.625        12          0         5
 *   0.625–0.650        10          5         6
 *   0.650–0.700        26         14        20
 *   0.700 and up        7          6         7
 *
 * so a passage under `MEANING_MIN` (0.6) is never shown and one under
 * `MEANING_SURE` (0.632, where `meaningRelevance` crosses `RELEVANCE_WEAK`)
 * is weak. `MEANING_CURVE` is drawn from the same table. Not measured: Apple
 * Silicon and processors with only AVX2 (quantized models give slightly
 * different cosines per processor family), and the passage rule for scripts
 * written without spaces (reasoned, not measured).
 */
import { curve, float16Table, toFloat16, unit, type TextHit, type TimeRange } from "./footage-search.js";

/** A passage: sentences in a row, up to this many words. */
export const CHUNK_WORDS = 60;
/** A sentence with no end in sight is cut here. */
export const SENTENCE_WORDS = 40;
/** Seconds of silence that end a sentence. */
export const SENTENCE_PAUSE = 0.8;
/** Under this cosine a passage is never shown (real transcripts: 2 right of 31 hits under 0.6). */
export const MEANING_MIN = 0.6;
/** Under this one it is shown as weak (where `meaningRelevance` crosses `RELEVANCE_WEAK`). */
export const MEANING_SURE = 0.632;
/** A hit's lift over the median cosine must be at least this much of the best hit's lift. */
export const MEANING_REL = 0.8;
/** At most this many hits by meaning in one answer. */
export const MEANING_HITS = 3;
/** With fewer passages than this in the search, the relative rule is skipped (a median of a handful says nothing). A safeguard, not measured. */
export const MEANING_REL_MIN_CHUNKS = 20;
/** The model's limit, in tokens. */
export const MEANING_MAX_TOKENS = 512;
/** Goes in every index: change it when the model, the passages or the tokenizer change, and every index is made again. */
export const MEANING_MODEL_VERSION = "gte-mb-int8-1";
/** The model's vector size. */
export const MEANING_DIM = 768;
/** The index file's format version. */
export const MEANING_INDEX_VERSION = 1;

/**
 * A passage's cosine → how likely it is the right one: drawn from the real
 * transcripts' table above (the share judged right, smoothed). The meaning
 * side of the relevance scale of `mergeHits`.
 */
export const MEANING_CURVE: [number, number][] = [
  [0.6, 0.08],
  [0.625, 0.2],
  [0.65, 0.55],
  [0.7, 0.68],
  [0.75, 0.92],
  [0.8, 0.97],
];
export const meaningRelevance = (cosine: number) => curve(MEANING_CURVE, cosine);

export interface SpokenWord {
  text: string;
  start: number;
  end: number;
}

/** A passage of a transcript: words `first..last` (indexes in the words list). */
export interface Passage {
  first: number;
  last: number;
  start: number;
  end: number;
  text: string;
}

// ---------------------------------------------------------------------------
// Passages

const ENDS = /[.?!…。？！]["'”’)\]]*$/;
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const onlyCjk = (s: string) => [...s].every((c) => CJK.test(c) || /[\p{P}\s]/u.test(c)) && CJK.test(s);

/** How much of the word budget a word takes: 1, or half a word per character in scripts written without spaces. */
export const wordWeight = (text: string) => (onlyCjk(text) ? Math.max(0.5, [...text].filter((c) => CJK.test(c)).length / 2) : 1);

/** The words as one text: a space between words, none between two characters of a script written without spaces. */
export function joinWords(words: { text: string }[]): string {
  let out = "";
  for (const w of words) {
    const s = w.text.trim();
    if (!s) continue;
    if (out && !(CJK.test(out[out.length - 1]) && CJK.test(s[0]))) out += " ";
    out += s;
  }
  return out;
}

/** `[first, last]` word indexes of each sentence. */
export function sentences(words: SpokenWord[]): [number, number][] {
  const out: [number, number][] = [];
  let first = 0;
  let weight = 0;
  for (let i = 0; i < words.length; i++) {
    weight += wordWeight(words[i].text);
    const next = words[i + 1];
    if (!next || ENDS.test(words[i].text.trim()) || next.start - words[i].end >= SENTENCE_PAUSE || weight >= SENTENCE_WORDS) {
      out.push([first, i]);
      first = i + 1;
      weight = 0;
    }
  }
  return out;
}

/** One passage per sentence: that sentence and the next ones while they fit in `CHUNK_WORDS`. */
export function chunkWords(words: SpokenWord[]): Passage[] {
  const sents = sentences(words);
  const weights = sents.map(([a, b]) => {
    let n = 0;
    for (let i = a; i <= b; i++) n += wordWeight(words[i].text);
    return n;
  });
  const out: Passage[] = [];
  for (let i = 0; i < sents.length; i++) {
    let last = i;
    let total = weights[i];
    while (last + 1 < sents.length && total + weights[last + 1] <= CHUNK_WORDS) total += weights[++last];
    const first = sents[i][0];
    const end = sents[last][1];
    out.push({ first, last: end, start: words[first].start, end: words[end].end, text: joinWords(words.slice(first, end + 1)) });
  }
  return out;
}

/** What identifies a transcript's text for the index: changes when a word's text changes, not when times do. */
export function sourceText(words: SpokenWord[]): string {
  return MEANING_MODEL_VERSION + "\n" + words.map((w) => w.text.trim()).join("\n");
}

// ---------------------------------------------------------------------------
// The index file

export interface MeaningIndex {
  /** `MEANING_MODEL_VERSION`. */
  model: string;
  dim: number;
  /** Hex SHA-256 of `sourceText(words)` (the server computes it; the core only carries it). */
  source: string;
  /** How many words the transcript had (a cheap sanity check). */
  words: number;
  /** Passages the whole transcript has. */
  total: number;
  complete: boolean;
  /** Two per passage: first, last. */
  spans: Uint32Array;
  /** `dim` half floats per passage (`toFloat16`), unit length. */
  vectors: Uint16Array;
}

/** What the start of an index file says about it. */
export interface MeaningIndexHeader {
  model: string;
  dim: number;
  /** Passages in the file. */
  count: number;
  total: number;
  words: number;
  source: string;
  complete: boolean;
  /** Where the spans start, and the size the whole file must have. */
  offset: number;
  bytes: number;
}

const MAGIC = [0x43, 0x43, 0x4d, 0x49]; // "CCMI"

/** An empty index of a transcript (no passage read yet). */
export function emptyMeaningIndex(source: string, words: number, total: number, dim = MEANING_DIM): MeaningIndex {
  return { model: MEANING_MODEL_VERSION, dim, source, words, total, complete: total === 0, spans: new Uint32Array(0), vectors: new Uint16Array(0) };
}

/** The index with more passages at its end (`vectors`: `dim` numbers each, made unit length here). */
export function appendPassages(index: MeaningIndex, spans: [number, number][], vectors: ArrayLike<number>[]): MeaningIndex {
  const count = index.spans.length / 2;
  const n = spans.length;
  const outSpans = new Uint32Array((count + n) * 2);
  outSpans.set(index.spans);
  const out = new Uint16Array((count + n) * index.dim);
  out.set(index.vectors);
  for (let i = 0; i < n; i++) {
    outSpans[(count + i) * 2] = spans[i][0];
    outSpans[(count + i) * 2 + 1] = spans[i][1];
    const v = unit(vectors[i]);
    for (let k = 0; k < index.dim; k++) out[(count + i) * index.dim + k] = toFloat16(v[k] ?? 0);
  }
  return { ...index, spans: outSpans, vectors: out };
}

/** The index as the bytes of its file. */
export function encodeMeaningIndex(index: MeaningIndex): Uint8Array {
  const count = index.spans.length / 2;
  const head = new TextEncoder().encode(
    JSON.stringify({ model: index.model, dim: index.dim, count, total: index.total, words: index.words, source: index.source, complete: index.complete }),
  );
  const headLen = Math.ceil(head.length / 4) * 4;
  const out = new Uint8Array(12 + headLen + count * 8 + count * index.dim * 2);
  const view = new DataView(out.buffer);
  out.set(MAGIC);
  view.setUint32(4, MEANING_INDEX_VERSION, true);
  view.setUint32(8, headLen, true);
  out.fill(0x20, 12, 12 + headLen);
  out.set(head, 12);
  let at = 12 + headLen;
  for (let i = 0; i < count * 2; i++, at += 4) view.setUint32(at, index.spans[i], true);
  for (let i = 0; i < count * index.dim; i++, at += 2) view.setUint16(at, index.vectors[i], true);
  return out;
}

/** Reads the header from the first bytes of an index file. Null when it is not one, is of another version, or is cut before the header ends. */
export function decodeMeaningHeader(bytes: Uint8Array): MeaningIndexHeader | null {
  if (bytes.length < 12 || MAGIC.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== MEANING_INDEX_VERSION) return null;
  const headLen = view.getUint32(8, true);
  if (12 + headLen > bytes.length) return null;
  let h: Record<string, unknown>;
  try {
    h = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + headLen)));
  } catch {
    return null;
  }
  const dim = Number(h.dim);
  const count = Number(h.count);
  const total = Number(h.total);
  const words = Number(h.words);
  if (typeof h.model !== "string" || typeof h.source !== "string") return null;
  if (![dim, count, total, words].every((n) => Number.isInteger(n) && n >= 0) || dim === 0) return null;
  const offset = 12 + headLen;
  return { model: h.model, dim, count, total, words, source: h.source, complete: h.complete === true, offset, bytes: offset + count * 8 + count * dim * 2 };
}

/** Reads an index file; null when it is not one (another version, cut short, damaged). */
export function decodeMeaningIndex(bytes: Uint8Array): MeaningIndex | null {
  const h = decodeMeaningHeader(bytes);
  if (!h || bytes.length !== h.bytes) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = h.offset;
  const spans = new Uint32Array(h.count * 2);
  for (let i = 0; i < spans.length; i++, at += 4) spans[i] = view.getUint32(at, true);
  const vectors = new Uint16Array(h.count * h.dim);
  for (let i = 0; i < vectors.length; i++, at += 2) vectors[i] = view.getUint16(at, true);
  return { model: h.model, dim: h.dim, source: h.source, words: h.words, total: h.total, complete: h.complete, spans, vectors };
}

// ---------------------------------------------------------------------------
// The search

export interface MeaningFile {
  asset: string;
  index: MeaningIndex;
  /** The transcript's words now (times come from here). */
  words: SpokenWord[];
  /** Search only passages that touch one of these (the timeline's scope). */
  ranges?: TimeRange[];
}

export interface MeaningHit {
  asset: string;
  start: number;
  end: number;
  /** The cosine, 4 decimals. */
  similarity: number;
  /** 0..1: its lift over the median as a fraction of the best hit's. */
  lift: number;
  /** `similarity` under `MEANING_SURE`. */
  weak: boolean;
  /** The passage's words, cut at 240 characters with " …". */
  text: string;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r4 = (x: number) => Math.round(x * 10000) / 10000;
const TEXT_MAX = 240;

/**
 * The passages closest to the query (a unit vector), best first: at most
 * `limit`, none under `min`, a passage overlapping a better one of the same
 * file left out, and (with enough passages to tell) none whose lift over the
 * median is under `rel` of the best one's.
 */
export function searchMeaning(files: MeaningFile[], query: ArrayLike<number>, opts: { min?: number; sure?: number; rel?: number; limit?: number } = {}): MeaningHit[] {
  const min = opts.min ?? MEANING_MIN;
  const sure = opts.sure ?? MEANING_SURE;
  const rel = opts.rel ?? MEANING_REL;
  const limit = opts.limit ?? MEANING_HITS;
  const table = float16Table();
  const all: { file: MeaningFile; first: number; last: number; start: number; end: number; s: number }[] = [];
  for (const f of files) {
    const { index, words } = f;
    const count = index.spans.length / 2;
    if (index.words !== words.length || index.dim !== query.length) continue;
    let valid = true;
    for (let i = 0; i < count; i++) if (index.spans[i * 2 + 1] >= words.length || index.spans[i * 2] > index.spans[i * 2 + 1]) valid = false;
    if (!valid) continue;
    for (let i = 0; i < count; i++) {
      const first = index.spans[i * 2];
      const last = index.spans[i * 2 + 1];
      const start = words[first].start;
      const end = words[last].end;
      if (f.ranges && !f.ranges.some(([a, b]) => start < b && a < end)) continue;
      let s = 0;
      const base = i * index.dim;
      for (let k = 0; k < index.dim; k++) s += table[index.vectors[base + k]] * query[k];
      all.push({ file: f, first, last, start, end, s });
    }
  }
  if (!all.length) return [];
  all.sort((a, b) => b.s - a.s);
  const median = all[all.length >> 1].s;
  const top = all[0].s;
  const picks: MeaningHit[] = [];
  for (const x of all) {
    if (picks.length >= limit || x.s < min) break;
    if (picks.some((p) => p.asset === x.file.asset && p.start < x.end && x.start < p.end)) continue;
    const lift = top - median > 1e-6 ? (x.s - median) / (top - median) : 1;
    if (all.length >= MEANING_REL_MIN_CHUNKS && lift < rel) break;
    const text = joinWords(x.file.words.slice(x.first, x.last + 1));
    picks.push({
      asset: x.file.asset,
      start: r3(x.start),
      end: r3(x.end),
      similarity: r4(x.s),
      lift: r3(Math.max(0, Math.min(1, lift))),
      weak: x.s < sure,
      text: text.length > TEXT_MAX ? text.slice(0, TEXT_MAX).trimEnd() + " …" : text,
    });
  }
  return picks;
}

/** A meaning hit's place in the list: how likely it is what was asked, times its lift over the other passages. */
export const meaningRank = (m: Pick<MeaningHit, "similarity" | "lift">) => r3(meaningRelevance(m.similarity) * m.lift);

/**
 * The word hits with the meaning hits in: a moment found both ways is one
 * row (the word hit, which shows the matched words, with the better rank).
 * Inputs are not changed; word hits keep their order and meaning hits come after them.
 */
export function withMeaning(text: TextHit[], meaning: MeaningHit[]): TextHit[] {
  const out = text.map((h) => ({ ...h }));
  const overlaps = (h: TextHit, m: MeaningHit) => h.asset === m.asset && h.start < m.end && m.start < h.end;
  for (const m of [...meaning].sort((a, b) => meaningRank(b) - meaningRank(a))) {
    const rank = meaningRank(m);
    const same = out.filter((h) => h.source === "speech" && !h.match && overlaps(h, m));
    if (same.length) {
      for (const h of same) h.score = Math.max(h.score, rank);
      continue;
    }
    out.push({ asset: m.asset, start: m.start, end: m.end, peak: m.start, score: rank, source: "speech", text: m.text, match: "meaning", similarity: m.similarity, ...(m.weak ? { weak: true } : {}) });
  }
  return out;
}
