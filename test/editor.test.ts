/**
 * Phase 3: editing through the UI, driven like a person would (mouse and
 * keyboard in headless Chrome). Every edit must end up in the project file and
 * the edited project must still render.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page, type WebSocketRoute } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { frameSize, type Project } from "../src/schema/project.js";
import { boxOf, freshDir, inspTab } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;
let file: string;
const errors: string[] = [];

/** Project as the UI currently holds it. */
const project = (): Promise<Project> => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;
const clip = async (id: string) => (await project()).clips.find((c) => c.id === id)!;
/** Waits for the autosave and returns the project file from disk. */
async function saved(): Promise<Project> {
  await page.waitForFunction(() => window.chrisCut.state().saveState === "saved", null, { timeout: 5000 });
  return JSON.parse(await readFile(file, "utf8"));
}
/** Bounding box of the first match; retries because the timeline may re-render (save echo) between frames. */
const box = (selector: string) => boxOf(page, selector);
/** A point on clip c3 that is not covered by t1 (same track, 1.5–2.5 s, drawn above). */
const grab = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width * 0.15, y: b.y + b.height / 2 });
let original: Project;
/** Puts the project back as the sample made it, so each test starts from the same state. */
async function reset(): Promise<void> {
  await page.evaluate((p) => {
    window.chrisCut.store.apply(p);
    window.chrisCut.store.select(null);
  }, original);
}
async function drag(from: { x: number; y: number }, to: { x: number; y: number }, opts: { alt?: boolean } = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  if (opts.alt) await page.keyboard.down("Alt");
  const steps = 8;
  for (let i = 1; i <= steps; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
  await page.mouse.up();
  if (opts.alt) await page.keyboard.up("Alt");
}

beforeAll(async () => {
  if (!existsSync(path.join(ROOT, "dist", "web", "index.html"))) {
  }
  dir = await freshDir("editor");
  file = await makeSample(dir, { long: false }); // c1 0–2, c2 2–4 (zoom), c3 b-roll 1–3, t1 transition 1.5–2.5, logo1 0–4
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
  page.on("dialog", (d) => void d.accept());
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  original = await project();
  await page.waitForTimeout(500); // let panels settle (fonts, library) before measuring boxes
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

beforeEach(async () => {
  await page.keyboard.press("Escape");
  await reset();
});

describe("timeline editing", () => {
  it("shows no connection indicator while connected to the server", async () => {
    await expect.poll(() => page.locator("#status").isHidden()).toBe(true);
    expect(await page.locator("#status").textContent()).toBe("");
  });

  it("a lost connection says so; back again, its notice goes away by itself", async () => {
    // A page of its own, whose link to the server the test can cut and give back.
    const other = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const links: WebSocketRoute[] = [];
      let down = false;
      await other.routeWebSocket(/\/api\/events/, (ws) => {
        if (down) return void ws.close();
        links.push(ws);
        ws.connectToServer();
      });
      await other.goto(srv.url);
      await other.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
      await expect.poll(() => other.locator("#status").isHidden()).toBe(true);
      down = true;
      await links[0]!.close();
      await expect.poll(() => other.locator("#message").isVisible()).toBe(true);
      expect(await other.locator("#message .message-text").textContent()).toBe(t("main.disconnected"));
      expect(await other.locator("#status").isVisible()).toBe(true);
      // The page keeps trying; once the server answers, nothing says "no connection" any more.
      down = false;
      await expect.poll(() => other.locator("#status").isHidden()).toBe(true);
      await expect.poll(() => other.locator("#message").isHidden()).toBe(true);
    } finally {
      await other.close();
    }
  });

  it("preview zoom: the magnifier sets a size (percent of the frame), Ctrl+wheel steps, Fit goes back", async () => {
    const width = () => page.evaluate(() => document.getElementById("preview")!.getBoundingClientRect().width);
    const fitted = await width();
    const frameW = frameSize(await project()).width;
    expect(await page.getAttribute("#previewZoom", "data-zoom")).toBe("fit");
    await page.click("#previewZoom");
    await page.click('.zoom-pop [data-zoom="0.25"]');
    await expect.poll(width).toBeCloseTo(frameW * 0.25, 0);
    expect(await page.locator(".zoom-pop").count()).toBe(0);
    await page.hover("#stage");
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -100);
    await page.keyboard.up("Control");
    await expect.poll(width).toBeCloseTo(frameW * 0.5, 0);
    expect(await page.textContent("#previewZoom .zoom-name")).toBe("50%");
    await page.click("#previewZoom");
    await page.click('.zoom-pop [data-zoom="fit"]');
    await expect.poll(width).toBeCloseTo(fitted, 0);
  });

  it("the line above the timeline drags it taller/shorter (the preview gives way) and the project name renames on click", async () => {
    const tl = page.locator("#timeline");
    const stage = page.locator("#stage");
    const h0 = (await tl.boundingBox())!.height;
    // By itself the timeline is as tall as its tracks ask, between its usual share of the window and a larger one.
    const view = page.viewportSize()!.height;
    const need = await page.evaluate(() => parseFloat(document.getElementById("timeline")!.style.getPropertyValue("--tl-need")));
    expect(need).toBeGreaterThan(150);
    expect(Math.round(h0)).toBe(Math.round(Math.min(Math.max(need, view * 0.31), view * 0.42)));
    // More tracks: taller, up to that limit; the tracks gone, back as it was.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, tracks: [...s.project.tracks, ...["x1", "x2", "x3", "x4"].map((id) => ({ id, name: id, hidden: false, muted: false, locked: false }))] });
    });
    await expect.poll(async () => Math.round((await tl.boundingBox())!.height)).toBe(Math.round(view * 0.42));
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => Math.round((await tl.boundingBox())!.height)).toBe(Math.round(h0));
    // With the pointer on the timeline it grows the same but gets shorter only once the pointer left
    // (nothing goes away from under the pointer).
    const heads = await page.locator(".tl-head").count();
    await page.hover("#timeline .tl-scroll");
    await page.evaluate(() => window.chrisCut.store.redo());
    await expect.poll(async () => Math.round((await tl.boundingBox())!.height)).toBe(Math.round(view * 0.42));
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(() => page.locator(".tl-head").count()).toBe(heads);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(Math.round((await tl.boundingBox())!.height)).toBe(Math.round(view * 0.42));
    await page.hover("#stage");
    await expect.poll(async () => Math.round((await tl.boundingBox())!.height)).toBe(Math.round(h0));
    const s0 = (await stage.boundingBox())!.height;
    const g = (await page.locator(".tl-resize").boundingBox())!;
    await page.mouse.move(g.x + 300, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + 300, g.y + g.height / 2 - 100, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await tl.boundingBox())!.height - h0)).toBe(100);
    expect(Math.round(s0 - (await stage.boundingBox())!.height)).toBe(100);
    expect(await page.evaluate(() => localStorage.getItem("chrisCut.timelineHeight"))).toBe(String(Math.round(h0 + 100)));
    // Never past the minimum.
    await page.mouse.move(g.x + 300, g.y - 100);
    await page.mouse.down();
    await page.mouse.move(g.x + 300, g.y + 2000, { steps: 3 });
    await page.mouse.up();
    expect(Math.round((await tl.boundingBox())!.height)).toBe(150);
    await page.dblclick(".tl-resize");
    await expect.poll(async () => Math.round((await tl.boundingBox())!.height)).toBe(Math.round(h0));

    const before = await page.evaluate(() => window.chrisCut.store.project.name);
    await page.click("#projectName");
    await page.fill(".project-name-input", "Meu vídeo");
    await page.keyboard.press("Enter");
    await expect.poll(() => page.locator("#projectName").textContent()).toBe("Meu vídeo");
    await page.keyboard.press("Control+z");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.name)).toBe(before);
  });

  it("the chat column's left edge drags it wider (the preview gives way); double click goes back", async () => {
    const wasOpen = await page.evaluate(() => document.body.classList.contains("chat-open"));
    if (!wasOpen) await page.click("#chatToggle");
    const chatW = () => page.evaluate(() => document.getElementById("chat")!.getBoundingClientRect().width);
    const stageW = () => page.evaluate(() => document.getElementById("stage")!.getBoundingClientRect().width);
    const w0 = await chatW();
    const s0 = await stageW();
    const g = (await page.locator(".chat-resize").boundingBox())!;
    await page.mouse.move(g.x + g.width / 2, g.y + 200);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2 - 60, g.y + 200, { steps: 3 });
    await page.mouse.move(g.x + g.width / 2 - 120, g.y + 200, { steps: 3 });
    await page.mouse.up();
    await expect.poll(chatW).toBeCloseTo(w0 + 120, 0);
    expect(await stageW()).toBeLessThan(s0);
    expect(await page.evaluate(() => localStorage.getItem("chrisCut.chatWidth"))).toBe(String(Math.round(w0 + 120)));
    await page.locator(".chat-resize").dblclick();
    await expect.poll(chatW).toBeCloseTo(w0, 0);
    expect(await page.evaluate(() => localStorage.getItem("chrisCut.chatWidth"))).toBeNull();
    if (!wasOpen) await page.click("#chatToggle");
  });

  it("drags a clip later in time (with undo/redo)", async () => {
    const before = await clip("c3");
    const b = await box('[data-clip="c3"]');
    const pps = b.width / 2; // c3 lasts 2 s
    const at = grab(b);
    await drag(at, { x: at.x + pps * 0.5, y: at.y }, { alt: true });
    expect((await clip("c3")).start).toBeCloseTo(before.start + 0.5, 1);
    expect((await saved()).clips.find((c) => c.id === "c3")!.start).toBeCloseTo(before.start + 0.5, 1);

    await page.keyboard.press("Control+z");
    expect((await clip("c3")).start).toBe(before.start);
    await page.keyboard.press("Control+y");
    expect((await clip("c3")).start).toBeCloseTo(before.start + 0.5, 1);
    await page.keyboard.press("Control+z");
  });

  it("snaps a dragged clip to another clip's edge", async () => {
    // c3 starts at 1; drag it so its start lands near 2.0 (the cut between c1 and c2): the magnet pulls it exactly to 2.
    const b = await box('[data-clip="c3"]');
    const pps = b.width / 2;
    await drag({ x: b.x + 20, y: b.y + b.height / 2 }, { x: b.x + 20 + pps * 0.99, y: b.y + b.height / 2 });
    expect((await clip("c3")).start).toBe(2);
    await page.keyboard.press("Control+z");
  });

  it("moves a clip to another track by dragging vertically", async () => {
    const b = await box('[data-clip="c3"]');
    const base = await box('[data-lane="v1"]');
    const at = grab(b);
    await drag(at, { x: at.x, y: base.y + base.height / 2 }, { alt: true });
    expect((await clip("c3")).track).toBe("v1");
    await page.keyboard.press("Control+z");
    expect((await clip("c3")).track).toBe("v2");
  });

  it("trims the right edge of a clip", async () => {
    const b = await box('[data-clip="c3"]');
    const pps = b.width / 2;
    await drag({ x: b.x + b.width - 2, y: b.y + b.height / 2 }, { x: b.x + b.width - 2 - pps * 0.5, y: b.y + b.height / 2 }, { alt: true });
    const c = await clip("c3");
    expect(c.out! - c.in).toBeCloseTo(1.5, 1);
    await page.keyboard.press("Control+z");
  });

  it("trims the left edge (start and in move together)", async () => {
    const b = await box('[data-clip="c3"]');
    const pps = b.width / 2;
    await drag({ x: b.x + 2, y: b.y + b.height / 2 }, { x: b.x + 2 + pps * 0.5, y: b.y + b.height / 2 }, { alt: true });
    const c = await clip("c3");
    expect(c.start).toBeCloseTo(1.5, 1);
    expect(c.in).toBeCloseTo(1.0, 1); // was 0.5
    expect(c.out).toBe(2.5); // right edge content unchanged
    await page.keyboard.press("Control+z");
  });

  it("splits at the playhead with Ctrl+K and deletes with Delete", async () => {
    await page.evaluate(() => window.chrisCut.seek(1));
    await page.click('[data-clip="c1"]', { position: { x: 20, y: 10 } });
    await page.waitForFunction(() => (window.chrisCut.state().selection as { id?: string })?.id === "c1");
    expect((await page.evaluate(() => window.chrisCut.state())).time).toBeCloseTo(1, 3);
    await page.keyboard.press("Control+k");
    const p = await project();
    const pieces = p.clips.filter((c) => c.asset === "bruto" && c.track === "v1");
    expect(pieces.length).toBe(3);
    const right = p.clips.find((c) => c.id.startsWith("c1_"))!;
    expect(right).toMatchObject({ start: 1, in: 1, out: 2 });
    // The new piece is selected: delete it.
    await page.keyboard.press("Delete");
    expect((await project()).clips.some((c) => c.id === right.id)).toBe(false);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    expect((await project()).clips.filter((c) => c.asset === "bruto").length).toBe(2);
  });

  it("adds a track, hides it, deletes it", async () => {
    await page.click(".tl-toolbar .add-track");
    let p = await project();
    expect(p.tracks.length).toBe(4);
    const id = p.tracks[3].id;
    // The new track is the top one: its row comes right after the "new track" lane's.
    const head = page.locator(`.tl-head[data-track="${id}"]`);
    expect(await page.locator(".tl-head[data-track]").first().getAttribute("data-track")).toBe(id);
    await head.hover();
    await head.locator(`button[aria-label="${t("timeline.hideTrack")}"]`).click();
    p = await project();
    expect(p.tracks.find((tt) => tt.id === id)!.hidden).toBe(true);
    await head.hover();
    await head.locator(`button[aria-label="${t("timeline.deleteTrack")}"]`).click();
    expect((await project()).tracks.length).toBe(3);
  });
});

