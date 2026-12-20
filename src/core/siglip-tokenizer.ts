/**
 * The text side of the footage search's model (SigLIP 2): its SentencePiece
 * tokenizer, written out here because the model's own (`tokenizer.model`, the
 * Gemma vocabulary: 256 000 pieces, 4 MB, downloaded with the model) must be
 * read where no Python or native library exists. Pure: no Node modules.
 *
 * What the file says (checked when it is read; anything else is refused
 * rather than tokenized wrongly):
 *   - model type BPE; byte fallback on (`<0x00>`…`<0xFF>` pieces);
 *   - the "identity" normaliser: no character map, no dummy prefix, extra
 *     spaces kept; a space becomes `▁` (U+2581), nothing else changes (a tab
 *     or a line break is a character like any other);
 *   - 245 user-defined symbols (runs of line breaks, of `▁`, of tabs, HTML
 *     tags, `<unusedN>`…): each is one piece that never merges with its
 *     neighbours.
 *
 * Encoding is SentencePiece's (bpe_model.cc): the text is split into
 * characters (a user-defined symbol counts as one), then the pair of
 * neighbours whose joined piece has the highest score is merged, the leftmost
 * first on a tie, until no pair is a piece. A piece that is not in the
 * vocabulary becomes its UTF-8 bytes (byte fallback), or the unknown id, once
 * for a run, when the model has no byte pieces.
 *
 * The model's text input (`siglipTokens`), as in the study the model was
 * measured with: `encode(text.toLowerCase())`, cut at 63, EOS (1), padded with
 * 0 to 64. No attention mask: the text tower was trained on padded input.
 *
 * Checked against the Python `sentencepiece` on 519 strings (Portuguese,
 * English, Spanish, Chinese, accents, emojis, numbers, punctuation, spaces,
 * long strings): test/siglip-tokenizer.test.ts with test/fixtures/siglip-tokens.json.
 */

/** Tokens the text tower reads. */
export const SIGLIP_TEXT_LENGTH = 64;
export const SIGLIP_EOS = 1;
export const SIGLIP_PAD = 0;

/** Piece types of a SentencePiece model. */
export const PieceType = { Normal: 1, Unknown: 2, Control: 3, UserDefined: 4, Unused: 5, Byte: 6 } as const;

export interface SentencePiece {
  piece: string;
  score: number;
  type: number;
}

/** What is read of a SentencePiece `.model` file (a ModelProto). */
export interface SentencePieceModel {
  pieces: SentencePiece[];
  /** 1 unigram, 2 BPE, 3 word, 4 char. */
  modelType: number;
  byteFallback: boolean;
  treatWhitespaceAsSuffix: boolean;
  /** Normaliser: its name, the size of its character map (0: identity), and its flags. */
  normalizer: {
    name: string;
    /** Size of the precompiled character map (0: identity). */
    charsmap: number;
    /** The precompiled character map's bytes (a view into the model's bytes); absent when there is none. */
    precompiled?: Uint8Array;
    addDummyPrefix: boolean;
    removeExtraWhitespaces: boolean;
    escapeWhitespaces: boolean;
  };
}

const SPACE = "\u2581";

// ---------------------------------------------------------------------------
// The protobuf reader (only what a ModelProto needs: varints, 32-bit floats, length-delimited fields)

