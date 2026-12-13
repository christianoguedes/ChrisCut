/**
 * The timeline does work in proportion to what changed and what is on screen,
 * never to the length of the project (work is counted, never milliseconds):
 *
 * - its DOM holds the part of the project the lanes show (plus a margin), so
 *   it does not grow with the number of clips and captions;
 * - a step of a drag or a trim, a selection, an undo touch only the blocks
 *   they change ("timeline.patch"); the whole timeline is rebuilt
 *   ("timeline.render") only by a zoom or a change of the tracks;
 * - scrolling fills in what comes into view, a burst of zoom wheel events is
 *   one zoom, and a playing frame touches nothing;
 * - and with most of the project out of the DOM every gesture still lands on
 *   the right clip, time and track;
 * - waveforms: two requests at a time (a save is never kept waiting by them),
 *   kept per file and forgotten when the file leaves the project, and the
 *   same bars as before, however they are cut.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import type { EditorState, Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { pruneWaveforms, waveData, waveKey, waveformCacheSize, wavePath, WAVEFORM_FETCHES, type Wave } from "../web/src/ui/waveform.js";
import { freshDir } from "./helpers.js";

/** The page's window as this file uses it: the automation hook (web/src/main.ts) and a few notes of its own. */
interface W {
  chrisCut: {
    perf: { counters(): Record<string, number>; reset(): void };
    booted: Promise<void>;
    engine: { play(): void; pause(): void; time: number; playing: boolean };
    seek(t: number): Promise<void>;
    state(): { time: number; clips: number; selection: unknown; saveState: string };
    store: {
      project: Project;
      saveState: string;
      apply(p: Project): boolean;
      undo(): void;
      redo(): void;
      select(sel: unknown): void;
      setView(v: Partial<EditorState>): void;
      flush(): Promise<void>;
    };
  };
  before: Project;
}

const PPS = 100;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

/** 300 one-second clips on v1, 150 on v2 (every other one with a linked caption), 60 stills on v3, sound from five files on v4, 600 word captions. */
function bigProject(base: Project): Project {
  const p = structuredClone(base) as Project;
  const clip = (c: Record<string, unknown>) => c as unknown as Project["clips"][number];
  p.assets = [...p.assets.filter((a) => a.id !== "transicao"), ...[1, 2, 3].map((n) => ({ id: `a${n}`, type: "video" as const, path: `media/a${n}.mp4` }))];
  p.tracks = [...p.tracks, { id: "v4", name: "Sounds" } as Project["tracks"][number]];
  p.clips = [];
  for (let i = 0; i < 300; i++) p.clips.push(clip({ id: `c${i}`, asset: "bruto", track: "v1", start: i, in: i % 10, out: (i % 10) + 1 }));
  for (let i = 0; i < 150; i++) p.clips.push(clip({ id: `b${i}`, asset: "broll", track: "v2", start: 2 * i + 0.25, in: 0.5, out: 2 }));
  for (let i = 0; i < 60; i++) p.clips.push(clip({ id: `g${i}`, asset: "logo", track: "v3", start: 5 * i, duration: 5 }));
  for (let i = 0; i < 6; i++) p.clips.push(clip({ id: `e${i}`, asset: `a${(i % 3) + 1}`, track: "v4", start: 2 * i, in: 0, out: 2 }));
  const items: Record<string, unknown>[] = [];
  for (let i = 0; i < 600; i++) items.push({ start: i * 0.5, end: i * 0.5 + 0.4, text: `w${i}` });
  for (let i = 0; i < 150; i += 2) items.push({ id: `k${i}`, clip: `b${i}`, start: 2 * i + 0.45, end: 2 * i + 1.25, text: `k${i}` });
  items.sort((x, y) => (x.start as number) - (y.start as number));
  p.subtitles = { ...p.subtitles, items: items as unknown as Project["subtitles"]["items"] };
  p.editor = { zoom: PPS, snap: false, playhead: 0 };
  return p;
}

/** Runs `fn` in the page with its window (a function that uses nothing from this file). */
const w = <T>(fn: (win: W) => T | Promise<T>): Promise<T> => page.evaluate(`(${fn.toString()})(window)`) as Promise<T>;
const project = () => w((win) => structuredClone(win.chrisCut.store.project));
const clipNow = async (id: string) => (await project()).clips.find((c) => c.id === id)!;
/** Lets what the page put off to the next frame happen. */
const frames = (n = 2) => page.evaluate((k) => new Promise<void>((done) => { const step = (i: number) => (i ? requestAnimationFrame(() => step(i - 1)) : done()); step(k); }), n);
async function reset(): Promise<void> {
  await frames();
  await w((win) => win.chrisCut.perf.reset());
}
const work = async () => {
  const c = await w((win) => win.chrisCut.perf.counters());
  return { render: c["timeline.render"] ?? 0, patch: c["timeline.patch"] ?? 0 };
};
/** What the timeline holds: every element under the lanes, and the ids of the blocks. */
const dom = () =>
  page.evaluate(() => {
    const tl = document.querySelector("#timeline .tl-content")!;
    return {
      nodes: tl.querySelectorAll("*").length,
      clips: [...tl.querySelectorAll<HTMLElement>("[data-clip]")].map((e) => e.dataset.clip!),
      subs: [...tl.querySelectorAll<HTMLElement>("[data-sub]")].map((e) => Number(e.dataset.sub)),
      ticks: tl.querySelectorAll(".tl-tick").length,
    };
  });