describe("saving", () => {
  it("an edit refused as invalid does not drop the save of the edit before it", async () => {
    const applied = await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      p.clips.find((c) => c.id === "c1")!.name = "kept";
      const first = s.apply(p);
      // Right after it, before its save went out: a project that is not valid.
      const bad = structuredClone(s.project);
      bad.clips[0].start = -1;
      return [first, s.apply(bad)];
    });
    expect(applied).toEqual([true, false]);
    // Told in the person's language, with where it is: never the schema's own words ("Invalid project: … Too small: expected number to be >=0").
    const said = (await page.locator("#message .message-text").textContent()) ?? "";
    expect(said).toBe(t("main.invalidEdit", { where: "clips.0.start" }));
    expect(said).not.toMatch(/Invalid project|expected/);
    await page.locator("#message .message-x").click();
    expect((await saved()).clips.find((c) => c.id === "c1")!.name).toBe("kept");
    expect((await clip("c1")).start).toBeGreaterThanOrEqual(0);
  });
});

describe("preview handles and inspector", () => {
  it("selects a clip by clicking it on the preview and moves it", async () => {
    const v = await box("#viewport");
    const k = v.width / 1080;
    // b-roll centered at (540, 500) in frame px.
    const at = { x: v.x + 540 * k, y: v.y + 500 * k };
    await drag(at, { x: at.x + 50, y: at.y + 80 }, { alt: true });
    const sel = await page.evaluate(() => window.chrisCut.state().selection);
    expect(sel).toEqual({ kind: "clip", id: "c3" });
    const tt2 = (await clip("c3")).transform;
    expect(tt2.x).toBeCloseTo(540 + 50 / k, -1);
    expect(tt2.y).toBeCloseTo(500 + 80 / k, -1);
    await page.keyboard.press("Control+z");
  });

  it("the speed's value has room to show next to the reverse button, and the time labels are whole", async () => {
    // The slowest preset is the longest value.
    await page.evaluate(() => {
      const p = structuredClone(window.chrisCut.store.project);
      p.clips.find((c) => c.id === "c1")!.speed = 0.25;
      window.chrisCut.store.apply(p);
      window.chrisCut.store.select({ kind: "clip", id: "c1" });
    });
    await page.locator(".speed-cell [data-act=reverse]").waitFor();
    const fits = await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>(".speed-cell input")!;
      const labels = [...document.querySelectorAll<HTMLElement>(".insp section.tgrid > .tcell > label")];
      return { value: input.value, whole: input.scrollWidth <= input.clientWidth, labels: labels.map((l) => l.scrollWidth <= l.clientWidth) };
    });
    expect(fits).toEqual({ value: "0.25", whole: true, labels: [true, true, true, true] });
  });

  it("zooms with a corner handle", async () => {
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    const h = await box(".sel-box .br");
    const v = await box("#viewport");
    const k = v.width / 1080;
    const c = { x: v.x + 540 * k, y: v.y + 500 * k };
    const from = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    // Pull the corner twice as far from the center → scale doubles.
    await drag(from, { x: c.x + (from.x - c.x) * 2, y: c.y + (from.y - c.y) * 2 });
    expect((await clip("c3")).transform.scale).toBeCloseTo(1.8, 1); // was 0.9
    await page.keyboard.press("Control+z");
  });

  it("edits zoom and rotation from the inspector", async () => {
    await page.click('[data-clip="c3"]', { position: { x: 20, y: 10 } });
    const zoom = page.locator(".f.prow", { hasText: t("inspector.zoom") }).locator(".sc-in");
    await zoom.fill("150");
    await zoom.press("Enter");
    expect((await clip("c3")).transform.scale).toBeCloseTo(1.5, 5);
    await page.locator('.insp .ib[data-icon="refresh"]').click();
    expect((await clip("c3")).transform).toMatchObject({ scale: 1, rotation: 0, fit: "contain" });
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
  });

  it("chroma key presets, RGB color and eyedropper", async () => {
    await page.evaluate(() => window.chrisCut.seek(1.6));
    await page.click('[data-clip="t1"]');
    await inspTab(page, "effects");
    // The switch shows or hides its options at once (it used to need another selection:
    // the focused checkbox held the inspector's re-render back).
    const toggle = page.locator('[data-act="chroma-toggle"]');
    await toggle.click();
    expect((await clip("t1")).chromaKey?.enabled).toBe(false);
    await page.locator(".swatch[data-color]").first().waitFor({ state: "detached" });
    await toggle.click();
    await page.locator('.swatch[data-color="blue"]').waitFor();
    await page.locator('.swatch[data-color="blue"]').click();
    expect((await clip("t1")).chromaKey).toMatchObject({ enabled: true, color: "blue" });
    await page.locator('.swatch[data-color="magenta"]').click();
    expect((await clip("t1")).chromaKey!.color).toBe("magenta");
    // A custom color: from the color well, then its hex appears beside it and can be typed.
    const sec = page.locator(".chroma-sec");
    expect(await sec.locator("input.hex").count()).toBe(0);
    await sec.locator(".swatch.custom input[type=color]").fill("#12ab34");
    expect((await clip("t1")).chromaKey!.color).toBe("#12AB34");
    const hex = sec.locator("input.hex");
    expect(await hex.inputValue()).toBe("#12AB34");
    await hex.fill("#22BB44");
    await hex.press("Enter");
    expect((await clip("t1")).chromaKey!.color).toBe("#22BB44");

    // Eyedropper on the right side of the frame, where the transition is pure green.
    await sec.locator(`button[aria-label="${t("inspector.pickTip")}"]`).click();
    const v = await box("#viewport");
    await page.mouse.click(v.x + v.width * 0.85, v.y + v.height * 0.5);
    const picked = (await clip("t1")).chromaKey!.color;
    const n = parseInt(picked.slice(1), 16);
    expect((n >> 8) & 255).toBeGreaterThan(200); // G
    expect((n >> 16) & 255).toBeLessThan(80); // R
    expect(n & 255).toBeLessThan(80); // B

    await page.locator('.swatch[data-color="green"]').click();
    const sim = page.locator(".f.slider", { hasText: t("inspector.tolerance") }).locator('input[type="number"]');
    await sim.fill("30");
    await sim.press("Enter");
    expect((await clip("t1")).chromaKey).toMatchObject({ color: "green", similarity: 0.3 });
    expect((await saved()).clips.find((c) => c.id === "t1")!.chromaKey).toMatchObject({ color: "green", similarity: 0.3 });
  });
});

