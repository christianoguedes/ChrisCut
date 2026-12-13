/**
 * Captions on the preview cost what is on screen, whatever the length of the
 * video: neither page (the editor's phrases, the composition's iframe) holds
 * more than the phrases showing; dragging the captions, scrubbing their size,
 * moving one caption, a ripple, deleting one or fixing a word never rebuilds
 * the layer nor loads another composition; a playing frame only touches the
 * phrase on screen and a paused one draws nothing.
 *
 * Every in-place update is compared with the layer built again from scratch
 * (`SubtitleLayer.rebuild()`): same phrases, same place, same styles, in both
 * pages.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { CAPTION_RUNTIME, captionBlocksHtml, captionCss, captionGroups, captionRuntimeData, defaultCaptionStyle } from "../src/core/captions.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { writeCustomCaption } from "../src/core/caption-custom-file.js";
import { freshDir } from "./helpers.js";

const COUNT = 400;
/** Each caption: half a second, two words. */
const STEP = 0.5;

type Shot = { id: string; index: string; text: string; style: Record<string, string>; font: string; box: number[]; words: Record<string, string>[] }[];
type Hook = {
  store: { project: Project; apply(p: Project): boolean; transient(p: Project): void; commit(): void };
  engine: { subs: { rebuild(): void; ghost: { draw: unknown } | null } };
  perf: { counters(): Record<string, number>; reset(): void };
};

let browser: Browser;
let srv: RunningServer;
let page: Page;
let projectDir = "";
const errors: string[] = [];

beforeAll(async () => {
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  const dir = await freshDir("perf-captions");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  projectDir = path.dirname(file);
  srv = await startServer({ projectFile: file, port: 0, log: false });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
  // Several hundred word-timed captions with ids, back to back.
  await page.evaluate(
    ({ count, step }) => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      p.subtitles.hidden = false;
      p.subtitles.style = { ...p.subtitles.style, animation: "palavra", backgroundColor: undefined, lines: "one", fontSize: 60 };
      p.subtitles.items = Array.from({ length: count }, (_, i) => {
        const start = i * step;
        return {
          id: `c${i}`,
          start,
          end: start + step,
          text: `fala${i} agora`,
          words: [
            { text: `fala${i}`, start, end: start + step / 2 - 0.01 },
            { text: "agora", start: start + step / 2, end: start + step - 0.03 },
          ],
        };
      });
      s.apply(p);
    },
    { count: COUNT, step: STEP },
  );
  await page.locator(".subtitle-layer.ghost iframe.captions-frame").waitFor({ state: "attached", timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.chrisCut.seek(1.1));
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>(".subtitle-layer > div .grp")].some((g) => g.style.visibility === "visible" && g.textContent === "fala2 agora"));
}, 120000);

afterAll(async () => {
  await srv?.close();
  await browser?.close();
});

/** The phrases showing in the editor's page and in the composition's: text, place, styles. */
function shot(): Promise<{ ghost: Shot; frame: Shot; ghostNodes: number; frameNodes: number }> {
  return page.evaluate(() => {
    const css = (el: HTMLElement) => {
      const o: Record<string, string> = {};
      for (let i = 0; i < el.style.length; i++) o[el.style.item(i)] = el.style.getPropertyValue(el.style.item(i));
      return o;
    };
    const read = (doc: Document, root: ParentNode) =>
      [...root.querySelectorAll<HTMLElement>(".grp")]
        .filter((g) => g.style.visibility === "visible")
        .map((g) => {
          const r = g.querySelector(".line")!.getBoundingClientRect();
          return {
            id: g.id.replace(/^pv\d+-/, ""),
            index: g.dataset.index ?? "",
            text: g.textContent ?? "",
            style: css(g),
            font: doc.defaultView!.getComputedStyle(g).fontSize,
            box: [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10),
            words: [...g.querySelectorAll<HTMLElement>(".w")].map(css),
          };
        });
    const layer = document.querySelector(".subtitle-layer")!;
    const fdoc = layer.querySelector<HTMLIFrameElement>("iframe.captions-frame")!.contentDocument!;
    return { ghost: read(document, layer), frame: read(fdoc, fdoc), ghostNodes: layer.querySelectorAll(":scope > div .grp").length, frameNodes: fdoc.querySelectorAll(".grp").length };
  });
}

