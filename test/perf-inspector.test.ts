/**
 * A store event reaches only the views that show what changed (work is
 * counted, never milliseconds):
 *
 * - the inspector is built once per selection ("inspector.render") and its
 *   fields are updated in place while the values change ("inspector.patch"):
 *   a drag on the preview, a drag of one of its own fields (which stays the
 *   same element under the pointer), undo/redo, the playhead over keyframes;
 * - the media library and the header are not redrawn by edits that change
 *   nothing they show;
 * - while the Text window covers the editor, the timeline, the inspector and
 *   the library are not drawn; they catch up once when it closes, and opening
 *   it resizes nothing behind it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import type { Clip, Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";

/** The page's window as this file uses it (the automation hook of web/src/main.ts). */
interface W {
  chrisCut: {
    perf: { counters(): Record<string, number>; reset(): void };
    seek(t: number): Promise<void>;
    state(): { time: number; clips: number };
    store: {
      project: Project;
      selection: unknown;
      canUndo: boolean;
      saveState: string;
      flush(): Promise<void>;
      receiveMedia(s: unknown): void;
      snapshot: Record<string, unknown>;
      apply(p: Project): boolean;
      transient(p: Project): void;
      commit(): void;
      undo(): void;
      redo(): void;
      select(sel: unknown): void;
      setView(v: { playhead?: number }): void;
    };
  };
  marked: Element | null;
  records: number;
}

let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const count = async (name: string) => (await page.evaluate(() => (window as unknown as W).chrisCut.perf.counters()))[name] ?? 0;
const reset = () => page.evaluate(() => (window as unknown as W).chrisCut.perf.reset());
const clip = (id: string) => page.evaluate((id) => (window as unknown as W).chrisCut.store.project.clips.find((c) => c.id === id) as Clip, id);
const select = (id: string) => page.evaluate((id) => (window as unknown as W).chrisCut.store.select({ kind: "clip", id }), id);
const xField = () => page.locator('.insp [data-prop="xy"] .sc-in').first();
const yField = () => page.locator('.insp [data-prop="xy"] .sc-in').nth(1);
/** The X field is the element marked earlier (not a new one in its place). */
const sameField = () => page.evaluate(() => document.querySelector('.insp [data-prop="xy"] .sc-in') === (window as unknown as W).marked);
const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

function transcript(assetId: string, texts: string[]): Transcript {
  return {
    assetId,
    language: "pt",
    duration: 10,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: texts.map((text, i) => ({ id: i, text, start: 0.5 + i * 0.5, end: 0.9 + i * 0.5, type: "word" as const })),
  };
}

