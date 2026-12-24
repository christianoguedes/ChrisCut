/**
 * Performance bench: opens the real editor on a scenario and edits like a person (mouse and
 * keyboard in headless Chrome), measuring what each gesture costs in the page: the time inside
 * the event handlers, the frames and the long tasks. Run by hand, never by `npm test`; it needs
 * `npm run build` first (`npx vite build --minify false` for a profile with readable names).
 * The preview is drawn by software in headless Chrome: its texture uploads cost far more than
 * on a real graphics card, the script and layout times are the ones to read.
 *   npx tsx scripts/perf/ui-bench.mts <scenario> [--profile] [--cpu 4]
 * --profile: also a CPU profile of the clip drag (top functions by self time).
 * --cpu n: Chrome's CPU throttling (n× slower), to stand for a weaker laptop.
 */
import { appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type CDPSession, type Page } from "playwright";

import { PROJ, WORK, benchEnv } from "./lib.mts";
await benchEnv();
const { startServer } = await import("../../src/server/server.js");

const argv = process.argv.slice(2);
const name = argv.find((a) => !a.startsWith("--") && !/^\d+$/.test(a)) ?? "e-ui-small";
const throttle = argv.includes("--cpu") ? Number(argv[argv.indexOf("--cpu") + 1]) : 1;
const profile = argv.includes("--profile");

const srv = await startServer({ projectFile: path.join(PROJ, `${name}.chris`), port: 0, log: false });
const browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
const out: Record<string, unknown> = { scenario: name, throttle };
const note = (k: string, v: unknown) => {
  out[k] = v;
  console.log(k.padEnd(34), typeof v === "object" ? JSON.stringify(v) : v);
};

/** Stats of a list of milliseconds. */
function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
  return { n: s.length, p50: +at(0.5).toFixed(1), p95: +at(0.95).toFixed(1), max: +(s.at(-1) ?? 0).toFixed(1) };
}

