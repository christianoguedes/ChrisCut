/**
 * The preview draws only when something changed (work is counted, never
 * milliseconds):
 *
 * - paused with nothing changing, no frame is composed and no texture is
 *   uploaded, with or without a clip selected (its handles on screen);
 * - a seek while paused ends on the right picture after a few frames;
 * - a drag on the preview is one edit and one draw per animation frame, and
 *   copies only the clip it moves, never the project;
 * - playing composes about once per animation frame and uploads a video only
 *   when it has a new frame.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";

/** The page's window as this file uses it: the automation hook (web/src/main.ts) and a few notes of its own. */
interface W {
  chrisCut: {
    perf: { counters(): Record<string, number>; reset(): void };
    engine: { seek(t: number): void; play(): void; pause(): void; ready(): Promise<void>; time: number; displayScale: number; hqWhenPaused: boolean };
    seek(t: number): Promise<void>;
    state(): { time: number; clips: number; playing: boolean };
    store: { project: Project; select(sel: unknown): void; on(fn: (reason: string) => void): () => void };
  };
  clones: number;
  transients: number;
}

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const work = async () => {
  const c = await page.evaluate(() => (window as unknown as W).chrisCut.perf.counters());
  return { draws: c["engine.draw"] ?? 0, uploads: c["engine.upload"] ?? 0 };
};
const reset = () => page.evaluate(() => (window as unknown as W).chrisCut.perf.reset());
/** The preview's pixels as they are in the canvas now. */
const picture = () => page.evaluate(() => document.querySelector<HTMLCanvasElement>("#preview")!.toDataURL());
const clip = (id: string) => page.evaluate((id) => (window as unknown as W).chrisCut.store.project.clips.find((c) => c.id === id)!, id);
/** Seeks, waits for the exact frame and for the original file to take over ("HQ when paused"). */
async function rest(t: number): Promise<void> {
  await page.evaluate((t) => (window as unknown as W).chrisCut.seek(t), t);
  await page.waitForTimeout(900);
}

