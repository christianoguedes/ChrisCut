/**
 * The XLM-RoBERTa tokenizer, in pure code (no Node: the web reuses it): a
 * SentencePiece Unigram model with the `nmt_nfkc` precompiled character map,
 * read from the original `sentencepiece.bpe.model` file. It is the tokenizer
 * of the speech meaning model (gte-multilingual-base: its vocabulary is
 * XLM-RoBERTa's, 250,002 entries).
 *
 * A port of `docs/meaning-search/xlmr-reference.mjs`, behaviour kept byte for
 * byte: that reference matched Python `sentencepiece` on 408 of 408 fixture
 * texts (`test/fixtures/xlmr-tokens.json`) and on 4000 of 4000 random Unicode
 * strings. What makes it match:
 *  - the normalizer walks the Darts-clone trie of the character map on UTF-8
 *    bytes and takes the longest rule at each position (`CharsMap.longest`);
 *  - lone surrogates become U+FFFD before anything else;
 *  - Viterbi scores are float32 (`Math.fround` on every sum): with doubles a
 *    few ties break the other way; a candidate replaces the best only when
 *    strictly greater;
 *  - control pieces (`<s>`, `</s>`) are never produced from text;
 *  - a run of unknown characters is one unknown id.
 */
import { MEANING_MAX_TOKENS } from "./meaning-search.js";
import { PieceType, parseSentencePieceModel } from "./siglip-tokenizer.js";

const utf8enc = new TextEncoder();
const utf8dec = new TextDecoder("utf-8", { ignoreBOM: true });

/** SentencePiece's precompiled character map: a Darts-clone double array, then the replacement strings. */
export class CharsMap {
  /** The trie's units. */
  readonly units: Uint32Array;
  /** The NUL-terminated UTF-8 replacements. */
  readonly normalized: Uint8Array;

  /** `blob`: u32 LE trie byte size | trie (u32 LE units) | NUL-terminated UTF-8 replacements. */
  constructor(blob: Uint8Array) {
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    if (blob.byteLength < 4) throw new Error("sentencepiece model: character map too short");
    const trieBytes = view.getUint32(0, true);
    if (trieBytes % 4 || 4 + trieBytes > blob.byteLength) throw new Error("sentencepiece model: damaged character map");
    this.units = new Uint32Array(trieBytes / 4);
    for (let i = 0; i < this.units.length; i++) this.units[i] = view.getUint32(4 + i * 4, true);
    this.normalized = blob.subarray(4 + trieBytes);
  }

  /** The longest rule that matches the bytes at `at`: [bytes consumed, offset of its replacement], or null. */
  longest(bytes: Uint8Array, at: number): [length: number, offset: number] | null {
    const u = this.units;
    const offset = (unit: number) => ((unit >>> 10) << ((unit & 0x200) >>> 6)) >>> 0;
    let node = 0;
    let unit: number | undefined = u[0];
    node = (node ^ offset(unit)) >>> 0;
    let len = 0;
    let value = 0;
    for (let i = at; i < bytes.length; i++) {
      const c = bytes[i];
      if (c === 0) break;
      node = (node ^ c) >>> 0;
      unit = u[node];
      if (unit === undefined || (unit & 0x800000ff) >>> 0 !== c) break;
      node = (node ^ offset(unit)) >>> 0;
      if ((unit >>> 8) & 1) {
        len = i + 1 - at;
        value = u[node] & 0x7fffffff;
      }
    }
    return len ? [len, value] : null;
  }

  /** The replacement at `offset`, up to its NUL. */
  replacement(offset: number): Uint8Array {
    let end = offset;
    while (end < this.normalized.length && this.normalized[end] !== 0) end++;
    return this.normalized.subarray(offset, end);
  }
}

/** Lone surrogates → U+FFFD (what an UTF-8 encoder does with them, said explicitly). */
const wellFormed = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
const utf8Len = (b: number) => (b < 0x80 ? 1 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4);
const SPACE = 0x20;
/** How much worse than the worst piece an unknown character scores (sentencepiece's kUnkPenalty). */
const UNK_PENALTY = 10;

/** The model's special ids (XLM-RoBERTa / gte-multilingual-base). */
export const XLMR_BOS = 0;
export const XLMR_EOS = 2;
export const XLMR_UNK = 3;

export class XlmrTokenizer {
  private readonly spec: { addDummyPrefix: boolean; removeExtraWhitespaces: boolean; escapeWhitespaces: boolean };
  private readonly map: CharsMap | null;
  private readonly pieceIds = new Map<string, number>();
  private readonly scores: Float32Array;
  private readonly unk: number;
  private readonly maxLen: number;
  private readonly unkScore: number;
  /** How many pieces the model has. */
  readonly size: number;

