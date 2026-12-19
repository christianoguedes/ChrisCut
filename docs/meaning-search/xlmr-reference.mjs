// Prototype: the XLM-RoBERTa tokenizer (SentencePiece Unigram + nmt_nfkc precompiled charsmap), pure JS.
const utf8enc = new TextEncoder();
const utf8dec = new TextDecoder("utf-8", { ignoreBOM: true });

class Reader {
  constructor(buf, start = 0, end = buf.length) { this.buf = buf; this.at = start; this.end = end; }
  get more() { return this.at < this.end; }
  varint() { let v = 0, mul = 1; for (;;) { const b = this.buf[this.at++]; v += (b & 0x7f) * mul; if (b < 0x80) return v; mul *= 128; } }
  field() {
    const key = this.varint(); const no = Math.floor(key / 8); const wire = key & 7;
    if (wire === 0) return { no, wire, value: this.varint(), from: 0, to: 0 };
    if (wire === 1) { this.at += 8; return { no, wire, value: 0, from: this.at - 8, to: this.at }; }
    if (wire === 5) { const from = this.at; this.at += 4; return { no, wire, value: new DataView(this.buf.buffer, this.buf.byteOffset + from, 4).getFloat32(0, true), from, to: this.at }; }
    if (wire === 2) { const n = this.varint(); const from = this.at; this.at += n; return { no, wire, value: n, from, to: this.at }; }
    throw new Error("wire " + wire);
  }
}
export function parseModel(bytes) {
  const m = { pieces: [], modelType: 1, byteFallback: false, normalizer: { name: "", precompiled: null, addDummyPrefix: true, removeExtraWhitespaces: true, escapeWhitespaces: true } };
  const top = new Reader(bytes);
  while (top.more) {
    const f = top.field();
    if (f.wire !== 2) continue;
    if (f.no === 1) {
      const p = { piece: "", score: 0, type: 1 };
      const r = new Reader(bytes, f.from, f.to);
      while (r.more) { const g = r.field(); if (g.no === 1 && g.wire === 2) p.piece = utf8dec.decode(bytes.subarray(g.from, g.to)); else if (g.no === 2 && g.wire === 5) p.score = g.value; else if (g.no === 3 && g.wire === 0) p.type = g.value; }
      m.pieces.push(p);
    } else if (f.no === 2) {
      const r = new Reader(bytes, f.from, f.to);
      while (r.more) { const g = r.field(); if (g.wire !== 0) continue; if (g.no === 3) m.modelType = g.value; else if (g.no === 35) m.byteFallback = g.value !== 0; }
    } else if (f.no === 3) {
      const r = new Reader(bytes, f.from, f.to);
      while (r.more) { const g = r.field();
        if (g.no === 1 && g.wire === 2) m.normalizer.name = utf8dec.decode(bytes.subarray(g.from, g.to));
        else if (g.no === 2 && g.wire === 2) m.normalizer.precompiled = bytes.subarray(g.from, g.to);
        else if (g.no === 3 && g.wire === 0) m.normalizer.addDummyPrefix = g.value !== 0;
        else if (g.no === 4 && g.wire === 0) m.normalizer.removeExtraWhitespaces = g.value !== 0;
        else if (g.no === 5 && g.wire === 0) m.normalizer.escapeWhitespaces = g.value !== 0; }
    }
  }
  return m;
}

/** SentencePiece's precompiled character map: a Darts-clone double array + the replacement strings. */
export class CharsMap {
  constructor(blob) {
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    const trieBytes = view.getUint32(0, true);
    this.units = new Uint32Array(trieBytes / 4);
    for (let i = 0; i < this.units.length; i++) this.units[i] = view.getUint32(4 + i * 4, true);
    this.normalized = blob.subarray(4 + trieBytes);
  }
  /** The longest rule that matches the bytes at `at`: [bytes consumed, offset of its replacement], or null. */
  longest(bytes, at) {
    const u = this.units;
    let node = 0;
    let unit = u[0];
    node ^= ((unit >>> 10) << ((unit & 0x200) >>> 6)) >>> 0;
    let len = 0, value = 0;
    for (let i = at; i < bytes.length; i++) {
      const c = bytes[i];
      if (c === 0) break;
      node = (node ^ c) >>> 0;
      unit = u[node];
      if (unit === undefined || ((unit & 0x800000ff) >>> 0) !== c) break;
      node = (node ^ (((unit >>> 10) << ((unit & 0x200) >>> 6)) >>> 0)) >>> 0;
      if ((unit >>> 8) & 1) { len = i + 1 - at; value = u[node] & 0x7fffffff; }
    }
    return len ? [len, value] : null;
  }
  /** The replacement at `offset` (up to its NUL), as bytes. */
  replacement(offset) {
    let end = offset;
    while (end < this.normalized.length && this.normalized[end] !== 0) end++;
    return this.normalized.subarray(offset, end);
  }
}