const counters = () => page.evaluate(() => (window.chrisCut as unknown as Hook).perf.counters());
/** Rebuilds asked for by the test itself (the reference of `sameAsRebuilt`) since the last reset. */
let references = 0;
const reset = () => {
  references = 0;
  return page.evaluate(() => (window.chrisCut as unknown as Hook).perf.reset());
};
const noRebuild = async () => {
  const c = await counters();
  expect((c["subs.rebuild"] ?? 0) - references).toBe(0);
  expect(c["subs.reload"] ?? 0).toBe(0);
  return c;
};
/** What is on screen now, and after everything is made again from scratch: the two must be the same. */
async function sameAsRebuilt(): Promise<Awaited<ReturnType<typeof shot>>> {
  const inPlace = await shot();
  await page.evaluate(() => (window.chrisCut as unknown as Hook).engine.subs.rebuild());
  references++;
  const fresh = await shot();
  expect(inPlace.ghost).toEqual(fresh.ghost);
  expect(inPlace.frame).toEqual(fresh.frame);
  // Both pages show the same phrases (the composition is the export's page).
  expect(inPlace.frame.map((g) => [g.id, g.text, g.style.left, g.style.bottom])).toEqual(inPlace.ghost.map((g) => [g.id, g.text, g.style.left, g.style.bottom]));
  return inPlace;
}
/** Marks the phrase elements on screen in both pages (to see later that they were kept). */
const mark = () =>
  page.evaluate(() => {
    const layer = document.querySelector(".subtitle-layer")!;
    const fdoc = layer.querySelector<HTMLIFrameElement>("iframe.captions-frame")!.contentDocument!;
    for (const g of [...layer.querySelectorAll<HTMLElement>(":scope > div .grp"), ...fdoc.querySelectorAll<HTMLElement>(".grp")]) g.dataset.mark = "1";
  });
const marked = () =>
  page.evaluate(() => {
    const layer = document.querySelector(".subtitle-layer")!;
    const fdoc = layer.querySelector<HTMLIFrameElement>("iframe.captions-frame")!.contentDocument!;
    return [layer.querySelectorAll('.grp[data-mark="1"]').length, fdoc.querySelectorAll('.grp[data-mark="1"]').length];
  });