beforeAll(async () => {
  dir = await freshDir("perf-inspector");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  for (const [name, color] of [["fala", "0x336699"], ["outra", "0x993366"]]) {
    await runFfmpeg([
      "-f", "lavfi", "-i", `color=c=${color}:s=320x180:r=30:d=10`,
      "-f", "lavfi", "-i", "sine=f=330:d=10:sample_rate=48000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(media, `${name}.mp4`),
    ]);
  }
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript: transcript("fala", ["um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito"]), analysis: null }));
  const file = path.join(dir, "Inspector.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 640, height: 360, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "outra", type: "video", path: "media/outra.mp4" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10, transcript: "t1" },
        { id: "c2", asset: "outra", track: "v1", start: 10, in: 0, out: 2 },
      ],
    }),
  );
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false });
  browser = await chromium.launch();
  // Wide enough for the chat column, open: the Text window must not close it behind itself.
  page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "1"));
  await page.goto(srv.url);
  await page.waitForFunction(() => (window as unknown as W).chrisCut?.state().clips > 0);
  // The preview copies are done: nothing about the files changes during the tests.
  await page.waitForFunction(() => Object.values((window as unknown as { chrisCut: { store: { media: Record<string, { proxyReady: boolean }> } } }).chrisCut.store.media).every((m) => m.proxyReady), null, { timeout: 60000 });
  await page.evaluate(() => (window as unknown as W).chrisCut.seek(1));
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("the inspector follows the values without being rebuilt", () => {
  it("a drag of the selected clip on the preview: no rebuild, X and Y show where it ended", async () => {
    await select("c1");
    expect(await xField().inputValue()).toBe("320");
    await page.evaluate(() => ((window as unknown as W).marked = document.querySelector('.insp [data-prop="xy"] .sc-in')));
    const box = (await page.locator("#preview").boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await reset();
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) await page.mouse.move(cx + i * 4, cy + i * 2);
    // Still dragging: the fields already follow (on the next frame), the same elements.
    const mid = await clip("c1");
    expect(mid.transform.x).toBeGreaterThan(330);
    await expect.poll(() => xField().inputValue()).toBe(String(Math.round(mid.transform.x!)));
    expect(await sameField()).toBe(true);
    await page.mouse.up();
    const c = await clip("c1");
    expect(await xField().inputValue()).toBe(String(Math.round(c.transform.x!)));
    expect(await yField().inputValue()).toBe(String(Math.round(c.transform.y!)));
    expect(c.transform.y).toBeGreaterThan(190);
    expect(await sameField()).toBe(true);
    expect(await count("inspector.render")).toBe(0);
    expect(await count("inspector.patch")).toBeGreaterThan(0);
    // One step of a drag is at most one update of the fields (and the release one more).
    expect(await count("inspector.patch")).toBeLessThanOrEqual(22);
    // Nothing the library lists changed.
    expect(await count("library.render")).toBe(0);
  });

  it("steps of a drag that arrive in the same frame are one update of the fields", async () => {
    await frame();
    await reset();
    const x = await page.evaluate(() => {
      const { store } = (window as unknown as W).chrisCut;
      const move = (dx: number) => {
        const p = store.project;
        store.transient({ ...p, clips: p.clips.map((c) => (c.id === "c1" ? { ...c, transform: { ...c.transform, x: 100 + dx } } : c)) });
      };
      for (let i = 1; i <= 10; i++) move(i);
      store.commit();
      // The end of the drag draws what was waiting: current when commit() returns.
      return document.querySelector<HTMLInputElement>('.insp [data-prop="xy"] .sc-in')!.value;
    });
    expect(x).toBe("110");
    await frame();
    expect(await count("inspector.render")).toBe(0);
    expect(await count("inspector.patch")).toBeLessThanOrEqual(2);
    expect(await sameField()).toBe(true);
  });

  it("dragging a field of the inspector keeps the field under the pointer; one undo step", async () => {
    const before = (await clip("c1")).transform.x!;
    const undoable = await page.evaluate(() => (window as unknown as W).chrisCut.store.canUndo);
    expect(undoable).toBe(true);
    const box = (await xField().boundingBox())!;
    await reset();
    await page.mouse.move(box.x + 10, box.y + box.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) await page.mouse.move(box.x + 10 + i * 2, box.y + box.height / 2);
    expect(await sameField()).toBe(true);
    expect(await xField().inputValue()).toBe(String(before + 40));
    expect((await clip("c1")).transform.x).toBe(before + 40);
    await page.mouse.up();
    expect(await sameField()).toBe(true);
    expect(await xField().inputValue()).toBe(String(before + 40));
    expect(await count("inspector.render")).toBe(0);
    // Not left in "typing" mode by the drag.
    expect(await page.evaluate(() => document.activeElement === (window as unknown as W).marked)).toBe(false);

    // One step back is the whole drag; the field follows undo and redo in place.
    await page.evaluate(() => (window as unknown as W).chrisCut.store.undo());
    expect((await clip("c1")).transform.x).toBe(before);
    expect(await xField().inputValue()).toBe(String(before));
    await page.evaluate(() => (window as unknown as W).chrisCut.store.redo());
    expect(await xField().inputValue()).toBe(String(before + 40));
    expect(await sameField()).toBe(true);
    expect(await count("inspector.render")).toBe(0);
    expect(await count("inspector.patch")).toBeGreaterThan(0);
  });

  it("the playhead over keyframes updates the animated values in place", async () => {
    await page.evaluate(() => {
      const { store } = (window as unknown as W).chrisCut;
      const p = store.project;
      store.apply({ ...p, clips: p.clips.map((c) => (c.id === "c1" ? { ...c, keyframes: { x: [{ t: 0, v: 100, ease: "linear" as const }, { t: 4, v: 500, ease: "linear" as const }] } } : c)) });
    });
    // Which properties are animated is part of what the panel is built from: one rebuild for the new stopwatch state.
    await page.evaluate(() => ((window as unknown as W).marked = document.querySelector('.insp [data-prop="xy"] .sc-in')));
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(1));
    await expect.poll(() => xField().inputValue()).toBe("200");
    await reset();
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(2));
    await expect.poll(() => xField().inputValue()).toBe("300");
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(3));
    await expect.poll(() => xField().inputValue()).toBe("400");
    expect(await sameField()).toBe(true);
    expect(await count("inspector.render")).toBe(0);
    // The ◆ follows the playhead too: on a keyframe at 4 s, not at 3 s.
    expect(await page.locator('.insp [data-prop="xy"] .kf.dia.on').count()).toBe(0);
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(4));
    await expect.poll(() => page.locator('.insp [data-prop="xy"] .kf.dia.on').count()).toBe(1);
    expect(await count("inspector.render")).toBe(0);
  });

  it("another selection rebuilds the panel once; the same one again does not", async () => {
    await reset();
    await select("c2");
    expect(await page.locator(".insp .insp-head .sub").textContent()).toContain("c2");
    expect(await count("inspector.render")).toBe(1);
    await select("c2");
    expect(await count("inspector.render")).toBe(1);
    await page.evaluate(() => (window as unknown as W).chrisCut.store.select(null));
    expect(await count("inspector.render")).toBe(2);
    expect(await page.locator(".insp .insp-head").count()).toBe(0);
  });
});

