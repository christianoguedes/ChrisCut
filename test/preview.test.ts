/**
 * Preview vs render: opens the browser UI in headless Chrome, seeks to a few
 * instants and compares the preview (canvas + subtitle overlay) with the frame
 * the final render produced at the same instant, using ffmpeg's SSIM.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { ffmpegPath, runFfmpeg } from "../src/core/ffmpeg.js";
import { loadProject } from "../src/core/project-io.js";
import { prepareRender, render } from "../src/render/render.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { comparePreview } from "./compare.js";
import { freshDir, near, pixelAt } from "./helpers.js";

const ROOT = path.resolve(import.meta.dirname, "..");
let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;
let renderFile: string;
const errors: string[] = [];

beforeAll(async () => {
  if (!existsSync(path.join(ROOT, "dist", "web", "index.html"))) {
  }
  dir = await freshDir("preview");
  const file = await makeSample(dir, { long: false });
  renderFile = (await render(await loadProject(file))).output;
  srv = await startServer({ projectFile: file, port: 0, log: false });
  // Wait for background proxies so the preview uses them, as a user would.
  for (;;) {
    const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
    if (jobs.every((j) => j.status === "done")) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

const compare = (t: number, name: string) => comparePreview(page, renderFile, t, path.join(dir, `preview-${name}.png`));

describe("preview matches the render", () => {
  // 0.5 s: base + logo + subtitle 1 | 1.6 s: transition with chroma key + rotated b-roll
  // 2.0 s: cut to the zoomed clip, under the transition | 3.2 s: zoomed clip + subtitle 3
  for (const t of [0.5, 1.6, 2.0, 3.2]) {
    it(`t=${t}s`, async () => {
      const r = await compare(t, String(t));
      console.log(`t=${t}: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
      // Measured on this sample: mean ≈ 5–7, off ≈ 1–4% (edges of a high-detail
      // test pattern and sub-pixel text differences between Chrome and libass).
      expect(r.mean).toBeLessThan(9);
      expect(r.bad).toBeLessThan(0.08);
    });
  }

  it("subtitle text is on screen at the right time", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.5));
    expect(await page.locator(".subtitle").allTextContents()).toEqual(["Olá! Este é o ChrisCut."]);
    await page.evaluate(() => window.chrisCut.seek(1.3));
    expect(await page.locator(".subtitle").count()).toBe(0);
  });

  it("plays in real time", async () => {
    await page.evaluate(() => (window.chrisCut.engine.seek(0), window.chrisCut.engine.play()));
    await page.waitForTimeout(1500);
    const st = await page.evaluate(() => window.chrisCut.state());
    expect(st.playing).toBe(true);
    expect(st.time).toBeGreaterThan(1.2);
    expect(st.time).toBeLessThan(1.8);
    await page.evaluate(() => window.chrisCut.engine.pause());
  });

  it("switching to 16:9 updates the project and the preview", async () => {
    await page.click("#aspect .fmt-btn");
    await page.click('.fmt-pop [data-aspect="16:9"]');
    await page.waitForFunction(() => {
      const c = document.getElementById("preview") as HTMLCanvasElement;
      return c.width > c.height;
    });
    // The UI saves shortly after an edit (debounced).
    await page.waitForFunction(() => window.chrisCut.state().saveState === "saved");
    const s = await (await fetch(srv.url + "/api/project")).json();
    expect(s.project.format.aspect).toBe("16:9");
    await page.click("#aspect .fmt-btn");
    await page.click('.fmt-pop [data-aspect="9:16"]');
  });

  it("timeline playhead and click-to-seek line up with the ruler", async () => {
    await page.evaluate(() => window.chrisCut.seek(2));
    const geo = await page.evaluate(() => {
      const ruler = document.querySelector(".tl-ruler")!.getBoundingClientRect();
      const head = document.querySelector(".tl-playhead")!.getBoundingClientRect();
      // The ruler runs past the end (room to drag clips); .tl-end marks the duration.
      const end = document.querySelector(".tl-end")!.getBoundingClientRect();
      return { ruler: { left: ruler.left, width: end.left - ruler.left, top: ruler.top }, head: head.left + head.width / 2 };
    });
    const d = (await page.evaluate(() => window.chrisCut.state())).duration;
    expect(Math.abs(geo.head - (geo.ruler.left + (2 / d) * geo.ruler.width))).toBeLessThan(2);
    // Click at 75% of the lanes → 75% of the duration.
    await page.mouse.click(geo.ruler.left + geo.ruler.width * 0.75, geo.ruler.top + 10);
    const t = (await page.evaluate(() => window.chrisCut.state())).time;
    expect(t).toBeCloseTo(d * 0.75, 1);
  });

  it("shows the original file when paused", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.8));
    await page.waitForFunction(
      () => [...document.querySelectorAll<HTMLVideoElement>("#media video")].some((v) => v.src.includes("variant=original") && v.readyState >= 2),
      null,
      { timeout: 5000 },
    );
  });

  it("reloads when an agent edits the project file on disk", async () => {
    const file = path.join(dir, "Exemplo.chris");
    const p = JSON.parse(await readFile(file, "utf8"));
    p.subtitles.items[0].text = "Editado pelo agente";
    await writeFile(file, JSON.stringify(p, null, 2));
    await page.evaluate(() => window.chrisCut.seek(0.5));
    await page.waitForFunction(() => document.querySelector(".subtitle")?.textContent === "Editado pelo agente", null, { timeout: 15000 });
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});

/** An animation with a text and a color bound to variables (declared on the root). */
const TITULO = `<!doctype html><html><head><meta charset="UTF-8"/><script src="gsap.min.js"></script>
<style>html,body{margin:0;width:1080px;height:1920px;overflow:hidden;background:transparent}
#painel{position:absolute;left:60px;top:640px;width:960px;height:560px;background:var(--cor,#ffffff);border-radius:30px}
#titulo{position:absolute;left:100px;top:760px;margin:0;font:900 260px/1 sans-serif;color:#101010;white-space:nowrap}</style></head>
<body><div id="root" data-composition-id="titulo" data-start="0" data-duration="2" data-width="1080" data-height="1920"
 data-composition-variables='[{"id":"titulo","type":"string","label":"Título","default":"OLÁ"},{"id":"cor","type":"color","label":"Cor","default":"#ffffff"}]'>
<div id="painel"></div>
<h1 id="titulo" data-var-text="titulo">OLÁ</h1>
<script>window.__timelines=window.__timelines||{};var tl=gsap.timeline({paused:true});tl.from("#painel",{x:-300,duration:0.3});tl.set({},{},2);window.__timelines["titulo"]=tl;</script>
</div></body></html>`;