const view = () =>
  page.evaluate(() => {
    const s = document.querySelector<HTMLElement>("#timeline .tl-scroll")!;
    const r = s.getBoundingClientRect();
    return { left: r.left, top: r.top, width: s.clientWidth, height: s.clientHeight, scrollLeft: s.scrollLeft };
  });
async function box(selector: string) {
  for (let i = 0; i < 50; i++) {
    const b = await page.locator(selector).first().boundingBox({ timeout: 1000 }).catch(() => null);
    if (b && b.width > 0) return b;
    await page.waitForTimeout(50);
  }
  throw new Error(`no box for ${selector}`);
}
const scrollTo = async (x: number) => {
  await page.evaluate((v) => (document.querySelector("#timeline .tl-scroll")!.scrollLeft = v), x);
  await frames();
};
const zoomNow = () => w((win) => win.chrisCut.store.project.editor?.zoom);
async function opened(): Promise<void> {
  await page.waitForFunction(() => (window as unknown as W).chrisCut?.state().clips > 0);
  await w((win) => win.chrisCut.booted);
  await page.waitForSelector("#timeline .tl-wave");
  await frames();
}
/** The editor as the tests start from: 100 px per second, at the start, nothing selected (the saved view, opened again). */
async function fresh(): Promise<void> {
  await w(async (win) => {
    win.chrisCut.store.select(null);
    win.chrisCut.store.setView({ zoom: 100, playhead: 0 });
    await win.chrisCut.store.flush();
  });
  await page.waitForFunction(() => (window as unknown as W).chrisCut.store.saveState === "saved");
  await page.reload();
  await opened();
  expect(await zoomNow()).toBe(PPS);
  expect((await view()).scrollLeft).toBe(0);
}