describe("subtitles", () => {
  it("edits the text in place with a double click on the preview", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.5));
    const s = await box(".subtitle");
    await page.mouse.dblclick(s.x + s.width / 2, s.y + s.height / 2);
    const ta = page.locator(".inline-edit");
    await ta.fill("Texto novo");
    await ta.press("Enter");
    expect((await project()).subtitles.items[0].text).toBe("Texto novo");
    expect((await saved()).subtitles.items[0].text).toBe("Texto novo");
  });

  it("drags subtitles on the preview to move them all", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.5));
    const before = (await project()).subtitles.style.y;
    const s = await box(".subtitle");
    await drag({ x: s.x + s.width / 2, y: s.y + s.height / 2 }, { x: s.x + s.width / 2, y: s.y + s.height / 2 - 100 }, { alt: true });
    const after = (await project()).subtitles.style.y!;
    const k = (await box("#viewport")).width / 1080;
    expect(after).toBeCloseTo(before! - 100 / k, -1);
  });

  it("moves a subtitle on the timeline", async () => {
    const before = (await project()).subtitles.items[1].start;
    const b = await box('[data-sub="1"]');
    const len = (await project()).subtitles.items[1];
    const pps = b.width / (len.end - len.start);
    await drag({ x: b.x + b.width / 2, y: b.y + b.height / 2 }, { x: b.x + b.width / 2 + pps * 0.3, y: b.y + b.height / 2 }, { alt: true });
    expect((await project()).subtitles.items[1].start).toBeCloseTo(before + 0.3, 1);
  });
});