describe("captions cost what is on screen", () => {
  it("neither page holds more than the phrases showing", async () => {
    const s = await shot();
    expect(s.ghostNodes).toBe(1);
    expect(s.frameNodes).toBe(1);
    expect(s.frame.map((g) => g.text)).toEqual(["fala2 agora"]);
    expect(s.ghost[0].index).toBe("2");
    await sameAsRebuilt();
  });

  it("dragging the captions (x/y) and scrubbing their size: no rebuild, no reload, the phrase follows", async () => {
    await reset();
    await mark();
    const before = await shot();
    // 20 steps of a drag: each a new style sharing everything else, as the preview's handles send.
    await page.evaluate(async () => {
      const s = (window.chrisCut as unknown as Hook).store;
      const base = s.project;
      for (let i = 1; i <= 20; i++) {
        s.transient({ ...base, subtitles: { ...base.subtitles, style: { ...base.subtitles.style, x: 540 - i * 10, y: 1400 - i * 15 } } });
        await new Promise((r) => requestAnimationFrame(r));
      }
      s.commit();
    });
    await noRebuild();
    // The very same elements, moved.
    expect(await marked()).toEqual([1, 1]);
    const moved = await sameAsRebuilt();
    const st = await page.evaluate(() => window.chrisCut.store.project.subtitles.style);
    expect([st.x, st.y]).toEqual([340, 1100]);
    expect(moved.ghost[0].style.left).toBe(`${340 - (st.maxWidth ?? 1080 * 0.85) / 2}px`);
    expect(moved.ghost[0].style.bottom).toBe(`${1920 - 1100}px`);
    expect(moved.frame[0].box[0]).toBeLessThan(before.frame[0].box[0] - 150);
    expect(moved.frame[0].box[1]).toBeLessThan(before.frame[0].box[1] - 200);

    await reset();
    await page.evaluate(async () => {
      const s = (window.chrisCut as unknown as Hook).store;
      const base = s.project;
      for (let i = 1; i <= 20; i++) {
        s.transient({ ...base, subtitles: { ...base.subtitles, style: { ...base.subtitles.style, fontSize: 60 + i * 2 } } });
        await new Promise((r) => requestAnimationFrame(r));
      }
      s.commit();
    });
    const c = await noRebuild();
    expect(c["subs.patch"]).toBeLessThanOrEqual(21);
    const sized = await sameAsRebuilt();
    expect(sized.ghost[0].font).toBe("100px");
    expect(sized.frame[0].font).toBe("100px");
    expect(sized.frame[0].box[3]).toBeGreaterThan(moved.frame[0].box[3] * 1.4);
    expect(sized.ghostNodes).toBe(1);
    expect(sized.frameNodes).toBe(1);
  });

  it("the width, the look and the line mode change in place too", async () => {
    await reset();
    for (const patch of [{ maxWidth: 300 }, { highlightColor: "#00FF00", outlineColor: "#FF0000" }, { animation: "karaoke" }, { lines: "two" }, { animation: "maquina" }, { uppercase: true, align: "left" }] as Record<string, unknown>[]) {
      await page.evaluate((patch) => {
        const s = window.chrisCut.store;
        const p = s.project;
        s.apply({ ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, ...patch } } } as Project);
      }, patch);
      const now = await sameAsRebuilt();
      expect(now.ghost.length).toBeGreaterThan(0);
      expect(now.ghostNodes).toBeLessThanOrEqual(2);
      // Two words do not fit in 300 px at this size: the phrases are split again, the one on screen made anew.
      if ("maxWidth" in patch) expect(now.frame.map((g) => g.text)).toEqual(["fala2"]);
    }
    await noRebuild();
    // Letters one by one ("maquina"): the phrase was made again with its letters.
    expect(await page.evaluate(() => document.querySelectorAll(".subtitle-layer .grp .c").length)).toBeGreaterThan(0);
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({ ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, animation: "palavra", lines: "one", maxWidth: 918, fontSize: 60, uppercase: false, align: "center" } } });
    });
    await sameAsRebuilt();
  });

  it("moving one caption, and a ripple that shifts hundreds: the data changes in place", async () => {
    await page.evaluate(() => window.chrisCut.seek(1.1));
    await reset();
    await mark();
    const shift = (from: number, to: number, by: number) =>
      page.evaluate(
        ({ from, to, by }) => {
          const s = window.chrisCut.store;
          const p = s.project;
          const items = p.subtitles.items.map((it, i) => (i < from || i >= to ? it : { ...it, start: it.start + by, end: it.end + by, words: it.words?.map((w) => ({ ...w, start: w.start + by, end: w.end + by })) }));
          s.apply({ ...p, subtitles: { ...p.subtitles, items } });
        },
        { from, to, by },
      );
    // The caption on screen (1.0–1.5) retimed a little: the same elements, with the new times.
    await shift(2, 3, 0.01);
    await noRebuild();
    expect(await marked()).toEqual([1, 1]);
    expect((await sameAsRebuilt()).ghost[0].text).toBe("fala2 agora");
    // Moved to start after the playhead: it leaves the screen (the one before it is still fading out).
    await shift(2, 3, 0.19);
    await noRebuild();
    expect(await marked()).toEqual([0, 0]);
    expect((await sameAsRebuilt()).frame.map((g) => g.text)).toEqual(["fala1 agora"]);
    await shift(2, 3, -0.2);
    expect((await sameAsRebuilt()).frame.map((g) => g.text)).toEqual(["fala2 agora"]);
    await mark();
    // A ripple: every caption from the 4th on moves 0.2 s; the one on screen is not touched.
    await shift(3, COUNT, 0.2);
    await noRebuild();
    expect(await marked()).toEqual([1, 1]);
    expect((await sameAsRebuilt()).ghost[0].text).toBe("fala2 agora");
    // And the ones that moved show at their new time.
    await page.evaluate(() => window.chrisCut.seek(5.3));
    expect((await sameAsRebuilt()).frame.map((g) => g.text)).toEqual(["fala10 agora"]);
    await shift(3, COUNT, -0.2);
    await page.evaluate(() => window.chrisCut.seek(1.1));
    expect((await sameAsRebuilt()).frame.map((g) => g.text)).toEqual(["fala2 agora"]);
    await noRebuild();
  });

  it("deleting a caption keeps the others' elements and names; fixing a word makes that phrase only", async () => {
    await page.evaluate(() => window.chrisCut.seek(1.1));
    await reset();
    await mark();
    const before = await shot();
    expect(before.ghost[0]).toMatchObject({ id: "gic2-0", index: "2" });
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({ ...p, subtitles: { ...p.subtitles, items: p.subtitles.items.filter((it) => it.id !== "c0" && it.id !== "c200") } });
    });
    await noRebuild();
    expect(await marked()).toEqual([1, 1]);
    const after = await sameAsRebuilt();
    // The same name (it comes from the caption, not from its place in the video); only its index moved.
    expect(after.ghost[0]).toMatchObject({ id: "gic2-0", index: "1", text: "fala2 agora" });
    expect(after.frame[0]).toMatchObject({ id: "gic2-0", index: "1" });
    expect({ ...after.frame[0], index: "" }).toEqual({ ...before.frame[0], index: "" });

    // A word fixed in the caption on screen: its phrase is made again, nothing else.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({ ...p, subtitles: { ...p.subtitles, items: p.subtitles.items.map((it) => (it.id === "c2" ? { ...it, text: "falou agora", words: it.words!.map((w, j) => (j ? w : { ...w, text: "falou" })) } : it)) } });
    });
    const c = await noRebuild();
    expect(c["subs.patch"]).toBe(2);
    expect(await marked()).toEqual([0, 0]);
    const fixed = await sameAsRebuilt();
    expect(fixed.frame.map((g) => g.text)).toEqual(["falou agora"]);
    expect(fixed.ghostNodes).toBe(1);
    expect(fixed.frameNodes).toBe(1);
  });

  it("an edit elsewhere in the project does nothing here", async () => {
    await reset();
    await mark();
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({ ...p, clips: p.clips.map((c, i) => (i ? c : { ...c, name: "renamed" })) });
    });
    const c = await noRebuild();
    expect(c["subs.patch"] ?? 0).toBe(0);
    expect(await marked()).toEqual([1, 1]);
  });

  it("playing touches the phrases on screen only; paused, nothing is drawn", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.3));
    await reset();
    // Counts the phrase elements made and the frames drawn by the editor's own animation code.
    await page.evaluate(() => {
      const w = window as unknown as { __made: number; __draws: number; __most: number; __obs: MutationObserver };
      w.__made = w.__draws = w.__most = 0;
      const host = document.querySelector(".subtitle-layer > div")!;
      w.__obs = new MutationObserver((list) => {
        for (const m of list) w.__made += m.addedNodes.length;
        w.__most = Math.max(w.__most, host.querySelectorAll(".grp").length);
      });
      w.__obs.observe(host, { childList: true });
      const ghost = (window.chrisCut as unknown as Hook).engine.subs.ghost!;
      const draw = ghost.draw as ((t: number) => void) & Record<string, unknown>;
      ghost.draw = Object.assign((t: number) => (w.__draws++, draw(t)), { drop: draw.drop, swap: draw.swap });
    });
    const read = () => page.evaluate(() => ({ made: (window as unknown as { __made: number }).__made, draws: (window as unknown as { __draws: number }).__draws, most: (window as unknown as { __most: number }).__most, time: window.chrisCut.state().time }));
    // Paused: frames go by, nothing is drawn.
    await page.evaluate(() => new Promise<void>((r) => { let n = 0; const f = () => (++n < 15 ? requestAnimationFrame(f) : r()); requestAnimationFrame(f); }));
    expect((await read()).draws).toBe(0);
    const t0 = (await read()).time;
    await page.evaluate(() => window.chrisCut.engine.play());
    await expect.poll(async () => (await read()).time, { timeout: 20000 }).toBeGreaterThan(t0 + 1.2);
    await page.evaluate(() => window.chrisCut.engine.pause());
    const r = await read();
    expect(r.draws).toBeGreaterThan(2);
    // About one element per phrase that came on screen (two a second), never more than two at once (one fading out as the next comes in).
    const passed = Math.ceil((r.time - t0) / STEP) + 1;
    expect(r.made).toBeGreaterThan(0);
    expect(r.made).toBeLessThanOrEqual(passed + 2);
    expect(r.most).toBeLessThanOrEqual(2);
    const s = await shot();
    expect(s.ghostNodes).toBeLessThanOrEqual(2);
    expect(s.frameNodes).toBeLessThanOrEqual(2);
    const c = await noRebuild();
    expect(c["subs.patch"] ?? 0).toBe(0);
    await page.evaluate(() => (window as unknown as { __obs: MutationObserver }).__obs.disconnect());
    await sameAsRebuilt();
    expect(errors).toEqual([]);
  });
});