const wellFormed = (s) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
const utf8Len = (b) => (b < 0x80 ? 1 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4);
const SPACE = 0x20;
const UNK_PENALTY = 10;

export class XlmrTokenizer {
  constructor(bytes) {
    const m = parseModel(bytes);
    if (m.modelType !== 1) throw new Error("not unigram");
    if (m.byteFallback) throw new Error("byte fallback");
    this.spec = m.normalizer;
    this.map = m.normalizer.precompiled && m.normalizer.precompiled.length ? new CharsMap(m.normalizer.precompiled) : null;
    this.ids = new Map();
    this.scores = new Float32Array(m.pieces.length);
    this.unk = -1;
    let min = Infinity, maxLen = 1;
    m.pieces.forEach((p, i) => {
      this.scores[i] = p.score;
      if (p.type === 2) { if (this.unk < 0) this.unk = i; return; }
      if (p.type !== 1) return; // control (<s>, </s>): never produced from text
      if (!this.ids.has(p.piece)) this.ids.set(p.piece, i);
      if (p.score < min) min = p.score;
      const n = [...p.piece].length;
      if (n > maxLen) maxLen = n;
    });
    this.maxLen = maxLen;
    this.unkScore = Math.fround(min - UNK_PENALTY);
    this.size = m.pieces.length;
  }
  /** The text as the model sees it (sentencepiece's Normalizer::Normalize). */
  normalize(text) {
    const input = utf8enc.encode(wellFormed(text));
    const out = [];
    const { removeExtraWhitespaces: strip, escapeWhitespaces: esc, addDummyPrefix } = this.spec;
    const prefix = (at) => {
      const hit = this.map?.longest(input, at);
      if (hit) return [this.map.replacement(hit[1]), hit[0]];
      const n = utf8Len(input[at]);
      return [input.subarray(at, at + n), n];
    };
    let at = 0;
    if (strip) while (at < input.length) { const [sp, n] = prefix(at); if (!(sp.length === 1 && sp[0] === SPACE)) break; at += n; }
    if (at >= input.length) return "";
    const ws = () => (esc ? out.push(0xe2, 0x96, 0x81) : out.push(SPACE));
    if (addDummyPrefix) ws();
    let prevSpace = strip;
    while (at < input.length) {
      let [sp, n] = prefix(at);
      let s = 0;
      while (prevSpace && s < sp.length && sp[s] === SPACE) s++;
      if (s < sp.length) {
        for (let k = s; k < sp.length; k++) { if (esc && sp[k] === SPACE) out.push(0xe2, 0x96, 0x81); else out.push(sp[k]); }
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
  /** SentencePiece ids (unigram Viterbi, as EncodeOptimized). */
  encode(text) {
    const s = this.normalize(text);
    if (!s) return [];
    const chars = Array.from(s);
    const n = chars.length;
    const best = new Float32Array(n + 1);
    const from = new Int32Array(n + 1).fill(-1);
    const id = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) {
      if (i > 0 && from[i] < 0) continue; // unreachable cannot happen (a single char is always reachable)
      const base = best[i];
      let single = false;
      let piece = "";
      const stop = Math.min(n, i + this.maxLen);
      for (let j = i; j < stop; j++) {
        piece += chars[j];
        const pid = this.ids.get(piece);
        if (pid === undefined) continue;
        const cand = Math.fround(this.scores[pid] + base);
        if (from[j + 1] < 0 || cand > best[j + 1]) { best[j + 1] = cand; from[j + 1] = i; id[j + 1] = pid; }
        if (j === i) single = true;
      }
      if (!single) {
        const cand = Math.fround(this.unkScore + base);
        if (from[i + 1] < 0 || cand > best[i + 1]) { best[i + 1] = cand; from[i + 1] = i; id[i + 1] = this.unk; }
      }
    }
    const out = [];
    for (let e = n; e > 0; e = from[e]) out.push(id[e]);
    out.reverse();
    // A run of unknown characters is one unknown.
    return out.filter((v, i) => !(v === this.unk && i > 0 && out[i - 1] === this.unk));
  }
  /** Hugging Face ids (the model's): sentencepiece id + 1, unknown 3. */
  hfIds(text) { return this.encode(text).map((i) => (i === this.unk ? 3 : i + 1)); }
}
