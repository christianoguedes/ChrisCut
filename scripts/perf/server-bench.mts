/**
 * Performance bench, the server's side: what one save costs (an edit, and the playhead alone), how
 * long an import takes to show its files and to make their proxies, and a waveform cold and warm.
 * Run by hand, never by `npm test`.
 *   npx tsx scripts/perf/server-bench.mts
 */
import { copyFile, mkdir, rm, appendFile } from "node:fs/promises";
import path from "node:path";
import { MEDIA, PROJ, WORK, benchEnv } from "./lib.mts";
await benchEnv();
const { startServer } = await import("../../src/server/server.js");
const out: Record<string, unknown> = {};
const note = (k: string, v: unknown) => { out[k] = v; console.log(k.padEnd(46), JSON.stringify(v)); };
const med = (xs: number[]) => +[...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!.toFixed(1);

for (const name of ["e-ui-small", "e-ui-long"]) {
  const srv = await startServer({ projectFile: path.join(PROJ, `${name}.chris`), port: 0, log: false });
  const get = async () => (await (await fetch(`${srv.url}/api/project`)).json()) as { project: Record<string, unknown> & { clips: { start: number }[] } };
  const snap = await get();
  const body0 = JSON.stringify(snap.project);
  // A content edit: one clip moved by a frame each time.
  const times: number[] = [];
  let answer = 0;
  for (let i = 0; i < 12; i++) {
    const p = structuredClone(snap.project);
    p.clips[5]!.start += (i + 1) / 30;
    const t0 = performance.now();
    const r = await fetch(`${srv.url}/api/project`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
    answer = (await r.text()).length;
    times.push(performance.now() - t0);
  }
  // A view-only change (the playhead, the selection): the same request.
  const view: number[] = [];
  for (let i = 0; i < 12; i++) {
    const p = structuredClone(snap.project) as Record<string, unknown>;
    p.editor = { playhead: i / 10 };
    const t0 = performance.now();
    await (await fetch(`${srv.url}/api/project`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(p) })).text();
    view.push(performance.now() - t0);
  }
  note(`${name}: save (PUT) median ms`, { edit: med(times.slice(2)), "playhead only": med(view.slice(2)), "request kB": +(body0.length / 1024).toFixed(0), "answer kB": +(answer / 1024).toFixed(0) });
  await fetch(`${srv.url}/api/project`, { method: "PUT", headers: { "content-type": "application/json" }, body: body0 });

  if (name === "e-ui-small") {
    // Import: 12 new files registered where they are (copies of a short clip, so each needs its own probe).
    const imp = path.join(WORK, "import-src");
    await rm(imp, { recursive: true, force: true });
    await mkdir(imp, { recursive: true });
    const files: string[] = [];
    for (let i = 0; i < 12; i++) { const f = path.join(imp, `take-${i}.mp4`); await copyFile(path.join(MEDIA, "screen_1080p60.mp4"), f); files.push(f); }
    const t0 = performance.now();
    const r = await fetch(`${srv.url}/api/assets`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paths: files }) });
    const txt = await r.text();
    note("import 12 files: until they appear (ms)", { ms: Math.round(performance.now() - t0), status: r.status, answer: txt.slice(0, 80) });
    const t1 = Date.now();
    for (;;) { const jobs = (await (await fetch(`${srv.url}/api/jobs`)).json()) as { status: string }[]; if (!jobs.some((j) => j.status === "running" || j.status === "queued")) break; await new Promise((r) => setTimeout(r, 500)); }
    note("import 12 files (12 min of 1080p60): proxies done (s)", +((Date.now() - t1) / 1000).toFixed(1));
    // Waveforms, cold then warm.
    for (const id of ["cam", "phone", "music"]) {
      await rm(path.join(PROJ, ".chris-cache", "waveforms"), { recursive: true, force: true }).catch(() => {});
      const a = performance.now(); const w = await fetch(`${srv.url}/api/waveform/${id}`); await w.arrayBuffer(); const cold = performance.now() - a;
      const b = performance.now(); await (await fetch(`${srv.url}/api/waveform/${id}`)).arrayBuffer(); const warm = performance.now() - b;
      note(`waveform ${id}`, { status: w.status, "cold ms": Math.round(cold), "warm ms": Math.round(warm) });
    }
  }
  await srv.close();
}
await appendFile(path.join(WORK, "server-results.jsonl"), JSON.stringify(out) + "\n");
process.exit(0);
