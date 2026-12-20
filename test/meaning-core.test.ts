/**
 * The search by meaning, pure (src/core/meaning-search.ts): the passages, the
 * index file, the search over hand-made vectors and the merge with the word
 * hits. No model: vectors of dimension 4 written here.
 */
import { describe, expect, it } from "vitest";
import { mergeHits, type TextHit, type VisualHit } from "../src/core/footage-search.js";
import {
  appendPassages,
  chunkWords,
  decodeMeaningHeader,
  decodeMeaningIndex,
  emptyMeaningIndex,
  encodeMeaningIndex,
  MEANING_MIN,
  MEANING_SURE,
  meaningRank,
  meaningRelevance,
  searchMeaning,
  sentences,
  sourceText,
  type MeaningFile,
  type MeaningHit,
  type SpokenWord,
  withMeaning,
} from "../src/core/meaning-search.js";

/** Words one after the other, 0.3 s each, no pause (a pause where the text has "|"). */
function words(text: string, from = 0): SpokenWord[] {
  const out: SpokenWord[] = [];
  let t = from;
  for (const w of text.split(" ")) {
    if (w === "|") {
      t += 1;
      continue;
    }
    out.push({ text: w, start: t, end: t + 0.3 });
    t += 0.3;
  }
  return out;
}
const many = (n: number, word = "word") => Array.from({ length: n }, (_, i) => `${word}${i}`).join(" ");

describe("passages", () => {
  it("sentences end at punctuation, at a pause of 0.8 s, at 40 words, and at the last word", () => {
    expect(sentences(words("one two. three four? five | six"))).toEqual([[0, 1], [2, 3], [4, 4], [5, 5]]);
    const long = words(many(50));
    expect(sentences(long)).toEqual([[0, 39], [40, 49]]);
  });
  it("one passage per sentence, with the next ones while they fit in 60 words", () => {
    const w = words(`${many(20, "a")}. ${many(20, "b")}. ${many(30, "c")}.`.replace(/\. /g, ". "));
    const p = chunkWords(w);
    expect(p).toHaveLength(3);
    expect([p[0].first, p[0].last]).toEqual([0, 39]); // 20 + 20 fit, + 30 does not
    expect([p[1].first, p[1].last]).toEqual([20, 69]);
    expect([p[2].first, p[2].last]).toEqual([40, 69]);
    expect(p[2].end).toBe(w[69].end);
    expect(p[0].start).toBe(w[0].start);
    for (const x of p) expect(x.last - x.first + 1).toBeLessThanOrEqual(60);
  });
  it("a single long sentence is one passage; an empty list gives none", () => {
    expect(chunkWords([])).toEqual([]);
    const p = chunkWords(words(many(45)));
    expect(p.map((x) => [x.first, x.last])).toEqual([[0, 44], [40, 44]]);
  });
  it("Chinese words are joined without spaces and weigh half a word per character", () => {
    const w: SpokenWord[] = ["你好", "世界", "hello"].map((text, i) => ({ text, start: i, end: i + 0.5 }));
    expect(chunkWords(w)[0].text).toBe("你好世界 hello");
    // 100 two-character words weigh 100 words: two sentences of 40, one of 20.
    const zh = Array.from({ length: 100 }, (_, i) => ({ text: "你好", start: i * 0.3, end: i * 0.3 + 0.3 }));
    expect(sentences(zh)).toEqual([[0, 39], [40, 79], [80, 99]]);
  });
  it("the transcript's identity changes with its text, not with its times", () => {
    const w = words("hello there friend");
    const moved = w.map((x) => ({ ...x, start: x.start + 5, end: x.end + 5 }));
    expect(sourceText(moved)).toBe(sourceText(w));
    expect(sourceText(w.map((x, i) => (i === 1 ? { ...x, text: "here" } : x)))).not.toBe(sourceText(w));
  });
});

describe("the index file", () => {
  const index = appendPassages(emptyMeaningIndex("abc", 10, 2, 4), [[0, 4], [5, 9]], [[1, 0, 0, 0], [0, 3, 4, 0]]);
  it("encodes and decodes the same spans and vectors", () => {
    const back = decodeMeaningIndex(encodeMeaningIndex({ ...index, complete: true }))!;
    expect(back).not.toBeNull();
    expect([...back.spans]).toEqual([0, 4, 5, 9]);
    expect([...back.vectors]).toEqual([...index.vectors]);
    expect(back).toMatchObject({ source: "abc", words: 10, total: 2, dim: 4, complete: true });
  });
  it("the header from the first bytes; damaged files are refused", () => {
    const bytes = encodeMeaningIndex(index);
    expect(decodeMeaningHeader(bytes.subarray(0, 256))).toMatchObject({ count: 2, total: 2, source: "abc", complete: false });
    expect(decodeMeaningIndex(bytes.subarray(0, bytes.length - 2))).toBeNull();
    const other = bytes.slice();
    other[0] = 0x58;
    expect(decodeMeaningIndex(other)).toBeNull();
    const version = bytes.slice();
    version[4] = 9;
    expect(decodeMeaningIndex(version)).toBeNull();
  });
});

/** A file whose passages are single words, with the given vectors. */
function file(asset: string, vectors: number[][], o: { words?: SpokenWord[]; ranges?: [number, number][]; spans?: [number, number][] } = {}): MeaningFile {
  const w = o.words ?? vectors.map((_, i) => ({ text: `w${i}`, start: i * 10, end: i * 10 + 5 }));
  const spans = o.spans ?? vectors.map((_, i) => [i, i] as [number, number]);
  const index = { ...appendPassages(emptyMeaningIndex("src", w.length, spans.length, 4), spans, vectors), complete: true };
  return { asset, index, words: w, ...(o.ranges ? { ranges: o.ranges } : {}) };
}
/** A unit vector whose cosine with [1, 0, 0, 0] is `c`. */
const at = (c: number): number[] => [c, Math.sqrt(1 - c * c), 0, 0];
const Q = [1, 0, 0, 0];

