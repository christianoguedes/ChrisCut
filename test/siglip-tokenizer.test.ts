/**
 * The SigLIP 2 text tokenizer (src/core/siglip-tokenizer.ts): the reader of a
 * SentencePiece `.model` and the BPE encoding, on a tiny model built here, and
 * (only with CHRIS_SIGLIP set, a folder with the real `tokenizer.model`) the
 * 519 reference strings tokenized by the Python `sentencepiece`
 * (test/fixtures/siglip-tokens.json). The real file is never downloaded.
 */
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSentencePieceModel, PieceType, SentencePieceBpe, SIGLIP_EOS, SIGLIP_PAD, siglipTokens } from "../src/core/siglip-tokenizer.js";

// ----- a minimal protobuf writer, to build a `.model`
const varint = (n: number): number[] => {
  const out: number[] = [];
  for (; n >= 0x80; n = Math.floor(n / 128)) out.push((n % 128) | 0x80);
  out.push(n);
  return out;
};
const bytesField = (no: number, body: number[] | Uint8Array): number[] => [...varint(no * 8 + 2), ...varint(body.length), ...body];
const strField = (no: number, s: string) => bytesField(no, new TextEncoder().encode(s));
const intField = (no: number, v: number) => [...varint(no * 8), ...varint(v)];
const floatField = (no: number, v: number) => [...varint(no * 8 + 5), ...new Uint8Array(new Float32Array([v]).buffer)];

type P = [piece: string, score: number, type?: number];
interface Spec {
  modelType?: number;
  byteFallback?: boolean;
  /** NormalizerSpec flags (the proto's defaults when absent: all true). */
  dummyPrefix?: boolean;
  removeExtra?: boolean;
  charsmap?: number;
}
function model(pieces: P[], spec: Spec = {}): Uint8Array {
  const out: number[] = [];
  for (const [piece, score, type] of pieces) out.push(...bytesField(1, [...strField(1, piece), ...floatField(2, score), ...(type === undefined ? [] : intField(3, type))]));
  // Unknown fields (a string, a 64-bit number) are skipped by the reader.
  out.push(...bytesField(2, [...strField(1, "input.txt"), ...intField(3, spec.modelType ?? 2), ...intField(4, 1000), ...intField(35, spec.byteFallback ? 1 : 0), ...varint(99 * 8 + 1), 1, 2, 3, 4, 5, 6, 7, 8]));
  out.push(
    ...bytesField(3, [
      ...strField(1, "identity"),
      ...(spec.charsmap ? bytesField(2, new Array(spec.charsmap).fill(7)) : []),
      ...intField(3, spec.dummyPrefix ? 1 : 0),
      ...intField(4, spec.removeExtra ? 1 : 0),
      ...intField(5, 1),
    ]),
  );
  return Uint8Array.from(out);
}
const BYTES: P[] = Array.from({ length: 256 }, (_, b) => [`<0x${b.toString(16).toUpperCase().padStart(2, "0")}>`, 0, PieceType.Byte] as P);
const HEAD: P[] = [["<pad>", 0, PieceType.Control], ["<eos>", 0, PieceType.Control], ["<bos>", 0, PieceType.Control], ["<unk>", 0, PieceType.Unknown]];
/** A small vocabulary: letters, merges with scores (a later merge has a lower score, as a trained BPE), a user symbol. */
const VOCAB: P[] = [
  ...HEAD,
  ["<tag>", 0, PieceType.UserDefined],
  ["▁▁", 0, PieceType.UserDefined],
  ..."abcdehlorw▁".split("").map((c, i) => [c, -100 - i] as P),
  ["ab", -1],
  ["bc", -1],
  ["abc", -2],
  ["▁h", -3],
  ["el", -4],
  ["▁hel", -5],
  ["lo", -6],
  ["▁hello", -7],
  ["wo", -8],
  ["▁wo", -9],
  ["cd", -0.5],
  ["de", -0.5, PieceType.Unused],
  ["\ufeffa", -50],
];
const idsOf = (pieces: P[]) => new Map(pieces.map(([p], i) => [p, i]));

