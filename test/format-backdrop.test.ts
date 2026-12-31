/**
 * Output formats (4:5, 1:1, custom sizes) and the blurred backdrop: the pure
 * format change, the render plan, a real render compared with the preview,
 * and the controls in the interface.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { changeFormat } from "../src/core/edit.js";
import { ffmpegPath } from "../src/core/ffmpeg.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { resolveTimeline } from "../src/core/timeline.js";
import { t } from "../src/i18n/index.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { render } from "../src/render/render.js";
import { DOC_VERSION } from "../src/schema/doc-version.js";
import { frameSize, parseProject, type Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { comparePreview } from "./compare.js";
import { freshDir, inspTab } from "./helpers.js";

const base = (): Project =>
  parseProject({
    format: { aspect: "9:16" },
    assets: [{ id: "a", type: "video", path: "wide.mp4" }],
    tracks: [{ id: "v1" }],
    clips: [{ id: "c1", asset: "a", track: "v1", start: 0, duration: 2, transform: { x: 270, y: 480 }, keyframes: { y: [{ t: 0, v: 480 }, { t: 1, v: 960 }] } }],
    subtitles: { style: { y: 1600, maxWidth: 900, fontSize: 70, outlineWidth: 4 } },
  });

describe("changing the format", () => {
  it("presets have their sizes and hand-placed things follow in proportion", () => {
    const p = changeFormat(base(), "4:5");
    expect(frameSize(p)).toEqual({ width: 1080, height: 1350 });
    expect(p.format.width).toBeUndefined();
    const c = p.clips[0];
    expect(c.transform.x).toBe(270);
    expect(c.transform.y).toBeCloseTo((480 * 1350) / 1920, 1);
    expect(c.keyframes!.y!.map((k) => k.v)).toEqual([337.5, 675]);
    expect(p.subtitles.style.y).toBeCloseTo((1600 * 1350) / 1920, 1);
    expect(p.subtitles.style.fontSize).toBe(70); // same short side (1080)

    const sq = changeFormat(base(), "16:9");
    expect(sq.clips[0].transform.x).toBeCloseTo((270 * 1920) / 1080, 1);
    expect(sq.subtitles.style.maxWidth).toBeCloseTo((900 * 1920) / 1080, 1);
  });

  it("a custom size is kept, even when it matches the preset", () => {
    const p = changeFormat(base(), "9:16", { width: 720, height: 1280 });
    expect(p.format).toMatchObject({ aspect: "9:16", width: 720, height: 1280 });
    expect(p.subtitles.style.fontSize).toBeCloseTo((70 * 720) / 1080, 1);
    const same = changeFormat(base(), "9:16", { width: 1080, height: 1920 });
    expect(same.format).toMatchObject({ width: 1080, height: 1920 });
    // Back to the preset drops the custom size.
    expect(changeFormat(p, "9:16").format.width).toBeUndefined();
  });
});

describe("render plan", () => {
  const source = (kind: "video" | "audio" | "image", alpha = false) => ({ kind, width: 1920, height: 1080, duration: 2, fps: 30, hasAudio: false, alpha });
  const plan = (p: Project, kind: "video" | "audio" | "image" = "video", alpha = false) =>
    buildRenderPlan(p, resolveTimeline(p, new Map([["a", source(kind, alpha) as never]])), { output: "out.mp4", inputFor: () => "in.mp4" });

  it("a clip with a backdrop gets a blurred full-frame layer under it", () => {
    const p = base();
    p.clips[0].backdrop = { blur: 0.5 };
    const g = plan(p).filterGraph;
    // Cover the 1080×1920 frame (1920×1080 → 3413×1920), crop to the frame, blur (0.5 × 4% of 1080 = 21.6).
    expect(g).toContain("scale=3414:1920");
    expect(g).toContain("crop=1080:1920:(iw-1080)/2:(ih-1920)/2");
    expect(g).toContain("gblur=sigma=21.6:");
    expect(g.indexOf("[bd0]")).toBeLessThan(g.indexOf("[c0]"));
    // Without it, no extra layer.
    expect(plan(base()).filterGraph).not.toContain("gblur");
  });

  it("no backdrop for animations with transparency", () => {
    const p = base();
    p.clips[0].backdrop = { blur: 0.5 };
    expect(plan(p, "video", true).filterGraph).not.toContain("gblur");
  });
});

describe("4:5 with a blurred backdrop: preview matches the render", () => {
  let dir: string;
  let file: string;
  let renderFile: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    dir = await freshDir("format-backdrop");
    await mkdir(dir, { recursive: true });
    // A horizontal, colorful clip: in a 4:5 frame it leaves bands above and below.
    execFileSync(ffmpegPath(), ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", path.join(dir, "wide.mp4")]);
    file = path.join(dir, "Format.chris");
    await saveProject(file, {
      format: { aspect: "4:5" },
      assets: [{ id: "a", type: "video", path: "wide.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "a", track: "v1", start: 0, duration: 2, backdrop: { blur: 0.5 } }],
    });
    renderFile = (await render(await loadProject(file))).output;
    srv = await startServer({ projectFile: file, port: 0, log: false });
    for (;;) {
      const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
      if (jobs.every((j) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    browser = await chromium.launch();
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

  it("the preview has the 4:5 shape", async () => {
    const r = await page.evaluate(() => {
      const c = document.getElementById("preview") as HTMLCanvasElement;
      return c.width / c.height;
    });
    expect(r).toBeCloseTo(0.8, 2);
  });

  for (const tt of [0.4, 1.5]) {
    it(`t=${tt}s`, async () => {
      const r = await comparePreview(page, renderFile, tt, path.join(dir, `backdrop-${tt}.png`), [72, 90]);
      console.log(`backdrop t=${tt}: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
      // Measured: mean ≈ 11–12, off ≈ 0–2%. Higher than the plain sample (5–7) because two
      // different gaussian blurs (ffmpeg's gblur, the preview's 9×9 taps) smear the hard,
      // saturated edges of the test pattern a little differently; the placement is the same.
      expect(r.mean).toBeLessThan(15);
      expect(r.bad).toBeLessThan(0.05);
    });
  }

  it("the bands are filled, not the background color", async () => {
    // Top band (above the 1080×608 clip, centered in 1350): blurred picture, not black.
    const shot = await page.locator("#preview").screenshot();
    const top = execFileSync(ffmpegPath(), ["-v", "error", "-i", "pipe:0", "-vf", "crop=iw:ih*0.15:0:0,scale=1:1:flags=area,format=rgb24", "-f", "rawvideo", "-"], { input: shot });
    expect(top[0] + top[1] + top[2]).toBeGreaterThan(60);
  });

  it("turns the backdrop off and on from the inspector, and switches formats from the top bar", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "c1" }));
    await inspTab(page, "effects");
    const toggle = page.locator('[data-act="backdrop-toggle"]');
    await expect.poll(() => toggle.isChecked()).toBe(true);
    await toggle.uncheck();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips[0].backdrop)).toBeUndefined();
    await toggle.check();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips[0].backdrop?.blur)).toBe(0.5);

    await page.click("#aspect .fmt-btn");
    await page.click('.fmt-pop [data-aspect="1:1"]');
    await page.waitForFunction(() => {
      const c = document.getElementById("preview") as HTMLCanvasElement;
      return Math.abs(c.width - c.height) <= 1;
    });
    await page.waitForFunction(() => window.chrisCut.state().saveState === "saved");
    const s = await (await fetch(srv.url + "/api/project")).json();
    expect(s.project.format.aspect).toBe("1:1");
    expect(s.project.version).toBe(DOC_VERSION);
    expect(s.project.clips[0].backdrop).toEqual({ blur: 0.5 });
  });

  it("the format button: shows the current one; a custom size from its menu; Esc closes it", async () => {
    const btn = page.locator("#aspect .fmt-btn");
    await expect.poll(() => btn.getAttribute("data-format")).toBe("1:1");
    await btn.click();
    expect(await page.locator(".fmt-pop .fmt-item").count()).toBe(4);
    expect(await page.locator('.fmt-pop .fmt-item.on').getAttribute("data-aspect")).toBe("1:1");
    await page.keyboard.press("Escape");
    expect(await page.locator(".fmt-pop").count()).toBe(0);
    await btn.click();
    const dims = page.locator(".fmt-pop .fmt-dim");
    await dims.nth(0).fill("1280");
    await dims.nth(1).fill("720");
    await page.click('.fmt-pop [data-act="apply-size"]');
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.format)).toMatchObject({ width: 1280, height: 720 });
    await expect.poll(() => btn.getAttribute("data-format")).toBe("custom");
    expect(await btn.textContent()).toContain("1280×720");
    // Out of range: refused, the menu stays open.
    await btn.click();
    await dims.nth(0).fill("5");
    await dims.nth(0).press("Enter");
    expect(await page.locator(".fmt-pop .fmt-dim.bad").count()).toBe(1);
    await page.click('.fmt-pop [data-aspect="1:1"]');
    await expect.poll(() => btn.getAttribute("data-format")).toBe("1:1");
    expect(await page.evaluate(() => window.chrisCut.store.project.format.width)).toBeUndefined();
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