describe("media library", () => {
  it("a video and a picture show what is in them, in the library and on their clips", async () => {
    const loaded = (sel: string) => page.evaluate((q) => [...document.querySelectorAll<HTMLImageElement>(q)].filter((i) => i.complete && i.naturalWidth > 0).length, sel);
    // The library: one picture per video and image.
    await expect.poll(() => loaded(".lib-item .lib-thumb")).toBeGreaterThanOrEqual(3);
    // The timeline: each video clip's first frame, at its own source time; the last one too when there is room.
    await expect.poll(() => loaded(".tl-clip .tl-thumb.head")).toBeGreaterThanOrEqual(3);
    const p = await project();
    const c2 = p.clips.find((c) => c.id === "c2")!;
    const head = page.locator('.tl-clip[data-clip="c2"] .tl-thumb.head');
    expect(await head.getAttribute("src")).toBe(`/api/footage/thumb/bruto?t=${Math.round(c2.in * 10) / 10}`);
    // Behind the name: the name starts after the picture.
    const pic = (await head.boundingBox())!;
    const label = (await page.locator('.tl-clip[data-clip="c2"] .label').boundingBox())!;
    expect(label.x).toBeGreaterThanOrEqual(pic.x + pic.width);
  });

  it("imports a file in place through the file browser", async () => {
    await page.click('.lib-head [data-act="import"]');
    await page.locator(".fs-row.dir", { hasText: "media" }).click();
    await page.locator(".fs-row.file", { hasText: "broll.mp4" }).click();
    await page.locator(".fsdlg button", { hasText: t("library.importOk") }).last().click();
    // broll.mp4 is already an asset: no duplicate is created.
    await page.waitForTimeout(500);
    expect((await project()).assets.filter((a) => a.path === "media/broll.mp4").length).toBe(1);
  });

  it("uploads a dropped file and drags it to the timeline", async () => {
    // Simulate dropping a PNG from the OS onto the library.
    const png = await readFile(path.join(dir, "media", "logo.png"));
    await page.evaluate(async (bytes) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], "selo.png", { type: "image/png" }));
      const lib = document.querySelector(".lib")!;
      lib.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
      lib.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, [...png]);
    await page.waitForFunction(() => window.chrisCut.store.project.assets.some((a) => a.id === "selo"), null, { timeout: 10000 });
    expect(existsSync(path.join(dir, "media", "selo.png"))).toBe(true);

    // Drag it from the library to the empty "new track" row at ~1 s.
    const lane = await box('[data-lane="new"]');
    const ruler = await box(".tl-ruler");
    const tl = (await project()).clips.length;
    await page.locator(".lib-item", { hasText: "selo" }).dragTo(page.locator('[data-lane="new"]'), {
      targetPosition: { x: Math.max(5, (ruler.width / 14) * 1), y: lane.height / 2 },
    });
    const p = await project();
    expect(p.clips.length).toBe(tl + 1);
    const added = p.clips[p.clips.length - 1];
    expect(added).toMatchObject({ asset: "selo", duration: 5, transform: { fit: "none" } });
    expect(p.tracks.length).toBe(4);
  });
});