beforeAll(async () => {
  const dir = await freshDir("perf-timeline");
  const file = await makeSample(dir, { long: true }); // bruto.mp4 12 s, broll.mp4 6 s (both with sound), logo.png
  for (const n of [1, 2, 3]) await copyFile(path.join(dir, "media", "broll.mp4"), path.join(dir, "media", `a${n}.mp4`));
  await writeFile(file, JSON.stringify(bigProject(JSON.parse(await readFile(file, "utf8")) as Project)));
  srv = await startServer({ projectFile: file, port: 0, log: false });
  for (;;) {
    const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
    if (jobs.every((j) => j.status === "done")) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  // Short lanes: the five of them fit in the timeline's height, so every block can be reached with the mouse.
  await page.addInitScript(() => (localStorage.setItem("chrisCut.chatOpen", "0"), localStorage.setItem("chrisCut.laneHeight", "34")));
  await page.goto(srv.url);
  await opened();
  await page.waitForTimeout(300);
  const lanes = await page.evaluate(() => {
    const s = document.querySelector("#timeline .tl-scroll")!;
    return [s.scrollHeight, s.clientHeight];
  });
  expect(lanes[0]).toBeLessThanOrEqual(lanes[1]!);
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("what the timeline holds", () => {
  it("is the part of the project in view, whatever the length of the project", async () => {
    expect(await zoomNow()).toBe(PPS);
    const v = await view();
    expect(v.width).toBeGreaterThan(700);
    // Waveforms arrive two at a time after the page opens and add their elements: count once they are all in.
    let d = await dom();
    for (let same = 0; same < 3; ) {
      await page.waitForTimeout(150);
      const next = await dom();
      same = next.nodes === d.nodes ? same + 1 : 0;
      d = next;
    }
    const p = await project();
    expect(p.clips.length).toBe(516);
    expect(p.subtitles.items.length).toBe(675);
    // One-second clips 100 px wide: a view of v.width px shows v.width / 100 of them per lane, and the margin a few more.
    const perLane = Math.ceil((v.width + 3 * 256) / PPS) + 1;
    expect(d.clips.length).toBeGreaterThan(v.width / PPS);
    expect(d.clips.length).toBeLessThanOrEqual(perLane * 4);
    expect(d.subs.length).toBeLessThanOrEqual(perLane * 3);
    expect(d.ticks).toBeLessThanOrEqual(perLane);
    expect(d.clips).toContain("c0");
    expect(d.clips).not.toContain("c150");
    // Everything drawn is in or near the view.
    const far = await page.evaluate(() => {
      const s = document.querySelector("#timeline .tl-scroll")!.getBoundingClientRect();
      return [...document.querySelectorAll<HTMLElement>("#timeline [data-clip], #timeline [data-sub], #timeline .tl-tick")].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.right < s.left - 600 || r.left > s.right + 600;
      }).length;
    });
    expect(far).toBe(0);

    // Twice the clips and captions, further on: the same elements.
    await w((win) => {
      const st = win.chrisCut.store;
      const now = st.project;
      st.apply({
        ...now,
        clips: [...now.clips, ...now.clips.map((c) => ({ ...c, id: `x${c.id}`, start: c.start + 300 }))],
        subtitles: { ...now.subtitles, items: [...now.subtitles.items, ...now.subtitles.items.map((s) => ({ ...s, id: s.id && `x${s.id}`, clip: s.clip && `x${s.clip}`, start: s.start + 300, end: s.end + 300 }))] },
      });
    });
    await frames();
    expect((await project()).clips.length).toBe(1032);
    const twice = await dom();
    expect(twice.clips).toEqual(d.clips);
    expect(twice.subs).toEqual(d.subs);
    expect(twice.nodes).toBe(d.nodes);
    await w((win) => win.chrisCut.store.undo());
    await frames();
  });

  it("with the whole project on screen, blocks too narrow to tell apart are one block each", async () => {
    await page.keyboard.press("\\");
    await frames();
    expect(await zoomNow()).toBeUndefined();
    const v = await view();
    // No more blocks than fit side by side (4 px each) in the view and its margin, in the 5 lanes.
    const most = (Math.ceil((v.width + 3 * 256) / 4) + 1) * 5 + 100;
    const once = await dom();
    expect(once.nodes).toBeLessThanOrEqual(most);
    // Four times the project in the same view: blocks share their pixels, and the DOM stays within the same bound.
    await w((win) => {
      const st = win.chrisCut.store;
      const now = st.project;
      const more = (k: number) => now.clips.map((c) => ({ ...c, id: `x${k}${c.id}`, start: c.start + 300 * k }));
      st.apply({ ...now, clips: [...now.clips, ...more(1), ...more(2), ...more(3)] });
    });
    await page.keyboard.press("\\");
    await frames();
    const many = await dom();
    expect((await project()).clips.length).toBe(2064);
    expect(many.clips.length).toBeLessThan(2064 / 2);
    expect(many.nodes).toBeLessThanOrEqual(most);
    // A selected clip is always drawn, whole (with its grips).
    const hidden = (await project()).clips.find((c) => c.id.startsWith("x1c") && !many.clips.includes(c.id))!.id;
    await page.evaluate((id) => (window as unknown as W).chrisCut.store.select({ kind: "clip", id }), hidden);
    expect(await page.locator(`#timeline [data-clip="${hidden}"].sel .tl-edge`).count()).toBe(2);
    await w((win) => (win.chrisCut.store.select(null), win.chrisCut.store.undo()));
    expect((await project()).clips.length).toBe(516);
  });
});

describe("work per gesture", () => {
  it("selecting touches the two blocks that change", async () => {
    await fresh();
    await w((win) => win.chrisCut.store.select({ kind: "clip", id: "b1" }));
    await reset();
    await w((win) => win.chrisCut.store.select({ kind: "clip", id: "b3" }));
    expect(await work()).toEqual({ render: 0, patch: 2 });
    expect(await page.locator("#timeline .tl-clip.sel").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.clip))).toEqual(["b3"]);
    // A clip with a caption linked to it: the caption shows it too.
    await reset();
    await w((win) => win.chrisCut.store.select({ kind: "clip", id: "b2" }));
    expect(await work()).toEqual({ render: 0, patch: 3 });
    const linked = await page.locator("#timeline .tl-sub.sel-linked").evaluateAll((els) => els.map((e) => (e as HTMLElement).title));
    expect(linked.length).toBe(1);
    expect(linked[0]).toContain("k2");
    await w((win) => win.chrisCut.store.select(null));
  });

  it("a 20-step drag patches the dragged clip and its linked caption, and nothing is rebuilt; undo the same", async () => {
    const b = await box('#timeline [data-clip="b2"]');
    const before = await project();
    const c0 = before.clips.find((c) => c.id === "b2")!;
    const k0 = before.subtitles.items.find((s) => s.id === "k2")!;
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await w((win) => void (win.before = win.chrisCut.store.project));
    await reset();
    for (let i = 1; i <= 20; i++) await page.mouse.move(x + i * 1.5, y);
    const moving = await work();
    expect(moving.render).toBe(0);
    // Per step: the clip and its caption.
    expect(moving.patch).toBeGreaterThanOrEqual(2);
    expect(moving.patch).toBeLessThanOrEqual(40);
    // The block follows the pointer while dragging.
    // The block follows the pointer while dragging (to the frame: 1/30 s is 3.3 px).
    expect(Math.abs((await box('#timeline [data-clip="b2"]')).x - (b.x + 30))).toBeLessThan(3.4);
    await page.mouse.up();
    await frames();
    expect((await work()).render).toBe(0);
    const c1 = await clipNow("b2");
    expect(c1.start).toBeCloseTo(c0.start + 30 / PPS, 1);
    const k1 = (await project()).subtitles.items.find((s) => s.id === "k2")!;
    expect(k1.start - k0.start).toBeCloseTo(c1.start - c0.start, 5);
    // Nothing else changed: every other clip and caption is the object it was.
    const others = await w((win) => {
      const now = win.chrisCut.store.project;
      return {
        clips: now.clips.filter((c) => !win.before.clips.includes(c)).map((c) => c.id),
        subs: now.subtitles.items.filter((s) => !win.before.subtitles.items.includes(s)).map((s) => s.id),
      };
    });
    expect(others).toEqual({ clips: ["b2"], subs: ["k2"] });

    await reset();
    await page.keyboard.press("Control+z");
    await frames();
    const undone = await work();
    expect(undone.render).toBe(0);
    expect(undone.patch).toBeLessThanOrEqual(3);
    expect((await clipNow("b2")).start).toBe(c0.start);
    expect((await box('#timeline [data-clip="b2"]')).x).toBeCloseTo(b.x, 0);
    await reset();
    await page.keyboard.press("Control+Shift+z");
    await frames();
    expect((await work()).render).toBe(0);
    expect((await clipNow("b2")).start).toBe(c1.start);
    await page.keyboard.press("Control+z");
    await w((win) => win.chrisCut.store.select(null));
  });

  it("a trim patches the trimmed clip, whose wave is cut again", async () => {
    await page.waitForSelector('#timeline [data-clip="c3"] .tl-wave');
    const b = await box('#timeline [data-clip="c3"]');
    const c0 = await clipNow("c3");
    const waveBefore = await page.locator('#timeline [data-clip="c3"] .tl-wave').getAttribute("viewBox");
    const x = b.x + b.width - 2;
    // Above the fade handle that sits on this corner of the wave.
    const y = b.y + 4;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await reset();
    for (let i = 1; i <= 10; i++) await page.mouse.move(x - i * 3, y);
    const trimming = await work();
    expect(trimming.render).toBe(0);
    expect(trimming.patch).toBeGreaterThanOrEqual(1);
    expect(trimming.patch).toBeLessThanOrEqual(10);
    await page.mouse.up();
    const c1 = await clipNow("c3");
    expect(c1.start).toBe(c0.start);
    expect(c1.out! - c0.out!).toBeCloseTo(-30 / PPS, 1);
    expect((await box('#timeline [data-clip="c3"]')).width).toBeCloseTo((c1.out! - c1.in) * PPS, 0);
    expect(waveBefore).toBe("0 0 100 15");
    expect(await page.locator('#timeline [data-clip="c3"] .tl-wave').getAttribute("viewBox")).toBe(`0 0 ${Math.round((c1.out! - c1.in) * PPS)} 15`);
    await page.keyboard.press("Control+z");
    expect((await clipNow("c3")).out).toBe(c0.out);
    await w((win) => win.chrisCut.store.select(null));
  });

  it("an edit of one clip (a name) patches that clip", async () => {
    await reset();
    await w((win) => {
      const now = win.chrisCut.store.project;
      win.chrisCut.store.apply({ ...now, clips: now.clips.map((c) => (c.id === "c2" ? { ...c, name: "Renamed" } : c)) });
    });
    expect(await work()).toEqual({ render: 0, patch: 1 });
    expect(await page.locator('#timeline [data-clip="c2"] .label').textContent()).toBe("Renamed");
    // A change the timeline does not show (where the clip is in the picture): nothing to do.
    await reset();
    await w((win) => {
      const now = win.chrisCut.store.project;
      win.chrisCut.store.apply({ ...now, clips: now.clips.map((c) => (c.id === "c2" ? { ...c, transform: { ...c.transform, scale: 1.2 } } : c)) });
    });
    expect(await work()).toEqual({ render: 0, patch: 0 });
    await w((win) => win.chrisCut.store.undo());
    // A clip that is not drawn: nothing to do.
    await reset();
    await w((win) => {
      const now = win.chrisCut.store.project;
      win.chrisCut.store.apply({ ...now, clips: now.clips.map((c) => (c.id === "c250" ? { ...c, name: "Far" } : c)) });
    });
    expect(await work()).toEqual({ render: 0, patch: 0 });
    await w((win) => (win.chrisCut.store.undo(), win.chrisCut.store.undo()));
    expect(await page.locator('#timeline [data-clip="c2"] .label').textContent()).toBe("bruto");
  });

  it("a zoom step is one rebuild; a burst of wheel events is one zoom", async () => {
    await reset();
    await page.keyboard.press("=");
    await frames();
    expect((await work()).render).toBe(1);
    expect(await zoomNow()).toBe(150);
    const d = await dom();
    expect(d.clips.length).toBeLessThanOrEqual((Math.ceil(((await view()).width + 3 * 256) / 150) + 1) * 4);
    await page.keyboard.press("-");
    await frames();
    expect(await zoomNow()).toBeCloseTo(PPS, 1);

    const v = await view();
    await reset();
    await page.evaluate(([x, y]) => {
      const s = document.querySelector("#timeline .tl-scroll")!;
      for (let i = 0; i < 5; i++) s.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: -120, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    }, [v.left + 300, v.top + 60]);
    await frames();
    expect((await work()).render).toBe(1);
    expect(await zoomNow()).toBeCloseTo(PPS * 1.25 ** 5, 1);
    // Around the pointer: the time under it stays under it.
    const after = await view();
    expect((after.scrollLeft + 300) / (PPS * 1.25 ** 5)).toBeCloseTo((v.scrollLeft + 300) / PPS, 1);
    await page.evaluate(([x, y]) => {
      const s = document.querySelector("#timeline .tl-scroll")!;
      for (let i = 0; i < 5; i++) s.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: 120, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    }, [v.left + 300, v.top + 60]);
    await frames();
    expect(await zoomNow()).toBeCloseTo(PPS, 1);
  });
});