  /** Throws when the model is not Unigram, or has byte fallback. */
  constructor(model: Uint8Array) {
    const m = parseSentencePieceModel(model);
    if (m.modelType !== 1) throw new Error(`sentencepiece model: not a Unigram model (type ${m.modelType})`);
    if (m.byteFallback) throw new Error("sentencepiece model: byte fallback is not supported");
    this.spec = m.normalizer;
    this.map = m.normalizer.precompiled?.length ? new CharsMap(m.normalizer.precompiled) : null;
    this.scores = new Float32Array(m.pieces.length);
    let unk = -1;
    let min = Infinity;
    let maxLen = 1;
    m.pieces.forEach((p, i) => {
      this.scores[i] = p.score;
      if (p.type === PieceType.Unknown) {
        if (unk < 0) unk = i;
        return;
      }
      if (p.type !== PieceType.Normal) return; // control (<s>, </s>): never produced from text
      if (!this.pieceIds.has(p.piece)) this.pieceIds.set(p.piece, i);
      if (p.score < min) min = p.score;
      const n = [...p.piece].length;
      if (n > maxLen) maxLen = n;
    });
    if (unk < 0) throw new Error("sentencepiece model: no unknown piece");
    this.unk = unk;
    this.maxLen = maxLen;
    this.unkScore = Math.fround(min - UNK_PENALTY);
    this.size = m.pieces.length;
  }

  /** The text as the model sees it (sentencepiece's Normalizer::Normalize). */
  normalize(text: string): string {
    const input = utf8enc.encode(wellFormed(text));
    const out: number[] = [];
    const { removeExtraWhitespaces: strip, escapeWhitespaces: esc, addDummyPrefix } = this.spec;
    const prefix = (at: number): [Uint8Array, number] => {
      const hit = this.map?.longest(input, at);
      if (hit) return [this.map!.replacement(hit[1]), hit[0]];
      const n = utf8Len(input[at]);
      return [input.subarray(at, at + n), n];
    };
    let at = 0;
    if (strip) {
      while (at < input.length) {
        const [sp, n] = prefix(at);
        if (!(sp.length === 1 && sp[0] === SPACE)) break;
        at += n;
      }
    }
    if (at >= input.length) return "";
    const ws = () => (esc ? out.push(0xe2, 0x96, 0x81) : out.push(SPACE));
    if (addDummyPrefix) ws();
    let prevSpace = strip;
    while (at < input.length) {
      const [sp, n] = prefix(at);
      let s = 0;
      while (prevSpace && s < sp.length && sp[s] === SPACE) s++;
      if (s < sp.length) {
        for (let k = s; k < sp.length; k++) {
          if (esc && sp[k] === SPACE) out.push(0xe2, 0x96, 0x81);
          else out.push(sp[k]);
        }
        prevSpace = sp[sp.length - 1] === SPACE;
      }
      at += n;
      if (!strip) prevSpace = false;
    }
    if (strip) {
      if (esc) while (out.length >= 3 && out[out.length - 3] === 0xe2 && out[out.length - 2] === 0x96 && out[out.length - 1] === 0x81) out.length -= 3;
      else while (out.length && out[out.length - 1] === SPACE) out.length--;
    }
    return utf8dec.decode(Uint8Array.from(out));
  }

  /** SentencePiece ids (Unigram Viterbi, as EncodeOptimized). */
  encode(text: string): number[] {
    const s = this.normalize(text);
    if (!s) return [];
    const chars = Array.from(s);
    const n = chars.length;
    const best = new Float32Array(n + 1);
    const from = new Int32Array(n + 1).fill(-1);
    const id = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) {
      if (i > 0 && from[i] < 0) continue;
      const base = best[i];
      let single = false;
      let piece = "";
      const stop = Math.min(n, i + this.maxLen);
      for (let j = i; j < stop; j++) {
        piece += chars[j];
        const pid = this.pieceIds.get(piece);
        if (pid === undefined) continue;
        const cand = Math.fround(this.scores[pid] + base);
        if (from[j + 1] < 0 || cand > best[j + 1]) {
          best[j + 1] = cand;
          from[j + 1] = i;
          id[j + 1] = pid;
        }
        if (j === i) single = true;
      }
      if (!single) {
        const cand = Math.fround(this.unkScore + base);
        if (from[i + 1] < 0 || cand > best[i + 1]) {
          best[i + 1] = cand;
          from[i + 1] = i;
          id[i + 1] = this.unk;
        }
      }
    }
    const out: number[] = [];
    for (let e = n; e > 0; e = from[e]) out.push(id[e]);
    out.reverse();
    // A run of unknown characters is one unknown.
    return out.filter((v, i) => !(v === this.unk && i > 0 && out[i - 1] === this.unk));
  }

  /** The model's ids: sentencepiece id + 1; the unknown piece → 3. */
  ids(text: string): number[] {
    return this.encode(text).map((i) => (i === this.unk ? XLMR_UNK : i + 1));
  }

  /** What goes into the model: `[0, …ids, 2]`, at most `max` ids in all. */
  input(text: string, max = MEANING_MAX_TOKENS): number[] {
    return [XLMR_BOS, ...this.ids(text).slice(0, Math.max(0, max - 2)), XLMR_EOS];
  }
}
