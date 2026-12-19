// ---------------------------------------------------------------------------
// The plan's constants

export const CHUNK_WORDS = 60; // a passage: sentences in a row, up to this many words
export const SENTENCE_WORDS = 40; // a sentence with no end in sight is cut here
export const SENTENCE_PAUSE = 0.8; // seconds of silence that end a sentence
export const MEANING_MIN = 0.545; // under this cosine a passage is never shown
export const MEANING_SURE = 0.575; // under this one it is shown as weak
export const MEANING_REL = 0.8; // a hit's lift over the median must be this much of the best hit's
export const MEANING_HITS = 3; // at most this many hits by meaning in one answer
export const MEANING_REL_MIN_CHUNKS = 20; // with fewer passages than this the median says nothing: only the cosines count
export const MAX_TOKENS = 512;

// ---------------------------------------------------------------------------
// Passages (the plan's chunkWords)

const ENDS = /[.?!…。？！]["'”’)\]]*$/;
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const onlyCjk = (s) => [...s].every((c) => CJK.test(c) || /[\p{P}\s]/u.test(c)) && CJK.test(s);
/** How much of the word budget a word takes: 1, or half a word per character in scripts written without spaces. */
export const wordWeight = (text) => (onlyCjk(text) ? Math.max(0.5, [...text].filter((c) => CJK.test(c)).length / 2) : 1);
/** The words as one text: a space between words, none between two characters of a script written without spaces. */
export function joinWords(words) {
  let out = "";
  for (const w of words) {
    const s = w.text.trim();
    if (!s) continue;
    if (out && !(CJK.test(out[out.length - 1]) && CJK.test(s[0]))) out += " ";
    out += s;
  }
  return out;
}
/** [first, last] word indexes of each sentence. */
export function sentences(words) {
  const out = [];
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
/** One passage per sentence: that sentence and the next ones while they fit in CHUNK_WORDS. */
export function chunkWords(words) {
  const sents = sentences(words);
  const weightOf = ([a, b]) => { let n = 0; for (let i = a; i <= b; i++) n += wordWeight(words[i].text); return n; };
  const weights = sents.map(weightOf);
  const out = [];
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

// ---------------------------------------------------------------------------
// The answer (the plan's searchMeaning)

const cos = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
/** files: [{ asset, chunks: [{ start, end, v }] }]. The hits by meaning, best first. */
export function searchMeaning(files, query, o = {}) {
  const min = o.min ?? MEANING_MIN;
  const sure = o.sure ?? MEANING_SURE;
  const rel = o.rel ?? MEANING_REL;
  const limit = o.limit ?? MEANING_HITS;
  const all = [];
  for (const f of files) for (const c of f.chunks) all.push({ asset: f.asset, c, s: cos(query, c.v) });
  if (!all.length) return [];
  all.sort((a, b) => b.s - a.s);
  const median = all[all.length >> 1].s;
  const top = all[0].s;
  const picks = [];
  for (const x of all) {
    if (picks.length >= limit) break;
    if (x.s < min) break;
    if (picks.some((p) => p.asset === x.asset && p.c.start < x.c.end && x.c.start < p.c.end)) continue;
    const lift = top - median > 1e-6 ? (x.s - median) / (top - median) : 1;
    if (all.length >= MEANING_REL_MIN_CHUNKS && lift < rel) break;
    picks.push({ ...x, lift, weak: x.s < sure });
  }
  return picks;
}