beforeAll(async () => {
  const dir = await freshDir("perf-engine");
  const file = await makeSample(dir, { long: false });
  srv = await startServer({ projectFile: file, port: 0, log: false });
  // Wait for the preview copies, so the preview plays them as it would for a person.
  for (;;) {
    const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
    if (jobs.every((j) => j.status === "done")) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const w = window as unknown as W;
    w.clones = 0;
    const clone = window.structuredClone;
    window.structuredClone = ((v: unknown, o?: StructuredSerializeOptions) => {
      // A whole project (or anything as big) copied: what a drag must never do.
      if (v && typeof v === "object" && ("clips" in v || "subtitles" in v)) w.clones++;
      return clone(v, o);
    }) as typeof structuredClone;
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => (window as unknown as W).chrisCut?.state().clips > 0);
  await page.evaluate(() => {
    const w = window as unknown as W;
    w.transients = 0;
    w.chrisCut.store.on((reason) => {
      if (reason === "transient") w.transients++;
    });
  });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("the preview draws only when something changed", () => {
  it("paused and idle: nothing is composed, nothing is uploaded", async () => {
    await rest(1.5);
    await reset();
    await page.waitForTimeout(1000);
    expect(await work()).toEqual({ draws: 0, uploads: 0 });
  });

  it("the same with a clip selected: its handles are on screen and cost nothing", async () => {
    await page.evaluate(() => (window as unknown as W).chrisCut.store.select({ kind: "clip", id: "c3" }));
    await expect.poll(() => page.locator("#overlay > .handles > .sel-box").evaluate((n) => getComputedStyle(n).display)).toBe("block");
    await page.waitForTimeout(300);
    await reset();
    await page.waitForTimeout(1000);
    expect(await work()).toEqual({ draws: 0, uploads: 0 });
    // The box is where the clip is drawn.
    const box = (await page.locator("#overlay > .handles > .sel-box").boundingBox())!;
    const cv = (await page.locator("#preview").boundingBox())!;
    const k = await page.evaluate(() => (window as unknown as W).chrisCut.engine.displayScale);
    expect(k).toBeCloseTo(cv.width / 1080, 3);
    const c3 = await clip("c3");
    expect(box.y + box.height / 2 - cv.y).toBeCloseTo(c3.transform.y! * k, 0);
    await page.evaluate(() => (window as unknown as W).chrisCut.store.select(null));
    await expect.poll(() => page.locator("#overlay > .handles > .sel-box").evaluate((n) => getComputedStyle(n).display)).toBe("none");
  });

  it("a seek while paused shows the right frame after a few draws, also when the decoder is late", async () => {
    await rest(0.5);
    const before = await picture();
    await reset();
    // As a click on the ruler does it: nobody waits for the frame.
    await page.evaluate(() => (window as unknown as W).chrisCut.engine.seek(2.6));
    await page.waitForTimeout(1200);
    const { draws, uploads } = await work();
    const shown = await picture();
    expect(shown).not.toBe(before);
    // The seek itself, the frame landing (proxy), the original taking over: a handful of frames, then nothing.
    expect(draws).toBeGreaterThan(0);
    expect(draws).toBeLessThanOrEqual(16);
    expect(uploads).toBeLessThanOrEqual(32);
    await reset();
    await page.waitForTimeout(500);
    expect(await work()).toEqual({ draws: 0, uploads: 0 });
    // What is on screen is the frame of that instant: asking for it again, waiting and uploading everything changes nothing.
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(2.6));
    expect(await picture()).toBe(shown);

    // The same without the original taking over (the preview copy alone).
    await page.evaluate(() => ((window as unknown as W).chrisCut.engine.hqWhenPaused = false));
    await page.evaluate(() => (window as unknown as W).chrisCut.engine.seek(1.2));
    await page.waitForTimeout(700);
    const proxy = await picture();
    expect(proxy).not.toBe(shown);
    await reset();
    await page.waitForTimeout(400);
    expect(await work()).toEqual({ draws: 0, uploads: 0 });
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(1.2));
    expect(await picture()).toBe(proxy);
    await page.evaluate(() => ((window as unknown as W).chrisCut.engine.hqWhenPaused = true));
  });

  it("scrubbing: no seek in flight is restarted, the picture never goes empty, and it ends on the frame of the last position", async () => {
    await rest(0.5);
    await reset();
    const seen = await page.evaluate(async () => {
      const e = (window as unknown as W).chrisCut.engine;
      // Seeks started while the element was still seeking (what a scrub must not do).
      let restarted = 0;
      const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime")!;
      Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
        configurable: true,
        get: time.get,
        set(this: HTMLMediaElement, v: number) {
          if (this.seeking) restarted++;
          time.set!.call(this, v);
        },
      });
      const cv = document.querySelector<HTMLCanvasElement>("#preview")!;
      const gl = cv.getContext("webgl2")!;
      const px = new Uint8Array(4);
      // The base clip fills the frame: its corner is never the background (black) while it is on screen.
      const filled = () => (gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px), px[0] + px[1] + px[2] > 0);
      const start = filled();
      let empty = 0;
      // Within the first clip, back and forth, faster than the frames can land.
      for (let i = 1; i <= 40; i++) {
        e.seek(0.5 + ((i * 7) % 40) * 0.035);
        await new Promise((r) => requestAnimationFrame(r));
        if (!filled()) empty++;
      }
      e.seek(1.9);
      await new Promise((r) => setTimeout(r, 1000));
      Object.defineProperty(HTMLMediaElement.prototype, "currentTime", time);
      return { restarted, empty, start };
    });
    expect(seen).toEqual({ restarted: 0, empty: 0, start: true });
    const { draws } = await work();
    // One draw per step at most, plus the frames landing after it.
    expect(draws).toBeGreaterThan(0);
    expect(draws).toBeLessThanOrEqual(41 + 16);
    const shown = await picture();
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(1.9));
    expect(await picture()).toBe(shown);
  });

  it("a drag on the preview: one edit and one draw per frame, the project is never copied", async () => {
    await rest(1.2);
    await page.evaluate(() => (window as unknown as W).chrisCut.store.select({ kind: "clip", id: "c3" }));
    const cv = (await page.locator("#preview").boundingBox())!;
    const k = await page.evaluate(() => (window as unknown as W).chrisCut.engine.displayScale);
    const c3 = await clip("c3");
    // On the b-roll (v2, above the base clip), at its center.
    const x0 = cv.x + (c3.transform.x ?? 540) * k;
    const y0 = cv.y + c3.transform.y! * k;
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as unknown as W).chrisCut.state())).toMatchObject({ playing: false });
    await reset();
    await page.evaluate(() => {
      const w = window as unknown as W;
      w.clones = 0;
      w.transients = 0;
    });
    for (let i = 1; i <= 20; i++) {
      await page.mouse.move(x0 + i * 3, y0 + i * 2);
      await page.waitForTimeout(20);
    }
    const during = await work();
    const counted = await page.evaluate(() => ({ clones: (window as unknown as W).clones, transients: (window as unknown as W).transients }));
    await page.mouse.up();
    expect(counted.clones).toBe(0);
    expect(counted.transients).toBeGreaterThan(0);
    expect(counted.transients).toBeLessThanOrEqual(20);
    expect(during.draws).toBeGreaterThan(0);
    expect(during.draws).toBeLessThanOrEqual(22);
    // The video's frame did not change: the picture moved without a new upload.
    expect(during.uploads).toBe(0);
    // The clip went where the pointer went (60 px right, 40 px down on screen), in one undo step.
    const moved = await clip("c3");
    expect(moved.transform.x).toBe(Math.round((c3.transform.x ?? 540) + 60 / k));
    expect(moved.transform.y).toBe(Math.round(c3.transform.y! + 40 / k));
    expect(await page.evaluate(() => (window as unknown as W).clones)).toBe(0);
  });

  it("many pointer moves within one frame make one edit; the release applies the last position exactly", async () => {
    const cv = (await page.locator("#preview").boundingBox())!;
    const k = await page.evaluate(() => (window as unknown as W).chrisCut.engine.displayScale);
    const c3 = await clip("c3");
    const x0 = cv.x + c3.transform.x! * k;
    const y0 = cv.y + c3.transform.y! * k;
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.waitForTimeout(100);
    await reset();
    const transients = await page.evaluate(
      ({ x0, y0 }) => {
        const w = window as unknown as W;
        w.transients = 0;
        const layer = document.querySelector(".handles")!;
        // Twelve moves before the browser draws once (a fast mouse, a slow frame).
        for (let i = 1; i <= 12; i++) layer.dispatchEvent(new PointerEvent("pointermove", { clientX: x0 - i * 2, clientY: y0, bubbles: true }));
        return w.transients;
      },
      { x0, y0 },
    );
    expect(transients).toBe(1);
    await page.mouse.move(x0 - 30, y0 + 10);
    await page.mouse.up();
    const moved = await clip("c3");
    expect(moved.transform.x).toBe(Math.round(c3.transform.x! - 30 / k));
    expect(moved.transform.y).toBe(Math.round(c3.transform.y! + 10 / k));
    expect((await work()).draws).toBeLessThanOrEqual(6);
    await page.evaluate(() => (window as unknown as W).chrisCut.store.select(null));
  });

  it("dragging the captions on the preview changes their look alone: clips and captions keep their objects, nothing is copied", async () => {
    await rest(0.5);
    const sub = (await page.locator("#overlay .subtitle").first().boundingBox())!;
    const k = await page.evaluate(() => (window as unknown as W).chrisCut.engine.displayScale);
    const x0 = sub.x + sub.width / 2;
    const y0 = sub.y + sub.height / 2;
    const before = await page.evaluate(() => {
      const w = window as unknown as W & { kept: { clips: unknown; items: unknown; same: boolean } };
      const p = w.chrisCut.store.project;
      w.kept = { clips: p.clips, items: p.subtitles.items, same: true };
      w.chrisCut.store.on((reason) => {
        const q = w.chrisCut.store.project;
        if (reason === "transient" && (q.clips !== w.kept.clips || q.subtitles.items !== w.kept.items)) w.kept.same = false;
      });
      return p.subtitles.style;
    });
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.waitForTimeout(100);
    await page.evaluate(() => {
      const w = window as unknown as W;
      w.clones = 0;
      w.transients = 0;
    });
    for (let i = 1; i <= 10; i++) {
      await page.mouse.move(x0 + i * 2, y0 - i * 4);
      await page.waitForTimeout(20);
    }
    const during = await page.evaluate(() => {
      const w = window as unknown as W & { kept: { same: boolean } };
      return { clones: w.clones, transients: w.transients, same: w.kept.same };
    });
    await page.mouse.up();
    expect(during.clones).toBe(0);
    expect(during.transients).toBeGreaterThan(0);
    expect(during.transients).toBeLessThanOrEqual(10);
    expect(during.same).toBe(true);
    const after = await page.evaluate(() => (window as unknown as W).chrisCut.store.project.subtitles.style);
    expect(after.x).toBe(Math.round((before.x ?? 540) + 20 / k));
    expect(after.y).toBe(Math.round((before.y ?? 1920 * 0.8) - 40 / k));
    expect({ ...after, x: undefined, y: undefined }).toEqual({ ...before, x: undefined, y: undefined });
    // The caption's box follows it (the handles redraw when its node moves, with no loop running).
    await expect
      .poll(() =>
        page.evaluate(() => {
          const node = [...document.querySelectorAll<HTMLElement>("#overlay .subtitle")].find((n) => n.style.visibility !== "hidden")!;
          const s = (node.querySelector(".line") ?? node).getBoundingClientRect();
          const b = document.querySelector("#overlay > .handles > .sub-box")!.getBoundingClientRect();
          return b.width > 0 && Math.abs(b.x + b.width / 2 - (s.x + s.width / 2)) < 3 && Math.abs(b.y + b.height / 2 - (s.y + s.height / 2)) < 3;
        }),
      )
      .toBe(true);
    await page.evaluate(() => (window as unknown as W).chrisCut.store.select(null));
  });

  it("playing: about one draw per frame, a video uploaded only when it has a new frame", async () => {
    await rest(0);
    const before = await picture();
    await reset();
    await page.evaluate(() => (window as unknown as W).chrisCut.engine.play());
    await page.waitForTimeout(1000);
    const { draws, uploads } = await work();
    const st = await page.evaluate(() => (window as unknown as W).chrisCut.state());
    await page.evaluate(() => (window as unknown as W).chrisCut.engine.pause());
    expect(st.playing).toBe(true);
    expect(st.time).toBeGreaterThan(0.5);
    // One per animation frame (60 a second at most here), never more.
    expect(draws).toBeGreaterThan(10);
    expect(draws).toBeLessThanOrEqual(75);
    // The base video's frames (30 a second) did reach the screen, each uploaded once: never more than one per video per draw.
    expect(uploads).toBeGreaterThan(8);
    expect(uploads).toBeLessThanOrEqual(draws * 2);
    expect(await picture()).not.toBe(before);
    // Paused again: the exact frame, then nothing.
    await page.waitForTimeout(900);
    await reset();
    await page.waitForTimeout(500);
    expect(await work()).toEqual({ draws: 0, uploads: 0 });
  });

  it("resizing the preview area many times in a frame resizes the canvas once", async () => {
    await rest(1.5);
    const sizes = await page.evaluate(async () => {
      const e = (window as unknown as W).chrisCut.engine as unknown as { setDisplaySize(w: number, h: number): void };
      const cv = document.querySelector<HTMLCanvasElement>("#preview")!;
      const stage = document.querySelector("#stage")!.getBoundingClientRect();
      let sets = 0;
      const width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "width")!;
      Object.defineProperty(cv, "width", { configurable: true, get: () => width.get!.call(cv), set: (v) => (sets++, width.set!.call(cv, v)) });
      (window as unknown as W).chrisCut.perf.reset();
      for (let i = 1; i <= 10; i++) e.setDisplaySize(stage.width - 24 - i * 10, stage.height - 24 - i * 10);
      const css = cv.style.width;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const draws = (window as unknown as W).chrisCut.perf.counters()["engine.draw"] ?? 0;
      // Back to the real size.
      e.setDisplaySize(stage.width - 24, stage.height - 24);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      delete (cv as unknown as { width?: number }).width;
      return { sets, draws, css, k: (window as unknown as W).chrisCut.engine.displayScale, w: cv.clientWidth };
    });
    // The CSS size follows at once; the backbuffer once, with the frame that draws it.
    expect(sizes.sets).toBeLessThanOrEqual(2);
    expect(sizes.draws).toBeGreaterThan(0);
    expect(sizes.draws).toBeLessThanOrEqual(3);
    expect(sizes.k).toBeCloseTo(sizes.w / 1080, 6);
  });

  it("no errors on the page", () => {
    expect(errors).toEqual([]);
  });
});
