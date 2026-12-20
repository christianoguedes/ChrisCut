/**
 * The XLM-RoBERTa tokenizer of the speech meaning model
 * (src/core/xlmr-tokenizer.ts): the precompiled character map alone, the
 * normalization of the 408 fixture texts through a tiny Unigram model built
 * here with the real character map (test/fixtures/nmt-nfkc.charsmap.bin, taken
 * out of the real file), the Viterbi on that tiny model, and (only with
 * CHRIS_MEANING_REAL set, a folder with the real `sentencepiece.bpe.model`)
 * the 408 texts' ids as Python `sentencepiece` gives them
 * (test/fixtures/xlmr-tokens.json). The real file is never downloaded.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PieceType } from "../src/core/siglip-tokenizer.js";
import { CharsMap, XlmrTokenizer } from "../src/core/xlmr-tokenizer.js";

const fixtures = path.join(import.meta.dirname, "fixtures");
const charsmap = new Uint8Array(readFileSync(path.join(fixtures, "nmt-nfkc.charsmap.bin")));
const texts: { text: string; norm: string; ids: number[] }[] = JSON.parse(readFileSync(path.join(fixtures, "xlmr-tokens.json"), "utf8"));
const utf8 = new TextEncoder();
const fromUtf8 = (b: Uint8Array) => new TextDecoder().decode(b);

// ----- a minimal protobuf writer, to build a `.model`
const varint = (n: number): number[] => {
  const out: number[] = [];
  for (; n >= 0x80; n = Math.floor(n / 128)) out.push((n % 128) | 0x80);
  out.push(n);
  return out;
};
// Concatenated with `concat`, not spread: the character map is too long for the arguments of one call.
const bytesField = (no: number, body: number[] | Uint8Array): number[] => varint(no * 8 + 2).concat(varint(body.length), Array.from(body));
const strField = (no: number, s: string) => bytesField(no, utf8.encode(s));
const intField = (no: number, v: number) => [...varint(no * 8), ...varint(v)];
const floatField = (no: number, v: number) => [...varint(no * 8 + 5), ...new Uint8Array(new Float32Array([v]).buffer)];

type P = [piece: string, score: number, type?: number];
function model(pieces: P[], o: { modelType?: number; byteFallback?: boolean; charsmap?: Uint8Array } = {}): Uint8Array {
  let out: number[] = [];
  for (const [piece, score, type] of pieces) out = out.concat(bytesField(1, [...strField(1, piece), ...floatField(2, score), ...(type === undefined ? [] : intField(3, type))]));
  out = out.concat(bytesField(2, [...intField(3, o.modelType ?? 1), ...intField(35, o.byteFallback ? 1 : 0)]));
  out = out.concat(bytesField(3, strField(1, "nmt_nfkc").concat(o.charsmap ? bytesField(2, o.charsmap) : [], intField(3, 1), intField(4, 1), intField(5, 1))));
  return Uint8Array.from(out);
}
const HEAD: P[] = [["<unk>", 0, PieceType.Unknown], ["<s>", 0, PieceType.Control], ["</s>", 0, PieceType.Control]];
const TINY: P[] = [...HEAD, ["▁a", -1], ["▁ab", -1.5], ["b", -2], ["▁", -3], ["a", -3]];
const tiny = (extra: P[] = [], o: { charsmap?: Uint8Array } = {}) => new XlmrTokenizer(model([...TINY, ...extra], o));

describe("the precompiled character map", () => {
  const map = new CharsMap(charsmap);
  it("holds the trie and the replacements of the real file", () => {
    expect(map.units.length).toBe(44288);
    expect(map.normalized.length).toBe(60383);
  });
  it("finds the longest rule: ligatures and full-width forms are replaced, plain letters are not", () => {
    const rule = (s: string) => {
      const hit = map.longest(utf8.encode(s), 0);
      return hit ? fromUtf8(map.replacement(hit[1])) : null;
    };
    expect(rule("ﬁ")).toBe("fi");
    expect(rule("Ａ")).toBe("A");
    expect(rule("a")).toBeNull();
  });
});

describe("normalization", () => {
  it("gives what sentencepiece gives for the 408 fixture texts (spaces, controls, ligatures, emoji, lone surrogates…)", () => {
    const tok = tiny([], { charsmap });
    const wrong = texts.filter((f) => tok.normalize(f.text) !== f.norm);
    expect(wrong.map((f) => JSON.stringify(f.text))).toEqual([]);
  });
  it("only spaces give nothing", () => {
    const tok = tiny([], { charsmap });
    expect(tok.normalize("   ")).toBe("");
    expect(tok.normalize("")).toBe("");
  });
});

describe("the Viterbi on a tiny model", () => {
  const ids = new Map(TINY.map(([p], i) => [p, i]));
  it("takes the best path", () => {
    expect(tiny().encode("ab")).toEqual([ids.get("▁ab")]);
    expect(tiny().encode("a a")).toEqual([ids.get("▁a"), ids.get("▁a")]);
  });
  it("keeps the first path found when totals are equal (strictly greater replaces)", () => {
    // "▁ab" at −3 ties with "▁a" (−1) + "b" (−2): "▁ab" reaches the end first and stays.
    const tie = new XlmrTokenizer(model([...HEAD, ["▁a", -1], ["▁ab", -3], ["b", -2], ["▁", -3], ["a", -3]]));
    expect(tie.encode("ab")).toEqual([4]);
  });
  it("one unknown id for a character with no piece, and for a run of them", () => {
    const tok = tiny();
    expect(tok.encode("a€")).toEqual([ids.get("▁a"), 0]);
    expect(tok.encode("a€¥£")).toEqual([ids.get("▁a"), 0]);
  });
  it("the model's ids: sentencepiece's plus one, the unknown piece as 3; the input wrapped and cut", () => {
    const tok = tiny();
    expect(tok.ids("ab€")).toEqual([ids.get("▁ab")! + 1, 3]);
    expect(tok.input("ab")).toEqual([0, ids.get("▁ab")! + 1, 2]);
    expect(tok.input("a a a a", 4)).toEqual([0, ids.get("▁a")! + 1, ids.get("▁a")! + 1, 2]);
    expect(tok.input("")).toEqual([0, 2]);
    expect(tok.input("   ")).toEqual([0, 2]);
  });
  it("a literal <s> in the text is ordinary characters", () => {
    expect(tiny().encode("<s>")).toEqual([ids.get("▁"), 0]);
  });
});

describe("refusals", () => {
  it("a BPE model and a model with byte fallback", () => {
    expect(() => new XlmrTokenizer(model(TINY, { modelType: 2 }))).toThrow(/Unigram/);
    expect(() => new XlmrTokenizer(model(TINY, { byteFallback: true }))).toThrow(/byte fallback/);
  });
});

describe.skipIf(!process.env.CHRIS_MEANING_REAL)("the real tokenizer file", () => {
  it("gives Python sentencepiece's ids for the 408 fixture texts, and loads quickly", () => {
    const t0 = performance.now();
    const tok = new XlmrTokenizer(new Uint8Array(readFileSync(path.join(process.env.CHRIS_MEANING_REAL!, "sentencepiece.bpe.model"))));
    expect(performance.now() - t0).toBeLessThan(2000);
    const wrong = texts.filter((f) => JSON.stringify(tok.ids(f.text)) !== JSON.stringify(f.ids));
    expect(wrong.map((f) => JSON.stringify(f.text))).toEqual([]);
  });
});
