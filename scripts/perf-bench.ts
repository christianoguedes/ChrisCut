/**
 * Interaction benchmark of the editor, in a real (headless) Chrome:
 *
 *   npm run build && npm run perf                 # sizes S and M
 *   npm run perf -- S,M,L --out test/.tmp/perf    # L = 60 min, ~850 clips, ~1,450 captions
 *   npm run perf -- M --only dragClipMouse,transientEdits
 *
 * For each project size it opens the editor and plays, scrubs, zooms, selects,
 * drags and trims with the mouse, drags on the preview, undoes, and opens the
 * Text screen. Per scenario it records frame times, long tasks, the editor's
 * own work counters (window.chrisCut.perf: full timeline rebuilds, draws,
 * texture uploads, saves…) and a CPU profile's top functions. Results go to
 * <out>/results.json; a table is printed. docs/PERFORMANCE.md says how to
 * read them and which budgets a change must keep.
 *
 * The machine has no GPU in CI, so absolute times are pessimistic: compare
 * runs on the same machine, and trust the counters more than the milliseconds.
 * Build with `npx vite build --minify false` first to get readable function
 * names in the profiles.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const ROOT = path.resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const flag = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv.splice(i, 2)[1] : undefined; };
const WORK = path.resolve(flag("--out") ?? path.join(ROOT, "test", ".tmp", "perf"));
const only = flag("--only")?.split(",");
const which = (argv[0] ?? "S,M").split(",");
/** [minutes, average clip length in seconds] */
const SIZES: Record<string, [number, number]> = { S: [2, 6], M: [15, 5], L: [60, 5] };