describe("the SentencePiece model reader", () => {
  it("reads pieces, scores and types, the trainer's and the normaliser's settings", () => {
    const m = parseSentencePieceModel(model([...VOCAB, ...BYTES], { byteFallback: true }));
    expect(m.pieces).toHaveLength(VOCAB.length + 256);
    expect(m.pieces[0]).toEqual({ piece: "<pad>", score: 0, type: PieceType.Control });
    expect(m.pieces[3].type).toBe(PieceType.Unknown);
    // A piece without a type is a normal one (the proto's default).
    expect(m.pieces.find((p) => p.piece === "abc")).toEqual({ piece: "abc", score: -2, type: PieceType.Normal });
    expect(m.pieces.find((p) => p.piece === "cd")!.score).toBe(-0.5);
    // A piece that starts with U+FEFF keeps it (it is not a byte order mark here).
    expect(m.pieces.some((p) => p.piece === "\ufeffa")).toBe(true);
    expect(m.modelType).toBe(2);
    expect(m.byteFallback).toBe(true);
    expect(m.normalizer).toEqual({ name: "identity", charsmap: 0, addDummyPrefix: false, removeExtraWhitespaces: false, escapeWhitespaces: true });
  });

  it("refuses what it would tokenize wrongly", () => {
    expect(() => new SentencePieceBpe(model(VOCAB, { modelType: 1 }))).toThrow(/only BPE/);
    expect(() => new SentencePieceBpe(model(VOCAB, { charsmap: 12 }))).toThrow(/normaliser/);
    expect(() => new SentencePieceBpe(model(VOCAB, { byteFallback: true }))).toThrow(/byte/);
    expect(() => new SentencePieceBpe(model(VOCAB.filter((p) => p[2] !== PieceType.Unknown)))).toThrow(/unknown/);
    expect(() => parseSentencePieceModel(new Uint8Array([0x0a, 0x7f, 1]))).toThrow(/truncated/);
    expect(() => parseSentencePieceModel(new Uint8Array())).toThrow(/no pieces/);
  });
});

describe("BPE encoding", () => {
  const tok = new SentencePieceBpe(model([...VOCAB, ...BYTES], { byteFallback: true }));
  const id = idsOf([...VOCAB, ...BYTES]);
  const ids = (...pieces: string[]) => pieces.map((p) => id.get(p)!);

  it("merges the best pair first, the leftmost on a tie", () => {
    // "ab" and "bc" tie: the left one wins, then "c" is left alone ("abc" needs "ab" + "c").
    expect(tok.pieces("abc")).toEqual(["abc"]);
    expect(tok.pieces("bcab")).toEqual(["bc", "ab"]);
    // "cd" (-0.5) beats "bc" (-1), so "abcd" is "ab" + "cd", not "abc" + "d".
    expect(tok.pieces("abcd")).toEqual(["ab", "cd"]);
    expect(tok.encode("abcd")).toEqual(ids("ab", "cd"));
  });

  it("turns spaces into ▁ and keeps the rest as it is", () => {
    expect(tok.normalize("a b")).toBe("a▁b");
    expect(tok.pieces("hello world")).toEqual(["h", "el", "lo", "▁wo", "r", "l", "d"]);
    expect(tok.pieces(" hello")).toEqual(["▁hello"]);
    expect(tok.encode("")).toEqual([]);
    expect(tok.encode(" ")).toEqual(ids("▁"));
  });

  it("keeps a user-defined symbol whole and never merges it with its neighbours", () => {
    expect(tok.pieces("ab<tag>c")).toEqual(["ab", "<tag>", "c"]);
    // Two spaces are the symbol "▁▁": the "▁h" merge does not happen across it.
    expect(tok.pieces("a  hello")).toEqual(["a", "▁▁", "h", "el", "lo"]);
    // Three: the symbol, then a plain ▁ that merges as usual.
    expect(tok.pieces("a   hello")).toEqual(["a", "▁▁", "▁hello"]);
  });

  it("takes an unused piece apart again", () => {
    // "de" is a piece, so the merge happens, but an unused one: its two sides are given instead.
    expect(tok.pieces("de")).toEqual(["d", "e"]);
    expect(tok.pieces("cde")).toEqual(["cd", "e"]);
  });

  it("writes what is not in the vocabulary as UTF-8 bytes", () => {
    expect(tok.encode("aé")).toEqual(ids("a", "<0xC3>", "<0xA9>"));
    expect(tok.encode("😀")).toEqual(ids("<0xF0>", "<0x9F>", "<0x98>", "<0x80>"));
    expect(tok.encode("\t")).toEqual(ids("<0x09>"));
    // A control piece's text is ordinary text: never the control id.
    expect(tok.encode("<eos>")).not.toContain(id.get("<eos>"));
    // A lone surrogate cannot be written as UTF-8: U+FFFD.
    expect(tok.encode("\ud83d")).toEqual(ids("<0xEF>", "<0xBF>", "<0xBD>"));
  });

  it("without byte pieces, a run of unknown characters is one unknown", () => {
    const plain = new SentencePieceBpe(model(VOCAB));
    expect(plain.encode("aéüb😀")).toEqual([id.get("a")!, 3, id.get("b")!, 3]);
  });

  it("applies the normaliser's dummy prefix and extra-space removal when the model asks", () => {
    const sp = new SentencePieceBpe(model(VOCAB, { dummyPrefix: true, removeExtra: true }));
    expect(sp.normalize("  hello   world ")).toBe("▁hello▁world");
    expect(sp.pieces("hello")).toEqual(["▁hello"]);
    expect(sp.normalize("   ")).toBe("");
  });

  it("builds the text tower's input: lowercase, cut, EOS, padding", () => {
    const t8 = siglipTokens(tok, "ABC", 8);
    expect(t8).toEqual([...ids("abc"), SIGLIP_EOS, SIGLIP_PAD, SIGLIP_PAD, SIGLIP_PAD, SIGLIP_PAD, SIGLIP_PAD, SIGLIP_PAD]);
    const long = siglipTokens(tok, "a b ".repeat(100));
    expect(long).toHaveLength(64);
    expect(long[63]).toBe(SIGLIP_EOS);
    expect(siglipTokens(tok, "")).toEqual([SIGLIP_EOS, ...new Array(63).fill(SIGLIP_PAD)]);
  });
});

