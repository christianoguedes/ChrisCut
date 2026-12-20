import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ppocrReader } from "/home/user/ChrisCut/src/server/screen-text-reader.ts";
import { frameSize } from "/home/user/ChrisCut/src/core/ocr.ts";
const S = "/tmp/claude-0/s/942655460126/scratchpad/ocr";
const files = { det: `${S}/models/PP-OCRv6_small_det_onnx/inference.onnx`, rec: `${S}/models/PP-OCRv6_small_rec_onnx/inference.onnx`, dict: `${S}/models/PP-OCRv6_small_rec_onnx/inference.yml` };
const reader = ppocrReader(files, { threads: 2 });
const videos = process.argv.slice(2);
mkdirSync(`${S}/out/ts`, { recursive: true });
for (const v of videos) {
  const dir = `${S}/frames/${v}`;
  const ref = JSON.parse(readFileSync(`${S}/out/v6small/${v}.json`, "utf8"));
  const out: Record<string, unknown> = {};
  let same = 0, total = 0, ms = 0;
  const names = readdirSync(dir).filter((f) => f.endsWith(".jpg")).sort();
  for (const f of names) {
    const sec = String(Number(f.slice(0, 5)) - 1);
    const probe = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", path.join(dir, f)]).toString().trim().split(",").map(Number);
    const { width, height } = frameSize(probe[0], probe[1]);
    const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", path.join(dir, f), "-vf", `format=rgb24,scale=${width}:${height}:flags=bilinear`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { maxBuffer: 1 << 26 });
    const t0 = performance.now();
    const lines = await reader.read(rgb, width, height);
    ms += performance.now() - t0;
    out[sec] = { lines };
    const a = lines.map((l) => l.text).join(" | ");
    const b = (ref[sec]?.lines ?? []).map((l: { text: string }) => l.text).join(" | ");
    total++;
    if (a === b) same++;
    else if (process.env.SHOW) console.log(v, sec, "\n  ts:", a, "\n  py:", b);
  }
  writeFileSync(`${S}/out/ts/${v}.json`, JSON.stringify(out));
  console.log(v, `same ${same}/${total}`, `${(ms / total).toFixed(0)} ms/frame`);
}
