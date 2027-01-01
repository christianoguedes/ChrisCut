/**
 * "Level volume" in the inspector's Audio tab: the switch measures the clip's
 * file and stores its gain (one undo), the mark shows the gain, the second
 * button levels every clip of the file; the preview's gain goes above 100 %;
 * a measurement that takes time shows how far it is on its mark.
 * The measurements are scripted (no ffmpeg run for them).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { gainLabel, levelGain, type LoudnessMeasure } from "../src/core/loudness.js";
import { t, tn } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir, inspTab } from "./helpers.js";

const MEASURE: Record<string, LoudnessMeasure> = { "fala.mp4": { lufs: -24.3, peak: -12 }, "mudo.mp4": { lufs: null, peak: null }, "longo.mp4": { lufs: -30, peak: -16 } };
/** The long file's measurement: it reports what the test hands it and ends when the test says so. */
const slow: { report?: (fraction: number) => void; end?: () => void } = {};
const GAIN = levelGain(MEASURE["fala.mp4"]);

let srv: RunningServer;
let browser: Browser;
let page: Page;
let asked = 0;
const errors: string[] = [];

const project = () => page.evaluate(() => window.chrisCut.store.project);
const level = async (id: string) => (await project()).clips.find((c) => c.id === id)!.audio.level;
const select = (id: string) => page.evaluate((clip) => window.chrisCut.store.select({ kind: "clip", id: clip }), id);
const row = () => page.locator(".insp-tab[data-tab=audio] .fx.level");

beforeAll(async () => {
  const dir = await freshDir("loudness-ui");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  for (const name of ["fala", "mudo", "longo"]) {
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=c=0x336699:s=320x180:r=30:d=6",
      "-f", "lavfi", "-i", "sine=f=330:d=6:sample_rate=48000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(media, `${name}.mp4`),
    ]);
  }
  const file = path.join(dir, "Volume.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "mudo", type: "video", path: "media/mudo.mp4" },
        { id: "longo", type: "video", path: "media/longo.mp4" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 2 },
        { id: "c2", asset: "fala", track: "v1", start: 2, in: 3, out: 5 },
        { id: "c3", asset: "fala", track: "v1", start: 4, in: 5, out: 6 },
        { id: "m1", asset: "mudo", track: "v1", start: 5, in: 0, out: 2 },
        { id: "l1", asset: "longo", track: "v1", start: 7, in: 0, out: 2 },
      ],
    }),
  );
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    loudnessOf: async (f, _signal, progress) => {
      asked++;
      const name = path.basename(f);
      if (name === "longo.mp4") {
        slow.report = progress;
        await new Promise<void>((done) => (slow.end = done));
      }
      return MEASURE[name];
    },
  });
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

describe("Level volume in the Audio tab", () => {
  it("the switch measures the file and shows the gain the clip got; one undo takes it away", async () => {
    await select("c1");
    await inspTab(page, "audio");
    expect(await row().locator(".fx-label").textContent()).toBe(t("inspector.level"));
    expect(await row().locator('[data-act="level-toggle"]').isChecked()).toBe(false);
    await row().locator('[data-act="level-toggle"]').check();
    await expect.poll(async () => (await level("c1"))?.gain).toBe(GAIN);
    expect(await level("c1")).toEqual({ gain: GAIN, lufs: -24.3 });
    await expect.poll(() => row().locator(".level-gain").textContent()).toBe(gainLabel(GAIN));
    // The tab counts it among what is on.
    expect(await page.locator('.insp-tabs button[data-tab="audio"]').textContent()).toContain("1");
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => await level("c1")).toBeUndefined();
    await page.evaluate(() => window.chrisCut.store.redo());
    await expect.poll(async () => (await level("c1"))?.gain).toBe(GAIN);
  });

  it("levels every clip of the file from one of them, measuring nothing again", async () => {
    const before = asked;
    const all = row().locator('[data-act="level-all"]');
    expect(await all.getAttribute("data-tip")).toBe(tn("inspector.levelAll", 3));
    await all.click();
    await expect.poll(async () => (await project()).clips.map((c) => c.audio.level?.gain)).toEqual([GAIN, GAIN, GAIN, undefined, undefined]);
    // Nothing left to do: the button goes away.
    await expect.poll(() => all.count()).toBe(0);
    expect(asked).toBe(before);
    // One step for the three.
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips.map((c) => c.audio.level?.gain)).toEqual([GAIN, undefined, undefined, undefined, undefined]);
  });

  it("turning it off takes the gain away; a silent file says why it stays off", async () => {
    await row().locator('[data-act="level-toggle"]').uncheck();
    await expect.poll(async () => await level("c1")).toBeUndefined();
    await select("m1");
    await inspTab(page, "audio");
    // (A click, not check(): the switch goes back to off by itself.)
    await row().locator('[data-act="level-toggle"]').click();
    await expect.poll(() => row().locator(".state-badge.error").getAttribute("data-tip")).toBe(t("inspector.levelNothing"));
    expect(await level("m1")).toBeUndefined();
    expect(await row().locator('[data-act="level-toggle"]').isChecked()).toBe(false);
  });

  it("the preview plays a levelled clip above 100 %", async () => {
    await select("c1");
    await inspTab(page, "audio");
    await row().locator('[data-act="level-toggle"]').check();
    await expect.poll(async () => (await level("c1"))?.gain).toBe(GAIN);
    expect(10 ** (GAIN / 20)).toBeGreaterThan(1);
    // Playing inside the clip: its video element is routed through a gain node (an element's own volume stops at 100 %).
    await page.evaluate(() => {
      const w = window as unknown as { __gains: GainNode[] };
      w.__gains = [];
      const make = AudioContext.prototype.createGain;
      AudioContext.prototype.createGain = function (this: AudioContext) {
        const node = make.call(this);
        w.__gains.push(node);
        return node;
      };
    });
    await page.evaluate(() => window.chrisCut.seek(0.5));
    await page.keyboard.press("Space");
    await expect.poll(() => page.evaluate(() => (window as unknown as { __gains: GainNode[] }).__gains.map((g) => g.gain.value))).toEqual([expect.closeTo(10 ** (GAIN / 20), 3)]);
    await page.keyboard.press("Space");
    await page.evaluate(() => window.chrisCut.store.flush());
    expect(errors).toEqual([]);
  });

  it("a measurement that takes time shows how far it is, on the mark alone", async () => {
    await select("l1");
    await inspTab(page, "audio");
    const mark = row().locator(".level-state.working");
    await row().locator('[data-act="level-toggle"]').check();
    await expect.poll(() => mark.getAttribute("data-tip")).toBe(t("inspector.levelMeasuring"));
    await expect.poll(() => typeof slow.report).toBe("function");
    // The number changes in place: the row is the same element, not a new drawing of the inspector.
    await row().evaluate((el) => ((el as HTMLElement).dataset.same = "1"));
    slow.report!(0.372);
    await expect.poll(() => mark.locator("small").textContent()).toBe("37%");
    slow.report!(0.374);
    slow.report!(0.81);
    await expect.poll(() => mark.locator("small").textContent()).toBe("81%");
    expect(await row().getAttribute("data-same")).toBe("1");
    slow.end!();
    const gain = levelGain(MEASURE["longo.mp4"]);
    await expect.poll(async () => (await level("l1"))?.gain).toBe(gain);
    await expect.poll(() => row().locator(".level-gain").textContent()).toBe(gainLabel(gain));
    expect(await mark.count()).toBe(0);
    expect(errors).toEqual([]);
  });
});
