// Meaning search: the measurement behind the numbers of docs/PLAN-MEANING-SEARCH.md.
// Run by hand, never in `npm test` (it needs the real model):
//
//   node docs/meaning-search/bench.mjs <folder with model_quantized.onnx and sentencepiece.bpe.model> [v]
//
// It reads bench-data.json (six made-up transcripts, pt/en/es, and 109 queries:
// 86 with the passage that answers them, 23 about things nobody says), makes the
// passages exactly as the plan's `chunkWords`, embeds them, answers every query
// exactly as the plan's `searchMeaning`, and prints how often the right passage
// is shown and how many rows a query about nothing shows, for a few thresholds.
// "v" also prints every query with its first hit.
//
// The functions here are the reference for src/core/meaning-search.ts: port them, do not reinvent them.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { XlmrTokenizer } from "./xlmr-reference.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const folder = process.argv[2];
if (!folder) {
  console.error("usage: node docs/meaning-search/bench.mjs <model folder> [v]");
  process.exit(2);
}
const verbose = process.argv[3] === "v";
const ort = createRequire(import.meta.url)("onnxruntime-node");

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

// ---------------------------------------------------------------------------
// The model

const tok = new XlmrTokenizer(new Uint8Array(readFileSync(path.join(folder, "sentencepiece.bpe.model"))));
const t0 = performance.now();
const session = await ort.InferenceSession.create(path.join(folder, "model_quantized.onnx"), { executionProviders: ["cpu"], intraOpNumThreads: 2, interOpNumThreads: 1 });
const loadMs = performance.now() - t0;
async function embed(text) {
  const ids = [0, ...tok.hfIds(text).slice(0, MAX_TOKENS - 2), 2];
  const n = ids.length;
  const res = await session.run({
    input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, (v) => BigInt(v)), [1, n]),
    attention_mask: new ort.Tensor("int64", new BigInt64Array(n).fill(1n), [1, n]),
  });
  const v = Float32Array.from(res.sentence_embedding.data);
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return v.map((x) => x / norm);
}

// ---------------------------------------------------------------------------
// The data: sentences → words with made-up times (a pause after each sentence)

const data = JSON.parse(readFileSync(path.join(here, "bench-data.json"), "utf8"));
function wordsOf(list) {
  const words = [];
  let t = 0;
  for (const [topic, s] of list) {
    for (const w of s.split(/\s+/)) {
      const d = 0.25 + w.length * 0.03;
      words.push({ text: w, start: +t.toFixed(3), end: +(t + d).toFixed(3), topic });
      t += d + 0.08;
    }
    t += 0.9;
  }
  return words;
}
const files = [];
let ms = 0;
let count = 0;
for (const [asset, f] of Object.entries(data.files)) {
  const words = wordsOf(f.sentences);
  const chunks = [];
  for (const c of chunkWords(words)) {
    const t1 = performance.now();
    const v = await embed(c.text);
    ms += performance.now() - t1;
    count++;
    chunks.push({ ...c, v, topics: new Set(words.slice(c.first, c.last + 1).map((w) => w.topic)) });
  }
  files.push({ asset, language: f.language, chunks });
}
console.log(`model loaded in ${loadMs.toFixed(0)} ms; ${count} passages, ${(ms / count).toFixed(1)} ms each (2 threads)`);

// ---------------------------------------------------------------------------
// The queries

const vectors = [];
for (const q of data.queries) vectors.push(await embed(q[0]));
function measure(o) {
  let same = 0, sameOk = 0, cross = 0, crossOk = 0, absent = 0, noise = 0, wrong = 0, weakRight = 0;
  const lines = [];
  data.queries.forEach(([text, asset, topic, language], i) => {
    const hits = searchMeaning(files, vectors[i], o);
    if (!asset) {
      absent++;
      noise += hits.length;
      lines.push(`absent  ${hits.length} rows  ${hits[0] ? hits[0].s.toFixed(3) : "  -  "}  ${text}`);
      return;
    }
    const ok = (h) => h.asset === asset && h.c.topics.has(topic);
    const found = hits.find(ok);
    const isSame = language === data.files[asset].language;
    if (isSame) { same++; if (found) sameOk++; } else { cross++; if (found) crossOk++; }
    if (found?.weak) weakRight++;
    wrong += hits.filter((h) => !ok(h)).length;
    lines.push(`${found ? (found === hits[0] ? "first " : "shown ") : "MISSED"} ${isSame ? "    " : "x-lg"} ${hits[0] ? hits[0].s.toFixed(3) : "  -  "}  ${text}`);
  });
  return { same, sameOk, cross, crossOk, absent, noise, wrong, weakRight, lines };
}
const pct = (a, b) => `${Math.round((100 * a) / b)}%`;
const show = (label, r) =>
  console.log(
    `${label.padEnd(34)} right passage shown: ${pct(r.sameOk, r.same)} same language (${r.sameOk}/${r.same}), ${pct(r.crossOk, r.cross)} other language (${r.crossOk}/${r.cross}) | ` +
      `rows for a query about nothing: ${(r.noise / r.absent).toFixed(2)} | wrong rows next to a right answer: ${(r.wrong / (r.same + r.cross)).toFixed(2)} | right but weak: ${r.weakRight}`,
  );
const chosen = measure({});
show(`the plan (min ${MEANING_MIN}, sure ${MEANING_SURE})`, chosen);
show(`only sure hits (min ${MEANING_SURE})`, measure({ min: MEANING_SURE }));
for (const min of [0.5, 0.52, 0.56, 0.6]) show(`min ${min}`, measure({ min }));
show("no relative rule", measure({ rel: 0 }));
// How often a hit with a given cosine is the right passage: what the one relevance scale of the plan
// (section 13) is drawn from. Every query, its first three passages down to 0.45, no relative rule.
const buckets = [0.45, 0.5, 0.525, 0.545, 0.575, 0.6, 0.625, 0.65, 0.7, 2];
const tally = buckets.slice(0, -1).map(() => ({ right: 0, all: 0, first: 0, firstRight: 0 }));
data.queries.forEach(([, asset, topic], i) => {
  searchMeaning(files, vectors[i], { min: 0.45, rel: 0 }).forEach((h, k) => {
    const b = buckets.findIndex((lo, j) => h.s >= lo && h.s < buckets[j + 1]);
    if (b < 0) return;
    const ok = !!asset && h.asset === asset && h.c.topics.has(topic);
    tally[b].all++;
    if (ok) tally[b].right++;
    if (k === 0) { tally[b].first++; if (ok) tally[b].firstRight++; }
  });
});
console.log("cosine        right / hits (any of the first three)   right / hits (the first one)");
tally.forEach((x, j) => console.log(`${buckets[j].toFixed(3)}–${buckets[j + 1] > 1 ? "     " : buckets[j + 1].toFixed(3)}   ${String(x.right).padStart(3)} / ${String(x.all).padStart(3)}  ${x.all ? pct(x.right, x.all).padStart(4) : "   -"}                      ${String(x.firstRight).padStart(3)} / ${String(x.first).padStart(3)}  ${x.first ? pct(x.firstRight, x.first).padStart(4) : "   -"}`));
if (verbose) for (const l of chosen.lines) console.log("  " + l);
await session.release();