describe("preview matches the render: animation variables per clip", () => {
  let vdir: string;
  let vsrv: RunningServer;
  let vpage: Page;
  let vrender: string;
  const verrors: string[] = [];

  beforeAll(async () => {
    vdir = await freshDir("preview-vars");
    const anim = path.join(vdir, "animacoes", "titulo");
    await mkdir(anim, { recursive: true });
    await copyFile(createRequire(import.meta.url).resolve("gsap/dist/gsap.min.js"), path.join(anim, "gsap.min.js"));
    await writeFile(path.join(anim, "index.html"), TITULO);
    const file = path.join(vdir, "Variaveis.chris");
    // The same animation twice, each clip with its own text (and the second with its own color).
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        format: { aspect: "9:16", fps: 30, background: "#204060" },
        assets: [{ id: "titulo", type: "hyperframes", path: "animacoes/titulo/index.html" }],
        tracks: [{ id: "v1" }],
        clips: [
          { id: "a", asset: "titulo", track: "v1", start: 0, out: 1, variables: { titulo: "ABC" } },
          { id: "b", asset: "titulo", track: "v1", start: 1, out: 1, in: 0, variables: { titulo: "WXYZ", cor: "#ffd000" } },
        ],
        render: { output: "out/variaveis.mp4" },
      }),
    );
    vrender = (await render(await loadProject(file))).output;
    vsrv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false });
    vpage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    vpage.on("pageerror", (e) => verrors.push(e.message));
    await vpage.goto(vsrv.url);
    await vpage.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 240_000);

  afterAll(async () => {
    await vpage?.close();
    await vsrv?.close();
  });

  it("one render per set of values, cached by them", async () => {
    const files = (await readdir(path.join(vdir, ".chris-cache", "hyperframes"))).filter((f) => f.endsWith(".webm"));
    expect(files.filter((f) => /-v[0-9a-f]+\.webm$/.test(f))).toHaveLength(2);
    // Every clip has its own values: no render with the defaults.
    expect(files).toHaveLength(2);
  });

  it("each clip shows its own text live, and it matches the render", async () => {
    for (const [t, name, text] of [[0.6, "a", "ABC"], [1.6, "b", "WXYZ"]] as const) {
      await vpage.evaluate((t) => window.chrisCut.seek(t), t);
      await vpage.evaluate(() => window.chrisCut.engine.ready());
      expect(await vpage.evaluate(() => window.chrisCut.engine.liveClips)).toContain(name);
      // The live page of this clip holds its own text.
      const shown = await vpage.evaluate(
        (id) => (window.chrisCut.engine as unknown as { live: { iframeFor(id: string): HTMLIFrameElement | null } }).live.iframeFor(id)?.contentDocument?.querySelector("#titulo")?.textContent,
        name,
      );
      expect(shown).toBe(text);
      const r = await comparePreview(vpage, vrender, t, path.join(vdir, `preview-var-${name}.png`));
      console.log(`variables, clip ${name} (t=${t}): mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
      expect(r.mean).toBeLessThan(6);
      expect(r.bad).toBeLessThan(0.04);
    }
  });

  it("no errors in the page", () => {
    expect(verrors).toEqual([]);
  });
});

describe("preview matches the render: clip speed", () => {
  let sdir: string;
  let ssrv: RunningServer;
  let spage: Page;
  let srender: string;
  const serrors: string[] = [];

  beforeAll(async () => {
    sdir = await freshDir("preview-speed");
    // 3 s: red, blue, green, one second each (no audio: the preview cannot play sound past 4×).
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=red:s=1080x1920:r=30:d=1", "-f", "lavfi", "-i", "color=blue:s=1080x1920:r=30:d=1", "-f", "lavfi", "-i", "color=0x00ff00:s=1080x1920:r=30:d=1",
      "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]", "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(sdir, "rgb.mp4"),
    ]);
    const file = path.join(sdir, "Velocidade.chris");
    await writeFile(
      file,
      JSON.stringify({
        format: { aspect: "9:16", fps: 30 },
        assets: [{ id: "v", type: "video", path: "rgb.mp4" }],
        tracks: [{ id: "v1" }],
        clips: [
          { id: "fast", asset: "v", track: "v1", start: 0, in: 0, out: 3, speed: 2 },
          { id: "slow", asset: "v", track: "v1", start: 1.5, in: 0.5, out: 1.5, speed: 0.5 },
        ],
        render: { output: "out/velocidade.mp4" },
      }),
    );
    srender = (await render(await loadProject(file))).output;
    ssrv = await startServer({ projectFile: file, port: 0, log: false });
    for (;;) {
      const jobs = (await (await fetch(ssrv.url + "/api/jobs")).json()) as { status: string }[];
      if (jobs.every((j) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    spage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    spage.on("pageerror", (e) => serrors.push(e.message));
    await spage.goto(ssrv.url);
    await spage.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 240_000);

  afterAll(async () => {
    await spage?.close();
    await ssrv?.close();
  });

  it("shows the same frame as the render, fast and slow", async () => {
    // 0.4 s → file 0.8 (red) | 0.9 s → file 1.8 (blue) | 1.4 s → file 2.8 (green)
    // 1.7 s → file 0.6 (red, slow) | 3.2 s → file 1.35 (blue, slow)
    for (const t of [0.4, 0.9, 1.4, 1.7, 3.2]) {
      await spage.evaluate((t) => window.chrisCut.seek(t), t);
      await spage.evaluate(() => window.chrisCut.engine.ready());
      const r = await comparePreview(spage, srender, t, path.join(sdir, `preview-speed-${t}.png`));
      console.log(`speed t=${t}: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
      expect(r.mean).toBeLessThan(6);
      expect(r.bad).toBeLessThan(0.04);
    }
  });

  it("the inspector sets the speed and the timeline shows it", async () => {
    await spage.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "fast" }));
    await spage.locator('#inspector [data-act="speed-more"]').click();
    await spage.locator('#inspector .speed-presets button[data-speed="0.5"]').click();
    const fast = await spage.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "fast"));
    expect(fast).toMatchObject({ in: 0, out: 3, speed: 0.5 });
    // What followed on the track moved along: 6 s instead of 1.5 s.
    expect(await spage.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "slow")!.start)).toBeCloseTo(6);
    await expect.poll(() => spage.locator('.tl-speed[data-speed="0.5"]').count()).toBeGreaterThan(0);
    await expect.poll(() => spage.locator("#inspector [data-speed-hint]").count()).toBe(0);
    await spage.locator('#inspector .speed-presets button[data-speed="4"]').click();
    await spage.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "slow" }));
    await spage.evaluate(() => window.chrisCut.store.apply({ ...window.chrisCut.store.project, clips: window.chrisCut.store.project.clips.map((c) => (c.id === "slow" ? { ...c, speed: 0.2 } : c)) }));
    await expect.poll(() => spage.locator("#inspector [data-speed-hint]").count()).toBe(1);
  });

  it("no errors in the page", () => {
    expect(serrors).toEqual([]);
  });
});

