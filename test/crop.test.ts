/**
 * Clip crop (edges + feather, like Premiere's Crop effect): the shared
 * geometry, the render plan, a real render compared with the preview (static,
 * rotated and keyframed clips) and the inspector controls.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { ffmpegPath } from "../src/core/ffmpeg.js";
import { cropAt } from "../src/core/animation.js";
import { cropOf, croppedPlacement } from "../src/core/layout.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { resolveTimeline } from "../src/core/timeline.js";
import { t } from "../src/i18n/index.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { render } from "../src/render/render.js";
import { parseProject } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { comparePreview } from "./compare.js";
import { freshDir } from "./helpers.js";

describe("crop geometry", () => {
  it("clamps, and nothing cropped is no crop", () => {
    expect(cropOf(undefined)).toBeNull();
    expect(cropOf({ left: 0, top: 0, right: 0, bottom: 0 })).toBeNull();
    const c = cropOf({ left: 0.7, right: 0.6 })!;
    expect(c.left + c.right).toBeCloseTo(0.99, 6);
  });

  it("keyframes on an edge override the static value", () => {
    const c = { crop: { left: 0.1, top: 0.2, right: 0, bottom: 0, feather: 0 }, keyframes: { cropLeft: [{ t: 0, v: 0, ease: "linear" as const }, { t: 2, v: 0.4, ease: "linear" as const }] } };
    expect(cropAt(c, 1)).toEqual({ left: 0.2, top: 0.2, right: 0, bottom: 0 });
    expect(cropAt(c, 5).left).toBeCloseTo(0.4, 6);
  });

  it("what is left stays in place, also when rotated", () => {
    const p = { width: 1000, height: 500, cx: 500, cy: 500, rotation: 0, opacity: 1 };
    const q = croppedPlacement(p, cropOf({ left: 0.2, bottom: 0.4 }));
    expect(q).toMatchObject({ width: 800, height: 300, cx: 600, cy: 400 });
    // Rotated 90° clockwise: the clip's own right (+x) points down the frame.
    const r = croppedPlacement({ ...p, rotation: 90 }, cropOf({ left: 0.2 }));
    expect(r.cx).toBeCloseTo(500, 6);
    expect(r.cy).toBeCloseTo(600, 6);
  });
});

describe("render plan", () => {
  const plan = (crop: object, extra: object = {}) => {
    const p = parseProject({ assets: [{ id: "a", type: "video", path: "w.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "a", track: "v1", start: 0, duration: 2, crop, ...extra }] });
    return buildRenderPlan(p, resolveTimeline(p, new Map([["a", { kind: "video", width: 1920, height: 1080, duration: 2, fps: 30, hasAudio: false } as never]])), { output: "o.mp4", inputFor: () => "i.mp4" }).filterGraph;
  };

  it("crops the source first and softens the edges at source resolution", () => {
    const g = plan({ left: 0.25, right: 0.25, feather: 20 });
    expect(g).toContain("crop=w='iw*0.5':h='ih*1':x='iw*0.25':y='ih*0'");
    // 1080-wide frame: the 1920 source fits at 1080 px, the half left is 540 px wide → 20 px out = 960/540×20 ≈ 35.6 px in.
    expect(g).toMatch(/geq=.*\/35\.556/);
    expect(g.indexOf("crop=w='iw*0.5'")).toBeLessThan(g.indexOf("geq="));
    expect(plan({ left: 0.1 })).not.toContain("geq=");
  });

  it("an animated crop is a per-frame mask on the whole picture", () => {
    const g = plan({ right: 0.1, feather: 0 }, { keyframes: { cropLeft: [{ t: 0, v: 0 }, { t: 2, v: 0.5 }] } });
    expect(g).not.toContain("crop=w='iw*");
    // Keyframes are read a microsecond late (a frame exactly on one is at it).
    expect(g).toMatch(/geq=.*if\(lt\(\(T\+0\.000001\),0\),0,.*\(1-\(0\.1\)\)\*W/);
  });
});

describe("crop: preview matches the render", () => {
  let dir: string;
  let renderFile: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    dir = await freshDir("crop");
    await mkdir(dir, { recursive: true });
    execFileSync(ffmpegPath(), ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=5", "-pix_fmt", "yuv420p", "-c:v", "libx264", path.join(dir, "wide.mp4")]);
    const file = path.join(dir, "Crop.chris");
    await saveProject(file, {
      format: { aspect: "9:16", background: "#203040" },
      assets: [{ id: "a", type: "video", path: "wide.mp4" }],
      tracks: [{ id: "v1" }, { id: "v2" }, { id: "v3" }],
      clips: [
        // 0–1.5 s: a static picture-in-picture, cropped and feathered, slightly rotated.
        { id: "pip", asset: "a", track: "v1", start: 0, duration: 1.5, transform: { x: 540, y: 700, rotation: 8 }, crop: { left: 0.2, top: 0.1, right: 0.15, bottom: 0.2, feather: 30 } },
        // 1.5–3 s: keyframed position and zoom, cropped (animated geometry path).
        {
          id: "move",
          asset: "a",
          track: "v2",
          start: 1.5,
          duration: 1.5,
          transform: { y: 1200 },
          crop: { left: 0.3, right: 0.1, feather: 12 },
          keyframes: { x: [{ t: 0, v: 400 }, { t: 1.5, v: 700 }], scale: [{ t: 0, v: 1 }, { t: 1.5, v: 1.4 }] },
        },
        // 3–4.5 s: the crop itself opens up (left and bottom edges keyframed), feathered.
        {
          id: "reveal",
          asset: "a",
          track: "v3",
          start: 3,
          duration: 1.5,
          crop: { top: 0.15, feather: 16 },
          keyframes: { cropLeft: [{ t: 0, v: 0.6 }, { t: 1.5, v: 0 }], cropBottom: [{ t: 0, v: 0.5, ease: "ease" }, { t: 1.5, v: 0.1 }] },
        },
      ],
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

  for (const tt of [0.6, 2.2, 3.4, 4.1]) {
    it(`t=${tt}s`, async () => {
      const r = await comparePreview(page, renderFile, tt, path.join(dir, `crop-${tt}.png`));
      console.log(`crop t=${tt}: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
      expect(r.mean).toBeLessThan(9);
      expect(r.bad).toBeLessThan(0.08);
    });
  }

  it("the selection box follows what is left after the crop", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.6));
    const p = await page.evaluate(() => {
      const engine = window.chrisCut.engine as unknown as { clipsAtNow(): { clip: { clip: { id: string } }; placement: { width: number } }[] };
      return engine.clipsAtNow().find((c) => c.clip.clip.id === "pip")!.placement;
    });
    // 1080 px wide × (1 − 0.2 − 0.15) = 702 px.
    expect(p.width).toBeCloseTo(702, 0);
  });

  const pip = () =>
    page.evaluate(() => {
      const c = window.chrisCut.store.project.clips.find((c) => c.id === "pip")!;
      return { crop: c.crop!, x: c.transform?.x ?? 540, y: c.transform?.y ?? 960 };
    });
  const center = async (sel: string) => {
    const b = (await page.locator(sel).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  it("crop mode on the preview: a handle crops, Esc puts it back", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.6));
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "pip" }));
    await page.locator("button.crop-on-preview").click();
    await expect.poll(() => page.locator(".crop-box").isVisible()).toBe(true);
    expect(await page.evaluate(() => (window.chrisCut.engine as unknown as { cropGhost: string | null }).cropGhost)).toBe("pip");
    // The dashed frame is the whole picture: wider than what is left.
    const full = (await page.locator(".crop-full").boundingBox())!;
    const box = (await page.locator(".crop-box").boundingBox())!;
    expect(full.width).toBeGreaterThan(box.width * 1.3);

    const r = await center(".crop-box .r");
    await page.mouse.move(r.x, r.y);
    await page.mouse.down();
    await page.mouse.move(r.x - 30, r.y, { steps: 4 });
    await page.mouse.up();
    const after = await pip();
    expect(after.crop.right).toBeGreaterThan(0.2);
    expect(after.crop.left).toBe(0.2);

    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator(".crop-box").isVisible()).toBe(false);
    expect((await pip()).crop.right).toBe(0.15);
    expect(await page.evaluate(() => (window.chrisCut.engine as unknown as { cropGhost: string | null }).cropGhost)).toBeNull();
    // Esc only leaves crop mode: the clip stays selected.
    expect(await page.evaluate(() => (window.chrisCut.store as unknown as { selection: unknown }).selection)).toEqual({ kind: "clip", id: "pip" });
  });

  it("crop mode: dragging the picture moves it under the crop; Enter keeps it; one undo", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.6));
    const before = await pip();
    const c = await center(".sel-box:visible");
    await page.mouse.dblclick(c.x, c.y);
    await expect.poll(() => page.locator(".crop-box").isVisible()).toBe(true);
    const box0 = (await page.locator(".crop-box").boundingBox())!;
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x + 400, c.y, { steps: 6 });
    await page.mouse.up();
    const after = await pip();
    // Stops where the picture's left edge meets the crop: all of the left crop moves to the right.
    expect(after.crop.left).toBeCloseTo(0, 3);
    expect(after.crop.right).toBeCloseTo(0.35, 3);
    expect(after.crop.top + after.crop.bottom).toBeCloseTo(before.crop.top + before.crop.bottom, 3);
    expect(after.x).toBeGreaterThan(before.x + 100);
    // The crop frame itself stays put on screen.
    const box1 = (await page.locator(".crop-box").boundingBox())!;
    expect(Math.abs(box1.x - box0.x)).toBeLessThan(3);
    expect(Math.abs(box1.width - box0.width)).toBeLessThan(3);

    await page.keyboard.press("Enter");
    await expect.poll(() => page.locator(".crop-box").isVisible()).toBe(false);
    expect((await pip()).crop.left).toBeCloseTo(0, 3);
    await page.keyboard.press("Control+z");
    await expect.poll(pip).toEqual(before);
  });

  it("crop mode: a click outside the picture ends it", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "pip" }));
    await page.locator("button.crop-on-preview").click();
    await expect.poll(() => page.locator(".crop-box").isVisible()).toBe(true);
    const o = (await page.locator("#overlay").boundingBox())!;
    await page.mouse.click(o.x + 6, o.y + 6);
    await expect.poll(() => page.locator(".crop-box").isVisible()).toBe(false);
  });

  it("edits the crop from the inspector: edges grouped (Top · Bottom, Left · Right), the soft edge by dragging its text", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "pip" }));
    const sec = page.locator("section.crop-sec");
    // Two rows of two values, and one stopwatch for the whole crop.
    await expect.poll(() => sec.locator(".prow").count()).toBe(2);
    expect(await sec.locator(".kf.watch").count()).toBe(1);
    const lr = sec.locator(".prow").nth(1).locator(".sc-in");
    await lr.nth(1).click();
    await lr.nth(1).fill("25");
    await lr.nth(1).press("Enter");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "pip")!.crop?.right)).toBe(0.25);
    await page.keyboard.press("Control+z");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "pip")!.crop?.right)).toBe(0.15);
    // Soft edge: dragging the text 20 px to the right adds 20 (from 30).
    // The inspector scrolls: the field is at its bottom edge, and below it where the fonts make the panel taller.
    await sec.locator(".drag-text").scrollIntoViewIfNeeded();
    const ft = (await sec.locator(".drag-text").boundingBox())!;
    await page.mouse.move(ft.x + 10, ft.y + ft.height / 2);
    await page.mouse.down();
    await page.mouse.move(ft.x + 20, ft.y + ft.height / 2, { steps: 2 });
    await page.mouse.move(ft.x + 30, ft.y + ft.height / 2, { steps: 2 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "pip")!.crop?.feather)).toBe(50);
    await page.locator("button.crop-reset").click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "pip")!.crop)).toBeUndefined();
    await page.keyboard.press("Control+z");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "pip")!.crop?.left)).toBe(0.2);
    await page.keyboard.press("Control+z");
  });

  it("one stopwatch for the crop: it keys every edge; a later change keys them all again at that time", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.3));
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "pip" }));
    const sec = page.locator("section.crop-sec");
    await sec.locator(".kf.watch").click();
    const kf = () =>
      page.evaluate(() => {
        const c = window.chrisCut.store.project.clips.find((c) => c.id === "pip")!;
        return (["cropLeft", "cropTop", "cropRight", "cropBottom"] as const).map((p) => c.keyframes?.[p]?.map((k) => k.v) ?? []);
      });
    await expect.poll(kf).toEqual([[0.2], [0.1], [0.15], [0.2]]);
    await page.evaluate(() => window.chrisCut.seek(1.2));
    const right = sec.locator(".prow").nth(1).locator(".sc-in").nth(1);
    await right.click();
    await right.fill("40");
    await right.press("Enter");
    await expect.poll(kf).toEqual([
      [0.2, 0.2],
      [0.1, 0.1],
      [0.15, 0.4],
      [0.2, 0.2],
    ]);
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