describe("phase 4: transitions, keyframes, shortcuts", () => {
  it("Ctrl+D puts a cross dissolve on the cut; its edge drags the duration; Delete removes it", async () => {
    await page.evaluate(() => window.chrisCut.seek(2));
    await page.keyboard.press("Control+d");
    let c2 = await clip("c2");
    expect(c2.transitionIn).toMatchObject({ type: "dissolve", duration: 1 });
    const tt3 = page.locator('[data-trans="c2:in"]');
    await expect.poll(() => tt3.count()).toBe(1);
    const b = await box('[data-trans="c2:in"]');
    const pps = b.width; // 1 s box
    await drag({ x: b.x + b.width - 2, y: b.y + b.height / 2 }, { x: b.x + b.width - 2 + pps * 0.25, y: b.y + b.height / 2 }, { alt: true });
    c2 = await clip("c2");
    expect(c2.transitionIn!.duration).toBeCloseTo(1.5, 1);
    await page.click('[data-trans="c2:in"]', { position: { x: 20, y: 5 } });
    expect((await page.evaluate(() => window.chrisCut.state())).selection).toMatchObject({ kind: "transition", clipId: "c2", side: "in" });
    await page.keyboard.press("Delete");
    expect((await clip("c2")).transitionIn).toBeUndefined();
  });

  it("keyframes: ⏱ on Position then a change at another time animates x and y together; ◆ shows on the timeline; ] jumps", async () => {
    await page.evaluate(() => window.chrisCut.seek(1));
    await page.click('[data-clip="c3"]', { position: { x: 30, y: 10 } });
    await inspTab(page, "image");
    // Without keyframes the row shows only ⏱, which adds the first one; ‹ ◆ › appear once it is animated.
    const row = page.locator('.insp [data-prop="xy"]');
    expect(await row.locator(".kf").count()).toBe(1);
    await row.locator(".kf.watch").click();
    expect(await row.locator(".kf").count()).toBe(4);
    expect((await clip("c3")).keyframes?.x).toHaveLength(1);
    await page.keyboard.press("Control+z");
    expect((await clip("c3")).keyframes?.x ?? []).toHaveLength(0);
    await page.locator('.insp [data-prop="xy"] .kf.watch').click();
    expect((await clip("c3")).keyframes?.x).toHaveLength(1);
    expect((await clip("c3")).keyframes?.y).toHaveLength(1);
    await page.evaluate(() => window.chrisCut.seek(2));
    const x = page.locator('.insp [data-prop="xy"] .sc-in').first();
    await x.fill("700");
    await x.press("Enter");
    const kx = (await clip("c3")).keyframes!.x!;
    expect(kx.map((k) => [k.t, k.v])).toEqual([
      [0, 540],
      [1, 700],
    ]);
    // One position keyframe: y got a key at the same instant.
    expect((await clip("c3")).keyframes!.y!.map((k) => k.t)).toEqual([0, 1]);
    await expect.poll(() => page.locator(".tl-kf").count()).toBe(2);
    // Halfway between the keyframes the inspector shows the interpolated value.
    await page.evaluate(() => window.chrisCut.seek(1.5));
    await expect.poll(() => page.locator('.insp [data-prop="xy"] .sc-in').first().inputValue()).toBe("620");
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.keyboard.press("BracketRight");
    expect((await page.evaluate(() => window.chrisCut.state())).time).toBeCloseTo(2, 3);
    await page.keyboard.press("BracketLeft");
    expect((await page.evaluate(() => window.chrisCut.state())).time).toBeCloseTo(1, 3);
    // Dragging a ◆ on the timeline moves every property keyed there (one undo step).
    const a = (await page.locator(".tl-kf").nth(0).boundingBox())!;
    const b = (await page.locator(".tl-kf").nth(1).boundingBox())!;
    const second = b.x - a.x; // 1 s in pixels
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + second / 4, b.y + b.height / 2, { steps: 4 });
    await page.mouse.move(b.x + b.width / 2 + second / 2, b.y + b.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await clip("c3")).keyframes!.x!.map((k) => k.t)).toEqual([0, 1.5]);
    expect((await clip("c3")).keyframes!.y!.map((k) => k.t)).toEqual([0, 1.5]);
    expect((await clip("c3")).keyframes!.x![1].v).toBe(700);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await clip("c3")).keyframes!.x!.map((k) => k.t)).toEqual([0, 1]);
  });

  it("shortcuts: ↓ next edit point, I/O marks, razor tool, Alt+drag duplicates, ? opens the list", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.2));
    await page.keyboard.press("ArrowDown");
    expect((await page.evaluate(() => window.chrisCut.state())).time).toBeCloseTo(1, 3);
    await page.keyboard.press("i");
    await page.evaluate(() => window.chrisCut.seek(3));
    await page.keyboard.press("o");
    await expect.poll(() => page.locator(".tl-marks").count()).toBe(1);
    await page.keyboard.press("Control+Shift+x");
    await expect.poll(() => page.locator(".tl-marks").count()).toBe(0);

    // Razor: click in the middle of c1 (0–2 s) cuts it there.
    await page.keyboard.press("c");
    const c1 = await box('[data-clip="c1"]');
    await page.keyboard.press("s"); // magnet off: cut exactly where clicked
    await page.mouse.click(c1.x + c1.width / 2, c1.y + c1.height / 2);
    await page.keyboard.press("s");
    await page.keyboard.press("v");
    const pieces = (await project()).clips.filter((c) => c.asset === "bruto" && c.track === "v1");
    expect(pieces.length).toBe(3);
    expect((await clip("c1")).out).toBeCloseTo(1, 1);

    // Alt+drag: a copy moves, the original stays.
    await reset();
    const n = (await project()).clips.length;
    const b = await box('[data-clip="c3"]');
    const at = grab(b);
    await page.keyboard.down("Alt");
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(at.x + (b.width / 4) * (i / 8), at.y);
    await page.mouse.up();
    await page.keyboard.up("Alt");
    const p = await project();
    expect(p.clips.length).toBe(n + 1);
    expect(p.clips.find((c) => c.id === "c3")!.start).toBe(1);
    expect(p.clips[p.clips.length - 1].start).toBeCloseTo(1.5, 1);

    // ? opens the list (one category at a time); ? again or Esc closes it.
    await page.keyboard.press("Shift+?");
    const dlg = page.locator("dialog.shortcuts[open]");
    await expect.poll(() => dlg.count()).toBe(1);
    expect(await dlg.locator(".sc-cat.on").count()).toBe(1);
    const firstRows = await dlg.locator(".sc-row").count();
    expect(firstRows).toBe(8); // Playback
    await dlg.locator(".sc-cat").nth(3).click(); // Editing
    expect(await dlg.locator(".sc-row").count()).toBe(16); // with Shift + H, Shift + V (flip) and Shift + F (freeze frame)
    // Typing a letter goes to the search, across every category.
    await dlg.locator(".sc-cat.on").focus();
    await page.keyboard.type("undo");
    expect(await dlg.locator(".sc-search").inputValue()).toBe("undo");
    await expect.poll(async () => (await dlg.locator(".sc-row").allTextContents()).length).toBeGreaterThan(0);
    const hits = await dlg.locator(".sc-row").allTextContents();
    expect(hits.length).toBeLessThan(5);
    expect(hits.every((r) => /undo/i.test(r))).toBe(true);
    await dlg.locator(".sc-search").fill("");
    await dlg.locator(".sc-cat.on").focus();
    await page.keyboard.press("Shift+?");
    await expect.poll(() => page.locator("dialog.shortcuts[open]").count()).toBe(0);
    // Brazilian keyboards without the ? key: AltGr + W (Ctrl + Alt on Windows) is "?", not W (ripple trim).
    const before = JSON.stringify(await project());
    await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "?", code: "KeyW", ctrlKey: true, altKey: true, bubbles: true })));
    await expect.poll(() => page.locator("dialog.shortcuts[open]").count()).toBe(1);
    expect(JSON.stringify(await project())).toBe(before);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator("dialog.shortcuts[open]").count()).toBe(0);
  });
});