/** The captions of the fixture again (two words each, back to back), with or without ids, on the built-in look. */
const fixture = (ids: boolean) =>
  page.evaluate(
    ({ count, step, ids }) => {
      const s = window.chrisCut.store;
      const p = s.project;
      const items = Array.from({ length: count }, (_, i) => {
        const start = i * step;
        return {
          ...(ids ? { id: `c${i}` } : {}),
          start,
          end: start + step,
          text: `fala${i} agora`,
          words: [
            { text: `fala${i}`, start, end: start + step / 2 - 0.01 },
            { text: "agora", start: start + step / 2, end: start + step - 0.03 },
          ],
        };
      });
      const { custom: _c, ...style } = p.subtitles.style;
      s.apply({ ...p, subtitles: { ...p.subtitles, hidden: false, style: { ...style, animation: "palavra", lines: "one", maxWidth: 918, fontSize: 60, uppercase: false, align: "center" }, items } });
    },
    { count: COUNT, step: STEP, ids },
  );
const frameText = () =>
  page.evaluate(() => {
    const d = document.querySelector<HTMLIFrameElement>(".subtitle-layer iframe.captions-frame")?.contentDocument;
    return d ? [...d.querySelectorAll<HTMLElement>(".grp")].filter((g) => g.style.visibility === "visible").map((g) => g.textContent) : null;
  });