class Reader {
  at: number;
  constructor(readonly buf: Uint8Array, start = 0, readonly end = buf.length) {
    this.at = start;
  }
  get more(): boolean {
    return this.at < this.end;
  }
  varint(): number {
    let v = 0;
    let mul = 1;
    for (;;) {
      if (this.at >= this.end) throw new Error("sentencepiece model: truncated");
      const b = this.buf[this.at++];
      v += (b & 0x7f) * mul;
      if (b < 0x80) return v;
      mul *= 128;
    }
  }
  /** The next field: its number, its wire type, and its value (a number, or the bytes' range). */
  field(): { no: number; wire: number; value: number; from: number; to: number } {
    const key = this.varint();
    const no = Math.floor(key / 8);
    const wire = key & 7;
    if (wire === 0) return { no, wire, value: this.varint(), from: 0, to: 0 };
    if (wire === 1) {
      this.at += 8;
      return { no, wire, value: 0, from: this.at - 8, to: this.at };
    }
    if (wire === 5) {
      const from = this.at;
      this.at += 4;
      if (this.at > this.end) throw new Error("sentencepiece model: truncated");
      return { no, wire, value: new DataView(this.buf.buffer, this.buf.byteOffset + from, 4).getFloat32(0, true), from, to: this.at };
    }
    if (wire === 2) {
      const n = this.varint();
      const from = this.at;
      this.at += n;
      if (this.at > this.end) throw new Error("sentencepiece model: truncated");
      return { no, wire, value: n, from, to: this.at };
    }
    throw new Error(`sentencepiece model: unsupported wire type ${wire}`);
  }
}

/** Reads a SentencePiece `.model` (the serialized ModelProto). */
export function parseSentencePieceModel(bytes: Uint8Array): SentencePieceModel {
  // `ignoreBOM`: a piece may start with U+FEFF, which a decoder otherwise drops.
  const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
  const text = (from: number, to: number) => utf8.decode(bytes.subarray(from, to));
  const m: SentencePieceModel = {
    pieces: [],
    modelType: 1,
    byteFallback: false,
    treatWhitespaceAsSuffix: false,
    // The proto's defaults.
    normalizer: { name: "", charsmap: 0, addDummyPrefix: true, removeExtraWhitespaces: true, escapeWhitespaces: true },
  };
  const top = new Reader(bytes);
  while (top.more) {
    const f = top.field();
    if (f.wire !== 2) continue;
    if (f.no === 1) {
      // SentencePiece { 1: piece, 2: score, 3: type }
      const p: SentencePiece = { piece: "", score: 0, type: PieceType.Normal };
      const r = new Reader(bytes, f.from, f.to);
      while (r.more) {
        const g = r.field();
        if (g.no === 1 && g.wire === 2) p.piece = text(g.from, g.to);
        else if (g.no === 2 && g.wire === 5) p.score = g.value;
        else if (g.no === 3 && g.wire === 0) p.type = g.value;
      }
      m.pieces.push(p);
    } else if (f.no === 2) {
      // TrainerSpec { 3: model_type, 24: treat_whitespace_as_suffix, 35: byte_fallback }
      const r = new Reader(bytes, f.from, f.to);
      while (r.more) {
        const g = r.field();
        if (g.wire !== 0) continue;
        if (g.no === 3) m.modelType = g.value;
        else if (g.no === 24) m.treatWhitespaceAsSuffix = g.value !== 0;
        else if (g.no === 35) m.byteFallback = g.value !== 0;
      }
    } else if (f.no === 3) {
      // NormalizerSpec { 1: name, 2: precompiled_charsmap, 3: add_dummy_prefix, 4: remove_extra_whitespaces, 5: escape_whitespaces }
      const r = new Reader(bytes, f.from, f.to);
      while (r.more) {
        const g = r.field();
        if (g.no === 1 && g.wire === 2) m.normalizer.name = text(g.from, g.to);
        else if (g.no === 2 && g.wire === 2) {
          m.normalizer.charsmap = g.value;
          if (g.value) m.normalizer.precompiled = bytes.subarray(g.from, g.to);
        }
        else if (g.no === 3 && g.wire === 0) m.normalizer.addDummyPrefix = g.value !== 0;
        else if (g.no === 4 && g.wire === 0) m.normalizer.removeExtraWhitespaces = g.value !== 0;
        else if (g.no === 5 && g.wire === 0) m.normalizer.escapeWhitespaces = g.value !== 0;
      }
    }
  }
  if (!m.pieces.length) throw new Error("sentencepiece model: no pieces");
  return m;
}

// ---------------------------------------------------------------------------
// BPE

/** A pair of neighbours that may merge. */
interface Pair {
  left: number;
  right: number;
  score: number;
  /** Length of the joined piece when the pair was found (a pair whose sides changed since is stale). */
  size: number;
}

