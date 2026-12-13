/**
 * Background work of the server never competes with the person editing, and
 * a project opens fast: job lanes and order, one encode per preview copy,
 * the waveform limit, probe results kept between sessions, remembered
 * animation-folder fingerprints. Work is counted, never timed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, type watch } from "node:fs";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { makeSample } from "../examples/make-sample.js";
import { ffmpegPath } from "../src/core/ffmpeg.js";
import { compositionFingerprint, fingerprintChanged, fingerprintStats, FINGERPRINT_MAX_AGE_MS, rememberedFingerprint, watchingFingerprints } from "../src/core/hyperframes.js";
import { limiter } from "../src/core/limit.js";
import { probe, ProbeCache, probeStats } from "../src/core/probe.js";
import { ensureProxy, proxyPath, proxyRanks, proxyStats } from "../src/core/proxy.js";
import { ensureWaveform, WAVEFORM_CONCURRENCY, waveformStats } from "../src/core/waveform.js";
import { JobQueue, type Job } from "../src/server/jobs.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { LOCAL_LANE } from "../src/server/transcribe.js";
import type { JobSummary, ProjectSnapshot } from "../src/server/types.js";
import { whisperThreads } from "../src/server/whisper.js";
import { freshDir, run } from "./helpers.js";

/** A task that runs until the test lets it go. */
function held() {
  let release!: () => void;
  const done = new Promise<void>((r) => (release = r));
  return { task: () => done, release };
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const running = (q: JobQueue) => q.list().filter((j) => j.status === "running").map((j) => j.label).sort();

let dir: string;
beforeAll(async () => {
  dir = await freshDir("perf-server");
});

describe("job lanes", () => {
  it("a job the person asked for starts while preview copies are queued", async () => {
    const q = new JobQueue(2);
    const proxies = [held(), held(), held()];
    proxies.forEach((p, i) => q.add("proxy", `proxy${i}`, p.task));
    // One preview copy at a time, the others wait.
    expect(running(q)).toEqual(["proxy0"]);
    const render = held();
    const voice = held();
    const cutout = held();
    q.add("render", "render", render.task);
    q.add("voice", "voice", voice.task);
    q.add("cutout", "cutout", cutout.task);
    // Two user jobs at a time, as before; none of them waits for the proxies.
    expect(running(q)).toEqual(["proxy0", "render", "voice"]);
    render.release();
    await tick();
    expect(running(q)).toEqual(["cutout", "proxy0", "voice"]);
    expect(q.list().filter((j) => j.status === "queued").map((j) => j.label).sort()).toEqual(["proxy1", "proxy2"]);
    for (const h of [...proxies, voice, cutout]) h.release();
    await tick();
    await tick();
    await tick();
    expect(q.list().every((j) => j.status === "done")).toBe(true);
  });

  it("transcriptions on this computer run one at a time and leave both user slots free", async () => {
    const q = new JobQueue(2);
    const a = held();
    const b = held();
    q.add("transcribe", "local-a", a.task, { lane: LOCAL_LANE });
    q.add("transcribe", "local-b", b.task, { lane: LOCAL_LANE });
    expect(running(q)).toEqual(["local-a"]);
    const r1 = held();
    const r2 = held();
    q.add("render", "render", r1.task);
    q.add("transcribe", "online", r2.task);
    expect(running(q)).toEqual(["local-a", "online", "render"]);
    // The quiet voice detection has its own lane too.
    const s = held();
    q.add("speech", "vad", s.task, { quiet: true });
    expect(running(q)).toEqual(["local-a", "online", "render", "vad"]);
    a.release();
    await tick();
    expect(running(q)).toEqual(["local-b", "online", "render", "vad"]);
    for (const h of [b, r1, r2, s]) h.release();
  });

  it("ranked jobs start lowest rank first, asked again each time a slot frees", async () => {
    const q = new JobQueue(2);
    const rank: Record<string, number> = { a: 5, b: 1, c: Infinity, d: 3 };
    const order: string[] = [];
    const holds: Record<string, ReturnType<typeof held>> = {};
    for (const name of ["a", "b", "c", "d"]) {
      holds[name] = held();
      q.add("proxy", name, () => (order.push(name), holds[name].task()), { rank: () => rank[name] });
    }
    // The whole batch is in before the first one is chosen.
    expect(order).toEqual([]);
    await tick();
    expect(order).toEqual(["b"]);
    // The person moved the playhead onto "c" meanwhile.
    rank.c = -1;
    holds.b.release();
    await tick();
    expect(order).toEqual(["b", "c"]);
    holds.c.release();
    await tick();
    holds.d.release();
    await tick();
    holds.a.release();
    await tick();
    expect(order).toEqual(["b", "c", "d", "a"]);
    // Equal ranks: the oldest first.
    const q2 = new JobQueue();
    const o2: string[] = [];
    for (const name of ["x", "y", "z"]) q2.add("proxy", name, async () => void o2.push(name), { rank: () => Infinity });
    for (let i = 0; i < 6; i++) await tick();
    expect(o2).toEqual(["x", "y", "z"]);
  });

  it("knows what is going on without looking at finished jobs, and forgets old finished ones", async () => {
    const q = new JobQueue(2);
    const events: Job[] = [];
    q.on("job", (j: Job) => events.push({ ...j }));
    for (let i = 0; i < 300; i++) q.add("proxy", `p${i}`, async () => i);
    const render = held();
    const r = q.add("render", "render", render.task);
    expect(q.active("render", "export")).toBe(true);
    expect(q.active("export")).toBe(false);
    while (q.active("proxy")) await tick();
    // Every job ran and reported; only the newest finished background ones are kept.
    expect(events.filter((e) => e.type === "proxy" && e.status === "done").length).toBe(300);
    const kept = q.list().filter((j) => j.type === "proxy");
    expect(kept.length).toBeLessThanOrEqual(50);
    expect(kept.map((j) => j.label)).toContain("p299");
    // What the person asked for stays (its result is read later), running or finished.
    expect(q.get(r.id)?.status).toBe("running");
    render.release();
    await tick();
    expect(q.get(r.id)).toMatchObject({ status: "done", progress: 1 });
    expect(q.active("render")).toBe(false);
    // A queued job that is canceled is not "going on" any more.
    const q2 = new JobQueue(1);
    const first = held();
    q2.add("render", "one", first.task);
    const two = q2.add("export", "two", first.task);
    expect(q2.active("export")).toBe(true);
    expect(q2.cancel(two.id)).toBe(true);
    expect(q2.active("export")).toBe(false);
    first.release();
  });

  it("limiter: at most n at a time, in order", async () => {
    const slot = limiter(2);
    let now = 0;
    let peak = 0;
    const started: number[] = [];
    await Promise.all(
      [0, 1, 2, 3, 4, 5, 6].map((i) =>
        slot(async () => {
          started.push(i);
          peak = Math.max(peak, ++now);
          await tick();
          now--;
          if (i === 3) throw new Error("x");
          return i;
        }).catch(() => -1),
      ),
    );
    expect(peak).toBe(2);
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

describe("preview copies", () => {
  it("order: the file under the playhead, then by first use on the timeline", () => {
    const clips = [
      { asset: "intro", start: 0, in: 0, out: 4 },
      { asset: "talk", start: 4, in: 10, out: 30 },
      { asset: "broll", start: 6, duration: 3 },
      { asset: "talk", start: 24, in: 40, out: 50, speed: 2 },
      { asset: "outro", start: 29 },
    ];
    const durations: Record<string, number> = { intro: 4, talk: 600, broll: 20, outro: 5, unused: 9 };
    const order = (playhead: number | undefined) =>
      [...proxyRanks({ clips, editor: playhead === undefined ? undefined : { playhead } }, (id) => durations[id])].sort((a, b) => a[1] - b[1]).map(([id]) => id);
    // No playhead saved: the start of the timeline.
    expect(order(undefined)).toEqual(["intro", "talk", "broll", "outro"]);
    // On the b-roll (which lies over the talk): both are under the playhead, in clip order.
    expect(order(7)).toEqual(["talk", "broll", "intro", "outro"]);
    // The second talk clip plays at 2×: 5 s long on the timeline, so 28 is on it and 29.5 is not.
    expect(order(28)[0]).toBe("talk");
    // A clip without out/duration lasts as long as its file.
    expect(order(29.5)).toEqual(["outro", "intro", "talk", "broll"]);
    expect(order(40)).toEqual(["intro", "talk", "broll", "outro"]);
    // A file no clip uses has no rank: it goes last.
    expect(proxyRanks({ clips }, (id) => durations[id]).has("unused")).toBe(false);
  });

  it("one encode per file: a second caller joins the one running, and a cancel only stops its own wait", async () => {
    const d = path.join(dir, "dedupe");
    await mkdir(d, { recursive: true });
    const src = path.join(d, "clip.mp4");
    await run(ffmpegPath(), ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=6", "-f", "lavfi", "-i", "sine=frequency=300:duration=6", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", src]);
    const info = await probe(src);
    const out = proxyPath(d, info);
    const parts = async () => (await readdir(path.dirname(out)).catch(() => [])).filter((f) => f.includes(".part-"));

    // The background copy and a draft render ask for the same file at the same time.
    proxyStats.encodes = 0;
    const seen: number[] = [];
    const warnings: string[] = [];
    const [a, b] = await Promise.all([
      ensureProxy(d, info, undefined, undefined, { performance: "balanced" }),
      ensureProxy(d, info, (f) => seen.push(f), undefined, { onWarning: (w) => warnings.push(w) }),
    ]);
    expect(a).toBe(out);
    expect(b).toBe(out);
    expect(proxyStats.encodes).toBe(1);
    expect(seen[seen.length - 1]).toBe(1);
    expect((await probe(out)).duration).toBeCloseTo(6, 0);
    expect(await parts()).toEqual([]);
    // Made already: nothing runs.
    expect(await ensureProxy(d, info)).toBe(out);
    expect(proxyStats.encodes).toBe(1);

    // Another project folder (nothing cached): the first caller cancels, the second still gets the file.
    const d2 = path.join(dir, "dedupe2");
    const out2 = proxyPath(d2, info);
    proxyStats.encodes = 0;
    const stopA = new AbortController();
    const pa = ensureProxy(d2, info, undefined, stopA.signal, { performance: "balanced" });
    const pb = ensureProxy(d2, info);
    stopA.abort();
    await expect(pa).rejects.toThrow();
    expect(await pb).toBe(out2);
    expect(proxyStats.encodes).toBe(1);
    expect(existsSync(out2)).toBe(true);

    // Every caller cancels: ffmpeg stops, no file and no .part left; asking again afterwards makes it.
    const d3 = path.join(dir, "dedupe3");
    const out3 = proxyPath(d3, info);
    proxyStats.encodes = 0;
    const s1 = new AbortController();
    const s2 = new AbortController();
    const p1 = ensureProxy(d3, info, undefined, s1.signal);
    const p2 = ensureProxy(d3, info, undefined, s2.signal);
    s1.abort();
    s2.abort();
    // Asked again while the cancelled encode is still stopping: it waits for it, then starts over.
    const p3 = ensureProxy(d3, info);
    await expect(p1).rejects.toThrow();
    await expect(p2).rejects.toThrow();
    expect(await p3).toBe(out3);
    expect(existsSync(out3)).toBe(true);
    expect((await probe(out3)).duration).toBeCloseTo(6, 0);
    expect(proxyStats.encodes).toBeLessThanOrEqual(2);
    const parts3 = (await readdir(path.dirname(out3))).filter((f) => f.includes(".part-"));
    expect(parts3).toEqual([]);
    // An already cancelled caller starts nothing.
    const d4 = path.join(dir, "dedupe4");
    proxyStats.encodes = 0;
    await expect(ensureProxy(d4, info, undefined, s1.signal)).rejects.toThrow();
    expect(proxyStats.encodes).toBe(0);
  });
});

describe("waveforms", () => {
  it("two ffmpeg at a time, one run per file whoever asks", async () => {
    const d = path.join(dir, "waves");
    await mkdir(d, { recursive: true });
    const files: string[] = [];
    for (let i = 0; i < 6; i++) {
      const f = path.join(d, `tone${i}.wav`);
      await run(ffmpegPath(), ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${200 + i * 50}:duration=3`, f]);
      files.push(f);
    }
    const infos = await Promise.all(files.map((f) => probe(f)));
    waveformStats.runs = 0;
    waveformStats.peak = 0;
    // The timeline asks for every file at once; one of them is asked for three times.
    const results = await Promise.all([...infos, infos[0], infos[0]].map((info) => ensureWaveform(d, info)));
    expect(waveformStats.runs).toBe(6);
    expect(waveformStats.peak).toBe(WAVEFORM_CONCURRENCY);
    expect(WAVEFORM_CONCURRENCY).toBeLessThanOrEqual(2);
    expect(waveformStats.running).toBe(0);
    for (const w of results) {
      expect(w!.rate).toBe(50);
      expect(Buffer.from(w!.peaks, "base64").length).toBe(150);
    }
    expect(results[6]).toEqual(results[0]);
    // Cached: no run.
    await ensureWaveform(d, infos[3]);
    expect(waveformStats.runs).toBe(6);
  });

  it("the server answers other requests while waveforms wait for their turn", async () => {
    const d = path.join(dir, "waves-server");
    const file = await makeSample(d, { long: false });
    const project = JSON.parse(await readFile(file, "utf8")) as { assets: { id: string; type: string; path: string }[] };
    for (let i = 0; i < 8; i++) {
      await run(ffmpegPath(), ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${200 + i * 50}:duration=120`, path.join(d, "media", `tone${i}.wav`)]);
      project.assets.push({ id: `tone${i}`, type: "audio", path: `media/tone${i}.wav` });
    }
    await writeFile(file, JSON.stringify(project, null, 2));
    const srv = await startServer({ projectFile: file, port: 0, log: false });
    try {
      waveformStats.runs = 0;
      waveformStats.peak = 0;
      let answered = 0;
      // What the timeline does when a project opens: every file's waveform at once.
      const waves = Array.from({ length: 8 }, (_, i) =>
        fetch(`${srv.url}/api/waveform/tone${i}`).then((r) => {
          answered++;
          return r.json() as Promise<{ rate: number; peaks: string }>;
        }),
      );
      const other = await fetch(srv.url + "/api/project");
      expect(other.status).toBe(200);
      // The project was answered while waveforms were still being made or waiting.
      expect(answered).toBeLessThan(8);
      for (const w of await Promise.all(waves)) expect(Buffer.from(w.peaks, "base64").length).toBe(120 * 50);
      expect(waveformStats.runs).toBe(8);
      expect(waveformStats.peak).toBe(WAVEFORM_CONCURRENCY);
    } finally {
      await srv.close();
    }
  });
});

describe("opening a project", () => {
  let srv: RunningServer | undefined;
  afterAll(async () => srv?.close());
  const snapshot = async () => (await (await fetch(srv!.url + "/api/project")).json()) as ProjectSnapshot;
  const jobs = async () => (await (await fetch(srv!.url + "/api/jobs")).json()) as JobSummary[];
  async function settled(): Promise<JobSummary[]> {
    for (;;) {
      const j = await jobs();
      if (j.length && j.every((x) => !["queued", "running"].includes(x.status))) return j;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  it("the second time no ffprobe runs; a file that changed is probed again; copies are made playhead first", async () => {
    const d = path.join(dir, "open");
    const file = await makeSample(d, { long: false });
    // The assets are listed raw footage, b-roll, transition. On the timeline the transition comes first (with
    // the playhead on it), then the b-roll, then the raw footage: the copies are made in that order.
    const project = JSON.parse(await readFile(file, "utf8")) as { clips: { id: string; asset: string; start: number }[]; editor?: { playhead?: number } };
    const starts: Record<string, number> = { t1: 0, c3: 3, c1: 5, c2: 7 };
    for (const c of project.clips) if (c.id in starts) c.start = starts[c.id];
    project.editor = { ...project.editor, playhead: 0.5 };
    await writeFile(file, JSON.stringify(project, null, 2));

    probeStats.ffprobe = 0;
    proxyStats.encodes = 0;
    srv = await startServer({ projectFile: file, port: 0, log: false });
    // First open: one ffprobe per file (three videos and an image).
    expect(probeStats.ffprobe).toBe(4);
    const first = await snapshot();
    expect(first.missing).toEqual([]);
    const done = await settled();
    const proxies = done.filter((j) => j.type === "proxy");
    expect(proxies.every((j) => j.status === "done")).toBe(true);
    expect(proxyStats.encodes).toBe(3);
    // One at a time, so the order they finished in is the order they were made in.
    const madeOrder = proxies.sort((a, b) => a.finishedAt! - b.finishedAt!).map((j) => j.label);
    expect(madeOrder).toEqual(["transicao_verde.mp4", "broll.mp4", "bruto.mp4"]);
    await srv.close();
    srv = undefined;
    expect(existsSync(path.join(d, ".chris-cache", "probes.json"))).toBe(true);

    // Second open: everything comes from the project's cache folder.
    probeStats.ffprobe = 0;
    srv = await startServer({ projectFile: file, port: 0, log: false });
    expect(probeStats.ffprobe).toBe(0);
    const second = await snapshot();
    expect(second.missing).toEqual([]);
    expect(second.media).toEqual(Object.fromEntries(Object.entries(first.media).map(([id, m]) => [id, { ...m, proxyReady: true }])));
    expect(second.timeline).toEqual(first.timeline);
    await srv.close();
    srv = undefined;

    // A file changed on disk (another date): only that one is probed again.
    const later = new Date(Date.now() + 5000);
    await utimes(path.join(d, "media", "broll.mp4"), later, later);
    probeStats.ffprobe = 0;
    srv = await startServer({ projectFile: file, port: 0, log: false });
    expect(probeStats.ffprobe).toBe(1);
    expect((await snapshot()).missing).toEqual([]);
    await settled();
    await srv.close();
    srv = undefined;

    // A cache file that cannot be read is ignored: everything is probed again, nothing breaks.
    await writeFile(path.join(d, ".chris-cache", "probes.json"), "{ not json");
    probeStats.ffprobe = 0;
    srv = await startServer({ projectFile: file, port: 0, log: false });
    expect(probeStats.ffprobe).toBe(4);
    expect((await snapshot()).missing).toEqual([]);
    await srv.close();
    srv = undefined;
  });

  it("a draft render started while the copies are being made uses the same encodes", async () => {
    const d = path.join(dir, "draft");
    const file = await makeSample(d);
    proxyStats.encodes = 0;
    srv = await startServer({ projectFile: file, port: 0, log: false });
    // Right away: the copies are queued or encoding.
    const r = await fetch(srv.url + "/api/render", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ draft: true, range: { start: 0, end: 1 } }) });
    expect(r.status).toBe(202);
    const render = (await r.json()) as JobSummary;
    // The render is a job the person asked for: it does not wait in line behind the copies.
    expect(render.status).toBe("running");
    const done = await settled();
    expect(done.find((j) => j.id === render.id)).toMatchObject({ status: "done" });
    expect(done.filter((j) => j.type === "proxy").map((j) => j.status)).toEqual(["done", "done", "done"]);
    // Three videos, three encodes: the render joined the ones running (or queued) instead of starting its own.
    expect(proxyStats.encodes).toBe(3);
    expect((await readdir(path.join(d, ".chris-cache", "proxies"))).filter((f) => f.includes(".part-"))).toEqual([]);
    await srv.close();
    srv = undefined;
  });

  it("the probe store: keyed by path, size and date, written only for files still in use", async () => {
    const d = path.join(dir, "store");
    await mkdir(d, { recursive: true });
    const a = path.join(d, "a.wav");
    const b = path.join(d, "b.wav");
    for (const f of [a, b]) await run(ffmpegPath(), ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=300:duration=1", f]);
    const one = new ProbeCache();
    await one.persist(d);
    probeStats.ffprobe = 0;
    const [ia, ib] = await Promise.all([one.get(a), one.get(b), one.get(a)]);
    expect(probeStats.ffprobe).toBe(2);
    await one.close();
    const stored = JSON.parse(await readFile(path.join(d, ".chris-cache", "probes.json"), "utf8")) as { media: Record<string, unknown> };
    expect(Object.keys(stored.media).length).toBe(2);

    // Another session: only `a` is still used, so `b` leaves the file.
    const two = new ProbeCache();
    await two.persist(d);
    probeStats.ffprobe = 0;
    expect(await two.get(a)).toEqual(ia);
    expect(probeStats.ffprobe).toBe(0);
    // Without `persist` nothing is read from disk (the command line, tests): it probes.
    expect(await new ProbeCache().get(b)).toEqual(ib);
    expect(probeStats.ffprobe).toBe(1);
    // A missing file still fails, and the failure is not remembered.
    await expect(two.get(path.join(d, "nope.wav"))).rejects.toThrow();
    // Something new was learned, so the file is written again with what this session used.
    const c = path.join(d, "c.wav");
    await run(ffmpegPath(), ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=500:duration=1", c]);
    await two.get(c);
    await two.close();
    const after = JSON.parse(await readFile(path.join(d, ".chris-cache", "probes.json"), "utf8")) as { media: Record<string, { path: string }> };
    expect(Object.values(after.media).map((m) => path.basename(m.path)).sort()).toEqual(["a.wav", "c.wav"]);
  });
});

describe("animation folders", () => {
  it("a watched folder's fingerprint is remembered until a change is reported", async () => {
    const root = path.join(dir, "anim");
    await mkdir(path.join(root, "assets"), { recursive: true });
    const entry = path.join(root, "index.html");
    await writeFile(entry, "<html></html>");
    await writeFile(path.join(root, "assets", "a.css"), "a{}");

    // Not watched: nothing is remembered, every answer is read from disk.
    const fp = await compositionFingerprint(entry);
    expect(rememberedFingerprint(entry)).toBeUndefined();

    const stop = watchingFingerprints(root);
    // Watched from now on: the first read is remembered.
    expect(rememberedFingerprint(entry)).toBeUndefined();
    expect(await compositionFingerprint(entry)).toEqual(fp);
    expect(rememberedFingerprint(entry)).toEqual(fp);
    // The safety net: an old answer is not trusted (the watcher may have missed a change).
    expect(rememberedFingerprint(entry, Date.now() + FINGERPRINT_MAX_AGE_MS + 1)).toBeUndefined();

    // A file changes and the watcher says so: read again.
    await writeFile(path.join(root, "assets", "a.css"), "a{color:red}");
    fingerprintChanged(root);
    expect(rememberedFingerprint(entry)).toBeUndefined();
    const fp2 = await compositionFingerprint(entry);
    expect(fp2.key).not.toBe(fp.key);
    expect(rememberedFingerprint(entry)).toEqual(fp2);

    // A change reported while the folder is being read: that read is not remembered (it may have missed it).
    const reading = compositionFingerprint(entry);
    fingerprintChanged(root);
    await reading;
    expect(rememberedFingerprint(entry)).toBeUndefined();

    // A ProbeCache asked for the remembered answer reads the folder only when there is none.
    await compositionFingerprint(entry);
    stop();
    expect(rememberedFingerprint(entry)).toBeUndefined();
    await compositionFingerprint(entry);
    expect(rememberedFingerprint(entry)).toBeUndefined();
  });

  /** fs.watch replaced: the test says when the "system" reports a change, and sees what was closed. */
  function fakeWatch() {
    const watchers: { root: string; closed: boolean; report: (name: string) => void; fail: () => void }[] = [];
    const fn = ((root: string, _o: unknown, cb: (ev: string, name: string) => void) => {
      const w = Object.assign(new EventEmitter(), { close: () => void (entry.closed = true) });
      const entry = { root, closed: false, report: (name: string) => cb("change", name), fail: () => void w.emit("error", new Error("watch failed")) };
      watchers.push(entry);
      return w;
    }) as unknown as typeof watch;
    return { fn, watchers, open: () => watchers.filter((w) => !w.closed) };
  }

  /** A project with one animation (never rendered here: only its folder's fingerprint matters). */
  async function animationProject(name: string) {
    const d = path.join(dir, name);
    const file = await makeSample(d, { long: false });
    const root = path.join(d, "animacoes", "caixa");
    await mkdir(root, { recursive: true });
    const entry = path.join(root, "index.html");
    await writeFile(entry, `<!doctype html><html><body><div id="root" data-composition-id="main" data-start="0" data-duration="2" data-width="1080" data-height="1920"></div></body></html>`);
    const project = JSON.parse(await readFile(file, "utf8")) as { name?: string; assets: { id: string; type: string; path: string }[] };
    project.assets.push({ id: "caixa", type: "hyperframes", path: path.join("animacoes", "caixa", "index.html") });
    await writeFile(file, JSON.stringify(project, null, 2));
    return { file, root, entry };
  }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("the server: a silent watcher means no folder read on a save; its news, an error and the close are followed", async () => {
    const { file, root, entry } = await animationProject("anim-server");
    const fw = fakeWatch();
    // A long trust and a quick periodic check: whatever happens below comes from the watcher, not from age.
    const srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, animationWatch: { remember: true, maxAgeMs: 600_000, pollMs: 50, watch: fw.fn } });
    const snapshot = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
    let saves = 0;
    const save = async () => {
      const s = await snapshot();
      const r = await fetch(srv.url + "/api/project", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...s.project, name: `save ${++saves}` }) });
      expect(r.status).toBe(200);
    };
    try {
      // The animation's folder is watched, and that is the folder whose fingerprint is remembered.
      expect(fw.open().map((w) => w.root)).toEqual([root]);
      await expect.poll(() => rememberedFingerprint(entry)?.key, { interval: 20 }).toBeTruthy();
      const key0 = (await snapshot()).media.caixa.hyperframes!.key;
      expect(key0).toBe(rememberedFingerprint(entry)!.key);

      // Saves and periodic checks while the watcher is silent: the folder is not read.
      fingerprintStats.reads = 0;
      await save();
      await save();
      await wait(200);
      expect(fingerprintStats.reads).toBe(0);

      // A change in a folder that is not part of the animation (its renders) is not news.
      fw.open()[0].report(path.join("renders", "out.webm"));
      await wait(150);
      expect(fingerprintStats.reads).toBe(0);

      // A file changes. Until the watcher says so the remembered version stands, even through a save...
      await writeFile(entry, (await readFile(entry, "utf8")).replace('data-duration="2"', 'data-duration="3"'));
      await save();
      expect((await snapshot()).media.caixa.hyperframes!.key).toBe(key0);
      // ...and its news brings the new version to the snapshot.
      fw.open()[0].report("index.html");
      await expect.poll(async () => (await snapshot()).media.caixa.hyperframes!.key, { interval: 20 }).not.toBe(key0);
      const s1 = await snapshot();
      expect(s1.media.caixa.duration).toBe(3);
      expect(s1.media.caixa.hyperframes!.key).toBe((await compositionFingerprint(entry)).key);
      await expect.poll(() => rememberedFingerprint(entry)?.key, { interval: 20 }).toBe(s1.media.caixa.hyperframes!.key);

      // The watcher fails: it is closed and nothing is remembered for the folder (read at every check again).
      const failed = fw.open()[0];
      failed.fail();
      expect(failed.closed).toBe(true);
      expect(rememberedFingerprint(entry)).toBeUndefined();
      fingerprintStats.reads = 0;
      await wait(200);
      expect(fingerprintStats.reads).toBeGreaterThan(0);
      expect(rememberedFingerprint(entry)).toBeUndefined();
      // The next save watches the folder again.
      await save();
      expect(fw.open().map((w) => w.root)).toEqual([root]);
      await expect.poll(() => rememberedFingerprint(entry)?.key, { interval: 20 }).toBeTruthy();
    } finally {
      await srv.close();
    }
    // Closed: no watcher left, nothing remembered.
    expect(fw.open()).toEqual([]);
    await compositionFingerprint(entry);
    expect(rememberedFingerprint(entry)).toBeUndefined();
  });

  it("the server: a change the watcher did not report is found once the remembered fingerprint is old", async () => {
    const { file, entry } = await animationProject("anim-age");
    const fw = fakeWatch();
    const srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, animationWatch: { remember: true, maxAgeMs: 400, pollMs: 50, watch: fw.fn } });
    const snapshot = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
    try {
      await expect.poll(() => rememberedFingerprint(entry)?.key, { interval: 20 }).toBeTruthy();
      const key0 = (await snapshot()).media.caixa.hyperframes!.key;
      await writeFile(entry, (await readFile(entry, "utf8")).replace('data-duration="2"', 'data-duration="4"'));
      // The watcher never says a word.
      await expect.poll(async () => (await snapshot()).media.caixa.hyperframes!.key, { interval: 50, timeout: 5000 }).not.toBe(key0);
      expect((await snapshot()).media.caixa.duration).toBe(4);
    } finally {
      await srv.close();
    }
  });

  it("the server: where the watcher is not trusted, the folders are read at every check, as before", async () => {
    const { file, entry } = await animationProject("anim-untrusted");
    const fw = fakeWatch();
    const srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, animationWatch: { remember: false, pollMs: 50, watch: fw.fn } });
    const snapshot = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
    try {
      expect(fw.open().length).toBe(1);
      const key0 = (await snapshot()).media.caixa.hyperframes!.key;
      await wait(150);
      expect(rememberedFingerprint(entry)).toBeUndefined();
      await writeFile(entry, (await readFile(entry, "utf8")).replace('data-duration="2"', 'data-duration="5"'));
      await expect.poll(async () => (await snapshot()).media.caixa.hyperframes!.key, { interval: 20 }).not.toBe(key0);
    } finally {
      await srv.close();
    }
  });
});

describe("CPU policy", () => {
  it("whisper.cpp gets half the cores, at least one, at most eight", () => {
    expect(whisperThreads(1)).toBe(1);
    expect(whisperThreads(2)).toBe(1);
    expect(whisperThreads(4)).toBe(2);
    expect(whisperThreads(8)).toBe(4);
    expect(whisperThreads(10)).toBe(5);
    expect(whisperThreads(32)).toBe(8);
  });
});