// ----- the real tokenizer (only with CHRIS_SIGLIP: a folder with tokenizer.model)
// (test/setup-env.ts hands it over as CHRIS_SIGLIP_REAL, so that no test server finds the real model.)
const realFile = process.env.CHRIS_SIGLIP_REAL ? path.join(process.env.CHRIS_SIGLIP_REAL, "tokenizer.model") : "";
const fixture = JSON.parse(readFileSync(path.join(import.meta.dirname, "fixtures", "siglip-tokens.json"), "utf8")) as { sha256: string; cases: [string, number[]][] };

describe("the reference strings", () => {
  it("are at least 300, in several languages, some cut at 64", () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(300);
    expect(fixture.cases.filter(([, ids]) => ids.length === 64).length).toBeGreaterThan(10);
    expect(fixture.cases.some(([text]) => /[一-鿿]/.test(text))).toBe(true);
    expect(fixture.cases.some(([text]) => /\p{Extended_Pictographic}/u.test(text))).toBe(true);
    for (const [, ids] of fixture.cases) expect(ids[ids.length - 1]).toBe(SIGLIP_EOS);
  });
});

describe.skipIf(!realFile || !existsSync(realFile))("the real SigLIP 2 tokenizer (CHRIS_SIGLIP)", () => {
  it("is the pinned file and tokenizes every reference string exactly as the Python sentencepiece", () => {
    const bytes = readFileSync(realFile);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(fixture.sha256);
    const m = parseSentencePieceModel(bytes);
    expect(m.pieces).toHaveLength(256000);
    expect(m.modelType).toBe(2);
    expect(m.byteFallback).toBe(true);
    expect(m.normalizer).toEqual({ name: "identity", charsmap: 0, addDummyPrefix: false, removeExtraWhitespaces: false, escapeWhitespaces: true });
    expect(m.pieces.slice(0, 4).map((p) => p.piece)).toEqual(["<pad>", "<eos>", "<bos>", "<unk>"]);
    expect(m.pieces.filter((p) => p.type === PieceType.UserDefined)).toHaveLength(245);
    const tok = new SentencePieceBpe(m);
    const wrong: { text: string; want: number[]; got: number[] }[] = [];
    for (const [text, want] of fixture.cases) {
      const padded = [...want, ...new Array(64 - want.length).fill(SIGLIP_PAD)];
      const got = siglipTokens(tok, text);
      if (got.join() !== padded.join()) wrong.push({ text, want: padded, got });
    }
    expect(wrong).toEqual([]);
  });
});
