/**
 * Performance bench: a timeline rendered in pieces (the plan's `range`), K pieces at a time.
 * Measures the time from the first piece's start to the last one's end and the memory held at
 * once (the sum of the pieces running together, sampled). Run by hand, never by `npm test`.
 *   npx tsx scripts/perf/parallel-bench.mts <scenario> [--pieces 6] [--at-once 1,2,3] [--null]
 * --null: the picture thrown away (decoding + filters only: what is left when a graphics card encodes).
 */
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadProject } from "../../src/core/project-io.js";
import { ProbeCache } from "../../src/core/probe.js";
import { prepareRender } from "../../src/render/render.js";
import { PROJ, WORK, runBench } from "./lib.mts";

const argv = process.argv.slice(2);
const val = (n: string, d: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1]! : d);
const name = argv.find((a) => !a.startsWith("--") && !/^[\d,]+$/.test(a))!;
const pieces = Number(val("--pieces", "6"));
const levels = val("--at-once", "1,2,3").split(",").map(Number);
const noEncode = argv.includes("--null");

const lp = await loadProject(path.join(PROJ, `${name}.chris`));
const probeCache = new ProbeCache();
const whole = await prepareRender(lp, { acceleration: "cpu", probeCache });
const total = whole.plan.duration;
await rm(whole.workDir, { recursive: true, force: true });

for (const k of levels) {
  // Every piece prepared first: only ffmpeg is timed.
  const jobs: { args: string[]; cwd: string }[] = [];
  for (let i = 0; i < pieces; i++) {
    const range = { start: (total * i) / pieces, end: (total * (i + 1)) / pieces };
    const { plan, workDir } = await prepareRender(lp, { acceleration: "cpu", probeCache, range, output: path.join(WORK, "out", `piece-${i}.mp4`) });
    await mkdir(workDir, { recursive: true });
    await mkdir(path.join(WORK, "out"), { recursive: true });
    await writeFile(path.join(workDir, "graph.txt"), plan.filterGraph);
    if (plan.ass) await writeFile(path.join(workDir, "subs.ass"), plan.ass);
    for (const [n, text] of Object.entries(plan.files)) await writeFile(path.join(workDir, n), text);
    let args = plan.args;
    if (noEncode) {
      const m = args.indexOf("-map");
      args = [...args.slice(0, m), "-map", "[vout]", "-map", "[aout]", "-c:v", "rawvideo", "-c:a", "pcm_s16le", "-t", String(plan.duration), "-f", "null", "-"];
    }
    jobs.push({ args, cwd: workDir });
  }
  const t0 = performance.now();
  let next = 0;
  let cpu = 0;
  const rss: number[] = [];
  const worker = async () => {
    while (next < jobs.length) {
      const j = jobs[next++]!;
      const b = await runBench(j.args, j.cwd);
      cpu += b.utime + b.stime;
      rss.push(b.maxrssMB);
    }
  };
  let error: string | undefined;
  await Promise.all(Array.from({ length: k }, worker)).catch((e: Error) => (error = e.message.slice(0, 200)));
  const wall = (performance.now() - t0) / 1000;
  for (const j of jobs) await rm(j.cwd, { recursive: true, force: true });
  const row = { name: `${name}${noEncode ? " [no-encode]" : ""}`, pieces, atOnce: k, wall: +wall.toFixed(1), xRealtime: +(total / wall).toFixed(2), cores: +(cpu / wall).toFixed(2), memoryAtOnceMB: Math.max(0, ...rss) * k, ...(error ? { error } : {}) };
  console.log(JSON.stringify(row));
  await appendFile(path.join(WORK, "parallel-results.jsonl"), JSON.stringify(row) + "\n");
}
