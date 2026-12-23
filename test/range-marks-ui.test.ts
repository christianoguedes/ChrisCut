/**
 * The marked range on the timeline (docs/PLAN-PREVIEW-SPEED-MARKS.md, packages C and D): drawn on
 * the ruler and over the tracks, pulled by the playhead's ears, moved by its brackets, played and
 * exported, in headless Chrome with a real mouse.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { t } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { boxOf, freshDir } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
let original: Project;
let duration = 0;
const errors: string[] = [];
const FRAME = 1 / 30;

type Marks = { in?: number; out?: number };
const view = (): Promise<Marks> =>
  page.evaluate(() => {
    const v = window.chrisCut.store.view;
    return { ...(v.in !== undefined ? { in: v.in } : {}), ...(v.out !== undefined ? { out: v.out } : {}) };
  });
const state = () => page.evaluate(() => window.chrisCut.state());
const seek = (time: number) => page.evaluate((x) => window.chrisCut.seek(x), time);
const count = (selector: string) => page.locator(selector).count();
const chip = () => page.locator("#rangeChip");
const box = (selector: string) => boxOf(page, selector);

/** Marks set with the keys, as a person does. */
async function mark(m: Marks): Promise<void> {
  await page.keyboard.press("Control+Shift+x");
  if (m.in !== undefined) await seek(m.in), await page.keyboard.press("i");
  if (m.out !== undefined) await seek(m.out), await page.keyboard.press("o");
  expect(await view()).toEqual(m);
}
/** Where a time of the timeline is on screen. */
async function xAt(time: number): Promise<number> {
  const at = await page.evaluate(() => ({ x: parseFloat(document.querySelector<HTMLElement>(".tl-playhead")!.style.left), t: window.chrisCut.state().time }));
  const left = (await box(".tl-content")).x;
  if (at.t > 0.5) return left + (at.x / at.t) * time;
  const ruler = await page.evaluate(() => {
    const end = parseFloat(document.querySelector<HTMLElement>(".tl-end")!.style.left);
    return end / window.chrisCut.state().duration;
  });
  return left + ruler * time;
}
const center = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
/** Presses on an element and takes the pointer to `x`; `release` lets go. */
async function pull(selector: string, x: number, release = true): Promise<void> {
  const from = center(await box(selector));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(x, from.y, { steps: 8 });
  if (release) await page.mouse.up();
}
const shade = () => box(".tl-mark-shade");
async function shadeIs(start: number, end: number): Promise<void> {
  const a = await xAt(start);
  const b = await xAt(end);
  await expect.poll(async () => Math.abs((await shade()).x - a)).toBeLessThanOrEqual(1.5);
  const s = await shade();
  expect(Math.abs(s.x + s.width - b)).toBeLessThanOrEqual(1.5);
}