const ff = (...a: string[]) => execFileSync(process.env.CHRIS_FFMPEG || "ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...a]);
/** A synthetic talking-head project: back-to-back cuts of one source, linked word-timed captions, b-roll, a logo, ducked music. */
async function gen(root: string, name: string, minutes: number, clipLen: number): Promise<string> {
  const shared = path.join(root, "_media");
  await mkdir(shared, { recursive: true });
  const SRC = 180;
  if (!existsSync(path.join(shared, "talk.mp4"))) {
    ff("-f", "lavfi", "-i", `testsrc2=s=1080x1920:r=30:d=${SRC}`,
      "-f", "lavfi", "-i", `aevalsrc='0.5*sin(2*PI*170*t)*(0.55+0.45*sin(2*PI*4.3*t))*gt(sin(2*PI*0.45*t)+0.35*sin(2*PI*1.7*t),-0.2)':s=48000:d=${SRC}`,
      "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-g", "60", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(shared, "talk.mp4"));
    ff("-f", "lavfi", "-i", "mandelbrot=s=1920x1080:r=30", "-t", "20", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(shared, "broll.mp4"));
    ff("-f", "lavfi", "-i", "color=c=0x0055AA:s=400x160", "-vf", "format=rgba,pad=480:240:40:40:color=black@0", "-frames:v", "1", path.join(shared, "logo.png"));
    ff("-f", "lavfi", "-i", "aevalsrc='0.18*(sin(2*PI*220*t)+sin(2*PI*277.2*t))':s=48000:d=120", "-c:a", "libmp3lame", "-q:a", "6", path.join(shared, "music.mp3"));
  }
  const dir = path.join(root, name);
  await mkdir(path.join(dir, "media"), { recursive: true });
  for (const f of ["talk.mp4", "broll.mp4", "logo.png", "music.mp3"]) if (!existsSync(path.join(dir, "media", f))) await copyFile(path.join(shared, f), path.join(dir, "media", f));
  const total = minutes * 60;
  const clips: any[] = [];
  const items: any[] = [];
  let t = 0, i = 0;
  while (t < total - 0.01) {
    const len = Math.min(clipLen * (0.6 + ((i * 37) % 80) / 100), total - t);
    const inn = (i * 7.3) % (SRC - len - 1);
    const id = `c${i}`;
    clips.push({ id, asset: "talk", track: "v1", start: +t.toFixed(3), in: +inn.toFixed(3), out: +(inn + len).toFixed(3) });
    // one or two captions per clip, linked, with word timings
    const n = len > 3 ? 2 : 1;
    for (let k = 0; k < n; k++) {
      const s = t + (len / n) * k + 0.05, e = t + (len / n) * (k + 1) - 0.05;
      const words = ["these", "are", "the", "words", "of", `caption ${i}`];
      items.push({ start: +s.toFixed(3), end: +e.toFixed(3), text: words.join(" "), clip: id,
        words: words.map((w, j) => ({ text: w, start: +(s + ((e - s) / 6) * j).toFixed(3), end: +(s + ((e - s) / 6) * (j + 1)).toFixed(3) })) });
    }
    if (i % 6 === 3) clips.push({ id: `b${i}`, asset: "broll", track: "v2", start: +(t + 0.3).toFixed(3), in: (i % 10), out: (i % 10) + Math.max(1, len - 0.6), transform: { scale: 0.9, y: 500 }, transitionIn: { duration: 0.3 } });
    t += len; i++;
  }
  clips.push({ id: "logo1", asset: "logo", track: "v3", start: 0, duration: total, transform: { fit: "none", x: 840, y: 160, scale: 0.8 } });
  for (let m = 0; m < total; m += 120) clips.push({ id: `m${m}`, asset: "music", track: "a1", start: m, in: 0, out: Math.min(120, total - m), audio: { volume: 0.3, duck: {} } });
  const project = {
    name, format: { aspect: "9:16", fps: 30 },
    assets: [{ id: "talk", type: "video", path: "media/talk.mp4" }, { id: "broll", type: "video", path: "media/broll.mp4" }, { id: "logo", type: "image", path: "media/logo.png" }, { id: "music", type: "audio", path: "media/music.mp3" }],
    tracks: [{ id: "a1", name: "Music" }, { id: "v1", name: "Talk" }, { id: "v2", name: "B-roll" }, { id: "v3", name: "Logo" }],
    clips, subtitles: { style: { animation: "palavra" }, items },
  };
  const file = path.join(dir, `${name}.chris`);
  await writeFile(file, JSON.stringify(project, null, 2));
  console.log(`${name}: ${clips.length} clips, ${items.length} captions`);
  return file;
}

process.env.CHRISCUT_SETTINGS = path.join(WORK, "config", "settings.json");
process.env.CHRISCUT_RECURSOS = path.join(WORK, "Resources");
process.env.CHRISCUT_AGENTS_SYSTEM = "0";
process.env.HYPERFRAMES_NO_TELEMETRY = "1";
process.env.ANTHROPIC_API_KEY = "";
mkdirSync(WORK, { recursive: true });

const stats = (a: number[]) => {
  if (!a.length) return { n: 0 };
  const s = [...a].sort((x, y) => x - y);
  const q = (p: number) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1);
  return { n: a.length, p50: q(0.5), p95: q(0.95), max: +s[s.length - 1].toFixed(1), over33: a.filter((v) => v > 33.4).length, over100: a.filter((v) => v > 100).length };
};