/** Highest score first; on a tie the leftmost (SentencePiece's SymbolPairComparator). */
const before = (a: Pair, b: Pair) => a.score > b.score || (a.score === b.score && a.left < b.left);

class Agenda {
  private h: Pair[] = [];
  get empty(): boolean {
    return !this.h.length;
  }
  push(p: Pair): void {
    const h = this.h;
    let i = h.push(p) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!before(h[i], h[up])) break;
      [h[i], h[up]] = [h[up], h[i]];
      i = up;
    }
  }
  pop(): Pair {
    const h = this.h;
    const top = h[0];
    const last = h.pop()!;
    if (h.length) {
      h[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let best = i;
        if (l < h.length && before(h[l], h[best])) best = l;
        if (r < h.length && before(h[r], h[best])) best = r;
        if (best === i) break;
        [h[i], h[best]] = [h[best], h[i]];
        i = best;
      }
    }
    return top;
  }
}

const utf8 = new TextEncoder();
/** A string with no lone surrogates (they cannot be written as UTF-8): U+FFFD instead, as an encoder does. */
const wellFormed = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");

/** A SentencePiece BPE tokenizer read from a `.model` file. */
export class SentencePieceBpe {
  /** Normal, user-defined and unused pieces → id (the pieces a merge may give). */
  private readonly ids = new Map<string, number>();
  /** Control, unknown and byte pieces → id. */
  private readonly reserved = new Map<string, number>();
  private readonly scores: Float32Array;
  private readonly unused: Uint8Array;
  private readonly unk: number;
  private readonly bytes: Int32Array | null;
  /** User-defined symbols by their first UTF-16 unit, longest first. */
  private readonly symbols = new Map<number, string[]>();
  private readonly spec: SentencePieceModel["normalizer"];
  readonly size: number;

  constructor(model: SentencePieceModel | Uint8Array) {
    const m = model instanceof Uint8Array ? parseSentencePieceModel(model) : model;
    if (m.modelType !== 2) throw new Error(`sentencepiece model: only BPE is supported (model type ${m.modelType})`);
    if (m.normalizer.charsmap) throw new Error(`sentencepiece model: the "${m.normalizer.name}" normaliser is not supported (only identity)`);
    if (m.treatWhitespaceAsSuffix) throw new Error("sentencepiece model: whitespace as suffix is not supported");
    this.spec = m.normalizer;
    this.size = m.pieces.length;
    this.scores = new Float32Array(this.size);
    this.unused = new Uint8Array(this.size);
    let unk = -1;
    const bytes = new Int32Array(256).fill(-1);
    m.pieces.forEach((p, i) => {
      this.scores[i] = p.score;
      const normal = p.type === PieceType.Normal || p.type === PieceType.UserDefined || p.type === PieceType.Unused;
      const map = normal ? this.ids : this.reserved;
      if (!map.has(p.piece)) map.set(p.piece, i);
      if (p.type === PieceType.Unused) this.unused[i] = 1;
      if (p.type === PieceType.Unknown && unk < 0) unk = i;
      if (p.type === PieceType.UserDefined && p.piece) {
        const key = p.piece.charCodeAt(0);
        const list = this.symbols.get(key);
        if (list) list.push(p.piece);
        else this.symbols.set(key, [p.piece]);
      }
      if (p.type === PieceType.Byte) {
        const b = /^<0x([0-9A-Fa-f]{2})>$/.exec(p.piece);
        if (b) bytes[parseInt(b[1], 16)] = i;
      }
    });
    for (const list of this.symbols.values()) list.sort((a, b) => b.length - a.length);
    if (unk < 0) throw new Error("sentencepiece model: no unknown piece");
    this.unk = unk;
    if (m.byteFallback && bytes.some((b) => b < 0)) throw new Error("sentencepiece model: byte fallback without the 256 byte pieces");
    this.bytes = m.byteFallback ? bytes : null;
  }