describe("the header and the library are written only when they change", () => {
  it("edits that change no name, format or file leave the project name, the format button and the library alone", async () => {
    await frame();
    await page.evaluate(() => {
      const w = window as unknown as W;
      w.records = 0;
      const obs = new MutationObserver((list) => (w.records += list.length));
      for (const id of ["projectName", "aspect", "library"]) obs.observe(document.getElementById(id)!, { childList: true, subtree: true, attributes: true, characterData: true });
    });
    await reset();
    await page.evaluate(() => {
      const { store } = (window as unknown as W).chrisCut;
      for (let i = 0; i < 5; i++) {
        const p = store.project;
        store.apply({ ...p, clips: p.clips.map((c) => (c.id === "c2" ? { ...c, transform: { ...c.transform, x: 50 + i } } : c)) });
      }
      store.undo();
      store.redo();
    });
    await frame();
    expect(await page.evaluate(() => (window as unknown as W).records)).toBe(0);
    expect(await count("library.render")).toBe(0);
    expect(await page.locator("#undo").isDisabled()).toBe(false);
    // A file that leaves the timeline is no longer "in use": that the library shows.
    await page.evaluate(() => {
      const { store } = (window as unknown as W).chrisCut;
      const p = store.project;
      store.apply({ ...p, clips: p.clips.filter((c) => c.id !== "c2") });
    });
    expect(await page.locator("#library .lib-item.used").count()).toBe(1);
    expect(await count("library.render")).toBe(1);
    await page.evaluate(() => (window as unknown as W).chrisCut.store.undo());
    expect(await page.locator("#library .lib-item.used").count()).toBe(2);
    // The name does show when it changes.
    await page.evaluate(() => {
      const { store } = (window as unknown as W).chrisCut;
      store.apply({ ...store.project, name: "Outro nome" });
    });
    expect(await page.locator("#projectName").textContent()).toBe("Outro nome");
    expect(await page.title()).toContain("Outro nome");
  });

  it("the save mark is written when its state changes, not on every view change", async () => {
    await page.waitForFunction(() => (window as unknown as W).chrisCut.store.saveState === "saved", null, { timeout: 15000 });
    const records = await page.evaluate(async () => {
      const w = window as unknown as W;
      let n = 0;
      const obs = new MutationObserver((list) => (n += list.length));
      obs.observe(document.getElementById("save")!, { childList: true, subtree: true, attributes: true, characterData: true });
      for (let i = 1; i <= 10; i++) w.chrisCut.store.setView({ playhead: i / 10 });
      await Promise.resolve();
      n += obs.takeRecords().length;
      obs.disconnect();
      return n;
    });
    expect(await page.locator("#save").getAttribute("class")).toContain("pending");
    // saved → pending once: its class, its text and its tooltip, whatever the number of changes.
    expect(records).toBeGreaterThan(0);
    expect(records).toBeLessThanOrEqual(3);
    await page.waitForFunction(() => (window as unknown as W).chrisCut.store.saveState === "saved", null, { timeout: 15000 });
    await expect.poll(() => page.locator("#save").getAttribute("class")).toContain("saved");
  });
});

