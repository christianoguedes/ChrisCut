/**
 * Live HyperFrames animations (docs/PLAN-SEQUENCES.md, phase 1): the
 * composition served at /hf/<asset>/… (path safety, runtime injected), the
 * render policy (render only when idle, cancelled by activity, current video
 * preferred, any change in the folder invalidates it at once) and the
 * preview's live layer (HTML-in-Canvas; Playwright's Chromium 157+ has it
 * on by default) with the fallback to the rendered WebM when the browser
 * does not support it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { injectLive, resolveInside } from "../src/core/hf-live.js";
import { idleRenderDecision, missingRenders, previewSource } from "../src/core/render-policy.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { JobSummary, ProjectSnapshot } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir, near } from "./helpers.js";

const require = createRequire(import.meta.url);
const MAGENTA = [0x80, 0x40, 0xc0];

describe("live compositions: path safety and injection", () => {
  const root = path.resolve("/proj/animacoes/tarja");

  it("keeps every request inside the animation's folder", () => {
    expect(resolveInside(root, ["index.html"])).toBe(path.join(root, "index.html"));
    expect(resolveInside(root, ["fonts", "Work Sans.ttf"])).toBe(path.join(root, "fonts", "Work Sans.ttf"));
    for (const bad of [[".."], ["..", "projeto.chris"], ["fonts", "..", "..", "x"], ["a/../../b"], ["a\\..\\..\\b"], ["C:", "x"], [""], [], ["x\0y"], [".git", "config"], ["node_modules", "x.js"], [".chris-cache", "a.webm"]]) {
      expect(resolveInside(root, bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("mutes the page, adds the runtime once and the per-clip variables", () => {
    const html = `<!doctype html><html><head><title>x</title></head><body><div data-composition-id="main"></div></body></html>`;
    const out = injectLive(html, { runtimeUrl: "/hf/_lib/runtime.js", variables: { nome: "Ana </script>" } });
    expect(out.indexOf("muted=true")).toBeGreaterThan(out.indexOf("<head>"));
    expect(out.indexOf("muted=true")).toBeLessThan(out.indexOf("<title>"));
    // A canvas keeps its place when the page is captured (see CANVAS_PLACE), under any rule of the page's own.
    expect(out).toContain("<style data-chris-live>:where(canvas){backface-visibility:hidden}</style>");
    expect(out).toContain('window.__hfVariables={"nome":"Ana \\u003c/script>"}');
    expect(out).toMatch(/<script data-chris-live src="\/hf\/_lib\/runtime\.js"><\/script><\/body>/);
    // A composition that already carries the runtime does not get a second one.
    const compiled = injectLive(html.replace("</body>", '<script src="hyperframe.runtime.iife.js"></script></body>'), { runtimeUrl: "/r.js" });
    expect(compiled).not.toContain("/r.js");
  });
});

describe("render policy (pure)", () => {
  const items = [
    { key: "a", ready: true },
    { key: "b", ready: false },
    { key: "c", ready: false, failed: true },
  ];
  const base = { now: 10_000, idleMs: 3000, running: null, busy: false, items };

  it("renders after a quiet moment, or after the longest wait, one at a time, what is missing", () => {
    expect(missingRenders(items).map((i) => i.key)).toEqual(["b"]);
    expect(idleRenderDecision({ ...base, lastActivity: 9000 })).toEqual({ kind: "wait", ms: 2000 });
    expect(idleRenderDecision({ ...base, lastActivity: 6000 })).toEqual({ kind: "start", key: "b" });
    expect(idleRenderDecision({ ...base, lastActivity: 6000, running: "b" })).toEqual({ kind: "none" });
    expect(idleRenderDecision({ ...base, lastActivity: 0, items: [{ key: "a", ready: true }] })).toEqual({ kind: "none" });
    // The person keeps working: it starts anyway after the longest wait.
    const busyItems = [{ key: "b", ready: false, since: 0 }];
    expect(idleRenderDecision({ ...base, lastActivity: 9900, items: busyItems, maxWaitMs: 8000 })).toEqual({ kind: "start", key: "b" });
    expect(idleRenderDecision({ ...base, lastActivity: 9900, items: [{ key: "b", ready: false, since: 9000 }], maxWaitMs: 8000 })).toEqual({ kind: "wait", ms: 2900 });
    // Slow-computer mode: at once.
    expect(idleRenderDecision({ ...base, lastActivity: 9900, mode: "wait" })).toEqual({ kind: "start", key: "b" });
  });

  it("keeps going through activity; stops for a new version, an export or editing that animation", () => {
    expect(idleRenderDecision({ ...base, lastActivity: 9500, running: "b" })).toEqual({ kind: "none" });
    expect(idleRenderDecision({ ...base, lastActivity: 0, running: "old" })).toEqual({ kind: "cancel", key: "old", reason: "stale" });
    expect(idleRenderDecision({ ...base, lastActivity: 0, running: "b", busy: true })).toEqual({ kind: "cancel", key: "b", reason: "busy" });
    expect(idleRenderDecision({ ...base, lastActivity: 0, busy: true })).toEqual({ kind: "none" });
    const editing = [{ key: "b", ready: false, editing: true }, { key: "d", ready: false }];
    expect(idleRenderDecision({ ...base, lastActivity: 0, running: "b", items: editing })).toEqual({ kind: "cancel", key: "b", reason: "editing" });
    expect(idleRenderDecision({ ...base, lastActivity: 0, items: editing })).toEqual({ kind: "start", key: "d" });
  });

  it("the preview prefers the current video, else live, else waits for the render", () => {
    expect(previewSource({ videoReady: true, liveSupported: true })).toBe("video");
    expect(previewSource({ videoReady: false, liveSupported: true })).toBe("live");
    expect(previewSource({ videoReady: false, liveSupported: false })).toBe("none");
    expect(previewSource({ videoReady: false, liveSupported: true, liveFailed: true })).toBe("none");
    expect(previewSource({ videoReady: true, liveSupported: true, preferLive: true })).toBe("live");
    expect(previewSource({ videoReady: true, liveSupported: false, preferLive: true })).toBe("video");
  });
});

/** Raw GET (no URL normalization by the client), returns the status. */
function rawGet(url: string, p: string): Promise<number> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const r = request({ host: u.hostname, port: u.port, path: p, method: "GET" }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    r.on("error", reject);
    r.end();
  });
}