describe("scrolling", () => {
  it("fills in what comes into view and drops what left, without a rebuild", async () => {
    await fresh();
    const v = await view();
    const d0 = await dom();
    await reset();
    await page.mouse.move(v.left + v.width / 2, v.top + 80);
    // Small steps inside the margin: nothing to draw.
    for (let i = 0; i < 5; i++) await page.mouse.wheel(20, 0);
    await expect.poll(async () => (await view()).scrollLeft).toBe(100);
    await frames();
    expect(await work()).toEqual({ render: 0, patch: 0 });
    // A long way, in many steps.
    for (let i = 0; i < 40; i++) await page.mouse.wheel(120, 0);
    await expect.poll(async () => (await view()).scrollLeft).toBe(4900);
    await frames();
    const scrolled = await work();
    expect(scrolled.render).toBe(0);
    expect(scrolled.patch).toBeGreaterThan(0);
    const d1 = await dom();
    expect(d1.clips).toContain("c50");
    expect(d1.clips).not.toContain("c0");
    expect(Math.abs(d1.nodes - d0.nodes)).toBeLessThan(d0.nodes * 0.5);
    // The zoom bar follows.
    const thumb = await page.locator(".tl-zb-thumb").evaluate((e) => Number((e as HTMLElement).dataset.start));
    expect(thumb).toBeCloseTo(49, 1);
  });

  it("far from the start, every gesture lands on the right clip, time and track", async () => {
    await scrollTo(20000);
    const d = await dom();
    expect(d.clips).toContain("c205");
    expect(d.clips).not.toContain("c50");
    const v = await view();
    expect(v.scrollLeft).toBe(20000);

    // A click selects the clip under it.
    const c = await box('#timeline [data-clip="c203"]');
    expect(c.x).toBeCloseTo(v.left + 300, 0);
    await page.mouse.click(c.x + 50, c.y + 10);
    expect(await w((win) => win.chrisCut.state().selection)).toEqual({ kind: "clip", id: "c203" });
    // A click on a caption selects that caption.
    const sub = await page.locator('#timeline [data-sub]', { hasText: /^w410$/ }).first().boundingBox();
    await page.mouse.click(sub!.x + 15, sub!.y + 10);
    const sel = (await w((win) => win.chrisCut.state().selection)) as { kind: string; index: number };
    expect(sel.kind).toBe("subtitle");
    expect((await project()).subtitles.items[sel.index]!.text).toBe("w410");
    // The ruler seeks to the time under the pointer.
    const ruler = await box("#timeline .tl-ruler");
    await page.mouse.click(v.left + 450, ruler.y + 8);
    await expect.poll(() => w((win) => win.chrisCut.state().time)).toBeCloseTo(204.5, 1);

    // Dragging a clip moves that clip in time, and to the track under the pointer.
    const b = await box('#timeline [data-clip="b101"]');
    const b0 = await clipNow("b101");
    const lane3 = await box('#timeline [data-lane="v3"]');
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await reset();
    for (let i = 1; i <= 10; i++) await page.mouse.move(b.x + b.width / 2 + i * 2, b.y + b.height / 2 + ((lane3.y + lane3.height / 2 - (b.y + b.height / 2)) * i) / 10);
    expect((await work()).render).toBe(0);
    await page.mouse.up();
    const b1 = await clipNow("b101");
    expect(b1.start).toBeCloseTo(b0.start + 0.2, 1);
    expect(b1.track).toBe("v3");
    expect(await page.locator('#timeline [data-lane="v3"] [data-clip="b101"]').count()).toBe(1);
    await page.keyboard.press("Control+z");
    expect(await page.locator('#timeline [data-lane="v2"] [data-clip="b101"]').count()).toBe(1);

    // Dragging the Dissolve chip onto a clip there: that clip gets it.
    const chip = await box(".tl-toolbar .dz-chip");
    const target = await box('#timeline [data-clip="b102"]');
    await page.mouse.move(chip.x + chip.width / 2, chip.y + chip.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(chip.x + ((target.x + target.width * 0.2 - chip.x) * i) / 10, chip.y + ((target.y + target.height / 2 - chip.y) * i) / 10);
    expect(await page.locator(".tl-dz-half").getAttribute("data-target")).toBe("b102:in");
    await page.mouse.up();
    expect((await clipNow("b102")).transitionIn).toMatchObject({ type: "dissolve", duration: 1 });
    await expect.poll(() => page.locator('#timeline [data-trans="b102:in"]').count()).toBe(1);
    await page.keyboard.press("Control+z");
    await expect.poll(() => page.locator('#timeline [data-trans="b102:in"]').count()).toBe(0);

    // The razor cuts the clip under the pointer at that time.
    await page.keyboard.press("c");
    const r = await box('#timeline [data-clip="c206"]');
    await page.mouse.click(r.x + 40, r.y + 10);
    await page.keyboard.press("v");
    const p = await project();
    expect(p.clips.length).toBe(517);
    expect(p.clips.find((x) => x.id === "c206")!.out! - p.clips.find((x) => x.id === "c206")!.in).toBeCloseTo(0.4, 1);
    await page.keyboard.press("Control+z");
    expect((await project()).clips.length).toBe(516);
    await w((win) => win.chrisCut.store.select(null));
    expect(errors).toEqual([]);
  });
});

describe("blocks a little wider than the smallest one drawn", () => {
  it("are all drawn: a 3 px and a 7 px clip (or caption) starting in the same 4 px are two blocks", async () => {
    await fresh();
    await w((win) => {
      const st = win.chrisCut.store;
      const now = st.project;
      const clip = (c: Record<string, unknown>) => c as unknown as Project["clips"][number];
      const items = [
        ...now.subtitles.items,
        { start: 250.402, end: 250.432, text: "thin" },
        { start: 250.435, end: 250.49, text: "wide" },
      ].sort((a, b) => a.start - b.start);
      st.apply({
        ...now,
        // Not in time order, as after edits: the 3 px one is later in the list, so it is the one on top.
        clips: [
          ...now.clips,
          clip({ id: "wide", asset: "bruto", track: "v4", start: 200.035, in: 0, out: 0.075 }),
          clip({ id: "thin", asset: "bruto", track: "v4", start: 200.002, in: 0, out: 0.03 }),
        ],
        subtitles: { ...now.subtitles, items },
      });
    });
    await scrollTo(19500);
    const at = (sel: string) => page.locator(`#timeline ${sel}`).evaluate((e) => [parseFloat((e as HTMLElement).style.left), parseFloat((e as HTMLElement).style.width)]);
    expect((await at('[data-clip="thin"]'))[0]).toBeCloseTo(20000.2, 3);
    const wide = await at('[data-clip="wide"]');
    expect(wide[0]).toBeCloseTo(20003.5, 3);
    expect(wide[1]).toBeCloseTo(7.5, 3);
    // The part of the wider clip that shows beside the other one is that clip under the mouse.
    const hit = await page.evaluate(() => {
      const r = document.querySelector('#timeline [data-clip="wide"]')!.getBoundingClientRect();
      return document.elementFromPoint(r.right - 1.5, r.top + r.height / 2)?.closest<HTMLElement>("[data-clip]")?.dataset.clip;
    });
    expect(hit).toBe("wide");
    await scrollTo(24500);
    const subs = (await project()).subtitles.items;
    const drawn = (await dom()).subs;
    expect(drawn).toContain(subs.findIndex((s) => s.text === "thin"));
    expect(drawn).toContain(subs.findIndex((s) => s.text === "wide"));
    await w((win) => win.chrisCut.store.undo());
    await frames();
    expect((await project()).clips.length).toBe(516);
    await scrollTo(0);
    expect(errors).toEqual([]);
  });
});

describe("playing", () => {
  it("a track that leaves or comes back with an undo while the lanes follow the playhead: one lane per track", async () => {
    await fresh();
    const lanes = () =>
      page.evaluate(() => ({
        lanes: [...document.querySelectorAll<HTMLElement>("#timeline .tl-content .tl-lane[data-lane]")].map((e) => e.dataset.lane!).filter((id) => /^v\d+$/.test(id)).sort(),
        clips: [...document.querySelectorAll<HTMLElement>("#timeline .tl-content [data-clip]")].map((e) => e.dataset.clip!),
      }));
    const tracks = async () => (await project()).tracks.map((tr) => tr.id).sort();
    // A new track with a clip far after the end, in one step (as dropping a file on the new-track lane).
    await w((win) => {
      const st = win.chrisCut.store;
      const now = st.project;
      st.apply({
        ...now,
        tracks: [...now.tracks, { id: "v9", name: "New" } as Project["tracks"][number]],
        clips: [...now.clips, { id: "far", asset: "bruto", track: "v9", start: 330, in: 0, out: 10 } as unknown as Project["clips"][number]],
      });
    });
    await w((win) => win.chrisCut.seek(332));
    await w((win) => win.chrisCut.engine.play());
    await expect.poll(async () => (await view()).scrollLeft, { timeout: 15000 }).toBeGreaterThan(300 * PPS);
    expect((await lanes()).clips).toContain("far");
    // Undone while playing: the playhead is taken back to the new end and the lanes follow it before the timeline is drawn.
    await w((win) => win.chrisCut.store.undo());
    await frames();
    expect((await view()).scrollLeft).toBeLessThan(300 * PPS);
    expect((await lanes()).lanes).toEqual(await tracks());
    expect((await lanes()).lanes).not.toContain("v9");
    await w((win) => win.chrisCut.engine.pause());
    // And back, playing from inside the clip again.
    await w((win) => win.chrisCut.store.redo());
    await frames();
    expect((await lanes()).lanes).toEqual(await tracks());
    await w((win) => win.chrisCut.seek(332));
    await w((win) => win.chrisCut.engine.play());
    await expect.poll(async () => (await view()).scrollLeft, { timeout: 15000 }).toBeGreaterThan(300 * PPS);
    await w((win) => win.chrisCut.store.undo());
    await w((win) => win.chrisCut.store.redo());
    await frames();
    await w((win) => win.chrisCut.engine.pause());
    expect((await lanes()).lanes).toContain("v9");
    expect((await lanes()).lanes).toEqual(await tracks());
    await scrollTo(330 * PPS - 200);
    expect((await lanes()).clips).toContain("far");
    await w((win) => win.chrisCut.store.undo());
    await frames();
    expect((await project()).clips.length).toBe(516);
    expect((await lanes()).lanes).toEqual(await tracks());
    await w((win) => win.chrisCut.seek(0));
    await scrollTo(0);
    expect(errors).toEqual([]);
  });

  it("moves the playhead and touches nothing else; near the edge the lanes follow and are filled in", async () => {
    await scrollTo(0);
    await w((win) => win.chrisCut.seek(2));
    const head = () => page.locator("#timeline .tl-playhead").evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).m41);
    expect(await head()).toBeCloseTo(2 * PPS, 0);
    await reset();
    await w((win) => win.chrisCut.engine.play());
    await expect.poll(() => w((win) => win.chrisCut.engine.time), { timeout: 15000 }).toBeGreaterThan(2.5);
    await w((win) => win.chrisCut.engine.pause());
    await frames();
    expect(await work()).toEqual({ render: 0, patch: 0 });
    const t1 = await w((win) => win.chrisCut.engine.time);
    expect(await head()).toBeCloseTo(t1 * PPS, 0);

    // The playhead leaves the view on the right: the lanes jump on and what is there is drawn.
    const v = await view();
    const edge = Math.floor((v.width - 60) / PPS * 10) / 10;
    await w((win) => win.chrisCut.seek(0));
    await page.evaluate((tt) => (window as unknown as W).chrisCut.seek(tt), edge);
    expect((await view()).scrollLeft).toBe(0);
    await reset();
    await w((win) => win.chrisCut.engine.play());
    await expect.poll(async () => (await view()).scrollLeft, { timeout: 15000 }).toBeGreaterThan(v.width / 2);
    await w((win) => win.chrisCut.engine.pause());
    await frames();
    expect((await work()).render).toBe(0);
    const after = await view();
    const shown = Math.floor((after.scrollLeft + after.width / 2) / PPS);
    expect((await dom()).clips).toContain(`c${shown}`);
    await w((win) => win.chrisCut.seek(0));
    await scrollTo(0);
    expect(errors).toEqual([]);
  });
});