describe("searchMeaning", () => {
  it("never under MEANING_MIN; weak under MEANING_SURE; at most three", () => {
    const hits = searchMeaning([file("a", [at(0.9), at(0.8), at(0.7), at(MEANING_SURE - 0.01), at(MEANING_MIN - 0.01)])], Q, { limit: 10 });
    // Vectors are stored as half floats: cosines come back to about 3 decimals.
    expect(hits.map((h) => h.similarity)).toEqual([0.9, 0.8, 0.7, MEANING_SURE - 0.01].map((x) => expect.closeTo(x, 2)));
    expect(hits.map((h) => h.weak)).toEqual([false, false, false, true]);
    expect(searchMeaning([file("a", [at(0.9), at(0.8), at(0.7), at(0.66)])], Q)).toHaveLength(3);
  });
  it("of two passages of one file that overlap in time, the better one only", () => {
    const w = words(many(10));
    const hits = searchMeaning([file("a", [at(0.8), at(0.75)], { words: w, spans: [[0, 5], [3, 9]] })], Q);
    expect(hits).toHaveLength(1);
    expect(hits[0].similarity).toBeCloseTo(0.8, 2);
  });
  it("with 20 passages or more, the relative rule drops a hit far under the best one's lift; with fewer it does not", () => {
    const low = Array.from({ length: 18 }, () => at(0.1));
    const big = searchMeaning([file("a", [at(0.9), at(0.65), ...low])], Q);
    expect(big.map((h) => h.similarity)).toEqual([expect.closeTo(0.9, 2)]);
    const small = searchMeaning([file("a", [at(0.9), at(0.65), at(0.1)])], Q);
    expect(small.map((h) => h.similarity)).toEqual([0.9, 0.65].map((x) => expect.closeTo(x, 2)));
  });
  it("ranges leave out passages outside them; a wrong word count skips the file; times come from the words given", () => {
    expect(searchMeaning([file("a", [at(0.9), at(0.8)], { ranges: [[9, 16]] })], Q).map((h) => h.start)).toEqual([10]);
    const f = file("a", [at(0.9)]);
    expect(searchMeaning([{ ...f, words: [...f.words, { text: "x", start: 50, end: 51 }] }], Q)).toEqual([]);
    const moved = { ...f, words: f.words.map((w) => ({ ...w, start: w.start + 3, end: w.end + 3 })) };
    expect(searchMeaning([moved], Q)[0]).toMatchObject({ start: 3, end: 8, text: "w0" });
  });
});

describe("withMeaning", () => {
  const said: TextHit = { asset: "a", start: 10, end: 14, peak: 11, score: 0.45, source: "speech", text: "about the price" };
  const m = (o: Partial<MeaningHit>): MeaningHit => ({ asset: "a", start: 0, end: 20, similarity: 0.72, lift: 1, weak: false, text: "the course costs four hundred reais", ...o });
  it("over a word hit of the same file: one row, the word hit's, with the better rank (never lowered)", () => {
    const out = withMeaning([said], [m({})]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ text: "about the price", score: meaningRank(m({})) });
    expect(out[0].match).toBeUndefined();
    expect(withMeaning([{ ...said, score: 1 }], [m({})])[0].score).toBe(1);
  });
  it("alone: a speech row marked meaning, at its start, ranked by relevance × lift; inputs not changed", () => {
    const input = [said];
    const hit = m({ asset: "b", lift: 0.9, similarity: 0.7 });
    const out = withMeaning(input, [hit]);
    expect(out[1]).toEqual({ asset: "b", start: 0, end: 20, peak: 0, score: Math.round(meaningRelevance(0.7) * 0.9 * 1000) / 1000, source: "speech", text: hit.text, match: "meaning", similarity: 0.7 });
    expect(input).toEqual([said]);
    expect(said.score).toBe(0.45);
    expect(withMeaning([], [m({ weak: true, similarity: 0.62 })])[0].weak).toBe(true);
  });
  it("relevance: how likely a passage is the right one, from its cosine; a row under MEANING_SURE is weak", () => {
    expect(meaningRelevance(0.6)).toBe(0.08);
    expect(meaningRelevance(MEANING_SURE)).toBeCloseTo(0.3, 1);
    expect(meaningRelevance(0.8)).toBe(0.97);
    expect(meaningRelevance(0.5)).toBe(0.08);
    const [row] = mergeHits([], withMeaning([], [m({ similarity: 0.62, lift: 1, weak: true })]));
    expect(row.weak).toBe(true);
    const [sure] = mergeHits([], withMeaning([], [m({ similarity: 0.7, lift: 1 })]));
    expect(sure.weak).toBeUndefined();
  });
  it("in the list: a sure meaning hit is above a weak picture hit and under the query said word for word", () => {
    const exact: TextHit = { ...said, asset: "c", score: 1 };
    const picture: VisualHit = { asset: "d", start: 0, end: 2, peak: 1, similarity: 0.07, score: 1, weak: true };
    const list = mergeHits([picture], withMeaning([exact], [m({ asset: "b", similarity: 0.75 })]), 8);
    expect(list.map((h) => h.asset)).toEqual(["c", "b", "d"]);
  });
});
