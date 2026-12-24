/**
 * Performance bench: a render exactly as the app makes it (`render()`: in pieces when the
 * timeline asks for it), with the time it takes and the memory every ffmpeg it started held
 * together. Run by hand, never by `npm test`.
 *   npx tsx scripts/perf/render-run.mts <scenario> [--whole] [--balanced] [--draft] [--from s] [--to s] [--seconds n] [--at-once n]
 * --whole: one ffmpeg run, as before the pieces (to compare). --seconds: the longest piece.
 * --at-once: exactly this many pieces at a time (default: as many as the processor has room for).
 */
import { appendFile, mkdir } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadProject } from "../../src/core/project-io.js";
import { ProbeCache } from "../../src/core/probe.js";
import { render } from "../../src/render/render.js";
import { PROJ, WORK } from "./lib.mts";

const argv = process.argv.slice(2);
const val = (n: string, d?: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1]! : d);
const name = argv[0]!;
const lp = await loadProject(path.join(PROJ, `${name}.chris`));
const range = val("--from") || val("--to") ? { start: Number(val("--from", "0")), end: Number(val("--to", "1e9")) } : undefined;
await mkdir(path.join(WORK, "out"), { recursive: true });

/** Resident memory (MB) of this process's ffmpeg children together, and how many there are (Linux). */
function children(): { mb: number; count: number } {
  let kb = 0;
  let count = 0;
  for (const pid of readdirSync("/proc").filter((n) => /^\d+$/.test(n))) {
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      if (!/^Name:\s+ffmpeg/m.test(status) || Number(/^PPid:\s+(\d+)/m.exec(status)?.[1]) !== process.pid) continue;
      kb += Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0);
      count++;
    } catch {
      /* gone */
    }
  }
  return { mb: kb / 1024, count };
}
let peak = 0;
let most = 0;
const poll = setInterval(() => {
  const c = children();
  peak = Math.max(peak, c.mb);
  most = Math.max(most, c.count);
}, 100);

let how = { pieces: 1, peak: 1 };
const t0 = performance.now();
let error: string | undefined;
let seconds = 0;
try {
  const r = await render(lp, {
    acceleration: "cpu",
    probeCache: new ProbeCache(),
    range,
    draft: argv.includes("--draft"),
    performance: argv.includes("--balanced") ? "balanced" : "max",
    output: path.join(WORK, "out", `${name}.mp4`),
    pieces: argv.includes("--whole")
      ? false
      : { onDone: (d) => (how = d), maxSeconds: val("--seconds") ? Number(val("--seconds")) : undefined, atOnce: val("--at-once") ? Number(val("--at-once")) : undefined },
  });
  seconds = r.duration;
} catch (e) {
  error = (e as Error).message.split("\n")[0]!.slice(0, 160);
}
clearInterval(poll);
const wall = (performance.now() - t0) / 1000;
const row = {
  name,
  how: argv.includes("--whole") ? "whole" : argv.includes("--balanced") ? "pieces, balanced" : "pieces",
  wall: +wall.toFixed(1),
  xRealtime: seconds ? +(seconds / wall).toFixed(2) : 0,
  memoryMB: Math.round(peak),
  pieces: how.pieces,
  atOnce: how.peak,
  ffmpegAtOnce: most,
  ...(error ? { error } : {}),
};
console.log(JSON.stringify(row));
await appendFile(path.join(WORK, "run-results.jsonl"), JSON.stringify(row) + "\n");