describe("waveforms in the page", () => {
  it("are asked for two at a time, and a save does not wait for them", async () => {
    const other = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    try {
      const held: Route[] = [];
      const asked: string[] = [];
      await other.route("**/api/waveform/**", (route) => {
        asked.push(new URL(route.request().url()).pathname.split("/").pop()!);
        held.push(route);
      });
      await other.addInitScript(() => (localStorage.setItem("chrisCut.chatOpen", "0"), localStorage.setItem("chrisCut.laneHeight", "34")));
      await other.goto(srv.url);
      await other.waitForFunction(() => (window as unknown as W).chrisCut?.state().clips > 0);
      await other.evaluate(() => (window as unknown as W).chrisCut.booted);
      // Five files with sound in view; two requests leave, the others wait their turn.
      await expect.poll(() => asked.length).toBe(2);
      await other.waitForTimeout(500);
      expect(asked.length).toBe(2);
      expect(await other.locator("#timeline .tl-wave").count()).toBe(0);
      // An edit is saved meanwhile.
      await other.evaluate(async () => {
        const st = (window as unknown as W).chrisCut.store;
        st.apply({ ...st.project, clips: st.project.clips.map((c) => (c.id === "c1" ? { ...c, name: "Saved while waiting" } : c)) });
        await st.flush();
      });
      expect(await other.evaluate(() => (window as unknown as W).chrisCut.store.saveState)).toBe("saved");
      expect(asked.length).toBe(2);
      // As they answer, the next ones leave: each file once, never more than two waiting on the server.
      for (let done = 0; done < 5; done++) {
        await expect.poll(() => held.length).toBeGreaterThan(0);
        expect(asked.length - done).toBeLessThanOrEqual(2);
        await held.shift()!.continue();
      }
      await expect.poll(() => other.locator("#timeline .tl-wave").count()).toBeGreaterThan(5);
      expect([...asked].sort()).toEqual(["a1", "a2", "a3", "broll", "bruto"]);
      await other.evaluate(async () => {
        const st = (window as unknown as W).chrisCut.store;
        st.undo();
        await st.flush();
      });
    } finally {
      await other.close();
    }
  });
});

