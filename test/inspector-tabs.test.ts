/**
 * The clip inspector in three tabs (Image · Effects · Audio; docs/PLAN-INSPECTOR-TABS.md):
 * which tabs a clip gets, the remembered tab, the jump to Effects for a transition,
 * the counts of what is on, the keyframe buttons, the speed presets, delete and the folds.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { ffmpegPath } from "../src/core/ffmpeg.js";
import { saveProject } from "../src/core/project-io.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir, inspTab } from "./helpers.js";

describe("clip inspector tabs", () => {
  let dir: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  const select = (id: string) => page.evaluate((id) => window.chrisCut.store.select({ kind: "clip", id }), id);
  const clip = (id: string) => page.evaluate((id) => window.chrisCut.store.project.clips.find((c) => c.id === id), id);
  const tabs = () => page.locator(".insp-tabs button").evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.tab));
  const pane = () => page.locator(".insp-tab").getAttribute("data-tab");
  const undo = async () => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Control+z");
  };

  beforeAll(async () => {
    dir = await freshDir("inspector-tabs");
    const ff = (...args: string[]) => execFileSync(ffmpegPath(), ["-v", "error", "-y", ...args]);
    ff("-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-shortest", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", path.join(dir, "talk.mp4"));
    ff("-f", "lavfi", "-i", "sine=frequency=220:duration=3", path.join(dir, "tone.wav"));
    ff("-f", "lavfi", "-i", "testsrc2=s=320x180", "-frames:v", "1", path.join(dir, "photo.png"));
    const file = path.join(dir, "Tabs.chris");
    await saveProject(file, {
      format: { aspect: "16:9" },
      assets: [
        { id: "v", type: "video", path: "talk.mp4" },
        { id: "a", type: "audio", path: "tone.wav" },
        { id: "i", type: "image", path: "photo.png" },
      ],
      tracks: [{ id: "t1" }, { id: "t2" }, { id: "t3" }],
      clips: [
        { id: "v1", asset: "v", track: "t1", start: 0, in: 0, out: 1.5 },
        { id: "v2", asset: "v", track: "t1", start: 1.5, in: 1.5, out: 3, transitionIn: { duration: 0.5 } },
        { id: "a1", asset: "a", track: "t3", start: 0, in: 0, out: 3 },
        { id: "i1", asset: "i", track: "t2", start: 0, duration: 2 },
      ],
    });
    srv = await startServer({ projectFile: file, port: 0, log: false });
    for (;;) {
      const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
      if (jobs.every((j) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  });

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  it("a video clip shows three tabs with Image on", async () => {
    await select("v1");
    await expect.poll(tabs).toEqual(["image", "effects", "audio"]);
    expect(await page.locator(".insp-tabs button.on").getAttribute("data-tab")).toBe("image");
    expect(await pane()).toBe("image");
    expect(await page.locator(".insp-tabs button").allTextContents()).toEqual([t("inspector.tabImage"), t("inspector.tabEffects"), t("inspector.tabAudio")]);
  });

  it("the chosen tab swaps the pane and survives selecting another video clip", async () => {
    await select("v1");
    await inspTab(page, "effects");
    expect(await page.locator(".insp-tab .tr-cards").count()).toBe(1);
    await select("v2");
    await expect.poll(() => page.locator(".insp-head .sub").textContent()).toContain("v2");
    expect(await pane()).toBe("effects");
    await inspTab(page, "image");
  });

  it("an audio clip has no tab bar (only Audio); an image clip has two tabs", async () => {
    await select("a1");
    await expect.poll(pane).toBe("audio");
    expect(await page.locator(".insp-tabs").count()).toBe(0);
    expect(await page.locator('.insp-tab [data-prop="volume"]').count()).toBe(1);
    await select("i1");
    await expect.poll(tabs).toEqual(["image", "effects"]);
    expect(await pane()).toBe("image");
  });

  it("selecting a transition opens Effects", async () => {
    await select("v1");
    await inspTab(page, "image");
    await page.evaluate(() => window.chrisCut.store.select({ kind: "transition", clipId: "v2", side: "in" }));
    await expect.poll(pane).toBe("effects");
    await select("v1");
    await inspTab(page, "image");
  });

  it("turning chroma key on shows a count on the Effects tab; off removes it", async () => {
    await select("v1");
    const count = page.locator('.insp-tabs button[data-tab="effects"] .tab-count');
    expect(await count.count()).toBe(0);
    await inspTab(page, "effects");
    await page.locator('[data-act="chroma-toggle"]').check();
    await expect.poll(async () => (await clip("v1"))?.chromaKey?.enabled).toBe(true);
    await expect.poll(() => count.textContent()).toBe("1");
    expect(await page.locator(".chroma-sec.on .fx-body .swatch[data-color]").count()).toBe(3);
    await page.locator('[data-act="chroma-toggle"]').uncheck();
    await expect.poll(async () => (await clip("v1"))?.chromaKey?.enabled).toBe(false);
    await expect.poll(() => count.count()).toBe(0);
    expect(await page.locator(".chroma-sec .fx-body").count()).toBe(0);
    await inspTab(page, "image");
  });

  it("an idle Motion row has one keyframe button; animated, four", async () => {
    await select("v1");
    const row = page.locator('.insp [data-prop="scale"]');
    await expect.poll(() => row.locator(".kf").count()).toBe(1);
    await row.locator(".kf.watch").click();
    await expect.poll(async () => (await clip("v1"))?.keyframes?.scale?.length).toBe(1);
    await expect.poll(() => row.locator(".kf").count()).toBe(4);
    expect(await row.locator(".kf.dia").count()).toBe(1);
    await undo();
    await expect.poll(() => row.locator(".kf").count()).toBe(1);
  });

  it("the speed presets fold out under the time values and change the speed", async () => {
    await select("v1");
    expect(await page.locator(".insp .speed-presets").count()).toBe(0);
    await page.locator('#inspector [data-act="speed-more"]').click();
    await page.locator('.insp-top .speed-presets button[data-speed="2"]').click();
    await expect.poll(async () => (await clip("v1"))?.speed).toBe(2);
    await expect.poll(() => page.locator('.speed-presets button[data-speed="2"].on').count()).toBe(1);
    await undo();
    await expect.poll(async () => (await clip("v1"))?.speed).toBeUndefined();
    await page.locator('#inspector [data-act="speed-more"]').click();
    await expect.poll(() => page.locator(".insp .speed-presets").count()).toBe(0);
  });

  it("the delete icon removes the clip", async () => {
    await select("i1");
    await page.locator('.insp-head [data-act="delete-clip"]').click();
    await expect.poll(() => clip("i1")).toBeUndefined();
    await undo();
    await expect.poll(async () => (await clip("i1"))?.id).toBe("i1");
  });

  it("the Motion fold hides its rows and shows them again", async () => {
    await select("v1");
    const fold = page.locator('section.fold[data-fold="motion"]');
    await expect.poll(() => fold.locator('[data-prop="xy"]').count()).toBe(1);
    expect(await fold.locator("h3").evaluate((h) => h.firstChild?.textContent)).toBe(t("inspector.motion"));
    await fold.locator(".fold-btn").click();
    await expect.poll(() => fold.locator('[data-prop="xy"]').count()).toBe(0);
    expect(await fold.getAttribute("class")).not.toContain("open");
    await fold.locator(".fold-btn").click();
    await expect.poll(() => fold.locator('[data-prop="xy"]').count()).toBe(1);
    expect(errors).toEqual([]);
  });
});