beforeAll(async () => {
  const dir = await freshDir("range-marks-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: true }); // 12 s: c1 0–6, c2 6–12, c3 1–3, t1 5.5–6.5, logo1 0–12
  srv = await startServer({ projectFile: file, port: 0, log: false });
  for (;;) {
    const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
    if (jobs.every((j) => j.status === "done")) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  original = (await page.evaluate(() => structuredClone(window.chrisCut.store.project))) as Project;
  duration = (await state()).duration;
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

beforeEach(async () => {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+x");
  await seek(0);
});

describe("the range drawn", () => {
  it("M1, M2: I and O draw it on the ruler, over the tracks and in the transport; Ctrl+Shift+X clears it", async () => {
    await mark({ in: 2, out: 6 });
    expect(await count(".tl-marks")).toBe(1);
    expect(await count(".tl-mark-shade")).toBe(1);
    expect(await count(".tl-mark-edge")).toBe(2);
    await shadeIs(2, 6);
    expect(await chip().isVisible()).toBe(true);
    expect([await chip().getAttribute("data-in"), await chip().getAttribute("data-out"), await chip().textContent()]).toEqual(["2", "6", "00:04:00"]);
    await page.keyboard.press("Control+Shift+x");
    for (const s of [".tl-marks", ".tl-mark-shade", ".tl-mark-edge"]) expect(await count(s)).toBe(0);
    expect(await chip().isVisible()).toBe(false);
  });

  it("M3: the In alone runs to the end of the edit", async () => {
    await mark({ in: 3 });
    await shadeIs(3, duration);
    expect(await count(".tl-mark-edge.in")).toBe(1);
    expect(await count(".tl-mark-edge.out")).toBe(0);
  });

  it("M14, M15: the ears are under the ruler, one on each side of the line, whole at the very start", async () => {
    await seek(5);
    const ruler = await box(".tl-ruler");
    const [l, r, x] = [await box(".tl-ear.in"), await box(".tl-ear.out"), await xAt(5)];
    expect(l.y).toBeGreaterThanOrEqual(ruler.y + ruler.height);
    expect(l.y).toBeLessThanOrEqual(ruler.y + ruler.height + 6);
    expect(Math.abs(l.x + l.width - x)).toBeLessThanOrEqual(2);
    expect(Math.abs(r.x - x)).toBeLessThanOrEqual(2);
    await seek(0);
    const [at0, scroll] = [await box(".tl-ear.in"), await box(".tl-scroll")];
    expect(at0.x).toBeGreaterThanOrEqual(scroll.x);
  });

  it("M16: they stay under the ruler when the tracks scroll", async () => {
    await page.setViewportSize({ width: 1440, height: 520 });
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, tracks: [...s.project.tracks, ...[1, 2, 3, 4, 5, 6].map((n) => ({ id: `x${n}`, name: `X${n}`, hidden: false, muted: false, locked: false }))] } as typeof s.project);
    });
    await seek(5);
    const before = [await box(".tl-ear.in"), await box(".tl-ph-head")];
    expect(await page.evaluate(() => ((document.querySelector(".tl-scroll")!.scrollTop = 80), document.querySelector(".tl-scroll")!.scrollTop))).toBe(80);
    expect([await box(".tl-ear.in"), await box(".tl-ph-head")]).toEqual(before);
    await page.evaluate((p) => ((document.querySelector(".tl-scroll")!.scrollTop = 0), window.chrisCut.store.apply(p)), original);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  it("the transport never cuts or squeezes its buttons, with and without a range, at any width", async () => {
    const bad = () =>
      page.evaluate(() => {
        const bar = document.querySelector(".transport")!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>(".transport > *")]
          .map((e) => ({ id: e.id || e.className, b: e.getBoundingClientRect(), button: e.tagName === "BUTTON" }))
          .filter((e) => e.b.width > 0 && (e.b.right > bar.right + 0.5 || (e.button && e.b.width < 28)))
          .map((e) => `${e.id} ${Math.round(e.b.width)} px at ${Math.round(e.b.right - bar.x)} of ${Math.round(bar.width)}`);
      });
    const widths = new Set<number>();
    for (const range of [false, true]) {
      if (range) await mark({ in: 2, out: 6 });
      for (let width = 960; width <= 1500; width += 30) {
        await page.setViewportSize({ width, height: 900 });
        widths.add(await page.evaluate(() => Math.round(document.querySelector(".transport")!.getBoundingClientRect().width)));
        expect(await bad(), `${width} px, ${range ? "marked" : "nothing marked"}`).toEqual([]);
      }
    }
    // The widths where things give way were all passed through.
    expect(Math.min(...widths)).toBeLessThan(405);
    expect(Math.max(...widths)).toBeGreaterThan(670);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  it("M19: a click on a clip under the tint selects it", async () => {
    await mark({ in: 0.5, out: 5 });
    const b = await box('[data-clip="c1"]');
    const x = await xAt(4);
    expect((await shade()).x).toBeLessThan(x);
    await page.mouse.click(x, b.y + b.height / 2);
    expect((await state()).selection).toEqual({ kind: "clip", id: "c1" });
    await page.evaluate(() => window.chrisCut.store.select(null));
  });
});

describe("the playhead's ears", () => {
  it("M4: the left one pulled left marks up to the playhead, drawn while it is pulled", async () => {
    await seek(6);
    await pull(".tl-ear.in", await xAt(2), false);
    expect(await count(".tl-mark-shade")).toBe(1);
    expect(await page.locator(".tl-mark-tip").textContent()).toMatch(/^00:0[12]:\d\d · 00:0[34]:\d\d$/);
    expect(await view()).toEqual({});
    await page.mouse.up();
    const m = await view();
    expect(m.in).toBeCloseTo(2, 1);
    expect(m.out).toBe(6);
    expect((await state()).time).toBe(6);
    expect(await count(".tl-mark-tip")).toBe(0);
    expect(await count(".tl-ear.on")).toBe(0);
  });

  it("M5: the right one marks from the playhead", async () => {
    await seek(3);
    await pull(".tl-ear.out", await xAt(8));
    const m = await view();
    expect(m.in).toBe(3);
    expect(m.out).toBeCloseTo(8, 1);
    expect((await state()).time).toBe(3);
  });

  it("M6: a new pull replaces the old range, without asking", async () => {
    await mark({ in: 1, out: 2 });
    await seek(6);
    await pull(".tl-ear.out", await xAt(9), false);
    expect(Math.abs((await shade()).x - (await xAt(6)))).toBeLessThanOrEqual(1.5);
    await page.mouse.up();
    const m = await view();
    expect(m.in).toBe(6);
    expect(m.out).toBeCloseTo(9, 1);
    expect(await count("dialog[open]")).toBe(0);
  });

  it("M7, M8: pulled the wrong way, or let go with Esc, the old range stays", async () => {
    await mark({ in: 1, out: 2 });
    await seek(6);
    await pull(".tl-ear.in", await xAt(8));
    expect(await view()).toEqual({ in: 1, out: 2 });
    await shadeIs(1, 2);
    await pull(".tl-ear.in", await xAt(3), false);
    await page.keyboard.press("Escape");
    expect(await count(".tl-mark-tip")).toBe(0);
    await page.mouse.up();
    expect(await view()).toEqual({ in: 1, out: 2 });
    await shadeIs(1, 2);
  });

  it("M9: a click on them is I and O", async () => {
    await seek(4);
    await page.locator(".tl-ear.in").click();
    await seek(7);
    await page.locator(".tl-ear.out").click();
    expect(await view()).toEqual({ in: 4, out: 7 });
    expect((await state()).time).toBe(7);
  });

  it("M12: the pulled edge snaps to a clip's edge; Alt turns it off", async () => {
    const edge = 3; // the end of c3
    await seek(edge + 4);
    const x = (await xAt(edge)) + 5;
    await pull(".tl-ear.in", x);
    expect((await view()).in).toBe(edge);
    await page.keyboard.down("Alt");
    await pull(".tl-ear.in", x);
    await page.keyboard.up("Alt");
    const free = (await view()).in!;
    expect(free).not.toBe(edge);
    expect(free).toBeCloseTo(edge, 0);
  });

  it("M13: the ruler and the playhead's head only move the playhead", async () => {
    const r = await box(".tl-ruler");
    const y = r.y + r.height / 2;
    await page.mouse.move(await xAt(5), y);
    await page.mouse.down();
    await page.mouse.move(await xAt(7), y, { steps: 6 });
    await page.mouse.up();
    expect((await state()).time).toBeCloseTo(7, 1);
    const head = center(await box(".tl-ph-head"));
    await page.mouse.click(head.x, head.y);
    expect(await view()).toEqual({});
  });

  it("M17: pulling one while it plays stops it there", async () => {
    await seek(4);
    await page.evaluate(() => window.chrisCut.engine.play());
    await expect.poll(async () => (await state()).time).toBeGreaterThan(4.3);
    // The ear runs with the playhead: pressed where it is, at once.
    await page.evaluate(() => {
      const ear = document.querySelector(".tl-ear.in")!;
      const b = ear.getBoundingClientRect();
      ear.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, clientX: b.x, clientY: b.y }));
    });
    let playing = true;
    for (let i = 0; i < 10 && playing; i++) {
      const b = await page.evaluate(() => document.querySelector(".tl-ear.in")!.getBoundingClientRect().toJSON() as DOMRect);
      await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2);
      await page.mouse.down();
      playing = (await state()).playing;
      if (playing) await page.mouse.up();
    }
    expect(playing).toBe(false);
    const stopped = (await state()).time;
    await page.mouse.move(await xAt(1.5), (await box(".tl-ear.in")).y + 5, { steps: 6 });
    await page.mouse.up();
    const m = await view();
    expect(m.out).toBeCloseTo(stopped, 2);
    expect(m.in).toBeCloseTo(1.5, 1);
  });
});