describe("the Text window moves the preview (the browser loads the composition's page again)", () => {
  it("the composition shows the phrase again after the window opens and after it closes, and edits still reach it", async () => {
    await fixture(true);
    await page.evaluate(() => window.chrisCut.seek(1.1));
    await expect.poll(frameText).toEqual(["fala2 agora"]);
    await reset();
    await page.evaluate(() => (document.querySelector<HTMLIFrameElement>(".subtitle-layer iframe.captions-frame")!.contentWindow as unknown as { __first: boolean }).__first = true);
    const sameDoc = () => page.evaluate(() => (document.querySelector<HTMLIFrameElement>(".subtitle-layer iframe.captions-frame")?.contentWindow as unknown as { __first?: boolean } | null)?.__first === true);
    const shown = async (text: string) => {
      await page.evaluate((t) => window.chrisCut.seek(t), 1.1);
      await expect.poll(frameText, { timeout: 15000 }).toEqual([text]);
      await expect.poll(() => page.evaluate(() => document.querySelector(".subtitle-layer")!.classList.contains("ghost"))).toBe(true);
      expect(await page.evaluate(() => document.querySelector<HTMLIFrameElement>(".subtitle-layer iframe.captions-frame")!.style.visibility)).toBe("visible");
    };
    await page.locator("#timeline").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("t");
    await expect.poll(() => page.locator("#textoWin #stage .subtitle-layer").count()).toBe(1);
    // The stage was put in the window: the iframe's page is another one now (this is what the layer must survive).
    expect(await sameDoc()).toBe(false);
    await shown("fala2 agora");
    // An edit made while the window is open reaches the page (in place: the same page).
    await page.evaluate(() => (document.querySelector<HTMLIFrameElement>(".subtitle-layer iframe.captions-frame")!.contentWindow as unknown as { __first: boolean }).__first = true);
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({ ...p, subtitles: { ...p.subtitles, items: p.subtitles.items.map((it) => (it.id === "c2" ? { ...it, text: "falou agora", words: it.words!.map((w, j) => (j ? w : { ...w, text: "falou" })) } : it)) } });
    });
    await shown("falou agora");
    expect(await sameDoc()).toBe(true);
    await sameAsRebuilt();
    await page.locator("#textoWinClose").click();
    await expect.poll(() => page.locator(".center #stage .subtitle-layer").count()).toBe(1);
    expect(await sameDoc()).toBe(false);
    await shown("falou agora");
    // Scrubbing and a change of size draw in the page that came back.
    await page.evaluate(() => window.chrisCut.seek(2.1));
    await expect.poll(frameText).toEqual(["fala4 agora"]);
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({ ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, fontSize: 90 } } });
    });
    const sized = await sameAsRebuilt();
    expect(sized.frame[0].font).toBe("90px");
    // The browser loaded the page again by itself: the layer never asked for one, nor rebuilt its phrases.
    await noRebuild();
    expect(errors).toEqual([]);
  });
});

