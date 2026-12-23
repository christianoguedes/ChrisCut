/**
 * The preview's speed (docs/PLAN-PREVIEW-SPEED-MARKS.md, packages A and B): L / J / K, the
 * transport's chip and its menu, the badge on the picture, in headless Chrome playing for real.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { ffmpegPath, run } from "../src/core/ffmpeg.js";
import { makeSample } from "../examples/make-sample.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { TARJA } from "./fixtures/hf-sequences.js";
import { boxOf, closeTextMode, freshDir, openSequence, openTextMode } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const state = () => page.evaluate(() => window.chrisCut.state());
const chipRate = () => page.locator("#speed").getAttribute("data-rate");
const chipIs = (rate: string) => expect.poll(chipRate).toBe(rate);
const hud = () => page.locator(".speed-hud");
const press = async (key: string, times = 1) => {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
};
/** Timeline seconds per second of wall time while it plays, once the start is over: the best of three windows. */
async function speedOf(expected: number): Promise<number> {
  await page.waitForFunction(() => window.chrisCut.state().playing);
  let best = 0;
  for (let i = 0; i < 3; i++) {
    const v = await page.evaluate(async () => {
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      const from = window.chrisCut.state().time;
      while (window.chrisCut.state().playing && window.chrisCut.state().time < from + 0.3) await frame();
      const t0 = window.chrisCut.state().time;
      const w0 = performance.now();
      while (performance.now() - w0 < 600) await frame();
      return (window.chrisCut.state().time - t0) / ((performance.now() - w0) / 1000);
    });
    if (Math.abs(v - expected) < Math.abs(best - expected)) best = v;
    if (Math.abs(best - expected) < expected * 0.1) break;
  }
  return best;
}
/** The base clip's element: the one with sound that plays now. */
const audible = () =>
  page.evaluate(() => {
    const v = [...document.querySelectorAll<HTMLVideoElement>("#media video")].find((e) => !e.paused && !e.muted);
    return v ? { rate: v.playbackRate, volume: v.volume } : null;
  });