describe("its brackets, and where it is saved", () => {
  it("M10: a bracket moves its own mark, and never crosses the other", async () => {
    await mark({ in: 2, out: 6 });
    await pull(".tl-mark-edge.out", await xAt(9));
    let m = await view();
    expect(m.in).toBe(2);
    expect(m.out).toBeCloseTo(9, 1);
    await pull(".tl-mark-edge.in", await xAt(11));
    m = await view();
    expect(m.out! - m.in!).toBeCloseTo(FRAME, 2);
    expect(m.out).toBeCloseTo(9, 1);
  });

  it("M11: a click on one takes the playhead there", async () => {
    await mark({ in: 2, out: 6 });
    await seek(0);
    await page.locator(".tl-mark-edge.out").click();
    expect((await state()).time).toBe(6);
    expect(await view()).toEqual({ in: 2, out: 6 });
  });

  it("M18: it is not an undo step, and it is there again after a reload", async () => {
    await mark({ in: 2, out: 6 });
    await page.keyboard.press("Control+z");
    expect(await view()).toEqual({ in: 2, out: 6 });
    await page.keyboard.press("Control+y");
    await page.waitForFunction(() => window.chrisCut.state().saveState === "saved");
    await page.reload();
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await expect.poll(() => count(".tl-marks")).toBe(1);
    await shadeIs(2, 6);
    expect(await chip().textContent()).toBe("00:04:00");
  });

  it("M20: marks written in the project (an agent) are drawn at once", async () => {
    await page.waitForFunction(() => window.chrisCut.state().saveState === "saved");
    const s = (await (await fetch(srv.url + "/api/project")).json()) as { project: Project };
    const r = await fetch(srv.url + "/api/project", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...s.project, editor: { ...s.project.editor, in: 0.5, out: 3.5 } }) });
    expect(r.status).toBe(200);
    await expect.poll(view).toEqual({ in: 0.5, out: 3.5 });
    await shadeIs(0.5, 3.5);
    expect(await chip().textContent()).toBe("00:03:00");
  });
});

