/**
 * Performance bench: the app's own proxy command for each source, what each part of it costs
 * (decoding alone, decoding + filters, the whole command) and, for HDR, the same tone mapping
 * done after the picture is made small. Run by hand, never by `npm test`.
 *   npx tsx scripts/perf/proxy-bench.mts [file...]      (files of <work>/media; default: every video)
 */
import { appendFile, rm } from "node:fs/promises";
import path from "node:path";
import { probe } from "../../src/core/probe.js";
import { proxyArgs } from "../../src/core/proxy.js";
import { MEDIA, WORK, runBench } from "./lib.mts";

const files = process.argv.slice(2).length ? process.argv.slice(2) : ["cam_1080.mp4", "screen_1080p60.mp4", "cam_4k_h264.mp4", "phone_4k_hlg.mov"];
const only = process.env.ONLY?.split(",");

for (const f of files) {
  const input = path.join(MEDIA, f);
  const info = await probe(input);
  const out = path.join(WORK, "tmp-proxy.mp4");
  const app = proxyArgs(input, out, info, 720, {});
  const vf = app[app.indexOf("-vf") + 1]!;
  const variants: Record<string, string[]> = {
    "app (as shipped)": app,
    "decode only": ["-i", input, "-map", "0:v:0", "-f", "null", "-"],
    "decode + filters": ["-i", input, "-map", "0:v:0", "-vf", vf, "-f", "null", "-"],
  };
  if (/zscale/.test(vf)) {
    // The same tone mapping after the picture is made small (the proxy is 720p; the source is 2160p).
    const m = /^(.*format=yuv420p),fps=([^,]+),(scale=[^,]+(?:,[^,]+)*?),format=yuv420p(.*)$/.exec(vf);
    const tone = m![1]!;
    const small = `fps=${m![2]},${m![3]},${tone}${m![4]}`;
    const i = app.indexOf("-vf");
    variants["tone map after scaling"] = [...app.slice(0, i + 1), small, ...app.slice(i + 2)];
    variants["tone map after scaling: decode + filters"] = ["-i", input, "-map", "0:v:0", "-vf", small, "-f", "null", "-"];
  }
  for (const [name, args] of Object.entries(variants)) {
    if (only && !only.some((o) => name.includes(o))) continue;
    const b = await runBench(args, WORK);
    const row = { file: f, variant: name, src: `${info.width}x${info.height}@${info.fps.toFixed(0)} ${info.duration.toFixed(0)}s`, wall: +b.wall.toFixed(1), xRealtime: +(info.duration / b.wall).toFixed(2), cpu: +(b.utime + b.stime).toFixed(1), cores: +((b.utime + b.stime) / b.wall).toFixed(2), rssMB: b.maxrssMB };
    console.log(JSON.stringify(row));
    await appendFile(path.join(WORK, "proxy-results.jsonl"), JSON.stringify(row) + "\n");
  }
  await rm(out, { force: true });
}
