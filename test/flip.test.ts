/**
 * Flip (transform.flipH / flipV): the render's filter graph, a real render
 * with a source whose four corners differ (the render alone must show the
 * colours on the mirrored side, so "both wrong the same way" cannot pass),
 * the preview compared with that render, and the inspector's buttons and
 * shortcuts (one undo, reset).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { ffmpegPath } from "../src/core/ffmpeg.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { resolveTimeline } from "../src/core/timeline.js";
import { t } from "../src/i18n/index.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { render } from "../src/render/render.js";
import { parseProject } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { comparePreview } from "./compare.js";
import { freshDir, near, pixelAt } from "./helpers.js";

describe("render plan", () => {
  const graph = (clip: object, o: { cutout?: boolean } = {}) => {
    const p = parseProject({ assets: [{ id: "a", type: "video", path: "w.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "a", track: "v1", start: 0, duration: 2, ...clip }] });
    const media = new Map([["a", { kind: "video", width: 1920, height: 1080, duration: 2, fps: 30, hasAudio: false } as never]]);
    return buildRenderPlan(p, resolveTimeline(p, media), {
      output: "o.mp4",
      inputFor: () => "i.mp4",
      ...(o.cutout ? { cutoutInput: () => ({ file: "m.mkv", start: 0, width: 1920, height: 1080 }) } : {}),
    }).filterGraph;
  };

  it("mirrors first: after the cutout's alphamerge, before the crop", () => {
    const g = graph({ transform: { flipH: true, flipV: true }, crop: { left: 0.2 }, cutout: {} }, { cutout: true });
    expect(g).toContain("hflip,vflip");
    expect(g.indexOf("alphamerge")).toBeLessThan(g.indexOf("hflip"));
    expect(g.indexOf("vflip")).toBeLessThan(g.indexOf("crop=w='iw*0.8'"));
  });

  it("the blurred backdrop is mirrored too", () => {
    const g = graph({ transform: { flipH: true }, backdrop: { blur: 0.5 } });
    // Two chains read the source: the backdrop's and the clip's, each mirrored once.
    expect(g.match(/hflip/g)).toHaveLength(2);
    expect(g.indexOf("hflip")).toBeLessThan(g.indexOf("gblur"));
    expect(g).not.toContain("vflip");
  });

  it("no flip: nothing added to the graph", () => {
    const plain = graph({ crop: { left: 0.2 }, backdrop: { blur: 0.5 } });
    expect(plain).not.toMatch(/[hv]flip/);
    // A flip turned off (absent) and a clip that never had one give the same graph.
    expect(graph({ transform: { flipH: false }, crop: { left: 0.2 }, backdrop: { blur: 0.5 } })).toBe(plain);
  });
});

/** The four corners of the source, and the clip of each case. */
const RED: [number, number, number] = [255, 0, 0];
const GREEN: [number, number, number] = [0, 255, 0];
const BLUE: [number, number, number] = [0, 0, 255];
const YELLOW: [number, number, number] = [255, 255, 0];
const BLACK: [number, number, number] = [0, 0, 0];