describe("captions without ids (SRT imports, older projects)", () => {
  const apply = (fn: string) =>
    page.evaluate((fn) => {
      const s = window.chrisCut.store;
      const p = s.project;
      const items = (new Function("items", `return (${fn})(items);`) as (i: unknown) => Project["subtitles"]["items"])(p.subtitles.items);
      s.apply({ ...p, subtitles: { ...p.subtitles, items } });
    }, fn);

  it("delete, retime, a word fixed and a list replaced at the same length: in place, the same as rebuilt", async () => {
    await fixture(false);
    await page.evaluate(() => window.chrisCut.seek(1.1));
    expect((await sameAsRebuilt()).frame.map((g) => [g.text, g.index])).toEqual([["fala2 agora", "2"]]);
    expect(await page.evaluate(() => window.chrisCut.store.project.subtitles.items.some((it) => it.id !== undefined))).toBe(false);
    await reset();
    await mark();
    const name = (await shot()).ghost[0].id;
    expect(name).toMatch(/^gn\d+-0$/);
    // Deleted before and far after: the phrase on screen keeps its element and its name; its index follows.
    await apply("(items) => items.filter((_, i) => i !== 0 && i !== 200)");
    await noRebuild();
    expect(await marked()).toEqual([1, 1]);
    let now = await sameAsRebuilt();
    expect(now.ghost[0]).toMatchObject({ id: name, index: "1", text: "fala2 agora" });
    expect(now.frame[0]).toMatchObject({ id: name, index: "1" });
    // Retimed a little (a new object at the same place of a list of the same length): kept.
    await mark();
    await apply("(items) => items.map((it, i) => (i !== 1 ? it : { ...it, start: it.start + 0.01, words: it.words.map((w, j) => (j ? w : { ...w, start: w.start + 0.01 })) }))");
    await noRebuild();
    expect(await marked()).toEqual([1, 1]);
    now = await sameAsRebuilt();
    expect(now.ghost[0]).toMatchObject({ id: name, index: "1", text: "fala2 agora" });
    // A ripple of every caption after it: untouched.
    await mark();
    await apply("(items) => items.map((it, i) => (i < 2 ? it : { ...it, start: it.start + 0.2, end: it.end + 0.2, words: it.words.map((w) => ({ ...w, start: w.start + 0.2, end: w.end + 0.2 })) }))");
    await noRebuild();
    expect(await marked()).toEqual([1, 1]);
    await sameAsRebuilt();
    await page.evaluate(() => window.chrisCut.seek(5.3));
    expect((await sameAsRebuilt()).frame.map((g) => g.text)).toEqual(["fala10 agora"]);
    await page.evaluate(() => window.chrisCut.seek(1.1));
    await sameAsRebuilt();
    await mark();
    // A word fixed: that phrase is made again.
    await apply('(items) => items.map((it, i) => (i !== 1 ? it : { ...it, text: "falou agora", words: it.words.map((w, j) => (j ? w : { ...w, text: "falou" })) }))');
    await noRebuild();
    expect(await marked()).toEqual([0, 0]);
    now = await sameAsRebuilt();
    expect(now.frame.map((g) => g.text)).toEqual(["falou agora"]);
    await mark();
    // Every caption a new object, one gone from the start and one added at the end: the list is as
    // long as before, and another caption sits where the one on screen was. It must not be taken for it.
    await apply(
      "(items) => { const c = structuredClone(items.slice(1)); const l = c[c.length - 1]; c.push({ start: l.end, end: l.end + 0.5, text: 'fim agora', words: [{ text: 'fim', start: l.end, end: l.end + 0.2 }, { text: 'agora', start: l.end + 0.25, end: l.end + 0.45 }] }); return c; }",
    );
    await noRebuild();
    now = await sameAsRebuilt();
    expect(now.frame.map((g) => [g.text, g.index])).toEqual([["falou agora", "0"]]);
    expect(now.ghostNodes).toBe(1);
    expect(now.frameNodes).toBe(1);
    // Same thing where the caption taking the place says the same words: whichever element shows, it is drawn as a new one would be.
    await apply("(items) => structuredClone(items).map((it, i) => (i > 1 ? it : { ...it, text: 'igual agora', words: it.words.map((w, j) => (j ? w : { ...w, text: 'igual' })) }))");
    await sameAsRebuilt();
    await mark();
    // The first of the two goes (the list as long as before): the element on screen now stands where a caption with
    // the same words is, which starts later. Kept or not, nothing may show now, and it shows at its own time.
    await apply("(items) => { const c = structuredClone(items.slice(1)); const l = c[c.length - 1]; c.push({ start: l.end, end: l.end + 0.5, text: 'outro fim' }); return c; }");
    await noRebuild();
    now = await sameAsRebuilt();
    expect(now.frame).toEqual([]);
    expect(now.ghostNodes + now.frameNodes).toBe(0);
    await page.evaluate(() => window.chrisCut.seek(1.8));
    expect((await sameAsRebuilt()).frame.map((g) => [g.text, g.index])).toEqual([["igual agora", "0"]]);
    await page.evaluate(() => window.chrisCut.seek(2.3));
    expect((await sameAsRebuilt()).frame.map((g) => g.text)).toEqual(["fala4 agora"]);
    expect(errors).toEqual([]);
  });
});