describe("tooltips", () => {
  it("a pressed button's tooltip stays away until the pointer leaves it (it would cover what the click opened)", async () => {
    const b = await box(".tl-toolbar .magnet");
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await page.mouse.move(at.x, at.y);
    await expect.poll(() => page.locator(".tip.on").count()).toBe(1);
    await page.mouse.down();
    await page.mouse.up();
    expect(await page.locator(".tip.on").count()).toBe(0);
    // Still over the button, moving a little: longer than the tooltip's delay, and it stays away.
    for (let i = 0; i < 4; i++) {
      await page.mouse.move(at.x + (i % 2 ? 2 : -2), at.y + 1);
      await page.waitForTimeout(200);
      expect(await page.locator(".tip.on").count()).toBe(0);
    }
    // Away and back: a hover like any other.
    await page.mouse.move(at.x, at.y - 200);
    await page.mouse.move(at.x, at.y);
    await expect.poll(() => page.locator(".tip.on").count()).toBe(1);
    await page.mouse.move(at.x, at.y - 200);
    // The click toggled the magnet: back as it was.
    await page.keyboard.press("s");
  });
});

describe("an empty timeline", () => {
  it("the first clip put on it starts at 0 and is shown whole (the empty lanes are one second wide)", async () => {
    // Another project in the same folder: the sample's media, nothing on the timeline.
    const emptyFile = path.join(dir, "empty.chris");
    await writeFile(emptyFile, JSON.stringify({ ...original, clips: [], subtitles: { ...original.subtitles, items: [] }, editor: undefined }));
    const other = await startServer({ projectFile: emptyFile, port: 0, log: false });
    const p2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errs: string[] = [];
    p2.on("pageerror", (e) => errs.push(e.message));
    try {
      await p2.goto(other.url);
      await p2.waitForFunction(() => window.chrisCut?.store.project?.assets.length > 0, null, { timeout: 90_000 });
      await p2.locator(".lib-item", { hasText: "broll" }).first().waitFor();
      const lane = await boxOf(p2, '[data-lane="v1"]');
      await p2.locator(".lib-item", { hasText: "broll" }).first().dragTo(p2.locator('[data-lane="v1"]'), { targetPosition: { x: lane.width / 2, y: lane.height / 2 } });
      await p2.waitForFunction(() => window.chrisCut.store.project.clips.length === 1);
      // Dropped in the middle of the empty lane: it starts at 0 all the same (no sliver of black before it).
      expect(await p2.evaluate(() => window.chrisCut.store.project.clips[0].start)).toBe(0);
      const view = await boxOf(p2, ".tl-scroll");
      await expect.poll(async () => (await boxOf(p2, "[data-clip]")).width).toBeLessThanOrEqual(view.width);
      expect((await boxOf(p2, "[data-clip]")).width).toBeGreaterThan(view.width * 0.6);
      // Only the first: a second clip keeps the zoom the person has.
      const one = (await boxOf(p2, "[data-clip]")).width;
      await p2.evaluate(() => {
        const p = structuredClone(window.chrisCut.store.project);
        const c = p.clips[0];
        p.clips.push({ ...c, id: "again", start: c.start + 60 });
        window.chrisCut.store.apply(p);
      });
      await p2.locator('[data-clip="again"]').waitFor({ state: "attached" });
      expect((await boxOf(p2, `[data-clip="${(await p2.evaluate(() => window.chrisCut.store.project.clips[0].id))}"]`)).width).toBeCloseTo(one, 0);
      expect(errs).toEqual([]);
    } finally {
      await p2.close();
      await other.close();
    }
  });
});