describe("flip: render and preview", () => {
  let dir: string;
  let file: string;
  let out: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    dir = await freshDir("flip");
    // 640×360: red top-left, green top-right, blue bottom-left, yellow bottom-right.
    const q = (c: string) => ["-f", "lavfi", "-i", `color=${c}:s=320x180:r=30:d=7`];
    execFileSync(ffmpegPath(), [
      "-v", "error", "-y", ...q("0xff0000"), ...q("0x00ff00"), ...q("0x0000ff"), ...q("0xffff00"),
      "-filter_complex", "[0][1]hstack[t];[2][3]hstack[b];[t][b]vstack[v]", "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(dir, "corners.mp4"),
    ]);
    file = path.join(dir, "Flip.chris");
    const clip = (id: string, start: number, extra: object) => ({ id, asset: "q", track: "v1", start, in: start, out: start + 1, ...extra });
    await saveProject(file, {
      format: { aspect: "9:16", fps: 30 },
      assets: [{ id: "q", type: "video", path: "corners.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [
        clip("h", 0, { transform: { flipH: true } }),
        clip("v", 1, { transform: { flipV: true } }),
        clip("hv", 2, { transform: { flipH: true, flipV: true } }),
        clip("crop", 3, { transform: { flipH: true, scale: 0.8, rotation: 20 }, crop: { left: 0.3, right: 0, top: 0.1, bottom: 0 } }),
        clip("key", 4, { transform: { flipH: true }, chromaKey: { enabled: true, color: "green", similarity: 0.2, blend: 0 } }),
        clip("bd", 5, { transform: { flipH: true }, backdrop: { blur: 0.5 } }),
        clip("cropflat", 6, { transform: { flipH: true }, crop: { left: 0.3, right: 0, top: 0.1, bottom: 0 } }),
      ],
      render: { output: "out/flip.mp4" },
    });
    out = (await render(await loadProject(file))).output;
    srv = await startServer({ projectFile: file, port: 0, log: false });
    for (;;) {
      const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
      if (jobs.every((j) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 240_000);

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  // The picture is 1080 wide (contain), from y 656 to 1264: its quadrants' centres.
  const TL: [number, number] = [270, 810];
  const TR: [number, number] = [810, 810];
  const BL: [number, number] = [270, 1110];

  it("the render shows the colours on the mirrored side", async () => {
    const px = (tt: number, [x, y]: [number, number]) => pixelAt(out, tt + 0.5, x, y);
    expect(near(await px(0, TL), GREEN), "H: top-left shows the top-right").toBe(true);
    expect(near(await px(0, BL), YELLOW)).toBe(true);
    expect(near(await px(1, TL), BLUE), "V: top-left shows the bottom-left").toBe(true);
    expect(near(await px(1, TR), YELLOW)).toBe(true);
    expect(near(await px(2, TL), YELLOW), "both: a half turn").toBe(true);
    expect(near(await px(2, BL), GREEN)).toBe(true);
    // Keyed after the flip: the green half (now on the left) is gone, the red one shows on the right.
    expect(near(await px(4, TL), BLACK), "key: the green, now top-left, is keyed out").toBe(true);
    expect(near(await px(4, TR), RED)).toBe(true);
    // The blurred backdrop is mirrored too: its top-left is the file's top-right.
    expect(near(await pixelAt(out, 5.5, 100, 100), GREEN, 60), "backdrop mirrored").toBe(true);
  });

  it("the crop's left edge is the left edge of what is seen", async () => {
    // Mirrored top row: green then red. 30% off the left of what is seen: the left 324 px are gone,
    // green shows from there to the middle, red after it.
    expect(near(await pixelAt(out, 6.5, 200, 810), BLACK), "cropped").toBe(true);
    expect(near(await pixelAt(out, 6.5, 420, 810), GREEN)).toBe(true);
    expect(near(await pixelAt(out, 6.5, 800, 810), RED)).toBe(true);
  });

  for (const tt of [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5]) {
    it(`preview matches the render at ${tt} s`, async () => {
      const r = await comparePreview(page, out, tt, path.join(dir, `preview-${tt}.png`));
      console.log(`flip t=${tt}: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}%`);
      // The blurred backdrop of these fully saturated colours differs a little everywhere (mean ≈ 10, measured the
      // same without the flip: the blur's own difference); the places, the part that matters here, are in `bad`.
      expect(r.mean).toBeLessThan(tt === 5.5 ? 12 : 9);
      expect(r.bad).toBeLessThan(0.08);
    });
  }

  describe("inspector and shortcuts", () => {
    const select = (id: string) => page.evaluate((id) => window.chrisCut.store.select({ kind: "clip", id }), id);
    const transform = (id: string) => page.evaluate((id) => window.chrisCut.store.project.clips.find((c) => c.id === id)!.transform, id);
    const crop = (id: string) => page.evaluate((id) => window.chrisCut.store.project.clips.find((c) => c.id === id)!.crop, id);
    const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    it("the two buttons write flipH / flipV and show their state; one Ctrl+Z undoes each", async () => {
      await select("v");
      const h = page.locator('[data-act="flip-h"]');
      const v = page.locator('[data-act="flip-v"]');
      await expect.poll(() => h.count()).toBe(1);
      expect(await h.getAttribute("data-tip")).toBe(t("inspector.flipH"));
      expect(await h.getAttribute("data-key")).toBe("Shift+H");
      expect(await h.getAttribute("aria-pressed")).toBe("false");
      expect(await v.getAttribute("aria-pressed")).toBe("true");
      await h.click();
      await expect.poll(async () => (await transform("v")).flipH).toBe(true);
      await expect.poll(() => page.locator('[data-act="flip-h"]').getAttribute("aria-pressed")).toBe("true");
      await page.locator('[data-act="flip-v"]').click();
      await expect.poll(async () => (await transform("v")).flipV).toBeUndefined();
      await blur();
      await page.keyboard.press("Control+z");
      await expect.poll(async () => (await transform("v")).flipV).toBe(true);
      await page.keyboard.press("Control+z");
      await expect.poll(async () => (await transform("v")).flipH).toBeUndefined();
    });

    it("Shift + H and Shift + V flip the selected clip (Shift + V is not the select tool's V); the crop follows", async () => {
      await select("crop");
      await blur();
      await page.keyboard.press("Shift+H");
      await expect.poll(async () => (await transform("crop")).flipH).toBeUndefined();
      expect(await crop("crop")).toMatchObject({ left: 0, right: 0.3 });
      await page.keyboard.press("Shift+V");
      await expect.poll(async () => (await transform("crop")).flipV).toBe(true);
      expect(await crop("crop")).toMatchObject({ top: 0, bottom: 0.1 });
      await page.keyboard.press("Control+z");
      await page.keyboard.press("Control+z");
      await expect.poll(() => crop("crop")).toMatchObject({ left: 0.3, right: 0, top: 0.1, bottom: 0 });
      expect((await transform("crop")).flipH).toBe(true);
    });

    it("the Motion reset clears both flips", async () => {
      await select("hv");
      await page.locator('section.fold[data-fold="motion"] .fold-head [data-icon="refresh"]').click();
      await expect.poll(async () => {
        const tr = await transform("hv");
        return [tr.flipH ?? false, tr.flipV ?? false];
      }).toEqual([false, false]);
      await blur();
      await page.keyboard.press("Control+z");
      await expect.poll(async () => (await transform("hv")).flipV).toBe(true);
    });

    it("no clip selected: Shift + H does nothing", async () => {
      await page.evaluate(() => window.chrisCut.store.select(null));
      const before = await page.evaluate(() => JSON.stringify(window.chrisCut.store.project.clips));
      await page.keyboard.press("Shift+H");
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => JSON.stringify(window.chrisCut.store.project.clips))).toBe(before);
    });
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