describe("play and export it", () => {
  /** The playhead's time on every frame from now until it stops by itself. */
  async function sampled(start: () => Promise<unknown>): Promise<number[]> {
    await page.evaluate(() => {
      const w = window as unknown as { __t: number[]; __on: boolean };
      w.__t = [];
      w.__on = true;
      const loop = () => {
        const s = window.chrisCut.state();
        if (s.playing) w.__t.push(s.time);
        if (w.__on) requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    });
    await start();
    await page.waitForFunction(() => (window as unknown as { __t: number[] }).__t.length > 0);
    await page.waitForFunction(() => !window.chrisCut.state().playing, null, { timeout: 30_000 });
    return page.evaluate(() => (((window as unknown as { __on: boolean }).__on = false), (window as unknown as { __t: number[] }).__t));
  }
  async function played(start: () => Promise<unknown>, from: number, to: number): Promise<void> {
    const times = await sampled(start);
    expect(times[0]).toBeGreaterThanOrEqual(from - FRAME);
    expect(times[0]).toBeLessThan(from + 0.3);
    expect(Math.max(...times)).toBeLessThanOrEqual(to + FRAME);
    expect((await state()).time).toBeCloseTo(to, 2);
  }
  const rightClick = async (time: number) => {
    const r = await box(".tl-ruler");
    await page.mouse.click(await xAt(time), r.y + r.height - 5, { button: "right" });
  };
  const item = (label: string) => page.locator(".ctx-menu .ctx-item", { hasText: label });

  it("P1, P2: Ctrl+Shift+Space and the chip play it from its start and stop on its end", async () => {
    await mark({ in: 2, out: 4 });
    await seek(8);
    await played(() => page.keyboard.press("Control+Shift+Space"), 2, 4);
    await seek(8);
    await played(() => chip().click(), 2, 4);
  });

  it("P3: the ruler's menu over the range, and only there", async () => {
    await mark({ in: 2, out: 4 });
    await rightClick(9);
    expect(await count(".ctx-menu")).toBe(0);
    await rightClick(3);
    await played(() => item(t("timeline.playRange")).click(), 2, 4);
  });

  it("P4: the In alone plays to the end", async () => {
    await mark({ in: 10 });
    await played(() => page.keyboard.press("Control+Shift+Space"), 10, duration);
  });

  it("P5: faster, it still stops on its end, back at 1×", async () => {
    await mark({ in: 2, out: 5 });
    const times = await sampled(async () => {
      await page.keyboard.press("Control+Shift+Space");
      await page.keyboard.press("l");
      expect(await page.locator("#speed").getAttribute("data-rate")).toBe("1.5");
    });
    expect(Math.max(...times)).toBeLessThanOrEqual(5 + FRAME);
    expect((await state()).time).toBeCloseTo(5, 2);
    expect(await page.locator("#speed").getAttribute("data-rate")).toBe("0");
  });

  it("P6: a seek meanwhile ends it: the next Play goes past its end", async () => {
    await mark({ in: 2, out: 4 });
    await page.keyboard.press("Control+Shift+Space");
    await page.waitForFunction(() => window.chrisCut.state().playing);
    const r = await box(".tl-ruler");
    await page.mouse.click(await xAt(3.5), r.y + r.height - 5);
    expect((await state()).playing).toBe(false);
    expect((await state()).time).toBeCloseTo(3.5, 1);
    await page.keyboard.press("Space");
    await expect.poll(async () => (await state()).time).toBeGreaterThan(4.3);
    await page.keyboard.press("Space");
  });

  it("P7: with nothing marked it says how to mark", async () => {
    await page.keyboard.press("Control+Shift+Space");
    expect((await state()).playing).toBe(false);
    await expect.poll(() => page.locator("#message").textContent()).toContain(t("timeline.noRange"));
  });

  it("P8, P9: export only the range, and clear it, from the menu", async () => {
    await mark({ in: 2, out: 4 });
    await rightClick(3);
    await item(t("timeline.exportRange")).click();
    await page.locator("dialog.renderizar").waitFor();
    expect(await page.locator('dialog.renderizar .rd-part input[value="marks"]').isChecked()).toBe(true);
    await page.locator("dialog.renderizar header .ib").click();
    await expect.poll(() => count("dialog.renderizar")).toBe(0);
    await rightClick(3);
    await item(t("shortcuts.clearInOut")).click();
    expect(await count(".tl-marks")).toBe(0);
    expect(await view()).toEqual({});
  });

  it("M21: no errors in the page", () => expect(errors).toEqual([]));
});