try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.addInitScript("window.__name = (f) => f");
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // ---- Opening the project
  const t0 = Date.now();
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 120_000 });
  await page.evaluate(() => window.chrisCut.booted);
  note("open: until editable (ms)", Date.now() - t0);

  // Wait for the proxies (their jobs) so the picture is what a person edits with.
  const tJobs = Date.now();
  for (;;) {
    const jobs = (await (await fetch(`${srv.url}/api/jobs`)).json()) as { status: string; type: string }[];
    if (!jobs.some((j) => j.status === "running" || j.status === "queued")) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  note("open: background jobs settled (s)", +((Date.now() - tJobs) / 1000).toFixed(1));
  await page.waitForTimeout(1500);
  if (throttle > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });

  const size = await page.evaluate(() => {
    const p = window.chrisCut.store.project;
    return { clips: p.clips.length, captions: p.subtitles.items.length, json: JSON.stringify(p).length, nodes: document.querySelectorAll("*").length, timelineNodes: document.querySelectorAll(".tl *").length };
  });
  note("project", size);

  // ---- Instrumentation in the page: time inside the handlers of each event type, frames, long tasks.
  await page.evaluate(() => {
    const w = window as unknown as { __b: { ev: Record<string, number[]>; frames: number[]; long: number[]; on: boolean; start(): void; stop(): { ev: Record<string, number[]>; frames: number[]; long: number[] } } };
    const b = (w.__b = {
      ev: {} as Record<string, number[]>,
      frames: [] as number[],
      long: [] as number[],
      on: false,
      start() {
        b.ev = {};
        b.frames = [];
        b.long = [];
        b.on = true;
        let last = performance.now();
        const tick = (now: number) => {
          if (!b.on) return;
          b.frames.push(now - last);
          last = now;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      },
      stop() {
        b.on = false;
        return { ev: b.ev, frames: b.frames.slice(2), long: b.long };
      },
    });
    const begun = new Map<Event, number>();
    for (const type of ["pointermove", "pointerdown", "pointerup", "wheel", "keydown", "input", "dragover", "drop", "click", "scroll"]) {
      window.addEventListener(type, (e) => b.on && begun.set(e, performance.now()), { capture: true });
      window.addEventListener(type, (e) => {
        const s = begun.get(e);
        if (s === undefined) return;
        begun.delete(e);
        (b.ev[type] ??= []).push(performance.now() - s);
      });
    }
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (b.on) b.long.push(e.duration);
    }).observe({ entryTypes: ["longtask"] });
  });
  const start = () => page.evaluate(() => (window as unknown as { __b: { start(): void } }).__b.start());
  const stop = async (label: string, type: string) => {
    const r = await page.evaluate(() => (window as unknown as { __b: { stop(): { ev: Record<string, number[]>; frames: number[]; long: number[] } } }).__b.stop());
    const h = stats(r.ev[type] ?? []);
    const f = stats(r.frames);
    note(label, { [`${type} handler ms`]: h, "frame ms": f, "frames > 33 ms": r.frames.filter((x) => x > 33).length, "long tasks": r.long.length, "long task ms": Math.round(r.long.reduce((a, x) => a + x, 0)) });
    return r;
  };
  const frame = () => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
  const saved = () => page.waitForFunction(() => window.chrisCut.state().saveState === "saved", null, { timeout: 30_000 });

  // ---- One full redraw of the timeline + inspector (what any edit pays), averaged.
  const redraw = await page.evaluate(async () => {
    const { store } = window.chrisCut;
    const times: number[] = [];
    for (let i = 0; i < 10; i++) {
      const s = performance.now();
      store.transient(structuredClone(store.project));
      times.push(performance.now() - s);
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    }
    store.cancel();
    return times;
  });
  note("one edit step, script only (ms)", stats(redraw));
  // The same with the layout and paint that follow (until the frame after is on screen).
  const redrawPaint = await page.evaluate(async () => {
    const { store } = window.chrisCut;
    const times: number[] = [];
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => requestAnimationFrame(() => r(0)));
      const s = performance.now();
      store.transient(structuredClone(store.project));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(0))));
      times.push(performance.now() - s);
    }
    store.cancel();
    return times;
  });
  note("one edit step, until painted (ms)", stats(redrawPaint));

  // ---- Drag a clip sideways on its track (60 mouse moves, one per frame).
  /** Clips of the base track fully inside the timeline's viewport (wide enough to grab), left to right. */
  const visibleClips = () =>
    page.evaluate(() => {
      const view = { left: 0, right: window.innerWidth };
      return [...document.querySelectorAll<HTMLElement>("[data-clip]")]
        .map((e) => ({ id: e.dataset.clip!, r: e.getBoundingClientRect() }))
        .filter((c) => /^c\d+$/.test(c.id) && c.r.width >= 40 && c.r.left > view.left + 260 && c.r.right < view.right - 200)
        .sort((a, b) => a.r.left - b.r.left)
        .map((c) => c.id);
    });
  let clipSel = `[data-clip="c2"]`;
  const box = async (sel: string) => {
    for (let i = 0; i < 50; i++) {
      const b = await page.locator(sel).first().boundingBox().catch(() => null);
      if (b && b.width > 0) return b;
      await page.waitForTimeout(100);
    }
    throw new Error(`no box for ${sel}`);
  };
  const drag = async (label: string, from: { x: number; y: number }, dx: number, dy = 0, steps = 60) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await start();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(from.x + (dx * i) / steps, from.y + (dy * i) / steps);
      await frame();
    }
    const r = await stop(label, "pointermove");
    const tUp = Date.now();
    await page.mouse.up();
    await frame();
    const upMs = Date.now() - tUp;
    await saved();
    note(`${label}: release → saved (ms)`, { release: upMs, saved: Date.now() - tUp });
    return r;
  };

  // Zoom in so a clip is wide enough to grab in the long project.
  const b0 = await box(clipSel);
  if (b0.width < 40) {
    for (let i = 0; i < 12 && (await box(clipSel)).width < 60; i++) await page.keyboard.press("=");
  }
  await page.waitForTimeout(300);
  const vis = await visibleClips();
  if (!vis.length) throw new Error("no clip in view");
  clipSel = `[data-clip="${vis[Math.min(1, vis.length - 1)]}"]`;
  note("clips in view", vis.length);
  let b = await box(clipSel);
  note("clip on screen (px)", { width: Math.round(b.width), x: Math.round(b.x) });

  if (profile) await cdp.send("Profiler.enable").then(() => cdp.send("Profiler.start"));
  await drag("drag clip (move)", { x: b.x + b.width / 2, y: b.y + b.height / 2 }, 120);
  if (profile) {
    const { profile: prof } = (await cdp.send("Profiler.stop")) as { profile: { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; hitCount?: number }[]; samples?: number[]; timeDeltas?: number[] } };
    const self = new Map<string, number>();
    const byId = new Map(prof.nodes.map((n) => [n.id, n]));
    prof.samples?.forEach((id, i) => {
      const n = byId.get(id)!;
      const k = `${n.callFrame.functionName || "(anonymous)"} ${n.callFrame.url.split("/").pop()}:${n.callFrame.lineNumber}`;
      self.set(k, (self.get(k) ?? 0) + (prof.timeDeltas?.[i] ?? 0) / 1000);
    });
    const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => `${v.toFixed(0).padStart(6)} ms  ${k}`);
    await writeFile(path.join(WORK, `profile-${name}.txt`), top.join("\n") + "\n");
    console.log(top.join("\n"));
  }
  await page.keyboard.press("Control+z");
  await saved();

  // ---- Trim: drag the clip's right edge.
  b = await box(clipSel);
  await drag("drag clip edge (trim)", { x: b.x + b.width - 2, y: b.y + b.height / 2 }, -Math.min(40, b.width / 3));
  await page.keyboard.press("Control+z");
  await saved();

  // ---- Move to another track (vertical).
  b = await box(clipSel);
  await drag("drag clip to another track", { x: b.x + b.width / 2, y: b.y + b.height / 2 }, 30, -60);
  await page.keyboard.press("Control+z");
  await saved();

  // ---- A caption dragged.
  const sub = await page.evaluate(() => {
    const view = { left: 0, right: window.innerWidth };
    const e = [...document.querySelectorAll<HTMLElement>("[data-sub]")].map((x) => x.getBoundingClientRect()).find((r) => r.width > 12 && r.left > view.left + 300 && r.right < view.right - 200);
    return e ? { x: e.x, y: e.y, width: e.width, height: e.height } : null;
  });
  if (sub && sub.width > 6) {
    await drag("drag caption", { x: sub.x + sub.width / 2, y: sub.y + sub.height / 2 }, 40);
    await page.keyboard.press("Control+z");
    await saved();
  }

  // ---- Scrub: drag the playhead along the ruler.
  const ruler = await box(".tl .ruler, .tl-ruler, .ruler");
  {
    await page.mouse.move(ruler.x + 100, ruler.y + ruler.height / 2);
    await page.mouse.down();
    await start();
    for (let i = 1; i <= 60; i++) {
      await page.mouse.move(ruler.x + 100 + i * 10, ruler.y + ruler.height / 2);
      await frame();
    }
    await stop("scrub the playhead", "pointermove");
    await page.mouse.up();
    const s = Date.now();
    await page.evaluate(() => window.chrisCut.engine.ready());
    note("scrub: picture settled after release (ms)", Date.now() - s);
  }

  // ---- Zoom with Ctrl + wheel over the timeline.
  {
    await page.mouse.move(ruler.x + 400, ruler.y + 80);
    await start();
    for (let i = 0; i < 30; i++) {
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, i < 15 ? -120 : 120);
      await page.keyboard.up("Control");
      await frame();
    }
    await stop("zoom (ctrl + wheel)", "wheel");
  }

  // ---- Select clips one after the other (click).
  {
    await start();
    for (const id of (await visibleClips()).slice(0, 6)) {
      const bb = await page.locator(`[data-clip="${id}"]`).first().boundingBox().catch(() => null);
      if (!bb || bb.width < 3) continue;
      await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
      await frame();
    }
    await stop("select a clip (click)", "pointerdown");
  }

  // ---- Split at the playhead, ripple delete, undo, redo: discrete edits (time until the page is free again).
  const timed = async (label: string, act: () => Promise<void>) => {
    await frame();
    const s = await page.evaluate(() => performance.now());
    await act();
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    const e = await page.evaluate(() => performance.now());
    const t1 = Date.now();
    await saved();
    note(label, { "until painted ms": Math.round(e - s), "then saved ms": Date.now() - t1 });
  };
  const target = (await visibleClips())[0]!;
  await page.evaluate((id) => {
    const c = window.chrisCut.store.project.clips.find((c) => c.id === id)!;
    return window.chrisCut.seek(c.start + ((c.out ?? 0) - (c.in ?? 0)) / 2);
  }, target);
  const bb = await box(`[data-clip="${target}"]`);
  await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await timed("split at playhead", () => page.keyboard.press("Control+k"));
  await timed("undo (Ctrl+Z)", () => page.keyboard.press("Control+z"));
  await timed("redo (Ctrl+Shift+Z)", () => page.keyboard.press("Control+Shift+z"));
  await timed("undo again", () => page.keyboard.press("Control+z"));
  await timed("nudge one frame (→ with Alt)", () => page.keyboard.press("Alt+ArrowRight"));
  await timed("delete clip (Delete)", () => page.keyboard.press("Delete"));
  await timed("undo delete", () => page.keyboard.press("Control+z"));

  // ---- Put a library file on the timeline (the store's own path: one apply).
  const add = await page.evaluate(async () => {
    const { store } = window.chrisCut;
    const p = structuredClone(store.project);
    const end = Math.max(...p.clips.map((c) => c.start + ((c.out ?? 0) - (c.in ?? 0) || c.duration || 0)));
    p.clips.push({ ...structuredClone(p.clips[0]!), id: "bench-new", start: end, track: "v1" });
    const s = performance.now();
    store.apply(p);
    const sync = performance.now() - s;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(0))));
    return { "apply ms": +sync.toFixed(1), "until painted ms": +(performance.now() - s).toFixed(1) };
  });
  note("add a clip (store.apply)", add);
  await saved();
  await page.keyboard.press("Control+z");
  await saved();

  // ---- Playback: frames while playing 6 s from the start.
  {
    await page.evaluate(() => window.chrisCut.seek(0));
    await page.waitForTimeout(500);
    await start();
    await page.evaluate(() => window.chrisCut.engine.play());
    await page.waitForTimeout(6000);
    const at = await page.evaluate(() => window.chrisCut.engine.time);
    await page.evaluate(() => window.chrisCut.engine.pause());
    await stop("playback 6 s", "pointermove");
    note("playback: seconds advanced in 6 s", +at.toFixed(2));
  }

  // ---- What one save costs on the server (the whole project goes each time).
  {
    const body = await page.evaluate(() => JSON.stringify(window.chrisCut.store.project).length);
    note("save: request body (kB)", +(body / 1024).toFixed(1));
  }
  if (errors.length) note("page errors", errors.slice(0, 5));
  await appendFile(path.join(WORK, "ui-results.jsonl"), JSON.stringify(out) + "\n");
} catch (e) {
  console.log("BENCH ERROR", (e as Error).stack?.slice(0, 600));
} finally {
  await browser.close();
  await srv.close?.();
  process.exit(0);
}
