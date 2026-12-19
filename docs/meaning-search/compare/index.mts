import { fileURLToPath } from "node:url";
// Indexes videos with the app's own code (frames, preprocessing, SigLIP 2 vision tower).
import path from "node:path";
import { existsSync } from "node:fs";
const repo = process.env.CHRISCUT_REPO ?? fileURLToPath(new URL("../../..", import.meta.url));
const { probe } = await import(`${repo}/src/core/probe.ts`);
const fi = await import(`${repo}/src/server/footage-index.ts`);
const S = process.env.SIGLIP!;
const files = { vision: path.join(S, "vision_model_fp16.onnx"), text: path.join(S, "text_model_fp16.onnx"), tokenizer: path.join(S, "tokenizer.model") };
const embedder = fi.siglipEmbedder(files, { threads: 4 });
for (const f of process.argv.slice(2)) {
  const out = `work/${path.basename(f).replace(/\.[^.]+$/, "")}.ccfi`;
  if (existsSync(out)) continue;
  const info = await probe(f);
  const t0 = Date.now();
  const index = await fi.indexMedia({ file: path.resolve(out), source: fi.frameSource(path.resolve("work/proj"), info), embedder });
  console.log(f, info.width + "x" + info.height, info.duration.toFixed(1) + " s", index.times.length, "samples", ((Date.now() - t0) / 1000).toFixed(0) + " s");
}
await embedder.releaseImages?.();