describe("a custom animation (its code runs in the composition's page only)", () => {
  /** The spoken word goes up and takes the declared color; each phrase is told its place among the phrases. */
  const CODE = `function draw(w, u) {
  return w.current ? { y: -40 * w.k, color: w.colors.mark, fontWeight: 300 + 100 * (w.phrase.index % 5) } : { opacity: 0.5 };
}
function css(o) { return ".w{top:0}"; }
`;

  it("a 20-step size drag, a color, a retime and a delete: in place, the same as rebuilt", async () => {
    await fixture(true);
    const custom = await writeCustomCaption(projectDir, { name: "Lift", code: CODE, colors: { mark: { label: "Mark", value: "#FF2BD6" } } });
    await page.evaluate(async (custom) => {
      const s = window.chrisCut.store as unknown as Hook["store"] & { flush(): Promise<void> };
      const p = s.project;
      s.apply({ ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, animation: "custom", custom } } } as Project);
      await s.flush();
      // The save's answer carries the code; the engine takes it with the next change of the project.
      const q = s.project;
      s.apply({ ...q, clips: q.clips.map((c, i) => (i ? c : { ...c, name: "with code" })) });
    }, custom);
    await page.evaluate(() => window.chrisCut.seek(1.1));
    // The page with the code loads (another page: the code is part of it), and the code draws the spoken word.
    const spoken = () =>
      page.evaluate(() => {
        const d = document.querySelector<HTMLIFrameElement>(".subtitle-layer.ghost iframe.captions-frame")?.contentDocument;
        const g = d && [...d.querySelectorAll<HTMLElement>(".grp")].find((x) => x.style.visibility === "visible");
        return g ? [...g.querySelectorAll<HTMLElement>(".w")].map((w) => `${w.textContent}:${w.style.opacity === "1" ? w.style.color : ""}:${w.style.opacity}`) : null;
      });
    await expect.poll(spoken, { timeout: 20000 }).toEqual(["fala2:rgb(255, 43, 214):1", "agora::0.5"]);
    expect((await sameAsRebuilt()).frame[0].words[0]["font-weight"]).toBe("500");
    await reset();
    await mark();
    await page.evaluate(async () => {
      const s = (window.chrisCut as unknown as Hook).store;
      const base = s.project;
      for (let i = 1; i <= 20; i++) {
        s.transient({ ...base, subtitles: { ...base.subtitles, style: { ...base.subtitles.style, fontSize: 60 + i * 2 } } });
        await new Promise((r) => requestAnimationFrame(r));
      }
      s.commit();
    });
    await noRebuild();
    expect(await marked()).toEqual([1, 1]);
    let now = await sameAsRebuilt();
    expect(now.frame[0].font).toBe("100px");
    // Trying the code on the first phrases at each step left nothing behind.
    expect(now.ghostNodes).toBe(1);
    expect(now.frameNodes).toBe(1);
    // One of its colors: the data changes, the code is asked again.
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      const st = p.subtitles.style;
      s.apply({ ...p, subtitles: { ...p.subtitles, style: { ...st, custom: { ...st.custom!, colors: { mark: { label: "Mark", value: "#00FF00" } } } } } });
    });
    await noRebuild();
    expect(await spoken()).toEqual(["fala2:rgb(0, 255, 0):1", "agora::0.5"]);
    await sameAsRebuilt();
    // Captions deleted before it: the kept element is now another phrase for the code (phrase.index).
    await mark();
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({ ...p, subtitles: { ...p.subtitles, items: p.subtitles.items.filter((it) => it.id !== "c0") } });
    });
    await noRebuild();
    expect(await marked()).toEqual([1, 1]);
    now = await sameAsRebuilt();
    expect(now.frame[0]).toMatchObject({ id: "gic2-0", index: "1" });
    expect(now.frame[0].words[0]["font-weight"]).toBe("400");
    // The second word is the spoken one later on.
    await page.evaluate(() => window.chrisCut.seek(1.3));
    expect(await spoken()).toEqual(["fala2::0.5", "agora:rgb(0, 255, 0):1"]);
    await sameAsRebuilt();
    expect(errors).toEqual([]);
  });
});

