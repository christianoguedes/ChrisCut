/**
 * Timeline and panel UI: dragging a dissolve onto a clip edge, the zoom bar,
 * collapsible side panels, preview handles outside the frame, renaming a
 * track inline, the active track and Ctrl+D (selected clip, group, nearest
 * edit point, keyboard layouts, locked tracks).
 *
 * With UI_SHOTS_DIR set, it also saves screenshots of each feature there.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { t } from "../src/i18n/index.js";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { Project } from "../src/schema/project.js";
import { boxOf, freshDir, inspTab } from "./helpers.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const SHOTS = process.env.UI_SHOTS_DIR;
let srv: RunningServer;
let browser: Browser;
let page: Page;
let original: Project;
const errors: string[] = [];

const project = (): Promise<Project> => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;
const clip = async (id: string) => (await project()).clips.find((c) => c.id === id)!;
const box = (selector: string) => boxOf(page, selector);
const center = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
async function moveTo(from: { x: number; y: number }, to: { x: number; y: number }, steps = 10) {
  for (let i = 1; i <= steps; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
}
async function drag(from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await moveTo(from, to);
  await page.mouse.up();
}
async function shot(name: string, clip?: { x: number; y: number; width: number; height: number }) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name), clip });
}
async function reset(): Promise<void> {
  await page.evaluate((p) => {
    window.chrisCut.store.apply(p);
    window.chrisCut.store.select(null);
  }, original);
}
const thumbRange = () =>
  page.evaluate(() => {
    const t = document.querySelector<HTMLElement>(".tl-zb-thumb")!;
    return { start: Number(t.dataset.start), end: Number(t.dataset.end) };
  });

beforeAll(async () => {
  const dir = await freshDir("timeline-ui");
  const file = await makeSample(dir, { long: false }); // v1: c1 0–2, c2 2–4 · v2: c3 1–3, t1 1.5–2.5 · v3: logo1 0–4
  srv = await startServer({ projectFile: file, port: 0, log: false });
  for (;;) {
    const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
    if (jobs.every((j) => j.status === "done")) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
  // Retina only for the screenshots (UI_SHOTS_DIR): 4× the pixels to draw on a CI machine without a GPU.
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  page.on("pageerror", (e) => errors.push(e.message));
  // A crashed page leaves every later test with "no box for …": say so.
  page.on("crash", () => errors.push("the page crashed"));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  original = await project();
  await page.waitForTimeout(500);
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

beforeEach(async () => {
  await page.keyboard.press("Escape");
  await reset();
});

describe("dragging a dissolve onto the timeline", () => {
  it("drops on the start (left half) of a clip: fade in; Esc cancels a drag", async () => {
    const chip = center(await box(".tl-toolbar .dz-chip"));
    const c1 = await box('[data-clip="c1"]');
    const at = { x: c1.x + c1.width * 0.2, y: c1.y + c1.height / 2 };
    await page.mouse.move(chip.x, chip.y);
    await page.mouse.down();
    await moveTo(chip, at);
    await expect.poll(() => page.locator(".dz-ghost").count()).toBe(1);
    expect(await page.locator(".tl-dz-half").getAttribute("data-target")).toBe("c1:in");
    // Esc cancels: nothing applied, the feedback goes away.
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await page.locator(".dz-ghost, .tl-dz-half").count()).toBe(0);
    expect((await clip("c1")).transitionIn).toBeUndefined();

    await drag(chip, at);
    expect((await clip("c1")).transitionIn).toMatchObject({ type: "dissolve", duration: 1 });
    expect((await clip("c1")).transitionOut).toBeUndefined();
    expect(await page.evaluate(() => window.chrisCut.state().selection)).toEqual({ kind: "transition", clipId: "c1", side: "in" });
    await page.keyboard.press("Control+z");
    expect((await clip("c1")).transitionIn).toBeUndefined();
  });

  it("drops on the end (right half) of a clip touching another: cross dissolve on the cut", async () => {
    const chip = center(await box(".tl-toolbar .dz-chip"));
    const c1 = await box('[data-clip="c1"]');
    const at = { x: c1.x + c1.width * 0.8, y: c1.y + c1.height / 2 };
    await page.mouse.move(chip.x, chip.y);
    await page.mouse.down();
    await moveTo(chip, at);
    expect(await page.locator(".tl-dz-half").getAttribute("data-target")).toBe("c1:out");
    await expect.poll(() => page.locator(".tl-dz-box.cross").count()).toBe(1);
    const tl = await box(".timeline");
    await shot("ui-dissolve-drag.png", { x: 0, y: tl.y - 40, width: 1440, height: 900 - tl.y + 40 });
    await page.mouse.up();
    // Stored as the incoming transition of the clip on the right of the cut.
    expect((await clip("c2")).transitionIn).toMatchObject({ type: "dissolve", duration: 1 });
    expect((await clip("c1")).transitionOut).toBeUndefined();
    await expect.poll(() => page.locator('[data-trans="c2:in"].cross').count()).toBe(1);
  });

  it("the inspector's chip drags too", async () => {
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    await inspTab(page, "effects");
    await page.locator(".insp .dz-chip").scrollIntoViewIfNeeded();
    const chip = center(await box(".insp .dz-chip"));
    const c3 = await box('[data-clip="c3"]');
    await drag(chip, { x: c3.x + c3.width * 0.9, y: c3.y + c3.height / 2 });
    expect((await clip("c3")).transitionOut).toMatchObject({ type: "dissolve", duration: 1 });
  });
});

describe("Ctrl+D on the selected clip", () => {
  it("puts a 1 s dissolve on both edges", async () => {
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    await page.keyboard.press("Control+d");
    const c3 = await clip("c3");
    expect(c3.transitionIn).toMatchObject({ type: "dissolve", duration: 1 });
    expect(c3.transitionOut).toMatchObject({ type: "dissolve", duration: 1 });
    // One undo step.
    await page.keyboard.press("Control+z");
    expect((await clip("c3")).transitionIn).toBeUndefined();
    expect((await clip("c3")).transitionOut).toBeUndefined();

    // c1 touches c2 on its right: the end becomes the cross dissolve on the cut.
    await page.click('[data-clip="c1"]', { position: { x: 20, y: 10 } });
    await page.keyboard.press("Control+d");
    expect((await clip("c1")).transitionIn).toMatchObject({ type: "dissolve", duration: 1 });
    expect((await clip("c2")).transitionIn).toMatchObject({ type: "dissolve", duration: 1 });
  });

  it("with nothing selected keeps the old behaviour (nearest edit point)", async () => {
    await page.evaluate(() => window.chrisCut.seek(2));
    await page.keyboard.press("Control+d");
    expect((await clip("c2")).transitionIn).toMatchObject({ type: "dissolve", duration: 1 });
    expect((await clip("c1")).transitionIn).toBeUndefined();
  });
});

describe("group selection", () => {
  it("Ctrl+A selects every clip: dragging one moves them all, Delete removes them all, Esc leaves", async () => {
    await page.click('[data-clip="c1"]', { position: { x: 20, y: 10 } });
    await page.keyboard.press("Control+a");
    expect(await page.locator(".tl-clip.sel[data-clip]").count()).toBe((await project()).clips.length);
    const before = Object.fromEntries((await project()).clips.map((c) => [c.id, c.start]));
    const b = await box('[data-clip="c2"]');
    const pps = b.width / 2;
    await drag({ x: b.x + b.width / 2, y: b.y + b.height / 2 }, { x: b.x + b.width / 2 + pps, y: b.y + b.height / 2 });
    for (const c of (await project()).clips) expect(c.start).toBeCloseTo(before[c.id]! + 1, 1);
    await page.keyboard.press("Control+z");
    for (const c of (await project()).clips) expect(c.start).toBeCloseTo(before[c.id]!, 2);
    // Esc leaves the group; Ctrl+click builds one by hand.
    await page.keyboard.press("Escape");
    expect(await page.locator(".tl-clip.sel[data-clip]").count()).toBe(0);
    await page.click('[data-clip="c1"]', { position: { x: 20, y: 10 } });
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 }, modifiers: ["Control"] });
    expect(await page.locator(".tl-clip.sel[data-clip]").count()).toBe(2);
    await page.keyboard.press("Delete");
    const ids = (await project()).clips.map((c) => c.id);
    expect(ids).not.toContain("c1");
    expect(ids).not.toContain("c3");
    expect(ids).toContain("c2");
    await page.keyboard.press("Control+z");
    expect((await project()).clips.map((c) => c.id)).toContain("c1");
  });

  it("Ctrl+A shows the captions linked to a clip in the group: they go and move with it", async () => {
    // The first caption (0.6–1.7 s) belongs to c1, as the captions of a transcription do.
    await page.evaluate(() => {
      const p = structuredClone(window.chrisCut.store.project);
      Object.assign(p.subtitles.items[0]!, { id: "s1", clip: "c1" });
      window.chrisCut.store.apply(p);
    });
    const linked = page.locator('.tl-sub[data-sub="0"]');
    await expect.poll(() => linked.getAttribute("class")).toContain("tl-linked");
    await page.click('[data-clip="c1"]', { position: { x: 20, y: 10 } });
    await page.keyboard.press("Control+a");
    expect(await page.locator(".tl-clip.sel[data-clip]").count()).toBe((await project()).clips.length);
    expect(await page.locator(".tl-sub.sel").count()).toBe((await project()).subtitles.items.length);
    // The selection mark, not the linked caption's own edge.
    const shadow = (sel: string) => page.locator(sel).evaluate((e) => getComputedStyle(e).boxShadow);
    expect(await shadow('.tl-sub[data-sub="0"]')).toBe(await shadow('.tl-sub[data-sub="1"]'));
    // Dragging the linked caption drags the group.
    const before = Object.fromEntries((await project()).clips.map((c) => [c.id, c.start]));
    const b = await box('.tl-sub[data-sub="0"]');
    const pps = (await box('[data-clip="c2"]')).width / 2;
    await drag(center(b), { x: center(b).x + pps / 2, y: center(b).y });
    for (const c of (await project()).clips) expect(c.start).toBeCloseTo(before[c.id]! + 0.5, 1);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Delete");
    const after = await project();
    expect(after.clips).toHaveLength(0);
    expect(after.subtitles.items).toHaveLength(0);
    await page.keyboard.press("Control+z");
  });

  it("Ctrl+D applies to every clip of a Ctrl+click group (no single selection)", async () => {
    // A lone Ctrl+click: the clip shows selected but the store has no selection.
    await page.click('[data-clip="logo1"]', { position: { x: 20, y: 10 }, modifiers: ["Control"] });
    expect(await page.evaluate(() => window.chrisCut.state().selection)).toBeNull();
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 }, modifiers: ["Control"] });
    await page.keyboard.press("Control+d");
    for (const id of ["logo1", "c3"]) {
      expect((await clip(id)).transitionIn).toMatchObject({ type: "dissolve", duration: 1 });
      expect((await clip(id)).transitionOut).toMatchObject({ type: "dissolve", duration: 1 });
    }
    expect((await clip("c1")).transitionIn).toBeUndefined();
    await page.keyboard.press("Escape");
  });
});

describe("Ctrl+D (default transition) like Premiere", () => {
  const keydown = (init: { key: string; code: string; ctrlKey?: boolean; shiftKey?: boolean }) =>
    page.evaluate((i) => document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...i })), init);
  const lockTracks = (ids: string[] | "all") =>
    page.evaluate((ids) => {
      const p = structuredClone(window.chrisCut.store.project);
      for (const tr of p.tracks) if (ids === "all" || ids.includes(tr.id)) tr.locked = true;
      window.chrisCut.store.apply(p);
    }, ids);
  const message = () => page.textContent("#message");

  it("with the playhead away from any cut: the nearest edit point, not a refusal", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.6)); // c1 0–2, logo1 0–4, c3 1–3, t1 1.5–2.5
    await page.keyboard.press("Control+d");
    const changed = (await project()).clips.filter((c) => c.transitionIn || c.transitionOut);
    expect(changed.length).toBe(1);
    expect(await page.evaluate(() => window.chrisCut.state().selection)).toMatchObject({ kind: "transition" });
  });

  it("an edit point under the playhead: the active track's wins over the top track's", async () => {
    // At 0 both c1 (v1) and logo1 (v3, on top) start. With no active track, the top one.
    await page.evaluate(() => window.chrisCut.seek(0));
    // Clicking c1 makes v1 the active track; Esc clears the selection but keeps the track active.
    await page.click('[data-clip="c1"]', { position: { x: 20, y: 10 } });
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => window.chrisCut.state().selection)).toBeNull();
    await page.evaluate(() => window.chrisCut.seek(0));
    await page.keyboard.press("Control+d");
    expect((await clip("c1")).transitionIn).toMatchObject({ type: "dissolve", duration: 1 });
    expect((await clip("logo1")).transitionIn).toBeUndefined();
    // On a cut: the cross dissolve, stored on the incoming clip.
    await page.evaluate(() => window.chrisCut.seek(2));
    await page.keyboard.press("Control+d");
    expect((await clip("c2")).transitionIn).toMatchObject({ type: "dissolve", duration: 1, cross: true });
  });

  it("CapsLock (key \"D\"), a non-US layout (key by position: code KeyD) and an event without a code all apply it", async () => {
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    // CapsLock on: key is "D" without Shift.
    expect(await keydown({ key: "D", code: "KeyD", ctrlKey: true })).toBe(false); // handled: default prevented (no browser bookmark)
    expect((await clip("c3")).transitionIn).toMatchObject({ type: "dissolve" });
    await reset();
    // A Cyrillic layout: the D key types "в"; what counts is the key's position.
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    await keydown({ key: "в", code: "KeyD", ctrlKey: true });
    expect((await clip("c3")).transitionOut).toMatchObject({ type: "dissolve" });
    await reset();
    // No key position (some remote desktops / remappers on Windows): the letter.
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    await keydown({ key: "d", code: "", ctrlKey: true });
    expect((await clip("c3")).transitionIn).toMatchObject({ type: "dissolve" });
    // Shift+Ctrl+D is still Duplicate, not a dissolve.
    await reset();
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    const n = (await project()).clips.length;
    await keydown({ key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
    expect((await project()).clips.length).toBe(n + 1);
    expect((await clip("c3")).transitionIn).toBeUndefined();
  });

  it("says why only when nothing could take it: locked tracks, an empty timeline", async () => {
    await lockTracks(["v2"]);
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    await page.keyboard.press("Control+d");
    await expect.poll(message).toBe(t("timeline.dissolveLocked"));
    expect((await clip("c3")).transitionIn).toBeUndefined();

    await reset();
    await lockTracks("all");
    await page.evaluate(() => window.chrisCut.seek(2));
    await page.evaluate(() => (document.querySelector("#message")!.textContent = ""));
    await page.click(".tl-toolbar .dz-chip"); // the toolbar chip does the same as Ctrl+D
    await expect.poll(message).toBe(t("timeline.dissolveLocked"));
    expect((await project()).clips.some((c) => c.transitionIn || c.transitionOut)).toBe(false);

    await reset();
    await page.evaluate(() => {
      const p = structuredClone(window.chrisCut.store.project);
      p.clips = [];
      window.chrisCut.store.apply(p);
    });
    await page.keyboard.press("Control+d");
    await expect.poll(message).toBe(t("timeline.noDissolve"));
  });
});

describe("zoom bar", () => {
  it("dragging an end zooms keeping the other end; the middle scrolls; double click fits", async () => {
    // From the whole edit on screen, whatever an earlier test (or a first try) left.
    await page.locator(".tl-zb-thumb").waitFor();
    await page.dblclick(".tl-zb-thumb");
    await expect.poll(async () => (await thumbRange()).start).toBeCloseTo(0, 2);
    const fit = await thumbRange();
    const th = await box(".tl-zb-thumb");
    // Right handle to the middle of the bar: about half the time range shows.
    const r = await box(".tl-zb-h.r");
    await drag(center(r), { x: th.x + th.width / 2, y: r.y + r.height / 2 });
    const zoomed = await thumbRange();
    expect(zoomed.start).toBeCloseTo(0, 1);
    expect(zoomed.end).toBeLessThan(fit.end * 0.65);
    expect(zoomed.end).toBeGreaterThan(fit.end * 0.35);
    expect(await page.evaluate(() => window.chrisCut.store.project.editor?.zoom)).toBeGreaterThan(0);
    await shot("ui-zoom.png", await box(".timeline"));

    // Middle: scroll right, same length.
    const t2 = await box(".tl-zb-thumb");
    await drag(center(t2), { x: center(t2).x + t2.width * 0.5, y: center(t2).y });
    const scrolled = await thumbRange();
    expect(scrolled.start).toBeGreaterThan(zoomed.start + 0.3);
    expect(scrolled.end - scrolled.start).toBeCloseTo(zoomed.end - zoomed.start, 1);

    // Left handle to the right: zoom in more, the right end stays.
    const l = await box(".tl-zb-h.l");
    await drag(center(l), { x: center(l).x + 40, y: center(l).y });
    const more = await thumbRange();
    expect(more.end).toBeCloseTo(scrolled.end, 1);
    expect(more.start).toBeGreaterThan(scrolled.start);

    // The = key zooms the same view: the bar follows.
    await page.keyboard.press("Equal");
    const key = await thumbRange();
    expect(key.end - key.start).toBeLessThan(more.end - more.start);

    await page.dblclick(".tl-zb-thumb");
    const back = await thumbRange();
    expect(back.start).toBeCloseTo(0, 2);
    expect(back.end).toBeCloseTo(fit.end, 1);
    expect(await page.evaluate(() => window.chrisCut.store.project.editor?.zoom)).toBeUndefined();
  });
});

describe("side panels", () => {
  it("collapse to a strip at the window edge and come back; the preview takes the space", async () => {
    // 16:9 and a short timeline (its top line dragged down), so the canvas is limited by the width:
    // by itself the timeline is as tall as its tracks ask, and the room freed at the side would be
    // more than the height lets the picture use.
    await page.click("#aspect .fmt-btn");
    await page.click('.fmt-pop [data-aspect="16:9"]');
    const grip = await box(".tl-resize");
    await page.mouse.move(grip.x + 300, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + 300, grip.y + 2000, { steps: 3 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await box("#timeline")).height)).toBe(150);
    // Wait until the preview has settled into 16:9 before measuring it.
    await expect.poll(async () => { const b = await box("#preview"); return b.width > b.height; }, { timeout: 25_000 }).toBe(true);
    await page.waitForTimeout(300);
    const stage0 = await box("#stage");
    const canvas0 = await box("#preview");
    await page.click("#leftCollapse");
    await expect.poll(() => page.locator("#left").isVisible()).toBe(false);
    const strip = await box("#leftCollapse");
    expect(strip.x).toBe(0);
    expect(strip.width).toBeLessThanOrEqual(28);
    await expect.poll(async () => (await box("#preview")).width, { timeout: 25_000 }).toBeGreaterThan(canvas0.width + 50);
    expect((await box("#stage")).width).toBeGreaterThan(stage0.width + 200);
    await shot("ui-paineis.png");

    await page.click("#rightCollapse");
    await expect.poll(() => page.locator("#inspector").isVisible()).toBe(false);
    const rstrip = await box("#rightCollapse");
    expect(rstrip.x + rstrip.width).toBeCloseTo(1440, 0);

    // Remembered after a reload.
    await page.reload();
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    expect(await page.evaluate(() => [document.body.classList.contains("left-collapsed"), document.body.classList.contains("right-collapsed")])).toEqual([true, true]);

    await page.click("#leftCollapse");
    await page.click("#rightCollapse");
    await expect.poll(() => page.locator("#left").isVisible()).toBe(true);
    // The timeline back to its own height.
    await page.dblclick(".tl-resize");
    await expect.poll(async () => (await box("#timeline")).height).toBeGreaterThan(200);
    await expect.poll(() => page.locator("#inspector").isVisible()).toBe(true);
    await expect.poll(async () => Math.round((await box("#stage")).width)).toBe(Math.round(stage0.width));
    await page.click("#aspect .fmt-btn");
    await page.click('.fmt-pop [data-aspect="9:16"]');
  });
});

describe("preview handles outside the frame", () => {
  it("show and work where the clip goes past the frame edge", async () => {
    await page.evaluate(() => window.chrisCut.seek(1.2));
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      const c = p.clips.find((c) => c.id === "c3")!;
      c.transform.scale = 2;
      c.transform.rotation = 10;
      c.transform.y = 960;
      s.apply(p);
    });
    await page.waitForTimeout(200);
    const canvas = await box("#preview");
    const h = await box(".sel-box .tl");
    expect(h.x + h.width).toBeLessThan(canvas.x); // left of the frame
    const hit = await page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      return el?.matches(".sel-box .h") ? el.className : `${el?.tagName}.${el?.className}#${el?.id}`;
    }, center(h));
    expect(hit).toBe("h tl");
    if (SHOTS) {
      const stage = await box("#stage");
      await shot("ui-alcas.png", stage);
    }
    // Dragging it (outside the frame) still scales.
    const v = await box("#viewport");
    const k = v.width / 1080;
    const cx = { x: v.x + 540 * k, y: v.y + 960 * k };
    const from = center(h);
    await drag(from, { x: cx.x + (from.x - cx.x) * 0.5, y: cx.y + (from.y - cx.y) * 0.5 });
    expect((await clip("c3")).transform.scale).toBeCloseTo(1, 1);
  });
});

describe("tracks", () => {
  it("Alt+wheel makes the tracks taller/shorter and stops at the largest and smallest (no wrap-around)", async () => {
    const laneH = () => page.evaluate(() => getComputedStyle(document.querySelector(".tl-scroll")!).getPropertyValue("--lane-h").trim());
    const tl = await box(".tl-scroll");
    await page.mouse.move(tl.x + tl.width / 2, tl.y + 20);
    await page.keyboard.down("Alt");
    try {
      const seen: string[] = [];
      for (let i = 0; i < 8; i++) {
        await page.mouse.wheel(0, -100);
        seen.push(await laneH());
      }
      // Up to the largest and it stays there: never back to a smaller size.
      expect(seen.at(-1)).toBe("88px");
      expect(seen.slice(seen.indexOf("88px")).every((v) => v === "88px")).toBe(true);
      for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 100);
      expect(await laneH()).toBe("34px");
      // Shorter tracks ask for a shorter timeline, but not while the pointer is on it: the timeline
      // stays under the pointer (it went away, and the next turn of the wheel did nothing).
      const under = await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest("#timeline"), [tl.x + tl.width / 2, tl.y + 20]);
      expect(under).toBe(true);
      // Small trackpad deltas: no step until they add up.
      await page.mouse.wheel(0, -10);
      expect(await laneH()).toBe("34px");
      await page.mouse.wheel(0, -60);
      expect(await laneH()).toBe("56px");
    } finally {
      await page.keyboard.up("Alt");
    }
  });

  it("the wheel over the track names scrolls the tracks up and down", async () => {
    await page.evaluate(() => {
      const st = window.chrisCut.store;
      const p = structuredClone(st.project);
      for (let i = 0; i < 12; i++) p.tracks.push({ id: `extra${i}`, name: `Extra ${i}`, hidden: false, muted: false, locked: false });
      st.apply(p);
    });
    const heads = await box(".tl-heads");
    await expect.poll(() => page.evaluate(() => { const s = document.querySelector(".tl-scroll")!; return s.scrollHeight > s.clientHeight; })).toBe(true);
    const top = () => page.evaluate(() => [document.querySelector(".tl-scroll")!.scrollTop, document.querySelector(".tl-heads")!.scrollTop]);
    expect((await top())[0]).toBe(0);
    await page.mouse.move(heads.x + heads.width / 2, heads.y + heads.height / 2);
    await page.mouse.wheel(0, 120);
    await expect.poll(async () => (await top())[0]).toBeGreaterThan(0);
    const [lanes, names] = await top();
    expect(names).toBe(lanes);
    // The time ruler stays at the top (both columns) and still scrubs.
    await page.mouse.wheel(0, 2000);
    await expect.poll(async () => (await top())[0]).toBeGreaterThan(100);
    const sc = await box(".tl-scroll");
    const ruler = await box(".tl-ruler");
    expect(Math.abs(ruler.y - sc.y)).toBeLessThan(1);
    expect(Math.abs((await box(".tl-head-ruler")).y - sc.y)).toBeLessThan(1);
    await page.mouse.click(ruler.x + 200, ruler.y + ruler.height / 2);
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeGreaterThan(0);
    await page.mouse.wheel(0, -1000);
    await expect.poll(async () => (await top())[0]).toBe(0);
  });

  it("Space takes the playhead from the mouse: a scrub stops following it", async () => {
    const ruler = await box(".tl-ruler");
    const y = ruler.y + ruler.height / 2;
    const time = () => page.evaluate(() => window.chrisCut.state().time);
    await page.mouse.move(ruler.x + 200, y);
    await page.mouse.down();
    await expect.poll(time).toBeGreaterThan(0);
    await page.keyboard.press(" "); // play
    await page.keyboard.press(" "); // pause
    const t0 = await time();
    await page.mouse.move(ruler.x + 40, y, { steps: 4 });
    expect(await time()).toBe(t0);
    await page.mouse.up();
    // A new press scrubs again.
    await page.mouse.move(ruler.x + 40, y);
    await page.mouse.down();
    await expect.poll(time).toBeLessThan(t0);
    await page.mouse.up();
  });

  it("double click on a track name renames it in place (Enter saves, Esc cancels, undo)", async () => {
    await page.dblclick('.tl-head[data-track="v2"] .name');
    const input = page.locator('.tl-head[data-track="v2"] input.rename');
    await expect.poll(() => input.count()).toBe(1);
    await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains("rename"))).toBe(true);
    await input.fill("Camada B");
    await input.press("Enter");
    expect((await project()).tracks.find((t) => t.id === "v2")!.name).toBe("Camada B");
    await expect.poll(() => page.locator('.tl-head[data-track="v2"] .name').textContent()).toBe("Camada B");

    await page.dblclick('.tl-head[data-track="v2"] .name');
    await input.fill("Outro nome");
    await input.press("Escape");
    expect((await project()).tracks.find((t) => t.id === "v2")!.name).toBe("Camada B");
    expect(await input.count()).toBe(0);

    // Blur saves.
    await page.dblclick('.tl-head[data-track="v2"] .name');
    await input.fill("Pelo blur");
    await page.click("#stage", { position: { x: 5, y: 5 } });
    expect((await project()).tracks.find((t) => t.id === "v2")!.name).toBe("Pelo blur");

    await page.keyboard.press("Control+z");
    expect((await project()).tracks.find((t) => t.id === "v2")!.name).toBe("Camada B");
  });

  it("the selected clip's track, or the clicked header, is the highlighted active track", async () => {
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    await expect.poll(() => page.locator(".tl-head.active").getAttribute("data-track")).toBe("v2");
    expect(await page.locator(".tl-lane.active").getAttribute("data-lane")).toBe("v2");
    await page.click('.tl-head[data-track="v3"] .name');
    await expect.poll(() => page.locator(".tl-head.active").getAttribute("data-track")).toBe("v3");
    expect(await page.locator(".tl-lane.active").getAttribute("data-lane")).toBe("v3");
    expect(await page.locator(".tl-head.active").count()).toBe(1);
    await page.click('[data-clip="c1"]', { position: { x: 20, y: 10 } });
    await expect.poll(() => page.locator(".tl-head.active").getAttribute("data-track")).toBe("v1");
  });
});

describe("dragging a library file to the timeline", () => {
  const libItem = (name: string) => `#library .lib-item:has(.name:text-is("${name}"))`;
  const ghost = () => page.locator(".tl-ghost");

  it("draws the clip it will become (a photo's default length, a video's whole file) where it will land; amber over another clip", async () => {
    await page.locator('[data-lane="new"]').scrollIntoViewIfNeeded();
    const c1 = await box('[data-clip="c1"]'); // 0–2 s
    const pps = c1.width / 2;
    const v1 = await box('[data-lane="v1"]');
    const nl = await box('[data-lane="new"]');
    // The "new track" lane is above the tracks, where a new track is made (it was under them, and a
    // video dropped "below" everything came out covering everything); its row of the heads is beside it.
    const top = await box(`[data-lane="${original.tracks.at(-1)!.id}"]`);
    expect(Math.abs(nl.y + nl.height - top.y)).toBeLessThan(2);
    expect(Math.abs((await box(".tl-head-drop")).y - nl.y)).toBeLessThan(2);

    // A photo: 5 s (DEFAULT_IMAGE_DURATION), over c1 and c2 on v1.
    let from = center(await box(libItem("logo")));
    let to = { x: c1.x + pps * 1.3, y: v1.y + v1.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await moveTo(from, { x: to.x, y: nl.y + nl.height / 2 });
    await page.mouse.move(to.x, to.y);
    await expect.poll(() => ghost().count()).toBe(1);
    let g = await box(".tl-ghost");
    expect(Math.abs(g.width - 5 * pps)).toBeLessThan(3);
    expect(await ghost().evaluate((el) => [el.parentElement?.dataset.lane, el.classList.contains("over")])).toEqual(["v1", true]);
    await shot("library-drag-over.png");

    // On the lane above the tracks: a new track, nothing covered; the drop puts the clip where it was drawn.
    await page.mouse.move(to.x + pps * 0.4, nl.y + nl.height / 2);
    await expect.poll(() => ghost().evaluate((el) => [el.parentElement?.dataset.lane, el.classList.contains("over")])).toEqual(["new", false]);
    g = await box(".tl-ghost");
    await page.mouse.up();
    await expect.poll(() => ghost().count()).toBe(0);
    let p = await project();
    let added = p.clips[p.clips.length - 1];
    expect(added).toMatchObject({ asset: "logo", duration: 5 });
    expect(p.tracks.length).toBe(original.tracks.length + 1);
    expect(Math.abs(added.start - (g.x - c1.x) / pps)).toBeLessThan(0.05);
    // The track made is the top one: right under the lane the file was dropped on.
    expect(added.track).toBe(p.tracks.at(-1)!.id);
    const made = await box(`[data-lane="${added.track}"]`);
    const lane = await box('[data-lane="new"]');
    expect(Math.abs(made.y - (lane.y + lane.height))).toBeLessThan(2);

    // A video: its whole file (4 s); its end snaps to c2's end (4 s) when it comes near.
    await reset();
    from = center(await box(libItem("bruto")));
    to = { x: c1.x + 5, y: nl.y + nl.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await moveTo(from, { x: to.x, y: v1.y + v1.height / 2 });
    await page.mouse.move(to.x, to.y);
    await expect.poll(() => ghost().count()).toBe(1);
    g = await box(".tl-ghost");
    expect(Math.abs(g.width - 4 * pps)).toBeLessThan(3);
    expect(Math.abs(g.x - c1.x)).toBeLessThan(2); // start snapped to 0
    await page.mouse.up();
    p = await project();
    added = p.clips[p.clips.length - 1];
    expect(added).toMatchObject({ asset: "bruto", start: 0, in: 0 });
    expect(added.out).toBeCloseTo(4, 1);
  });
});

describe("keyboard focus", () => {
  it("after typing in a field, a click on the timeline gives Space back to play", async () => {
    const field = page.locator("#inspector input[type=text]").first();
    await field.click();
    const before = await field.inputValue();
    await page.locator('[data-clip="c1"]').click({ position: { x: 20, y: 10 } });
    await page.keyboard.press(" ");
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().playing)).toBe(true);
    await page.keyboard.press(" ");
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().playing)).toBe(false);
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.chrisCut.store.select(null));
    expect(await page.locator("#inspector input[type=text]").first().inputValue()).toBe(before);

    // A clicked toolbar button doesn't take Space as another click.
    await page.click("#chatToggle");
    const open = await page.evaluate(() => document.body.classList.contains("chat-open"));
    await page.locator('[data-clip="c1"]').click({ position: { x: 20, y: 10 } });
    await page.focus("#chatToggle");
    await page.keyboard.press(" ");
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().playing)).toBe(true);
    expect(await page.evaluate(() => document.body.classList.contains("chat-open"))).toBe(open);
    await page.keyboard.press(" ");
    await page.click("#chatToggle");
  });
});

it("no errors in the page", () => {
  expect(errors).toEqual([]);
});