describe("preview matches the render: a piece cut by text", () => {
  let cdir: string;
  let csrv: RunningServer;
  let cpage: Page;
  let crender: string;
  const cerrors: string[] = [];

  beforeAll(async () => {
    cdir = await freshDir("preview-cut");
    // 30 fps: frames 0-31 red, frame 32 (1.0667 s) blue, then green.
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=red:s=1080x1920:r=30:d=2", "-f", "lavfi", "-i", "color=blue:s=1080x1920:r=30:d=1", "-f", "lavfi", "-i", "color=0x00ff00:s=1080x1920:r=30:d=1",
      "-filter_complex", "[0:v]trim=end_frame=32[r];[1:v]trim=end_frame=1[b];[r][b][2:v]concat=n=3:v=1:a=0[v]", "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(cdir, "rgb.mp4"),
    ]);
    const file = path.join(cdir, "Corte.chris");
    // Pieces cut by text: one starts in the middle of frame 32 (1.08 s, as after a passage or a clip whose
    // `in` is not on a frame), one on frame 32 with its `in` rounded to 1e-6 a hair after it (32/30 → 1.066667).
    // At their first instant the preview shows the frame under `in`: blue.
    await writeFile(
      file,
      JSON.stringify({
        format: { aspect: "9:16", fps: 30 },
        assets: [{ id: "v", type: "video", path: "rgb.mp4" }],
        tracks: [{ id: "v1" }],
        clips: [
          { id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: 0.5 },
          { id: "c1_1", asset: "v", track: "v1", start: 0.5, in: 1.08, out: 1.48 },
          { id: "c1_2", asset: "v", track: "v1", start: 0.9, in: 1.066667, out: 2 },
        ],
        render: { output: "out/corte.mp4" },
      }),
    );
    crender = (await render(await loadProject(file))).output;
    csrv = await startServer({ projectFile: file, port: 0, log: false });
    for (;;) {
      const jobs = (await (await fetch(csrv.url + "/api/jobs")).json()) as { status: string }[];
      if (jobs.every((j) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    cpage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    cpage.on("pageerror", (e) => cerrors.push(e.message));
    await cpage.goto(csrv.url);
    await cpage.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 240_000);

  afterAll(async () => {
    await cpage?.close();
    await csrv?.close();
  });

  it("the first frame after the cut is the same frame in both (the render does not skip it)", async () => {
    // Each piece's first frame is file frame 32 (blue); one frame later, green.
    for (const t of [0.5, 0.9]) {
      expect(near(await pixelAt(crender, t, 540, 960), [0, 0, 255]), `render at ${t}`).toBe(true);
      expect(near(await pixelAt(crender, t + 1 / 30, 540, 960), [0, 255, 0]), `render at ${t} + 1 frame`).toBe(true);
    }
    for (const t of [0.4, 0.5, 0.9, 1.0]) {
      await cpage.evaluate((t) => window.chrisCut.seek(t), t);
      await cpage.evaluate(() => window.chrisCut.engine.ready());
      const r = await comparePreview(cpage, crender, t, path.join(cdir, `preview-cut-${t}.png`));
      console.log(`cut t=${t}: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
      expect(r.mean).toBeLessThan(6);
      expect(r.bad).toBeLessThan(0.04);
    }
  });

  it("no errors in the page", () => {
    expect(cerrors).toEqual([]);
  });
});

/** A white box crossing the frame at constant speed for 2 s. */
const CRUZA = `<!doctype html><html><head><meta charset="UTF-8"/><script src="gsap.min.js"></script>
<style>html,body{margin:0;width:1080px;height:1920px;overflow:hidden;background:transparent}
#caixa{position:absolute;left:0;top:800px;width:200px;height:300px;background:#ffffff}</style></head>
<body><div id="root" data-composition-id="cruza" data-start="0" data-duration="2" data-width="1080" data-height="1920">
<div id="caixa"></div>
<script>window.__timelines=window.__timelines||{};var tl=gsap.timeline({paused:true});tl.to("#caixa",{x:880,duration:2,ease:"none"});window.__timelines["cruza"]=tl;</script>
</div></body></html>`;

describe("preview matches the render: animation at another speed", () => {
  let adir: string;
  let asrv: RunningServer;
  let apage: Page;
  let arender: string;
  const aerrors: string[] = [];

  beforeAll(async () => {
    adir = await freshDir("preview-anim-speed");
    const anim = path.join(adir, "animacoes", "cruza");
    await mkdir(anim, { recursive: true });
    await copyFile(createRequire(import.meta.url).resolve("gsap/dist/gsap.min.js"), path.join(anim, "gsap.min.js"));
    await writeFile(path.join(anim, "index.html"), CRUZA);
    const file = path.join(adir, "Cruza.chris");
    // Twice as fast (0–1 s), then half speed from 0.5 s of the animation (1–4 s).
    await writeFile(
      file,
      JSON.stringify({
        format: { aspect: "9:16", fps: 30, background: "#204060" },
        assets: [{ id: "cruza", type: "hyperframes", path: "animacoes/cruza/index.html" }],
        tracks: [{ id: "v1" }],
        clips: [
          { id: "a", asset: "cruza", track: "v1", start: 0, speed: 2 },
          { id: "b", asset: "cruza", track: "v1", start: 1, in: 0.5, speed: 0.5 },
        ],
        render: { output: "out/cruza.mp4" },
      }),
    );
    arender = (await render(await loadProject(file))).output;
    asrv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false });
    apage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    apage.on("pageerror", (e) => aerrors.push(e.message));
    await apage.goto(asrv.url);
    await apage.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 240_000);

  afterAll(async () => {
    await apage?.close();
    await asrv?.close();
  });

  it("the export puts the box where the speed says", async () => {
    // Box centre x = 100 + 880 · (animation time / 2).
    const lit = async (t: number, x: number) => near(await pixelAt(arender, t, x, 950), [255, 255, 255], 30);
    expect(await lit(0.5, 540)).toBe(true); // 2×: animation 1 s → x 540
    expect(await lit(0.5, 320)).toBe(false); // (at 1× it would be at 320)
    expect(await lit(3, 760)).toBe(true); // ½× from 0.5: animation 1.5 s → x 760; box 660–860
    expect(await lit(3, 600)).toBe(false);
  });

  it("the preview shows the same frame as the export: its video, then the live page", async () => {
    for (const live of [false, true]) {
      await apage.evaluate((live) => ((window.chrisCut.engine as unknown as { preferLive: boolean }).preferLive = live), live);
      for (const [t, name] of [[0.5, "a"], [3, "b"]] as const) {
        await apage.evaluate((t) => window.chrisCut.seek(t + 0.001), t);
        await apage.evaluate((t) => window.chrisCut.seek(t), t);
        await apage.evaluate(() => window.chrisCut.engine.ready());
        const liveNow = await apage.evaluate(() => window.chrisCut.engine.liveClips);
        if (live) expect(liveNow).toContain(name);
        else expect(liveNow).toEqual([]);
        const r = await comparePreview(apage, arender, t, path.join(adir, `preview-anim-speed-${live ? "live" : "video"}-${t}.png`));
        console.log(`animation speed (${live ? "live" : "video"}) t=${t}: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
        expect(r.mean).toBeLessThan(6);
        expect(r.bad).toBeLessThan(0.04);
      }
    }
  });

  it("the inspector offers the speed on an animation clip", async () => {
    await apage.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "a" }));
    await apage.locator('#inspector [data-act="speed-more"]').click();
    await expect.poll(() => apage.locator('#inspector .speed-presets button[data-speed="2"].on').count()).toBe(1);
  });

  it("no errors in the page", () => {
    expect(aerrors).toEqual([]);
  });
});