describe("the page reloads by itself (a change of language)", () => {
  it("what was done can still be undone and redone after it; a plain reload starts with no steps", async () => {
    const name = () => page.evaluate(() => window.chrisCut.store.project.name);
    const can = () => page.evaluate(() => [window.chrisCut.store.canUndo, window.chrisCut.store.canRedo]);
    const loaded = () => page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    const was = await name();
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, name: "Named once" });
      s.apply({ ...s.project, name: "Named twice" });
      s.apply({ ...s.project, name: "Named three times" });
      s.undo();
    });
    await expect.poll(name).toBe("Named twice");
    // What Settings does before reloading in another language: save, then put the steps away.
    await page.evaluate(async () => {
      await window.chrisCut.store.flush();
      window.chrisCut.store.keepHistory();
    });
    await page.reload();
    await loaded();
    expect(await name()).toBe("Named twice");
    expect(await can()).toEqual([true, true]);
    await page.evaluate(() => window.chrisCut.store.redo());
    await expect.poll(name).toBe("Named three times");
    await page.evaluate(() => (window.chrisCut.store.undo(), window.chrisCut.store.undo()));
    await expect.poll(name).toBe("Named once");
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(name).toBe(was);
    // The steps are taken once, and only by the page they were kept for: a reload by hand starts clean.
    await page.evaluate(() => window.chrisCut.store.flush());
    await page.reload();
    await loaded();
    expect(await name()).toBe(was);
    expect(await can()).toEqual([false, false]);
    // Steps kept for another content (the project changed meanwhile) are dropped, not applied.
    await page.evaluate(async () => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, name: "Kept" });
      await s.flush();
      s.keepHistory();
      s.apply({ ...s.project, name: "Changed after" });
      await s.flush();
    });
    await page.reload();
    await loaded();
    expect(await name()).toBe("Changed after");
    expect(await can()).toEqual([false, false]);
    await page.evaluate(async (n) => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, name: n });
      await s.flush();
    }, was);
  });
});

describe("result", () => {
  it("the edited project is valid on disk and renders", async () => {
    const p = await saved();
    expect(p.clips.length).toBeGreaterThan(4);
    const job = await (await fetch(srv.url + "/api/render", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ draft: true }) })).json();
    for (;;) {
      const j = await (await fetch(`${srv.url}/api/jobs/${job.id}`)).json();
      if (j.status === "done") break;
      if (j.status === "error") throw new Error(j.error);
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