describe("waveforms (the module)", () => {
  const b64 = (peaks: Uint8Array) => Buffer.from(peaks).toString("base64");
  /** The bars as they were made before the peaks were kept with a pyramid: every sample of every column looked at. */
  function referencePath(wv: Wave, from: number, len: number, cw: number, ch: number, volume: number): string {
    const mid = ch / 2;
    const gain = Math.min(1.5, Math.max(0.15, Math.sqrt(volume)));
    let d = "";
    for (let x = 0; x < cw; x++) {
      const a = Math.floor((from + (x / cw) * len) * wv.rate);
      const b = Math.max(a + 1, Math.floor((from + ((x + 1) / cw) * len) * wv.rate));
      let peak = 0;
      for (let i = a; i < b && i < wv.peaks.length; i++) peak = Math.max(peak, wv.peaks[i]!);
      const hh = Math.min(1, (peak / 255) * gain) * mid;
      if (hh > 0.3) d += `M${x} ${+(mid - hh).toFixed(1)}h1v${+(hh * 2).toFixed(1)}h-1z`;
    }
    return d;
  }
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed / 0x7fffffff);

  afterEach(() => {
    vi.unstubAllGlobals();
    pruneWaveforms(new Set());
  });

  it("the same bars as before for any stretch, width and volume; a part of them is that part", () => {
    for (const n of [1, 2, 3, 50, 1001, 20000]) {
      const wv: Wave = { rate: 50, peaks: Uint8Array.from({ length: n }, () => Math.floor(rnd() * 256)) };
      const total = n / 50;
      for (let k = 0; k < 12; k++) {
        const from = rnd() * total * 0.8;
        const len = Math.max(0.02, rnd() * (total - from) * 1.1);
        const cw = 2 + Math.floor(rnd() * 900);
        const volume = rnd() * 2;
        const whole = wavePath(wv, from, len, cw, 38, volume);
        expect(whole).toBe(referencePath(wv, from, len, cw, 38, volume));
        const x0 = Math.floor(rnd() * cw);
        const x1 = x0 + Math.floor(rnd() * (cw - x0));
        const part = wavePath(wv, from, len, cw, 38, volume, x0, x1);
        const bars = whole.split("M").filter(Boolean).filter((bar) => { const x = parseInt(bar, 10); return x >= x0 && x < x1; });
        expect(part).toBe(bars.map((bar) => `M${bar}`).join(""));
      }
    }
  });

  it("two requests at a time, in the order asked; kept per file, forgotten when the file leaves the project", async () => {
    const waiting: { url: string; answer: (peaks: Uint8Array | null) => void }[] = [];
    vi.stubGlobal("fetch", (url: string) =>
      new Promise((resolve) => waiting.push({ url, answer: (peaks) => resolve({ ok: !!peaks, json: async () => ({ rate: 50, peaks: b64(peaks ?? new Uint8Array()) }) }) })));
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const ready: string[] = [];
    const ids = ["one", "two", "three", "four", "five"];
    for (const id of ids) expect(waveData(id, "v1", () => ready.push(id))).toBeUndefined();
    // Asked again while loading: still loading, no second request.
    expect(waveData("one", "v1", () => ready.push("again"))).toBeUndefined();
    expect(WAVEFORM_FETCHES).toBe(2);
    expect(waiting.map((x) => x.url)).toEqual(["/api/waveform/one", "/api/waveform/two"]);
    waiting[1]!.answer(Uint8Array.of(1, 2, 3));
    await tick();
    expect(ready).toEqual(["two"]);
    expect(waiting.map((x) => x.url)).toEqual(["/api/waveform/one", "/api/waveform/two", "/api/waveform/three"]);
    const two = waveData("two", "v1", () => {});
    expect(two).toMatchObject({ rate: 50 });
    expect([...two!.peaks]).toEqual([1, 2, 3]);
    // The same object every time: "nothing new" is a comparison.
    expect(waveData("two", "v1", () => {})).toBe(two);
    // A file without sound (or an error): null, and not asked again.
    waiting[0]!.answer(null);
    await tick();
    expect(waveData("one", "v1", () => {})).toBeNull();
    expect(ready).toEqual(["two", "one"]);
    expect(waiting.length).toBe(4);
    expect(waveformCacheSize()).toBe(5);

    // "four" (in flight) and "five" (waiting) leave the project; "two" stays; a new version of "three" is another entry.
    pruneWaveforms(new Set([waveKey("two", "v1"), waveKey("three", "v1")]));
    expect(waveformCacheSize()).toBe(2);
    waiting[2]!.answer(Uint8Array.of(9));
    waiting[3]!.answer(Uint8Array.of(8));
    await tick();
    // The answer for "four" is thrown away, and "five" was never asked for.
    expect(waiting.length).toBe(4);
    expect(waveformCacheSize()).toBe(2);
    expect(ready).toEqual(["two", "one", "three"]);
    expect(waveData("three", "v2", () => {})).toBeUndefined();
    expect(waveformCacheSize()).toBe(3);
    pruneWaveforms(new Set([waveKey("three", "v2")]));
    expect(waveformCacheSize()).toBe(1);
  });
});
