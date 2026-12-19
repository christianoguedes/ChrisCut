import { fileURLToPath } from "node:url";
// Stage 1: the raw hits of each way (picture, words, meaning) for every query, with the app's own code and the real models.
import path from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const repo = process.env.CHRISCUT_REPO ?? fileURLToPath(new URL("../../..", import.meta.url));
const fs_ = await import(`${repo}/src/core/footage-search.ts`);
const fi = await import(`${repo}/src/server/footage-index.ts`);
const { XlmrTokenizer } = await import(`${repo}/docs/meaning-search/xlmr-reference.mjs`);
const M = await import("./lib-meaning.mjs");
const ort = createRequire(`${repo}/package.json`)("onnxruntime-node");
const S = process.env.SIGLIP!, G = process.env.GTE!;
const assets = ["natal", "v05", "v12", "skate", "duo"];
const queries = JSON.parse(readFileSync("queries.json", "utf8"));

// pictures
const siglip = fi.siglipEmbedder({ vision: path.join(S, "vision_model_fp16.onnx"), text: path.join(S, "text_model_fp16.onnx"), tokenizer: path.join(S, "tokenizer.model") }, { threads: 4 });
const files = assets.map((a) => ({ asset: a, index: fs_.decodeIndex(new Uint8Array(readFileSync(`work/${a}.ccfi`)))! }));
// words
const words: Record<string, { text: string; start: number; end: number }[]> = {};
for (const a of assets) words[a] = JSON.parse(readFileSync(`work/${a}.words.json`, "utf8")).words;
const sources = assets.filter((a) => words[a].length).map((a) => ({ asset: a, words: words[a] }));
// meaning
const tok = new XlmrTokenizer(new Uint8Array(readFileSync(path.join(G, "sentencepiece.bpe.model"))));
const session = await ort.InferenceSession.create(path.join(G, "model_quantized.onnx"), { executionProviders: ["cpu"], intraOpNumThreads: 4, interOpNumThreads: 1 });
async function gte(text: string): Promise<Float32Array> {
  const ids = [0, ...tok.hfIds(text).slice(0, 510), 2];
  const n = ids.length;
  const res = await session.run({ input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, (v: number) => BigInt(v)), [1, n]), attention_mask: new ort.Tensor("int64", new BigInt64Array(n).fill(1n), [1, n]) });
  const v = Float32Array.from(res.sentence_embedding.data as Float32Array);
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return v.map((x) => x / norm);
}
const mfiles: any[] = [];
let nch = 0;
const t0 = Date.now();
for (const s of sources) {
  const chunks = [];
  for (const c of M.chunkWords(s.words)) { chunks.push({ ...c, v: await gte(c.text) }); nch++; }
  mfiles.push({ asset: s.asset, chunks });
}
console.log("passages", nch, "in", ((Date.now() - t0) / 1000).toFixed(1), "s");

const out: any[] = [];
for (const q of queries) {
  const vec = fs_.unit(await siglip.text(q.q));
  const vis = fs_.searchIndexes(files, vec, { limit: 12 });
  const lex = fs_.searchText(sources, q.q, { limit: Infinity });
  const qv = await gte(q.q);
  const pick = (o: any) => M.searchMeaning(mfiles, qv, o).map((h: any) => ({ asset: h.asset, start: h.c.start, end: h.c.end, cos: +h.s.toFixed(4), lift: +h.lift.toFixed(3), weak: h.weak, text: h.c.text }));
  out.push({ ...q, visual: vis.hits, baseline: vis.baseline, lexical: lex, meaning: pick({}), meaningLoose: pick({ min: 0.4, rel: 0, limit: 5 }) });
}
writeFileSync("work/raw.json", JSON.stringify(out));
console.log("queries", out.length);
await session.release();
await siglip.releaseText?.();