  /** The text as the model sees it: spaces as `▁` (and the normaliser's other flags). */
  normalize(text: string): string {
    let s = wellFormed(text);
    if (this.spec.removeExtraWhitespaces) s = s.replace(/^ +| +$/g, "").replace(/ {2,}/g, " ");
    if (!s) return "";
    if (this.spec.escapeWhitespaces) s = s.replace(/ /g, SPACE);
    if (this.spec.addDummyPrefix) s = (this.spec.escapeWhitespaces ? SPACE : " ") + s;
    return s;
  }

  private idOf(piece: string): number {
    return this.reserved.get(piece) ?? this.ids.get(piece) ?? this.unk;
  }

  /** The pieces of a text, as strings (what `encode` turns into ids). */
  pieces(text: string): string[] {
    const s = this.normalize(text);
    if (!s) return [];
    // Symbols: a user-defined symbol (the longest that matches, frozen), else one character.
    const start: number[] = [];
    const end: number[] = [];
    const frozen: boolean[] = [];
    for (let i = 0; i < s.length; ) {
      let len = 0;
      for (const sym of this.symbols.get(s.charCodeAt(i)) ?? []) {
        if (s.startsWith(sym, i)) {
          len = sym.length;
          break;
        }
      }
      frozen.push(len > 0);
      if (!len) len = s.codePointAt(i)! > 0xffff ? 2 : 1;
      start.push(i);
      end.push(i + len);
      i += len;
    }
    const n = start.length;
    const prev = start.map((_, i) => i - 1);
    const next = start.map((_, i) => (i + 1 < n ? i + 1 : -1));
    const agenda = new Agenda();
    /** How an unused piece was put together (it is taken apart again at the end). */
    const made = new Map<string, [string, string]>();
    const text0 = (i: number) => s.slice(start[i], end[i]);
    const offer = (left: number, right: number) => {
      if (left < 0 || right < 0 || frozen[left] || frozen[right]) return;
      const piece = s.slice(start[left], end[right]);
      const id = this.ids.get(piece);
      if (id === undefined) return;
      agenda.push({ left, right, score: this.scores[id], size: piece.length });
      if (this.unused[id]) made.set(piece, [text0(left), text0(right)]);
    };
    for (let i = 1; i < n; i++) offer(i - 1, i);
    while (!agenda.empty) {
      const top = agenda.pop();
      const l = top.left;
      const r = top.right;
      // A side was merged away or grew since: the pair is no longer there.
      if (end[l] === start[l] || end[r] === start[r] || end[l] - start[l] + (end[r] - start[r]) !== top.size) continue;
      end[l] = end[r];
      next[l] = next[r];
      if (next[r] >= 0) prev[next[r]] = l;
      start[r] = end[r];
      offer(prev[l], l);
      offer(l, next[l]);
    }
    const out: string[] = [];
    const resegment = (w: string) => {
      const id = this.ids.get(w);
      const parts = id !== undefined && this.unused[id] && !this.reserved.has(w) ? made.get(w) : undefined;
      if (!parts) return void out.push(w);
      resegment(parts[0]);
      resegment(parts[1]);
    };
    for (let i = 0; i >= 0; i = next[i]) resegment(text0(i));
    return out;
  }

  /** The ids of a text: what `SentencePieceProcessor.encode(text)` gives. */
  encode(text: string): number[] {
    const out: number[] = [];
    let prevUnknown = false;
    for (const w of this.pieces(text)) {
      const id = this.idOf(w);
      const unknown = id === this.unk;
      if (unknown && this.bytes) for (const b of utf8.encode(w)) out.push(this.bytes[b]);
      // Without byte pieces a run of unknown characters is one unknown.
      else if (!(unknown && prevUnknown)) out.push(id);
      prevUnknown = unknown && !this.bytes;
    }
    return out;
  }
}

/**
 * The text tower's input for a query: lowercase, the tokenizer's ids cut at
 * `length - 1`, EOS, padded with 0 to `length`.
 */
export function siglipTokens(tokenizer: SentencePieceBpe, text: string, length = SIGLIP_TEXT_LENGTH): number[] {
  const ids = tokenizer.encode(text.toLowerCase()).slice(0, length - 1);
  ids.push(SIGLIP_EOS);
  while (ids.length < length) ids.push(SIGLIP_PAD);
  return ids;
}