describe("the Text window over the editor", () => {
  const clipsDrawn = () => page.locator("#timeline [data-clip]").count();
  const width = (sel: string) => page.evaluate((sel) => document.querySelector(sel)!.getBoundingClientRect().width, sel);

  it("opening it resizes nothing behind it, and the preview fits its new place", async () => {
    await select("c2");
    const before = { timeline: await width("#timeline"), inspector: await width("#inspector") };
    await page.locator('#leftTabs [data-tab="script"]').click();
    await page.waitForFunction(() => document.querySelectorAll(".script-text .w").length >= 8, null, { timeout: 15000 });
    expect(await page.locator("#textoWin #stage #preview").isVisible()).toBe(true);
    // The assistant is in the window; its column behind keeps its place.
    expect(await page.locator("#textoWin .chat").count()).toBe(1);
    expect({ timeline: await width("#timeline"), inspector: await width("#inspector") }).toEqual(before);
    // The preview fills the window's stage (fitted by the stage's observer, not measured by hand).
    await expect
      .poll(async () => {
        const stage = (await page.locator("#stage").boundingBox())!;
        const canvas = (await page.locator("#preview").boundingBox())!;
        return canvas.width <= stage.width - 23 && canvas.height <= stage.height - 23 && (Math.abs(canvas.width - (stage.width - 24)) < 2 || Math.abs(canvas.height - (stage.height - 24)) < 2);
      })
      .toBe(true);
  });

  it("edits from the text do not draw the timeline or the inspector until it closes; then both are current", async () => {
    await frame();
    const drawn = await clipsDrawn();
    expect(drawn).toBe(2);
    const start = (await clip("c2")).start;
    await reset();
    // Cut two words: the clip is split around them and what follows moves earlier.
    const ra = (await page.locator(".script-text .w", { hasText: /^três$/ }).boundingBox())!;
    const rb = (await page.locator(".script-text .w", { hasText: /^quatro$/ }).boundingBox())!;
    await page.mouse.move(ra.x + 3, ra.y + ra.height / 2);
    await page.mouse.down();
    await page.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2, { steps: 5 });
    await page.mouse.move(rb.x + rb.width - 2, rb.y + rb.height / 2, { steps: 2 });
    await page.mouse.up();
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await page.evaluate(() => (window as unknown as W).chrisCut.store.project.clips.length))).toBe(3);
    expect((await clip("c2")).start).toBeLessThan(start);
    // A step of a drag and the playhead, too.
    await page.evaluate(() => {
      const { store } = (window as unknown as W).chrisCut;
      const p = store.project;
      store.transient({ ...p, clips: p.clips.map((c) => (c.id === "c2" ? { ...c, transform: { ...c.transform, y: 77 } } : c)) });
      store.commit();
    });
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(2));
    await frame();
    expect(await count("timeline.render")).toBe(0);
    expect(await count("timeline.patch")).toBe(0);
    expect(await count("inspector.render")).toBe(0);
    expect(await count("inspector.patch")).toBe(0);
    expect(await count("library.render")).toBe(0);
    // The timeline behind still shows what it showed when the window opened.
    expect(await clipsDrawn()).toBe(drawn);

    await page.keyboard.press("Escape");
    expect(await page.locator("#textoWin").isHidden()).toBe(true);
    // Caught up at once: the split clip on the timeline, the moved clip's values in the inspector.
    expect(await clipsDrawn()).toBe(3);
    const c2 = await clip("c2");
    expect(await page.locator(".insp .insp-head .sub").textContent()).toContain("c2");
    expect(Number(await page.locator(".insp .tgrid .sc-in").first().inputValue())).toBeCloseTo(c2.start, 1);
    expect(await yField().inputValue()).toBe("77");
    expect(await count("inspector.render")).toBeLessThanOrEqual(1);
    // The preview is back in the editor and fits it.
    expect(await page.locator(".center #stage #preview").isVisible()).toBe(true);
    await expect
      .poll(async () => {
        const stage = (await page.locator("#stage").boundingBox())!;
        const canvas = (await page.locator("#preview").boundingBox())!;
        return canvas.width <= stage.width - 23 && canvas.height <= stage.height - 23;
      })
      .toBe(true);
    // The playhead of the timeline is where the preview is.
    const playhead = await page.evaluate(() => {
      const ph = document.querySelector<HTMLElement>("#timeline .tl-playhead")!.getBoundingClientRect();
      const c = document.querySelector<HTMLElement>('#timeline [data-clip="c2"]')!.getBoundingClientRect();
      return { x: ph.left, clip: c.left };
    });
    expect(playhead.x).toBeLessThan(playhead.clip);
    expect(errors).toEqual([]);
  });
});