beforeAll(async () => {
  const dir = await freshDir("preview-speed-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: true });
  const anim = path.join(dir, "proj", "animacoes", "tarja");
  await mkdir(anim, { recursive: true });
  await copyFile(createRequire(import.meta.url).resolve("gsap/dist/gsap.min.js"), path.join(anim, "gsap.min.js"));
  await writeFile(path.join(anim, "index.html"), TARJA);
  await run(ffmpegPath(), ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=880:duration=1.2", path.join(anim, "whoosh.mp3")]);
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false });
  for (;;) {
    const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
    if (jobs.every((j) => j.status === "done")) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(`${m.text()} ${m.location().url}`));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

beforeEach(async () => {
  await page.evaluate(() => window.chrisCut.seek(0));
  await page.waitForFunction(() => document.getElementById("speed")!.dataset.rate === "0");
});

describe("L, J and K", () => {
  it("U1, U2: L plays at 1×, then 1.5×: the chip lights up and the picture shows it", async () => {
    await press("l");
    await chipIs("1");
    expect((await state()).playing).toBe(true);
    expect(await hud().isVisible()).toBe(false);
    await press("l");
    await chipIs("1.5");
    expect(await page.locator("#speed").getAttribute("class")).toContain("on");
    expect(await hud().isVisible()).toBe(true);
    expect(await hud().textContent()).toBe("1.5×");
    expect((await state()).rate).toBe(1.5);
  });

  it("U3: 4× is the fastest", async () => {
    await press("l", 6);
    await chipIs("4");
    await press("l");
    expect(await chipRate()).toBe("4");
  });

  it("U4: at 2× the timeline runs twice as fast", async () => {
    await press("l", 3);
    await chipIs("2");
    const v = await speedOf(2);
    expect(v).toBeGreaterThan(1.7);
    expect(v).toBeLessThan(2.3);
  });

  it("U5: at 4× it runs four times as fast, with its sound", async () => {
    await press("l", 6);
    await chipIs("4");
    await expect.poll(async () => Math.abs(((await audible())?.rate ?? 0) - 4)).toBeLessThan(0.2);
    // On the clip's very first instant its fade in is still at 0.
    await expect.poll(async () => (await audible())?.volume ?? 0).toBeGreaterThan(0);
    await page.evaluate(() => window.chrisCut.seek(0));
    await press("l", 6);
    const v = await speedOf(4);
    expect(v).toBeGreaterThan(3.3);
    expect(v).toBeLessThan(4.6);
  });

  it("U6, U7: J goes a step slower, and from 1× it pauses", async () => {
    await press("l", 5);
    await chipIs("3");
    await press("j");
    await chipIs("2.5");
    expect((await state()).playing).toBe(true);
    await press("j", 3);
    await chipIs("1");
    await press("j");
    await chipIs("0");
    expect((await state()).playing).toBe(false);
    expect(await page.locator("#speed").textContent()).toBe("1×");
  });

  it("U8, U9: J from pause plays backwards; L stops it on a frame", async () => {
    await page.evaluate(() => window.chrisCut.seek(8));
    const playIcon = await page.locator("#play").innerHTML();
    await press("j");
    await chipIs("-1");
    await expect.poll(async () => (await state()).time).toBeLessThan(7.8);
    expect(await page.locator("#play").innerHTML()).not.toBe(playIcon);
    expect(await hud().getAttribute("class")).toContain("rev");
    await press("j");
    await chipIs("-2");
    expect(await hud().isVisible()).toBe(true);
    await press("l", 2);
    await chipIs("0");
    const t = (await state()).time;
    expect(Math.abs(t * 30 - Math.round(t * 30))).toBeLessThan(1e-6);
  });

  it("U10, U11: any stop goes back to 1×, for the elements too", async () => {
    await press("l", 4);
    await chipIs("2.5");
    await press("k");
    await chipIs("0");
    await press("Space");
    await chipIs("1");
    // The elements follow on the next frame: until then the one that was playing still has the old rate.
    await expect.poll(async () => Math.abs(((await audible())?.rate ?? 0) - 1)).toBeLessThan(0.06);
    await press("l", 4);
    await chipIs("3");
    await press("Space");
    await chipIs("0");
    await press("Space");
    await chipIs("1");
  });

  it("a pause right after Play, before anything runs, stays where Play was pressed (at 4× too)", async () => {
    await page.evaluate(() => window.chrisCut.seek(1));
    const at = await page.evaluate(() => {
      const engine = window.chrisCut.engine as unknown as { play(): void; pause(): void; setRate(rate: number): void; readonly time: number };
      engine.play();
      engine.setRate(4);
      // No frame runs meanwhile, so the clock is still held.
      const from = performance.now();
      while (performance.now() - from < 200);
      engine.pause();
      return engine.time;
    });
    expect(at).toBeCloseTo(1, 3);
  });

  it("U13: it stops at the end, and Play starts over at 1×", async () => {
    const { duration } = await state();
    await page.evaluate((t) => window.chrisCut.seek(t), duration - 2);
    await press("l", 6);
    await chipIs("0");
    const st = await state();
    expect(st.playing).toBe(false);
    expect(st.time).toBeCloseTo(duration, 2);
    await press("Space");
    await chipIs("1");
    expect((await state()).time).toBeLessThan(duration - 1);
  });
});

describe("the chip, the Play button and the other ways to stop", () => {
  it("U12: the menu plays at a speed, from pause too, and marks the one on", async () => {
    const pickRate = (label: string) => page.locator(".ctx-menu .ctx-item", { hasText: label });
    await page.click("#speed");
    expect(await page.locator(".ctx-menu .ctx-label").allTextContents()).toEqual(["1×", "1.5×", "2×", "2.5×", "3×", "4×"]);
    // Above the chip, whole on screen.
    const [menu, chip] = await page.evaluate(() => [".ctx-menu", "#speed"].map((s) => document.querySelector(s)!.getBoundingClientRect().toJSON() as DOMRect));
    expect(menu!.bottom).toBeLessThanOrEqual(chip!.top);
    await pickRate("2×").click();
    await chipIs("2");
    expect((await state()).playing).toBe(true);
    await page.click("#speed");
    expect(await pickRate("2×").locator("svg").count()).toBe(1);
    expect(await pickRate("4×").locator("svg").count()).toBe(0);
    await page.keyboard.press("Escape");
  });

  it("U14: the Play button stops the backwards playback for good", async () => {
    await page.evaluate(() => window.chrisCut.seek(8));
    await press("j", 2);
    await chipIs("-2");
    const pause = await page.locator("#play").innerHTML();
    await page.click("#play");
    await chipIs("0");
    expect(await page.locator("#play").innerHTML()).not.toBe(pause);
    const times = await page.evaluate(async () => {
      const out: number[] = [];
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        out.push(window.chrisCut.state().time);
      }
      return out;
    });
    expect(new Set(times).size).toBe(1);
  });

  it("U15: marking a frame stops it", async () => {
    await press("l", 3);
    await chipIs("2");
    await press("p");
    await page.locator("dialog.mk-dlg").waitFor();
    expect((await state()).playing).toBe(false);
    await chipIs("0");
    await page.locator('dialog.mk-dlg [data-act="cancel"]').click();
    await expect.poll(() => page.locator("dialog.mk-dlg").count()).toBe(0);
  });

  it("U17: in Text mode the badge on the picture shows it", async () => {
    await openTextMode(page);
    // On the picture (its handles are over it): the keys go to the player, not to the text.
    const pic = await boxOf(page, "#textMode #preview");
    await page.mouse.click(pic.x + pic.width / 2, pic.y + pic.height / 2);
    await press("l", 2);
    await chipIs("1.5");
    expect(await page.locator("#textMode .speed-hud").isVisible()).toBe(true);
    expect(await page.locator("#textMode .speed-hud").textContent()).toBe("1.5×");
    await press("k");
    await chipIs("0");
    await closeTextMode(page);
  });

  it("U16: the sequence editor has its own playback: no chip there", async () => {
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({
        ...p,
        assets: [...p.assets, { id: "tarja", type: "hyperframes", path: "animacoes/tarja/index.html", name: "tarja" }],
        tracks: [...p.tracks, { id: "v4", name: "Tarja", hidden: false, muted: false, locked: false }],
        clips: [...p.clips, { id: "hf1", asset: "tarja", track: "v4", start: 0, in: 0, out: 3 }],
      } as typeof p);
    });
    await page.locator('[data-clip="hf1"]').waitFor();
    expect(await page.locator("#speed").isVisible()).toBe(true);
    await openSequence(page, "hf1");
    expect(await page.locator("#speed").isVisible()).toBe(false);
    await page.evaluate(() => window.chrisCut.sequence.close());
    await expect.poll(() => page.locator("#speed").isVisible()).toBe(true);
  });

  it("U18: no errors in the page", () => expect(errors).toEqual([]));
});