describe("the animation code finds the phrases by time (the export's page too)", () => {
  /** The phrases visible at each time and the styles written on them, for a draw function. */
  const seen = (pg: Page, code: string, data: unknown, times: number[]) =>
    pg.evaluate(
      ({ code, data, times }) => {
        const draw = (new Function(`${code}\nreturn chrisCaptions;`)() as (d: Document, x: unknown) => (t: number) => void)(document, data);
        return times.map((tt) => {
          draw(tt);
          return [...document.querySelectorAll<HTMLElement>(".grp")].filter((g) => g.style.visibility !== "hidden").map((g) => `${g.id}|${g.style.opacity}|${[...g.querySelectorAll<HTMLElement>(".w")].map((w) => w.getAttribute("style") ?? "").join("/")}`);
        });
      },
      { code, data, times },
    );

  /** The animation code as it was: every phrase visited on every frame (the reference). */
  const BRUTE = `function chrisCaptions(doc, D) {
    return function (t) {
      D.groups.forEach(function (g, i) {
        var el = doc.getElementById(D.p + "g" + i);
        var on = t >= Math.max(0, g.w[0][0] - 0.02) && t < g.e;
        el.dataset.on = on ? "1" : "";
      });
    };
  }`;

  it("shows exactly the phrases a scan of all of them would, seeking in any order (overlapping captions included)", async () => {
    const items = Array.from({ length: 300 }, (_, i) => {
      const start = i * 0.4;
      const text = `um${i} dois tres`;
      return { start, end: start + 0.4, text, words: text.split(" ").map((w, j) => ({ text: w, start: start + j * 0.13, end: start + j * 0.13 + 0.12 })) };
    });
    // Captions over others (their own position), one very long, one before the rest in the list but late in time.
    items.unshift({ start: 50, end: 51, text: "fora de ordem", words: [{ text: "fora", start: 50, end: 50.3 }, { text: "de", start: 50.3, end: 50.6 }, { text: "ordem", start: 50.6, end: 50.95 }] });
    const p = parseProject({
      format: { aspect: "9:16" },
      subtitles: { style: { ...defaultCaptionStyle(1080, 1920), animation: "karaoke" }, items: [...items, { start: 10, end: 40, text: "legenda sem tempos por palavra", x: 540, y: 300 }] },
    });
    const groups = captionGroups(p);
    const data = captionRuntimeData(p, groups);
    const pg = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
    await pg.setContent(`<style>body{margin:0;width:1080px;height:1920px;position:relative}${captionCss(p)}</style>${captionBlocksHtml(p, groups, [])}`);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const times = [0, 0.01, 0.39, 0.4, 9.99, 10, 39.99, 40, 50, 50.5, 119.9, 120, 121, 500, 0, ...Array.from({ length: 300 }, () => Math.round(rnd() * 125 * 1000) / 1000)];
    const got = await seen(pg, CAPTION_RUNTIME, data, times);
    const want = await pg.evaluate(
      ({ code, data, times }) => {
        const draw = (new Function(`${code}\nreturn chrisCaptions;`)() as (d: Document, x: unknown) => (t: number) => void)(document, data);
        return times.map((tt) => {
          draw(tt);
          return [...document.querySelectorAll<HTMLElement>(".grp")].filter((g) => g.dataset.on === "1").map((g) => g.id);
        });
      },
      { code: BRUTE, data, times },
    );
    expect(got.map((f) => f.map((x) => x.split("|")[0]))).toEqual(want);
    // Something is on screen most of the time, two phrases at once where captions overlap.
    expect(want.filter((f) => f.length === 2).length).toBeGreaterThan(20);
    // Seeking is from scratch: the same time gives the same styles whatever came before.
    const again = await seen(pg, CAPTION_RUNTIME, data, [...times].reverse());
    expect(again.reverse()).toEqual(got);
    await pg.close();
  });
});