describe("what the routing must not swallow", () => {
  it("a refused edit is told every time, also the same one after its message was closed", async () => {
    const refused = () =>
      page.evaluate(() => {
        const { store } = (window as unknown as W).chrisCut;
        const p = store.project;
        return store.apply({ ...p, clips: p.clips.map((c) => (c.id === "c2" ? { ...c, asset: "nope" } : c)) });
      });
    expect(await refused()).toBe(false);
    const message = page.locator("#message");
    expect(await message.isVisible()).toBe(true);
    const text = await message.locator(".message-text").textContent();
    expect(text).toContain("nope");
    await message.locator(".message-x").click();
    expect(await message.isHidden()).toBe(true);
    // The same edit again: the same error, and the person sees it again.
    expect(await refused()).toBe(false);
    expect(await message.isVisible()).toBe(true);
    expect(await message.locator(".message-text").textContent()).toBe(text);
    await message.locator(".message-x").click();
    expect((await clip("c2")).asset).toBe("outra");
  });

  it("the timeline follows a change of the project's duration alone", async () => {
    const end = () => page.evaluate(() => parseFloat(document.querySelector<HTMLElement>("#timeline .tl-end")!.style.left));
    const before = await end();
    await page.evaluate(() => {
      const { store } = (window as unknown as W).chrisCut;
      store.apply({ ...store.project, duration: 120 });
    });
    await frame();
    expect(await end()).toBeGreaterThan(before * 2);
    await page.evaluate(() => (window as unknown as W).chrisCut.store.undo());
    await frame();
    expect(await end()).toBeCloseTo(before, 3);
  });

  it("the caption panel shows the custom animation's state that came with a project; other news about the files do not rebuild it", async () => {
    const custom = await page.evaluate(async () => {
      const r = await fetch("/api/caption-animation", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Sobe", code: "function draw(w, u) { return { y: -4 * w.p }; }" }) });
      const { custom } = (await r.json()) as { custom: { name: string; path: string } };
      const { store } = (window as unknown as W).chrisCut;
      const p = store.project;
      store.apply({ ...p, subtitles: { ...p.subtitles, items: [{ start: 0.2, end: 1.5, text: "um dois" }], style: { ...p.subtitles.style, animation: "custom", custom } } } as Project);
      store.select({ kind: "subtitle", index: 0 });
      await store.flush();
      return custom;
    });
    const badge = page.locator(".insp .cs-custom-error");
    await expect.poll(() => page.locator(".insp .insp-anim").count()).toBe(1);
    expect(await badge.count()).toBe(0);
    await page.waitForFunction(() => (window as unknown as W).chrisCut.store.saveState === "saved", null, { timeout: 15000 });

    /** Another program edits the project file: the server tells it as a project, with the files' state. */
    const editOutside = async (x: number) => {
      const file = path.join(dir, "Inspector.chris");
      const p = JSON.parse(await readFile(file, "utf8")) as Project;
      p.clips = p.clips.map((c) => (c.id === "c2" ? { ...c, transform: { ...c.transform, x } } : c));
      await writeFile(file, JSON.stringify(p, null, 2));
      await expect.poll(async () => (await clip("c2")).transform.x, { timeout: 15000 }).toBe(x);
    };
    // The assistant breaks the animation's file and edits a clip in the same turn.
    await writeFile(path.join(dir, custom.path), "const nothing = 1;\n");
    await editOutside(31);
    await expect.poll(() => badge.count(), { timeout: 15000 }).toBe(1);
    // And fixes it, with another edit.
    await writeFile(path.join(dir, custom.path), "function draw(w, u) { return { y: -8 * w.p }; }\n");
    await editOutside(32);
    await expect.poll(() => badge.count(), { timeout: 15000 }).toBe(0);

    // News about the files that the panel does not show (speech being looked for): the fields stay.
    await frame();
    await page.evaluate(() => ((window as unknown as W).marked = document.querySelector(".insp .insp-anim")));
    await reset();
    await page.evaluate(() => {
      const { store } = (window as unknown as W).chrisCut;
      store.receiveMedia({ ...store.snapshot, speechPending: ["fala"] });
    });
    await frame();
    await page.evaluate(() => {
      const { store } = (window as unknown as W).chrisCut;
      store.receiveMedia({ ...store.snapshot, speechPending: [] });
    });
    await frame();
    expect(await count("inspector.render")).toBe(0);
    expect(await page.evaluate(() => document.querySelector(".insp .insp-anim") === (window as unknown as W).marked)).toBe(true);
    expect(errors).toEqual([]);
  });
});
