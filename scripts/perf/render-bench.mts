/**
 * Performance bench: renders scenarios with the app's own plan and measures ffmpeg (time, processor,
 * peak memory). Run by hand, never by `npm test`. One line of JSON per scenario, also appended to
 * <work>/render-results.jsonl.
 *   npx tsx scripts/perf/render-bench.mts <scenario...> [--draft] [--from s] [--to s] [--preset p] [--tag t]
 *       [--null] [--dec-threads n] [--tone-late]
 * --null: the same graph with the picture thrown away: decoding and filters without the encoder
 *   (what is left when a graphics card encodes).
 * --dec-threads n: `-threads n` on every input's decoder.
 * --tone-late: HDR sources are scaled to their place first and tone mapped after (an experiment:
 *   the plan tone maps at the source's size).
 * CHRIS_FFMPEG picks the ffmpeg to measure. A run the system stops for lack of memory is written
 * as an error with the memory seen.
 */
import { PROJ, WORK, runBench } from "./lib.mts";
import { appendFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadProject } from "../../src/core/project-io.js";
import { ProbeCache } from "../../src/core/probe.js";
import { prepareRender } from "../../src/render/render.js";

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const val = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const names = argv.filter((a, i) => !a.startsWith("--") && !["--preset", "--tag", "--from", "--to", "--dec-threads", "--filter-threads"].includes(argv[i - 1] ?? ""));

const probeCache = new ProbeCache();
for (const name of names) {
  const lp = await loadProject(path.join(PROJ, `${name}.chris`));
  if (val("--preset")) lp.project.render.preset = val("--preset") as never;
  const t0 = performance.now();
  const range = val("--from") || val("--to") ? { start: Number(val("--from") ?? 0), end: Number(val("--to") ?? Infinity) } : undefined;
  const { plan, workDir } = await prepareRender(lp, { draft: flag("--draft"), acceleration: "cpu", probeCache, range });
  const prep = (performance.now() - t0) / 1000;
  await mkdir(workDir, { recursive: true });
  await mkdir(path.join(PROJ, "out"), { recursive: true });
  if (flag("--tone-late")) plan.filterGraph = plan.filterGraph.replace(/(zscale=tin=.*?format=yuv420p),(scale=\d+:\d+:flags=lanczos)/g, "$2,$1");
  await writeFile(path.join(workDir, "graph.txt"), plan.filterGraph);
  if (plan.ass) await writeFile(path.join(workDir, "subs.ass"), plan.ass);
  for (const [n, text] of Object.entries(plan.files)) await writeFile(path.join(workDir, n), text);
  let args = plan.args;
  if (flag("--null")) {
    // Keep inputs + graph; drop the encoders.
    const i = args.indexOf("-map");
    args = [...args.slice(0, i), "-map", "[vout]", "-map", "[aout]", "-c:v", "rawvideo", "-c:a", "pcm_s16le", "-t", String(plan.duration), "-f", "null", "-"];
  }
  if (val("--dec-threads")) args = args.flatMap((a) => (a === "-i" ? ["-threads", val("--dec-threads")!, "-i"] : [a]));
  if (val("--filter-threads")) args = ["-filter_complex_threads", val("--filter-threads")!, ...args];
  const inputs = args.filter((a) => a === "-i").length;
  try {
    const b = await runBench(args, workDir);
    const frames = Math.round(plan.duration * (lp.project.format.fps ?? 30));
    const size = flag("--null") ? 0 : (await stat(plan.args.at(-1)!)).size;
    const row = {
      name: name + (flag("--draft") ? " [draft]" : "") + (flag("--null") ? " [no-encode]" : "") + (val("--preset") ? ` [${val("--preset")}]` : "") + (val("--dec-threads") ? ` [decoder threads ${val("--dec-threads")}]` : "") + (flag("--tone-late") ? " [tone map after scaling]" : "") + (val("--tag") ? ` [${val("--tag")}]` : ""),
      out: `${plan.width}x${plan.height}`,
      dur: +plan.duration.toFixed(1),
      inputs,
      graphKB: +(plan.filterGraph.length / 1024).toFixed(1),
      prep: +prep.toFixed(1),
      wall: +b.wall.toFixed(1),
      fps: +(frames / b.wall).toFixed(1),
      xRealtime: +(plan.duration / b.wall).toFixed(2),
      cpu: +(b.utime + b.stime).toFixed(1),
      cores: +((b.utime + b.stime) / b.wall).toFixed(2),
      rssMB: b.maxrssMB,
      sizeMB: +(size / 1e6).toFixed(1),
    };
    console.log(JSON.stringify(row));
    await appendFile(path.join(WORK, "render-results.jsonl"), JSON.stringify(row) + "\n");
  } catch (e) {
    console.log(JSON.stringify({ name, error: String((e as Error).message).slice(0, 600) }));
    await appendFile(path.join(WORK, "render-results.jsonl"), JSON.stringify({ name, inputs, error: String((e as Error).message).slice(0, 600) }) + "\n");
  } finally {
    if (!flag("--keep")) await rm(workDir, { recursive: true, force: true });
  }
}