/** Frame-pixel RGBA of the preview canvas (frame coordinates). */
async function previewPixel(page: Page, x: number, y: number): Promise<number[]> {
  return page.evaluate(
    ([x, y]) => {
      const c = document.getElementById("preview") as HTMLCanvasElement;
      const k = c.width / 1080;
      const cv = document.createElement("canvas");
      cv.width = c.width;
      cv.height = c.height;
      const ctx = cv.getContext("2d")!;
      ctx.drawImage(c, 0, 0);
      return [...ctx.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data].slice(0, 3);
    },
    [x, y],
  );
}

/** The whole preview canvas as RGBA bytes. */
async function previewPixels(page: Page): Promise<{ w: number; h: number; data: number[] }> {
  return page.evaluate(() => {
    const c = document.getElementById("preview") as HTMLCanvasElement;
    const cv = document.createElement("canvas");
    cv.width = c.width;
    cv.height = c.height;
    const ctx = cv.getContext("2d")!;
    ctx.drawImage(c, 0, 0);
    return { w: c.width, h: c.height, data: [...ctx.getImageData(0, 0, c.width, c.height).data] };
  });
}

describe("live animations in the preview", () => {
  let dir: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  let clipId: string;
  let assetId: string;
  const agent = fakeAgent();
  const errors: string[] = [];
  let busy: NodeJS.Timeout | undefined;
  const snap = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
  const hf = async () => (await snap()).media[assetId].hyperframes!;
  /** Keeps the editor "in use" (as the UI does while playing/editing): no idle render. */
  const hold = () => {
    clearInterval(busy);
    busy = setInterval(() => void fetch(srv.url + "/api/activity", { method: "POST" }).catch(() => {}), 300);
  };
  const release = () => clearInterval(busy);

  beforeAll(async () => {
    dir = await freshDir("live");
    const file = await makeSample(dir, { long: false });
    const anim = path.join(dir, "animacoes", "caixa");
    await mkdir(anim, { recursive: true });
    await copyFile(require.resolve("gsap/dist/gsap.min.js"), path.join(anim, "gsap.min.js"));
    await writeFile(
      path.join(anim, "index.html"),
      `<!doctype html><html><head><meta charset="UTF-8"/><script src="gsap.min.js"></script>
<style>html,body{margin:0;width:1080px;height:1920px;overflow:hidden;background:transparent}#box{position:absolute;left:100px;top:300px;width:300px;height:300px;background:#8040c0;border-radius:40px}#titulo{position:absolute;left:100px;top:1700px;font-family:"Poppins",sans-serif;font-weight:800;font-size:60px}</style></head>
<body><div id="root" data-composition-id="main" data-start="0" data-duration="2" data-width="1080" data-height="1920">
<div id="box"></div>
<span id="titulo">Natal na casa</span>
<canvas id="tela" width="200" height="200" style="position:absolute;left:700px;top:1300px"></canvas>
<script>(function(){var x=document.getElementById("tela").getContext("2d");[["#ff0000",0,0],["#00aa00",100,0],["#0000ff",0,100],["#ffaa00",100,100]].forEach(function(q){x.fillStyle=q[0];x.fillRect(q[1],q[2],100,100)})})();</script>
<script>window.__timelines=window.__timelines||{};var tl=gsap.timeline({paused:true});tl.from("#box",{x:-400,rotation:-30,duration:1,ease:"none"});tl.set({},{},2);window.__timelines["main"]=tl;</script>
</div></body></html>`,
    );
    srv = await startServer({ projectFile: file, port: 0, log: false, agentQuery: agent.query, idleRenderMs: 1500, maxWaitRenderMs: 60_000 });
    hold();
    agent.script.push([{ tools: [{ name: "add_hyperframes", input: { path: "animacoes/caixa", start: 0.5, name: "Caixa" } }] }, { text: "ok" }]);
    await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "põe a caixa" }) });
    for (let i = 0; i < 200 && !(agent.results[0]?.length); i++) await new Promise((r) => setTimeout(r, 100));
    const s = await snap();
    assetId = s.project.assets.find((a) => a.type === "hyperframes")!.id;
    clipId = s.project.clips.find((c) => c.asset === assetId)!.id;
    // Playwright's own Chromium (153 in CI) has HTML-in-Canvas only behind this
    // flag, like the app's Electron 45 (Chromium 156); 157+ has it on already.
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
    page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 60_000);

  afterAll(async () => {
    release();
    await browser?.close();
    await srv?.close();
  });

  it("serves the composition at /hf/<asset>/ with the runtime, and nothing outside its folder", async () => {
    const st = await hf();
    expect(st.status).toBe("pending"); // the editor is in use: no render yet
    expect(st.live).toBe(`/hf/${assetId}/index.html?k=${st.key}`);
    const html = await (await fetch(srv.url + st.live)).text();
    expect(html).toContain('<script data-chris-live src="/hf/_lib/runtime.js"></script>');
    expect((await fetch(srv.url + `/hf/${assetId}/gsap.min.js`)).status).toBe(200);
    // The fonts of the render, as a stylesheet of its own.
    expect(html).toContain(`<link data-chris-live rel="stylesheet" href="/hf/_fonts/${assetId}">`);
    const css = await fetch(srv.url + `/hf/_fonts/${assetId}`);
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(await css.text()).toMatch(/@font-face[^}]*"Poppins"/);
    expect((await fetch(srv.url + "/hf/_fonts/nada")).status).toBe(404);
    expect((await fetch(srv.url + "/hf/_lib/runtime.js")).status).toBe(200);
    expect((await fetch(srv.url + "/hf/_lib/gsap.min.js")).status).toBe(200);
    expect(await rawGet(srv.url, `/hf/${assetId}/../../Exemplo.chris`)).toBe(404);
    expect(await rawGet(srv.url, `/hf/${assetId}/%2e%2e/%2e%2e/Exemplo.chris`)).toBe(404);
    expect(await rawGet(srv.url, `/hf/${assetId}/..%2f..%2fExemplo.chris`)).toBe(404);
    expect(await rawGet(srv.url, `/hf/${assetId}/..%5c..%5cExemplo.chris`)).toBe(404);
    expect(await rawGet(srv.url, `/hf/nada/index.html`)).toBe(404);
    // A video asset is not served this way.
    const video = (await snap()).project.assets.find((a) => a.type === "video")!.id;
    expect(await rawGet(srv.url, `/hf/${video}/index.html`)).toBe(404);
    expect(await (await fetch(srv.url + `/hf/${assetId}/index.html?vars=${encodeURIComponent('{"nome":"Ana"}')}`)).text()).toContain('window.__hfVariables={"nome":"Ana"}');
  });

  it("without a render, the preview shows the animation live, in the compositor", async () => {
    expect(await page.evaluate(() => window.chrisCut.engine.liveSupported)).toBe(true);
    await page.evaluate(() => window.chrisCut.seek(2.0)); // 1.5 s into the clip: the box in place
    await page.evaluate(() => window.chrisCut.engine.ready());
    expect(await page.evaluate(() => window.chrisCut.engine.liveClips)).toEqual([clipId]);
    expect(await page.locator(".live-capture iframe").count()).toBe(1);
    const px = await previewPixel(page, 250, 450);
    expect(near(px, MAGENTA, 12)).toBe(true);
    expect(near(await previewPixel(page, 700, 450), MAGENTA, 60)).toBe(false);
    // Halfway through the slide: the box is 200 px to the left and turned.
    await page.evaluate(() => window.chrisCut.seek(1.0));
    await page.evaluate(() => window.chrisCut.engine.ready());
    expect(near(await previewPixel(page, 110, 450), MAGENTA, 12)).toBe(true);
    expect(near(await previewPixel(page, 330, 450), MAGENTA, 60)).toBe(false);
    // Its font is the one the render embeds (Poppins ships with HyperFrames; this computer does not have it), not a fallback.
    const live = page.frames().find((f) => f.url().includes(`/hf/${assetId}/`))!;
    const font = await live.evaluate(() => {
      const width = (family: string) => {
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.font = `800 60px ${family}`;
        return ctx.measureText("Natal na casa").width;
      };
      return { loaded: [...document.fonts].some((f) => /Poppins/.test(f.family) && f.status === "loaded"), title: document.getElementById("titulo")!.getBoundingClientRect().width, poppins: width("Poppins"), fallback: width("sans-serif") };
    });
    expect(font.loaded).toBe(true);
    expect(Math.abs(font.title - font.poppins)).toBeLessThan(2);
    expect(Math.abs(font.title - font.fallback)).toBeGreaterThan(5);
    // Outside the clip (and beyond the lookahead) the iframe is gone.
    await page.evaluate(() => window.chrisCut.seek(4.9));
    await expect.poll(() => page.locator(".live-capture iframe").count()).toBe(0);
  });

  it("a passing capture failure (no picture yet) is tried again, never drawn unscaled (wrong size and place)", async () => {
    // The first page's playhead (moved by the test before) is saved in project.editor, and a
    // saved playhead moves every open window: wait until it is saved, or it could land after
    // this page's seek below and move it away from the animation.
    const t0 = Math.round((await page.evaluate(() => window.chrisCut.state().time)) * 1000) / 1000;
    await expect
      .poll(async () => ((await (await fetch(srv.url + "/api/project")).json()) as { project: { editor?: { playhead?: number } } }).project.editor?.playhead ?? 0, { timeout: 10_000 })
      .toBe(t0);
    const p2 = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    await p2.addInitScript(() => {
      localStorage.setItem("chrisCut.chatOpen", "0");
      // The first sized capture fails the way a page without a picture yet does.
      const proto = CanvasRenderingContext2D.prototype as unknown as { drawElementImage: (...a: unknown[]) => unknown };
      const real = proto.drawElementImage;
      let failed = false;
      const w = window as unknown as { sizedAfterFailure: number };
      w.sizedAfterFailure = 0;
      proto.drawElementImage = function (this: unknown, ...a: unknown[]) {
        if (a.length >= 5) {
          if (!failed) {
            failed = true;
            throw new DOMException("No cached paint record", "InvalidStateError");
          }
          w.sizedAfterFailure++;
        }
        return real.apply(this, a);
      };
    });
    await p2.goto(srv.url);
    await p2.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await p2.evaluate(() => window.chrisCut.seek(2.0));
    await p2.evaluate(() => window.chrisCut.engine.ready());
    await expect.poll(async () => near(await previewPixel(p2, 250, 450), MAGENTA, 12), { timeout: 10_000 }).toBe(true);
    expect(near(await previewPixel(p2, 700, 450), MAGENTA, 60)).toBe(false);
    // Still captured at the composition's size (without it, display scaling draws it at 80%, up and left).
    expect(await p2.evaluate(() => (window as unknown as { sizedAfterFailure: number }).sizedAfterFailure)).toBeGreaterThan(0);
    await p2.close();
  });

  it("a canvas inside the animation shows in its place and size, whatever the display scaling", async ({ skip }) => {
    // A display at 200% (a Retina Mac; Windows at 125% is the same case): Chromium 156 drew a
    // canvas of the captured page at half size, up and left, and every version puts a canvas
    // that is not at the page's corner in the wrong place.
    // Chromium before 156 (Playwright's own 153, the one CI installs) draws it a third way: in
    // its place, but enlarged by the display scaling once the page is zoomed to cancel it. No
    // one runs the editor there (HTML-in-Canvas is behind a flag until 157), so this is checked
    // from 156 on; the app's own Chromium is covered at 200%, 125% and 175% in test/desktop.test.ts.
    if (Number(browser.version().split(".")[0]) < 156) skip();
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
    const p2 = await ctx.newPage();
    await p2.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await p2.goto(srv.url);
    await p2.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    expect(await p2.evaluate(() => devicePixelRatio)).toBe(2);
    await p2.evaluate(() => window.chrisCut.seek(2.0));
    await p2.evaluate(() => window.chrisCut.engine.ready());
    expect(await p2.evaluate(() => window.chrisCut.engine.liveClips)).toEqual([clipId]);
    await expect.poll(async () => near(await previewPixel(p2, 250, 450), MAGENTA, 12), { timeout: 10_000 }).toBe(true);
    // The canvas (200×200 at 700, 1300): its four quarters where the composition puts them.
    for (const [x, y, color] of [
      [750, 1350, [0xff, 0, 0]],
      [850, 1350, [0, 0xaa, 0]],
      [750, 1450, [0, 0, 0xff]],
      [850, 1450, [0xff, 0xaa, 0]],
    ] as [number, number, number[]][]) {
      expect(near(await previewPixel(p2, x, y), color, 12), `canvas at ${x},${y}`).toBe(true);
    }
    // Nothing of it outside its box (drawn at another size or place, it would spill or fall short).
    for (const [x, y] of [[690, 1350], [910, 1350], [800, 1290], [800, 1510], [350, 650], [100, 100]]) {
      const px = await previewPixel(p2, x, y);
      for (const color of [[0xff, 0, 0], [0, 0xaa, 0], [0, 0, 0xff], [0xff, 0xaa, 0]]) expect(near(px, color, 40), `no canvas at ${x},${y}`).toBe(false);
    }
    // The page is laid out as in the render: devicePixelRatio 1, the composition's size.
    const inner = await p2.evaluate(() => {
      const w = (document.querySelector(".live-capture iframe") as HTMLIFrameElement).contentWindow!;
      return { dpr: w.devicePixelRatio, width: w.innerWidth, height: w.innerHeight };
    });
    expect(inner.dpr).toBeCloseTo(1, 4);
    expect(inner).toMatchObject({ width: 1080, height: 1920 });
    await ctx.close();
  });

  it("a browser without HTML-in-Canvas falls back to the rendered video, as before", async () => {
    const p2 = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    await p2.addInitScript(() => {
      localStorage.setItem("chrisCut.chatOpen", "0");
      delete (CanvasRenderingContext2D.prototype as unknown as Record<string, unknown>).drawElementImage;
    });
    await p2.goto(srv.url);
    await p2.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    expect(await p2.evaluate(() => window.chrisCut.engine.liveSupported)).toBe(false);
    await p2.evaluate(() => window.chrisCut.engine.seek(2.0));
    await p2.waitForTimeout(800);
    expect(await p2.evaluate(() => window.chrisCut.engine.liveClips)).toEqual([]);
    expect(await p2.locator(".live-capture").count()).toBe(0);
    // No video yet: nothing drawn (the clip waits for its render).
    expect(near(await previewPixel(p2, 250, 450), MAGENTA, 12)).toBe(false);
    await p2.close();
  });

  it("waits while its sequence is open; else renders when idle and keeps going through activity", async () => {
    const activity = (body: unknown) => fetch(srv.url + "/api/activity", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    // Being edited in its sequence: not rendered even when idle.
    await activity({ editing: assetId });
    release();
    await new Promise((r) => setTimeout(r, 2500));
    expect((await hf()).status).toBe("pending");
    await activity({ editing: null });
    await expect.poll(async () => (await hf()).status, { timeout: 15000, interval: 100 }).toBe("rendering");
    // The person goes back to work: the render keeps going (it is not started over).
    hold();
    await new Promise((r) => setTimeout(r, 1500));
    expect((await hf()).status).toBe("rendering");
    // Still live meanwhile.
    expect(await page.evaluate(() => window.chrisCut.engine.liveClips)).toEqual([clipId]);
    // The mark next to "Saved" says what is being prepared.
    await expect.poll(() => page.locator("#prep").isVisible()).toBe(true);
    expect(await page.locator("#prep").getAttribute("data-tip")).toContain("caixa");
    await expect.poll(async () => { const h = await hf(); return h.status === "error" ? `error: ${h.error}` : h.status; }, { timeout: 120000, interval: 500 }).toBe("ready");
    release();
    const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as JobSummary[];
    expect(jobs.some((j) => j.type === "proxy" && j.label.includes("caixa") && j.status === "canceled")).toBe(false);
  }, 150_000);

  it("with the current video ready, the preview uses it; live and video match", async () => {
    await expect.poll(() => page.evaluate(() => window.chrisCut.engine.liveClips.length), { timeout: 10000 }).toBe(0);
    const frames: Record<string, { w: number; h: number; data: number[] }> = {};
    for (const live of [false, true]) {
      await page.evaluate((v) => (window.chrisCut.engine.preferLive = v), live);
      await page.evaluate(() => window.chrisCut.seek(1.0));
      await page.evaluate(() => window.chrisCut.engine.ready());
      await page.waitForTimeout(300);
      await page.evaluate(() => window.chrisCut.engine.ready());
      frames[live ? "live" : "video"] = await previewPixels(page);
    }
    await page.evaluate(() => (window.chrisCut.engine.preferLive = false));
    const a = frames.video.data;
    const b = frames.live.data;
    let sum = 0;
    let off = 0;
    for (let i = 0; i < a.length; i += 4) {
      const d = (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
      sum += d;
      if (d > 24) off++;
    }
    const n = a.length / 4;
    console.log(`live × video (t=1.0, ${frames.live.w}×${frames.live.h}): mean diff ${(sum / n).toFixed(2)}, pixels off ${((off / n) * 100).toFixed(2)}%`);
    expect(sum / n).toBeLessThan(4);
    expect(off / n).toBeLessThan(0.02);
  });

  it("any change in the folder drops the video at once: live with the new version, new render queued for idle", async () => {
    hold();
    await page.evaluate(() => window.chrisCut.seek(2.0));
    await page.evaluate(() => window.chrisCut.engine.ready());
    expect(near(await previewPixel(page, 250, 450), MAGENTA, 12)).toBe(true);
    const before = (await hf()).key;
    const f = path.join(dir, "animacoes", "caixa", "index.html");
    const t0 = Date.now();
    await writeFile(f, (await readFile(f, "utf8")).replace("#8040c0", "#40c080"));
    // The new picture comes from the live page (the render is held, and stays "pending" below), so
    // the time only measures reloading that page: ~1 s here, 2.7 s on a busy CI machine, over 5 s
    // when the test files running beside it keep the machine busy.
    try {
      await expect.poll(async () => near(await previewPixel(page, 250, 450), [0x40, 0xc0, 0x80], 12), { timeout: 15_000, interval: 20 }).toBe(true);
    } catch (e) {
      // Say where it stopped: did the server see the new file, and what does the preview show?
      const now = await hf();
      const live = await page.evaluate(() => {
        const l = (window.chrisCut.engine as unknown as { live: { entries: Map<string, { cur: Record<string, unknown> & { iframe: HTMLIFrameElement }; old?: unknown }>; failed: Set<string> } }).live;
        return JSON.stringify({
          liveClips: window.chrisCut.engine.liveClips,
          failed: [...l.failed],
          entries: [...l.entries.values()].map((e) => {
            const w = e.cur.iframe.contentWindow as (Window & { __renderReady?: boolean; __playerReady?: boolean; __player?: unknown; __timelines?: object }) | null;
            return { url: e.cur.url, ready: e.cur.ready, failed: e.cur.failed, captured: e.cur.captured, old: !!e.old, doc: e.cur.iframe.contentDocument?.readyState, renderReady: !!w?.__renderReady, playerReady: !!w?.__playerReady, player: !!w?.__player, timelines: Object.keys(w?.__timelines ?? {}).length };
          }),
        });
      });
      throw new Error(`${(e as Error).message}\nserver saw the change: ${now.key !== before} (${now.status}, key ${now.key}); pixel ${await previewPixel(page, 250, 450)}; after ${Date.now() - t0} ms; live layer: ${live}`);
    }
    const ms = Date.now() - t0;
    console.log(`edit in the folder → new picture in the preview: ${ms} ms`);
    expect(ms).toBeLessThan(12_000);
    const st = await hf();
    expect(st.key).not.toBe(before);
    expect(st.status).toBe("pending");
    expect(await page.evaluate(() => window.chrisCut.engine.liveClips)).toEqual([clipId]);
    // "Wait for the video" (slow computers): no live picture; the clip waits for its render.
    await page.evaluate(() => (window.chrisCut.engine.waitForVideo = true));
    await page.evaluate(() => window.chrisCut.seek(2.01));
    await expect.poll(() => page.evaluate(() => window.chrisCut.engine.liveClips)).toEqual([]);
    await page.evaluate(() => (window.chrisCut.engine.waitForVideo = false));
    await page.evaluate(() => window.chrisCut.seek(2.0));
    // Any file counts, not only the HTML.
    const k2 = st.key;
    await writeFile(path.join(dir, "animacoes", "caixa", "nota.txt"), "x");
    await expect.poll(async () => (await hf()).key, { timeout: 15_000 }).not.toBe(k2);
    release();
  });

  it("a save's answer made before a newer event does not bring the old version back", async () => {
    // The page saves its playhead; the answer is made at once but reaches the page only after the event that
    // says the animation changed (the two travel apart, so on a busy machine the older can arrive last).
    hold();
    const ORANGE = [0xc0, 0x80, 0x40];
    const f = path.join(dir, "animacoes", "caixa", "index.html");
    let made = false;
    let release: () => void = () => {};
    const released = new Promise<void>((r) => (release = r));
    await page.route("**/api/project", async (route) => {
      if (route.request().method() !== "PUT" || made) return route.continue();
      const r = await route.fetch();
      const body = await r.text();
      made = true;
      await released;
      await route.fulfill({ status: r.status(), contentType: "application/json", body });
    });
    try {
      await page.evaluate(() => window.chrisCut.seek(1.9));
      await expect.poll(() => made).toBe(true);
      const before = (await hf()).key;
      await writeFile(f, (await readFile(f, "utf8")).replace("#40c080", "#c08040"));
      await expect.poll(async () => (await hf()).key).not.toBe(before);
      await expect.poll(async () => near(await previewPixel(page, 250, 450), ORANGE, 12), { timeout: 30_000 }).toBe(true);
      release();
      await page.waitForFunction(() => window.chrisCut.store.saveState === "saved");
      await page.evaluate(() => window.chrisCut.engine.ready());
      // The page still knows the new version (the old answer would say the previous one, and with a video of it
      // ready the preview would go back to that video).
      const known = await page.evaluate((id) => (window.chrisCut.store as unknown as { snapshot: ProjectSnapshot }).snapshot.media[id].hyperframes!.key, assetId);
      expect(known).toBe((await hf()).key);
      expect(await page.evaluate(() => window.chrisCut.engine.liveClips)).toEqual([clipId]);
      expect(near(await previewPixel(page, 250, 450), ORANGE, 12)).toBe(true);
    } finally {
      release();
      await page.unroute("**/api/project");
      globalThis.clearInterval(busy);
    }
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