describe("preview matches the render: a camera that pans (auto reframe's keyframes)", () => {
  let rdir: string;
  let rsrv: RunningServer;
  let rpage: Page;
  let rrender: string;
  let rfile: string;
  const rerrors: string[] = [];

  beforeAll(async () => {
    rdir = await freshDir("preview-pan");
    // A busy, moving 16:9 picture in a 9:16 project, zoomed (cover × 1.3) and panned with x/y keyframes,
    // a jump at a "cut" (hold), like the keyframes auto reframe writes.
    await runFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=3", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(rdir, "pan.mp4")]);
    rfile = path.join(rdir, "Pan.chris");
    await writeFile(
      rfile,
      JSON.stringify({
        format: { aspect: "9:16", fps: 30 },
        assets: [{ id: "v", type: "video", path: "pan.mp4" }],
        tracks: [{ id: "v1" }],
        clips: [
          {
            id: "c", asset: "v", track: "v1", start: 0, in: 0, out: 3,
            transform: { fit: "cover", scale: 1.3, x: 2000, y: 1000 },
            keyframes: {
              x: [{ t: 0, v: 2000 }, { t: 1, v: 600.25 }, { t: 1.5, v: 620, ease: "hold" }, { t: 1.8, v: -1000 }, { t: 3, v: -800 }],
              y: [{ t: 0, v: 1000 }, { t: 3, v: 700.5 }],
            },
          },
        ],
        render: { output: "out/pan.mp4" },
      }),
    );
    const { plan } = await prepareRender(await loadProject(rfile));
    // The cheap path: the frame is cut out of the scaled picture, no perspective canvas.
    expect(plan.filterGraph).not.toContain("perspective");
    expect(plan.filterGraph).toContain(":exact=1");
    rrender = (await render(await loadProject(rfile))).output;
    rsrv = await startServer({ projectFile: rfile, port: 0, log: false });
    for (;;) {
      const jobs = (await (await fetch(rsrv.url + "/api/jobs")).json()) as { status: string }[];
      if (jobs.every((j) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    rpage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    rpage.on("pageerror", (e) => rerrors.push(e.message));
    await rpage.goto(rsrv.url);
    await rpage.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 240_000);

  afterAll(async () => {
    await rpage?.close();
    await rsrv?.close();
  });

  it("the panned frame is where the preview puts it, before and after the jump", async () => {
    for (const t of [0.4, 1.2, 1.8, 2.5]) {
      await rpage.evaluate((t) => window.chrisCut.seek(t), t);
      await rpage.evaluate(() => window.chrisCut.engine.ready());
      const r = await comparePreview(rpage, rrender, t, path.join(rdir, `preview-pan-${t}.png`));
      console.log(`pan t=${t}: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
      expect(r.mean).toBeLessThan(9);
      expect(r.bad).toBeLessThan(0.08);
    }
  });

  it("the same frames as the general (perspective) path", async () => {
    // A scale that changes (by nothing visible) sends the clip through the general path.
    const p = JSON.parse(await readFile(rfile, "utf8"));
    p.clips[0].keyframes.scale = [{ t: 0, v: 1.3 }, { t: 3, v: 1.30001 }];
    p.render.output = "out/pan-perspective.mp4";
    const slow = path.join(rdir, "Pan-perspective.chris");
    await writeFile(slow, JSON.stringify(p));
    const { plan } = await prepareRender(await loadProject(slow));
    expect(plan.filterGraph).toContain("perspective");
    const other = (await render(await loadProject(slow))).output;
    // Frame by frame (the jump at 1.8 s included: both evaluate the keys at the same frame times).
    const gray = async (file: string) => {
      const out = path.join(rdir, `${path.basename(file)}.gray`);
      await runFfmpeg(["-i", file, "-vf", "scale=270:480:flags=area,format=gray", "-f", "rawvideo", out]);
      return readFile(out);
    };
    const [a, b] = await Promise.all([gray(rrender), gray(other)]);
    expect(a.length).toBe(b.length);
    const size = 270 * 480;
    let worst = 0;
    for (let i = 0; i < a.length / size; i++) {
      let sum = 0;
      for (let j = i * size; j < (i + 1) * size; j++) sum += Math.abs(a[j] - b[j]);
      worst = Math.max(worst, sum / size);
    }
    console.log(`pan vs perspective: worst frame mean diff ${worst.toFixed(2)}`);
    expect(worst).toBeLessThan(2);
  }, 120_000);

  it("no errors in the page", () => {
    expect(rerrors).toEqual([]);
  });
});

describe("preview matches the render: a 29.97 fps video on a 30 fps timeline", () => {
  let fdir: string;
  let fsrv: RunningServer;
  let fpage: Page;
  let frender: string;

  /** Red level of the middle of a picture (a PNG, or the render at t, decoded as the browser does). */
  const middle = (args: string[], video: boolean): Promise<number> =>
    new Promise((resolve, reject) => {
      const vf = `crop=20:20:iw/2-10:ih/2-10,scale=1:1:flags=area${video ? ":in_color_matrix=bt709:in_range=tv" : ""},format=rgb24`;
      const p = spawn(ffmpegPath(), ["-v", "error", ...args, "-frames:v", "1", "-vf", vf, "-f", "rawvideo", "-"]);
      const chunks: Buffer[] = [];
      p.stdout.on("data", (d: Buffer) => chunks.push(d));
      p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)[0]) : reject(new Error(`ffmpeg ${code}`))));
    });

  beforeAll(async () => {
    fdir = await freshDir("preview-2997");
    // Each frame its own gray level (frame N: 8·N mod 256), lossless.
    await runFfmpeg(["-f", "lavfi", "-i", "color=black:s=640x360:r=30000/1001:d=4", "-vf", "geq=lum='mod(N*8,256)':cb=128:cr=128", "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p", path.join(fdir, "frames.mp4")]);
    const file = path.join(fdir, "Ntsc.chris");
    await writeFile(
      file,
      JSON.stringify({ format: { aspect: "16:9", fps: 30 }, assets: [{ id: "v", type: "video", path: "frames.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c", asset: "v", track: "v1", start: 0, in: 0, out: 4 }], render: { output: "out/ntsc.mp4" } }),
    );
    frender = (await render(await loadProject(file))).output;
    fsrv = await startServer({ projectFile: file, port: 0, log: false });
    for (;;) {
      const jobs = (await (await fetch(fsrv.url + "/api/jobs")).json()) as { status: string }[];
      if (jobs.every((j) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    fpage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await fpage.goto(fsrv.url);
    await fpage.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 240_000);

  afterAll(async () => {
    await fpage?.close();
    await fsrv?.close();
  });

  it("the render shows the frame the preview shows (the last one at or before the time, not the nearest)", async () => {
    // At output frame n the source frame is n/1.001: the nearest is a frame later than the browser's from n ≈ 20 on.
    for (const n of [20, 45, 75, 100, 110]) {
      const t = n / 30;
      await fpage.evaluate((t) => window.chrisCut.seek(t), t);
      await fpage.evaluate(() => window.chrisCut.engine.ready());
      await fpage.waitForTimeout(300);
      const shot = path.join(fdir, `ntsc-${n}.png`);
      await fpage.locator("#preview").screenshot({ path: shot });
      const preview = await middle(["-i", shot], false);
      const rendered = await middle(["-ss", String(t), "-i", frender], true);
      // Neighbouring frames differ by about 9 levels.
      expect(Math.abs(preview - rendered), `frame ${n}: preview ${preview}, render ${rendered}`).toBeLessThanOrEqual(3);
    }
  });
});

/** Pixels of a frame (a video at `t`, or a picture) that are clearly red, counted at 270×480. */
function redPixels(file: string, t?: number): Promise<number> {
  const [w, h] = [270, 480];
  return new Promise((resolve, reject) => {
    const args = ["-v", "error", ...(t === undefined ? [] : ["-ss", String(t)]), "-i", file, "-frames:v", "1", "-vf", `scale=${w}:${h}:flags=area${t === undefined ? "" : ":in_color_matrix=bt709:in_range=tv"},format=rgb24`, "-f", "rawvideo", "-"];
    const p = spawn(ffmpegPath(), args);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code}`));
      const b = Buffer.concat(chunks);
      let n = 0;
      for (let i = 0; i + 2 < b.length; i += 3) if (b[i] - Math.max(b[i + 1], b[i + 2]) > 60) n++;
      resolve(n);
    });
  });
}

describe("preview matches the render: caption shadow color", () => {
  let cdir: string;
  let csrv: RunningServer;
  let cpage: Page;
  let crender: string;
  const cerrors: string[] = [];

  beforeAll(async () => {
    cdir = await freshDir("preview-shadow");
    await runFfmpeg(["-f", "lavfi", "-i", "color=gray:s=1080x1920:r=30:d=2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(cdir, "cinza.mp4")]);
    const file = path.join(cdir, "Sombra.chris");
    // Still captions (ASS in the render, HTML in the preview) with a red drop shadow.
    await writeFile(
      file,
      JSON.stringify({
        format: { aspect: "9:16", fps: 30 },
        assets: [{ id: "v", type: "video", path: "cinza.mp4" }],
        tracks: [{ id: "v1" }],
        clips: [{ id: "c", asset: "v", track: "v1", start: 0, in: 0, out: 2 }],
        subtitles: {
          style: { animation: "none", fontSize: 150, bold: true, color: "#FFFFFF", outlineWidth: 0, shadow: true, shadowColor: "#FF0000", y: 1100 },
          items: [{ start: 0, end: 2, text: "SOMBRA" }],
        },
        render: { output: "out/sombra.mp4" },
      }),
    );
    crender = (await render(await loadProject(file))).output;
    csrv = await startServer({ projectFile: file, port: 0, log: false });
    for (;;) {
      const jobs = (await (await fetch(csrv.url + "/api/jobs")).json()) as { status: string }[];
      if (jobs.every((j) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    cpage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    cpage.on("pageerror", (e) => cerrors.push(e.message));
    await cpage.goto(csrv.url);
    await cpage.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 240_000);

  afterAll(async () => {
    await cpage?.close();
    await csrv?.close();
  });

  it("the shadow has its color in the render and in the preview, in the same place", async () => {
    const shot = path.join(cdir, "preview-shadow.png");
    const r = await comparePreview(cpage, crender, 1, shot);
    console.log(`shadow color: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
    expect(r.mean).toBeLessThan(6);
    expect(r.bad).toBeLessThan(0.04);
    // Red under the white text, in both (black before shadowColor existed).
    const inRender = await redPixels(crender, 1);
    const inPreview = await redPixels(shot);
    console.log(`shadow color: red pixels render ${inRender}, preview ${inPreview}`);
    expect(inRender).toBeGreaterThan(150);
    expect(inPreview).toBeGreaterThan(150);
    expect(inPreview / inRender).toBeGreaterThan(0.5);
    expect(inPreview / inRender).toBeLessThan(2);
  });

  it("no errors in the page", () => {
    expect(cerrors).toEqual([]);
  });
});