async function main() {
  const { UserSettings } = await import("../src/server/settings.js");
  const { setLocale } = await import("../src/i18n/index.js");
  const { startServer } = await import("../src/server/server.js");
  setLocale("en-US");
  const out: any = {};
  for (const size of which) {
    const file = await gen(WORK, "bench" + size, SIZES[size][0], SIZES[size][1]);
    const settings = new UserSettings(process.env.CHRISCUT_SETTINGS);
    const t0 = Date.now();
    const srv = await startServer({ projectFile: file, port: 0, log: false, settings, recursosDir: process.env.CHRISCUT_RECURSOS });
    const serverBoot = Date.now() - t0;
    const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    await page.addInitScript("globalThis.__name = (f) => f");
    page.on("pageerror", (e: Error) => console.log("PAGEERROR", e.message));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 500 });
    const R: any = { serverBootMs: serverBoot };
    out[size] = R;

    // PUT timing seen from the browser
    const puts: number[] = [];
    const putSizes: number[] = [];
    const reqT = new Map<any, number>();
    // Whole-project saves (PUT /api/project) and the light editor-state saves (PUT /api/editor) are counted apart.
    let viewPuts = 0;
    page.on("request", (r: any) => {
      if (r.method() !== "PUT") return;
      if (r.url().includes("/api/project")) { reqT.set(r, Date.now()); putSizes.push((r.postData() ?? "").length); }
      else if (r.url().includes("/api/editor")) viewPuts++;
    });
    page.on("requestfinished", (r: any) => { const t = reqT.get(r); if (t) puts.push(Date.now() - t); });

    const tGo = Date.now();
    await page.goto(srv.url);
    await page.waitForFunction(() => (window as any).chrisCut?.state().clips > 0, null, { timeout: 120_000 });
    R.bootToClipsMs = Date.now() - tGo;
    await page.evaluate(() => (window as any).chrisCut.booted);
    await page.evaluate(() => (window as any).chrisCut.engine.ready());
    R.bootToReadyMs = Date.now() - tGo;
    // Preview copies (proxies) and waveforms must be done: their ffmpeg would compete for the CPU.
    const tm = Date.now();
    await page.waitForFunction(() => {
      const m = (window as any).chrisCut.store.media ?? {};
      return Object.values(m).every((x: any) => x.kind !== "video" || x.proxyReady);
    }, null, { timeout: 600_000 }).catch(() => console.log("media wait timeout: proxies still encoding, numbers will be noisy"));
    await page.waitForTimeout(6000);
    R.mediaSettleMs = Date.now() - tm;
    R.dom = await page.evaluate(() => ({ nodes: document.querySelectorAll("*").length, tl: document.querySelectorAll(".tl *").length, videos: document.querySelectorAll("video").length, canvases: document.querySelectorAll("canvas").length, svgs: document.querySelectorAll("svg").length }));
    R.heapMB = await page.evaluate(() => Math.round((performance as any).memory.usedJSHeapSize / 1e6));

    await page.evaluate(() => {
      const w = window as any;
      w.__lt = [];
      new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__lt.push(e.duration); }).observe({ entryTypes: ["longtask"] });
      w.__frames = [];
      w.__tex = 0; w.__mut = 0;
      const tx = WebGL2RenderingContext.prototype.texImage2D; WebGL2RenderingContext.prototype.texImage2D = function (...a: any[]) { w.__tex++; return (tx as any).apply(this, a); };
      const tx1 = WebGLRenderingContext.prototype.texImage2D; WebGLRenderingContext.prototype.texImage2D = function (...a: any[]) { w.__tex++; return (tx1 as any).apply(this, a); };
      const tl = document.querySelector(".tl-content"); if (tl) new MutationObserver((l) => { for (const m of l) w.__mut += m.addedNodes.length; }).observe(tl, { childList: true, subtree: true });
      let last = performance.now();
      const tick = (t: number) => { w.__frames.push(t - last); last = t; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    const scenario = async (name: string, fn: () => Promise<any>) => {
      if (only && !only.includes(name)) return;
      await page.waitForTimeout(400);
      await page.evaluate(() => { const w = window as any; w.__frames.length = 0; w.__lt.length = 0; w.__tex = 0; w.__mut = 0; w.chrisCut.perf?.reset(); });
      await cdp.send("Profiler.start");
      const putsBefore = puts.length;
      const viewPutsBefore = viewPuts;
      const t = Date.now();
      let extra: any;
      try { extra = await fn(); } catch (e) { extra = { error: String(e).slice(0, 200) }; }
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const wall = Date.now() - t;
      const { profile } = await cdp.send("Profiler.stop");
      const { frames, lt, tex, mut, counters } = await page.evaluate(() => ({ frames: [...(window as any).__frames], lt: [...(window as any).__lt], tex: (window as any).__tex, mut: (window as any).__mut, counters: (window as any).chrisCut.perf?.counters() ?? {} }));
      // self time per function
      const self = new Map<string, number>();
      const dt = profile.timeDeltas ?? [];
      const byId = new Map(profile.nodes.map((n: any) => [n.id, n]));
      (profile.samples ?? []).forEach((id: number, i: number) => {
        const n: any = byId.get(id);
        const cf = n.callFrame;
        const key = `${cf.functionName || "(anon)"} ${cf.url.split("/").pop()?.split("?")[0]}:${cf.lineNumber}`;
        self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0) / 1000);
      });
      const top = [...self.entries()].filter(([k]) => !k.startsWith("(idle)") && !k.startsWith("(program)")).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${v.toFixed(0)}ms ${k}`);
      const idle = [...self.entries()].filter(([k]) => k.startsWith("(idle)")).reduce((s, [, v]) => s + v, 0);
      R[name] = { wallMs: wall, frames: stats(frames.slice(1)), longTasks: { n: lt.length, totalMs: Math.round(lt.reduce((a: number, b: number) => a + b, 0)), max: Math.round(Math.max(0, ...lt)) }, texUploads: tex, tlNodesAdded: mut, puts: puts.length - putsBefore, viewPuts: viewPuts - viewPutsBefore, counters, extra, top };
      const r = R[name];
      console.log(`${size} ${name.padEnd(19)} frame p50 ${String(r.frames.p50 ?? "-").padStart(6)} p95 ${String(r.frames.p95 ?? "-").padStart(6)} max ${String(r.frames.max ?? "-").padStart(6)} | long tasks ${String(r.longTasks.n).padStart(3)} (${r.longTasks.totalMs} ms) | uploads ${tex} tl-nodes ${mut} puts ${r.puts} view-puts ${r.viewPuts} | ${JSON.stringify(counters)} ${extra ? JSON.stringify(extra) : ""}`);
    };

    const dur: number = await page.evaluate(() => (window as any).chrisCut.state().duration);
    await page.evaluate((t) => (window as any).chrisCut.seek(t), Math.min(dur / 2, 30));

    await scenario("idle", async () => { await page.waitForTimeout(3000); });
    await scenario("play", async () => {
      await page.evaluate(() => (window as any).chrisCut.engine.play());
      await page.waitForTimeout(6000);
      const adv = await page.evaluate(() => { const w = (window as any).chrisCut; w.engine.pause(); return w.engine.time; });
      return { advancedTo: adv };
    });
    const box = await page.locator(".tl-scroll").first().boundingBox();
    const ruler = await page.locator(".tl-ruler").first().boundingBox();
    await scenario("scrubRuler", async () => {
      const y = ruler!.y + ruler!.height / 2;
      await page.mouse.move(box!.x + 100, y);
      await page.mouse.down();
      for (let i = 0; i < 60; i++) { await page.mouse.move(box!.x + 100 + i * 12, y); await page.waitForTimeout(16); }
      await page.mouse.up();
    });
    await scenario("hscrollWheel", async () => {
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      for (let i = 0; i < 60; i++) { await page.mouse.wheel(i < 30 ? 120 : -120, 0); await page.waitForTimeout(16); }
    });
    await scenario("zoomWheel", async () => {
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.keyboard.down("Control");
      for (let i = 0; i < 24; i++) { await page.mouse.wheel(0, i < 12 ? -120 : 120); await page.waitForTimeout(50); }
      await page.keyboard.up("Control");
    });
    await scenario("selectClips", async () => {
      return await page.evaluate(async () => {
        const w = (window as any).chrisCut;
        const ids = w.store.project.clips.filter((c: any) => c.id.startsWith("c")).slice(0, 15).map((c: any) => c.id);
        const ts: number[] = [];
        for (const id of ids) {
          const t = performance.now();
          w.store.select({ kind: "clip", id });
          const sync = performance.now() - t;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          ts.push(sync);
        }
        return { syncMsAvg: +(ts.reduce((a, b) => a + b, 0) / ts.length).toFixed(1), syncMsMax: +Math.max(...ts).toFixed(1) };
      });
    });
    await scenario("transientEdits", async () => {
      // what an inspector slider drag does: store.transient on each move, commit at the end
      return await page.evaluate(async () => {
        const w = (window as any).chrisCut;
        const p0 = w.store.project;
        const id = p0.clips.find((c: any) => c.id.startsWith("c")).id;
        const ts: number[] = [];
        for (let i = 0; i < 30; i++) {
          const p = w.store.project;
          const next = { ...p, clips: p.clips.map((c: any) => (c.id === id ? { ...c, transform: { ...(c.transform ?? {}), scale: 1 + i / 100 } } : c)) };
          const t = performance.now();
          w.store.transient(next);
          ts.push(performance.now() - t);
          await new Promise((r) => requestAnimationFrame(r));
        }
        const t = performance.now();
        w.store.commit();
        const commit = performance.now() - t;
        return { transientSyncAvg: +(ts.reduce((a, b) => a + b, 0) / ts.length).toFixed(1), transientSyncMax: +Math.max(...ts).toFixed(1), commitSync: +commit.toFixed(1) };
      });
    });
    await scenario("applyEdits", async () => {
      return await page.evaluate(async () => {
        const w = (window as any).chrisCut;
        const ts: number[] = [];
        for (let i = 0; i < 10; i++) {
          const p = w.store.project;
          const id = p.clips[i * 2].id;
          const next = { ...p, clips: p.clips.map((c: any) => (c.id === id ? { ...c, name: "x" + i } : c)) };
          const t = performance.now();
          w.store.apply(next);
          ts.push(performance.now() - t);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        }
        return { applySyncAvg: +(ts.reduce((a, b) => a + b, 0) / ts.length).toFixed(1), applySyncMax: +Math.max(...ts).toFixed(1) };
      });
    });
    await scenario("undoRedo", async () => {
      return await page.evaluate(async () => {
        const w = (window as any).chrisCut;
        const ts: number[] = [];
        for (let i = 0; i < 10; i++) {
          const t = performance.now();
          i < 5 ? w.store.undo() : w.store.redo();
          ts.push(performance.now() - t);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        }
        return { syncAvg: +(ts.reduce((a, b) => a + b, 0) / ts.length).toFixed(1), syncMax: +Math.max(...ts).toFixed(1) };
      });
    });
    // zoom in so clips are wide enough to grab, around the playhead
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.keyboard.down("Control");
    for (let i = 0; i < 45; i++) {
      const wmax = await page.evaluate(() => Math.max(0, ...Array.from(document.querySelectorAll<HTMLElement>("#timeline [data-clip]")).filter((e) => e.dataset.clip!.startsWith("b")).map((e) => e.getBoundingClientRect().width)));
      if (wmax > 260) break;
      await page.mouse.wheel(0, -120); await page.waitForTimeout(120);
    }
    await page.keyboard.up("Control");
    await page.waitForTimeout(800);
    const pick = async (prefix: string) => {
      await page.evaluate((prefix) => {
        const scEl = document.querySelector("#timeline .tl-scroll") as HTMLElement; const sc = scEl.getBoundingClientRect();
        const els = Array.from(document.querySelectorAll<HTMLElement>("#timeline [data-clip]")).filter((el) => el.dataset.clip!.startsWith(prefix) && el.getBoundingClientRect().width > 80);
        const el = els[Math.min(2, els.length - 1)]; if (!el) return;
        scEl.scrollLeft += el.getBoundingClientRect().left - sc.left - 420;
      }, prefix);
      await page.waitForTimeout(300);
      return page.evaluate((prefix) => {
        const sc = document.querySelector("#timeline .tl-scroll")!.getBoundingClientRect();
        for (const el of Array.from(document.querySelectorAll<HTMLElement>("#timeline [data-clip]"))) {
          if (!el.dataset.clip!.startsWith(prefix)) continue;
          const r = el.getBoundingClientRect();
          if (r.width > 80 && r.left > sc.left + 150 && r.right < sc.right - 200 && r.height > 0) return { id: el.dataset.clip!, x: r.left, y: r.top, w: r.width, h: r.height };
        }
        const all = Array.from(document.querySelectorAll<HTMLElement>("#timeline [data-clip]"));
        return { dbg: { n: all.length, sc: [sc.left, sc.right], sample: all.filter((e) => e.dataset.clip!.startsWith(prefix)).slice(0, 4).map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.clip, Math.round(r.left), Math.round(r.width), Math.round(r.height)]; }) } } as any;
      }, prefix);
    };
    await scenario("dragClipMouse", async () => {
      const b = await pick("b");
      if (!b || b.dbg) return { error: "no clip", dbg: b?.dbg };
      const x = b.x + b.w / 2, y = b.y + b.h / 2;
      await page.mouse.move(x, y); await page.mouse.down();
      for (let i = 1; i <= 40; i++) { await page.mouse.move(x + i * 3, y); await page.waitForTimeout(16); }
      await page.mouse.up();
      return { clip: b.id, w: Math.round(b.w) };
    });
    await scenario("trimClipMouse", async () => {
      const b = await pick("c");
      if (!b || b.dbg) return { error: "no clip", dbg: b?.dbg };
      const x = b.x + b.w - 2, y = b.y + b.h / 2;
      await page.mouse.move(x, y); await page.mouse.down();
      for (let i = 1; i <= 40; i++) { await page.mouse.move(x - i * 1.5, y); await page.waitForTimeout(16); }
      await page.mouse.up();
      return { clip: b.id };
    });
    await scenario("previewDragMouse", async () => {
      const b = await pick("b");
      if (!b || b.dbg) return { error: "no clip", dbg: b?.dbg };
      await page.evaluate(async (id) => { const w = (window as any).chrisCut; const c = w.store.project.clips.find((c: any) => c.id === id); await w.seek(c.start + 0.5); w.store.select({ kind: "clip", id }); }, b.id);
      await page.waitForTimeout(500);
      const st = await page.locator("#stage canvas, .stage canvas, canvas").first().boundingBox();
      if (!st) return { error: "no stage" };
      const x = st.x + st.width / 2, y = st.y + st.height * 0.3;
      await page.mouse.move(x, y); await page.mouse.down();
      for (let i = 1; i <= 40; i++) { await page.mouse.move(x + i * 2, y + i); await page.waitForTimeout(16); }
      await page.mouse.up();
      const moved = await page.evaluate((id) => JSON.stringify((window as any).chrisCut.store.project.clips.find((c: any) => c.id === id).transform), b.id);
      return { clip: b.id, transform: moved };
    });
    await scenario("pausedSelectedIdle", async () => { await page.waitForTimeout(3000); });
    await scenario("playZoomed", async () => {
      await page.evaluate(() => (window as any).chrisCut.engine.play());
      await page.waitForTimeout(5000);
      await page.evaluate(() => (window as any).chrisCut.engine.pause());
    });
    await scenario("textScreenOpen", async () => {
      const t = Date.now();
      await page.locator('button[data-tab="script"]').click();
      await page.waitForFunction(() => (window as any).chrisCut.text?.isOpen, null, { timeout: 15000 });
      const open = Date.now() - t;
      await page.waitForTimeout(1500);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
      return { openMs: open };
    });
    await scenario("saveFlush", async () => {
      const t = Date.now();
      await page.evaluate(() => (window as any).chrisCut.store.flush());
      return { flushMs: Date.now() - t };
    });
    R.puts = { ...stats(puts), bodyKB: Math.round(Math.max(0, ...putSizes) / 1024) };
    R.domEnd = await page.evaluate(() => ({ nodes: document.querySelectorAll("*").length, tl: document.querySelectorAll(".tl *").length }));
    R.heapEndMB = await page.evaluate(() => Math.round((performance as any).memory.usedJSHeapSize / 1e6));
    await page.screenshot({ path: path.join(WORK, `shot-${size}.png`) });
    await browser.close();
    await srv.close?.();
    writeFileSync(path.join(WORK, "results.json"), JSON.stringify(out, null, 1));
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
