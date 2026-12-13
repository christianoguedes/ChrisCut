/**
 * The Text screen on a long talk (thousands of words in one paragraph): what
 * it costs depends on what is on screen, not on the length of the text.
 *
 * - the page holds the words near the screen only;
 * - deleting words redraws the pieces they are in (no full render) and cuts
 *   the right part of the clip;
 * - a caption look, a b-roll edit: nothing is drawn;
 * - selecting to a word far away (text in between not drawn) deletes the
 *   right range; find reaches a word that is not drawn; following playback
 *   highlights the word being said;
 * - a transcript that exists and is still on its way never shows "Transcribe";
 * - dragging the caption size is one edit per frame that copies the caption
 *   style only.
 *
 * Budgets are in counters (window.chrisCut.perf), never in milliseconds. The
 * transcript is written straight into the project's cache (no ElevenLabs).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import { t, tn } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";

const WORDS = 6000;
const STEP = 0.1;
const DURATION = 0.5 + WORDS * STEP + 1;
/** Word i is "w<i>", said from wordStart(i) for 0.08 s (no pause long enough for a chip). */
const wordStart = (i: number) => Math.round((0.5 + i * STEP) * 1000) / 1000;

function transcript(): Transcript {
  return {
    assetId: "fala",
    language: "pt",
    duration: DURATION,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: Array.from({ length: WORDS }, (_, i) => ({ id: i, text: `w${i}`, start: wordStart(i), end: Math.round((wordStart(i) + 0.08) * 1000) / 1000, type: "word" as const })),
  };
}

let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

type Counters = Record<string, number>;
// `perf` is not in test/browser-globals.d.ts.
const counters = () => page.evaluate(() => (window.chrisCut as unknown as { perf: { counters(): Record<string, number> } }).perf.counters());
const since = (a: Counters, b: Counters, name: string) => (b[name] ?? 0) - (a[name] ?? 0);
const project = () => page.evaluate(() => window.chrisCut.store.project);
const word = (i: number) => page.locator(".script-text .w", { hasText: new RegExp(`^w${i}$`) }).first();
/** The words as they play (struck ones in [brackets]), from the document itself: most of them are not on the page. */
const text = () => page.evaluate(() => window.chrisCut.text.text.split(" "));
const drawn = () => page.locator(".script-text .w").count();
const fala = async () => (await project()).clips.filter((c) => c.asset === "fala").sort((a, b) => a.start - b.start);
/** True when the element is inside what the text's scroller shows. */
const inView = (sel: string) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    const body = document.querySelector(".script-body")!.getBoundingClientRect();
    const r = el?.getBoundingClientRect();
    return !!r && r.top >= body.top - 1 && r.bottom <= body.bottom + 1;
  }, sel);
const scrollBody = (y: number | "end") => page.evaluate((to) => {
  const b = document.querySelector(".script-body")!;
  b.scrollTop = to === "end" ? b.scrollHeight : to;
}, y);

beforeAll(async () => {
  dir = await freshDir("perf-text");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", `color=c=0x336699:s=160x90:r=2:d=${Math.ceil(DURATION)}`,
    "-f", "lavfi", "-i", `sine=f=330:d=${Math.ceil(DURATION)}:sample_rate=16000`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "24k", "-shortest",
    path.join(media, "fala.mp4"),
  ]);
  // B-roll without sound: nothing to transcribe, so it has no place in the text.
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x993366:s=160x90:r=10:d=5", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "broll.mp4")]);
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript: transcript(), analysis: null }));
  const file = path.join(dir, "Longo.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "broll", type: "video", path: "media/broll.mp4" },
      ],
      tracks: [{ id: "v1" }, { id: "v2" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: Math.floor(DURATION), transcript: "t1" },
        { id: "b1", asset: "broll", track: "v2", start: 2, in: 0, out: 4 },
      ],
    }),
  );
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
}, 180000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("the Text screen on a long talk", () => {
  it("a transcript on its way shows as loading, never as a file to transcribe; then the first screen of words", async () => {
    // The transcript takes a while to arrive (a megabyte per hour of talk on a slow disk).
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/api/transcripts/fala", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
    await page.locator('#leftTabs [data-tab="script"]').click();
    await expect.poll(() => page.locator(".script-block.pending .script-loading").count()).toBe(1);
    expect(await page.locator('[data-act="script-transcribe"]').count()).toBe(0);
    release();
    await page.waitForFunction(() => document.querySelectorAll(".script-text .w").length > 50, null, { timeout: 20000 });
    expect(await page.locator('[data-act="script-transcribe"]').count()).toBe(0);
    expect(await page.locator(".script-block.pending").count()).toBe(0);
    await page.unroute("**/api/transcripts/fala");
    expect(errors).toEqual([]);
  });

  it("holds the words near the screen only, in a document of thousands", async () => {
    const words = await text();
    expect(words.length).toBe(WORDS);
    // One paragraph (one file, one speaker), in pieces.
    expect(await page.locator("section.script-block:not(.pending)").count()).toBe(1);
    const pieces = await page.locator(".script-text").count();
    expect(pieces).toBeGreaterThan(20);
    const n = await drawn();
    expect(n).toBeGreaterThan(100);
    expect(n).toBeLessThan(2500);
    expect(await page.locator(".script-body *").count()).toBeLessThan(3000);
    expect(await word(0).isVisible()).toBe(true);
    // One full render made it.
    expect((await counters())["text.render"]).toBe(1);
    // Scrolled to the end: the last words are there, the first are not, and the page is no bigger.
    await scrollBody("end");
    await expect.poll(() => word(WORDS - 1).count()).toBe(1);
    await expect.poll(() => inView(`.script-text .w[data-k="c1:${WORDS - 1}"]`)).toBe(true);
    await expect.poll(() => word(0).count()).toBe(0);
    expect(await drawn()).toBeLessThan(2500);
    expect((await counters())["text.render"]).toBe(1);
    await scrollBody(0);
    await expect.poll(() => word(0).count()).toBe(1);
    await expect.poll(drawn).toBeLessThan(2500);
  });

  it("deleting words redraws their piece, not the document, and cuts that part of the clip", async () => {
    await word(40).click();
    await word(42).click({ modifiers: ["Shift"] });
    expect(await page.locator(".script-text .w.sel").allTextContents()).toEqual(["w40", "w41", "w42"]);
    const before = await counters();
    const had = await drawn();
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await fala()).length).toBe(2);
    const after = await counters();
    expect(since(before, after, "text.render")).toBe(0);
    expect(since(before, after, "text.patch")).toBeGreaterThan(0);
    // The piece with the cut is drawn again; the pieces after it (their clip has a new id) keep their elements.
    expect(since(before, after, "text.words")).toBeLessThan(400);
    expect(await drawn()).toBe(had);
    // On the timeline: the clip ends before w40 and goes on from before w43, the gap closed.
    const [head, tail] = await fala();
    const fps = 30;
    expect(head!.out!).toBeGreaterThan(wordStart(39) + 0.08 - 1 / fps);
    expect(head!.out!).toBeLessThan(wordStart(40) + 1 / fps);
    expect(tail!.in).toBeGreaterThan(wordStart(42) + 0.08 - 1 / fps);
    expect(tail!.in).toBeLessThan(wordStart(43) + 1 / fps);
    expect(tail!.start).toBeCloseTo(head!.out!, 3);
    expect(await page.locator(".script-text .w.cut").allTextContents()).toEqual(["w40", "w41", "w42"]);
    const words = await text();
    expect(words.slice(38, 45)).toEqual(["w38", "w39", "[w40]", "[w41]", "[w42]", "w43", "w44"]);
    // A word after the cut still answers to a click: its element was renamed with the new clip's id.
    await word(60).click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(tail!.start + (wordStart(60) - tail!.in), 1);
    expect(await page.locator(".script-text .w.caret").textContent()).toBe("w60");
    // Undo: one clip again, again without a full render.
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await fala()).length).toBe(1);
    await expect.poll(() => page.locator(".script-text .w.cut").count()).toBe(0);
    expect(since(before, await counters(), "text.render")).toBe(0);
    expect((await text()).slice(38, 45)).toEqual(["w38", "w39", "w40", "w41", "w42", "w43", "w44"]);
  });

  it("a caption look or a b-roll edit draws nothing in the text", async () => {
    const before = await counters();
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({ ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, fontSize: p.subtitles.style.fontSize + 7 } } });
      const q = s.project;
      s.apply({ ...q, clips: q.clips.map((c) => (c.id === "b1" ? { ...c, start: 6, x: 20 } : c)) });
    });
    expect((await project()).clips.find((c) => c.id === "b1")!.start).toBe(6);
    const after = await counters();
    expect(since(before, after, "text.render")).toBe(0);
    expect(since(before, after, "text.patch")).toBe(0);
    expect(since(before, after, "text.words")).toBe(0);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await project()).clips.find((c) => c.id === "b1")!.start).toBe(2);
    expect(since(before, await counters(), "text.patch")).toBe(0);
  });

  it("a selection that ends far away (the text in between is not drawn) deletes exactly that range", async () => {
    await word(10).click();
    await scrollBody("end");
    await expect.poll(() => word(WORDS - 10).count()).toBe(1);
    const before = await counters();
    await word(WORDS - 10).click({ modifiers: ["Shift"] });
    const n = WORDS - 10 - 10 + 1;
    expect(await page.locator(".script-n").textContent()).toBe(tn("script.selected", n));
    // Painted on the drawn words only, without drawing any.
    expect(await page.locator(".script-text .w.sel").count()).toBeLessThan(2500);
    expect(since(before, await counters(), "text.words")).toBe(0);
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await fala()).length).toBe(2);
    const words = await text();
    expect(words.length).toBe(WORDS);
    expect(words.filter((w) => !w.startsWith("["))).toEqual([...Array.from({ length: 10 }, (_, i) => `w${i}`), ...Array.from({ length: 9 }, (_, i) => `w${WORDS - 9 + i}`)]);
    const [head, tail] = await fala();
    expect(head!.out!).toBeLessThan(wordStart(10) + 1 / 30);
    expect(tail!.in).toBeGreaterThan(wordStart(WORDS - 10) + 0.08 - 1 / 30);
    // Nearly every word changed (struck): what is drawn again is still only what is near the screen.
    expect(since(before, await counters(), "text.words")).toBeLessThan(2500);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await fala()).length).toBe(1);
    await expect.poll(async () => (await text()).filter((w) => w.startsWith("[")).length).toBe(0);
    expect(since(before, await counters(), "text.words")).toBeLessThan(5000);
    // Ctrl+A selects every word, drawn or not.
    await scrollBody(0);
    await expect.poll(() => word(3).count()).toBe(1);
    await word(3).click();
    await page.keyboard.press("Control+a");
    expect(await page.locator(".script-n").textContent()).toBe(tn("script.selected", WORDS));
    expect(await page.locator(".script-text .w.sel").count()).toBe(await drawn());
    await page.keyboard.press("Escape");
    expect(await page.locator(".script-text .w.sel").count()).toBe(0);
  });

  it("find reaches a word that is not drawn, scrolls to it, and typing on narrows the search", async () => {
    await word(3).click();
    await page.evaluate(() => window.chrisCut.seek(0));
    expect(await word(4321).count()).toBe(0);
    await page.keyboard.press("Control+f");
    const before = await counters();
    await page.locator(".script-find").pressSequentially("w432", { delay: 10 });
    // "w432" and "w4320" … "w4329".
    await expect.poll(() => page.locator(".script-count").textContent()).toBe(t("script.findCount", { i: 1, n: 11 }));
    await page.locator(".script-find").pressSequentially("1", { delay: 10 });
    await expect.poll(() => page.locator(".script-count").textContent()).toBe(t("script.findCount", { i: 1, n: 1 }));
    await expect.poll(() => page.locator(".script-text .w.hit.cur").allTextContents()).toEqual(["w4321"]);
    await expect.poll(() => inView(".script-text .w.hit.cur")).toBe(true);
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(wordStart(4321), 1);
    expect(await drawn()).toBeLessThan(2500);
    // Many hits: Enter steps through them (the search is not run again: the count stays, the current one moves).
    await page.locator(".script-find").fill("w59");
    // "w59", "w590" … "w599", "w5900" … "w5999": the first one after the playhead (at w4321) is w5900.
    await expect.poll(() => page.locator(".script-count").textContent()).toBe(t("script.findCount", { i: 12, n: 111 }));
    await expect.poll(() => page.locator(".script-text .w.hit.cur").allTextContents()).toEqual(["w5900"]);
    await page.locator(".script-find").press("Enter");
    await expect.poll(() => page.locator(".script-count").textContent()).toBe(t("script.findCount", { i: 13, n: 111 }));
    await expect.poll(() => page.locator(".script-text .w.hit.cur").allTextContents()).toEqual(["w5901"]);
    expect(await page.locator(".script-text .w.hit.cur").count()).toBe(1);
    await page.locator(".script-find").press("Escape");
    await expect.poll(() => page.locator(".script-text .w.hit").count()).toBe(0);
    const after = await counters();
    expect(since(before, after, "text.render")).toBe(0);
    expect(since(before, after, "text.patch")).toBe(0);
  });

  it("following playback highlights the word being said, also in a part that was not drawn", async () => {
    await scrollBody(0);
    await expect.poll(() => word(3).count()).toBe(1);
    const at = wordStart(2500) + 0.02;
    await page.evaluate((tt) => window.chrisCut.seek(tt), at);
    await page.evaluate(() => window.chrisCut.engine.play());
    await expect.poll(() => page.locator(".script-text .w.now").count(), { timeout: 15000 }).toBe(1);
    await page.waitForTimeout(700);
    await page.evaluate(() => window.chrisCut.engine.pause());
    // Paused: the word at the playhead is the one marked, and it is on screen.
    await expect
      .poll(async () => {
        const time = await page.evaluate(() => window.chrisCut.state().time);
        const i = Math.floor((time - 0.5 + 1e-6) / STEP);
        const said = time < wordStart(i) + 0.08 ? [`w${i}`] : [];
        return JSON.stringify(await page.locator(".script-text .w.now").allTextContents()) === JSON.stringify(said) && time > at;
      })
      .toBe(true);
    await page.evaluate((tt) => window.chrisCut.seek(tt), wordStart(2520) + 0.02);
    await expect.poll(() => page.locator(".script-text .w.now").allTextContents()).toEqual(["w2520"]);
    expect(await inView(".script-text .w.now")).toBe(true);
    expect(await drawn()).toBeLessThan(2500);
    // Playing on from a word on the last visible line: when the talk goes on below, the text follows it.
    await page.evaluate(() => {
      const body = document.querySelector(".script-body")!;
      const r = document.querySelector(".script-text .w.now")!.getBoundingClientRect();
      body.scrollTop -= body.getBoundingClientRect().bottom - 12 - r.bottom;
    });
    await expect.poll(() => inView(".script-text .w.now")).toBe(true);
    const top = await page.evaluate(() => document.querySelector(".script-body")!.scrollTop);
    await page.evaluate(() => window.chrisCut.engine.play());
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time), { timeout: 20000 }).toBeGreaterThan(wordStart(2560));
    await page.evaluate(() => window.chrisCut.engine.pause());
    // Sixty words later (lines below the ones that were on screen): still in view, because the text scrolled.
    await expect.poll(() => page.locator(".script-text .w.now, .script-text .w.caret").count()).toBeGreaterThan(0);
    await page.evaluate((tt) => window.chrisCut.seek(tt), wordStart(2562) + 0.02);
    await expect.poll(() => page.locator(".script-text .w.now").allTextContents()).toEqual(["w2562"]);
    expect(await inView(".script-text .w.now")).toBe(true);
    expect(await page.evaluate(() => document.querySelector(".script-body")!.scrollTop)).toBeGreaterThan(top + 30);
    expect(errors).toEqual([]);
  });

  it("dragging the caption size is one edit per frame that copies only the caption style", async () => {
    const size = page.locator("#captionBar .cs-size");
    const box = (await size.boundingBox())!;
    const start = (await project()).subtitles.style.fontSize;
    // What the store receives during the drag: every step shares the clips, the assets and the caption items with the project.
    await page.evaluate(() => {
      type P = typeof window.chrisCut.store.project;
      // `transient` is not in test/browser-globals.d.ts.
      const s = window.chrisCut.store as typeof window.chrisCut.store & { transient(next: P): void };
      const w = window as unknown as { dragLog: { shared: boolean; size: number }[] };
      w.dragLog = [];
      const real = s.transient.bind(s);
      s.transient = (next) => {
        const p = s.project;
        w.dragLog.push({ shared: next.clips === p.clips && next.assets === p.assets && next.subtitles.items === p.subtitles.items && next.tracks === p.tracks, size: next.subtitles.style.fontSize });
        real(next);
      };
    });
    const before = await counters();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 40 });
    await page.mouse.up();
    const log = await page.evaluate(() => (window as unknown as { dragLog: { shared: boolean; size: number }[] }).dragLog);
    expect(log.length).toBeGreaterThan(0);
    expect(log.length).toBeLessThanOrEqual(40);
    expect(log.every((x) => x.shared)).toBe(true);
    // The exact value on release, as one undo step.
    expect(log[log.length - 1]!.size).toBe(start + 40);
    await expect.poll(async () => (await project()).subtitles.style.fontSize).toBe(start + 40);
    const after = await counters();
    expect(since(before, after, "text.render")).toBe(0);
    expect(since(before, after, "text.patch")).toBe(0);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await project()).subtitles.style.fontSize).toBe(start);
    expect(errors).toEqual([]);
  });

  it("closed and opened again, it is where it was (the middle of the text, drawn at once)", async () => {
    const firstVisible = () =>
      page.evaluate(() => {
        const top = document.querySelector(".script-body")!.getBoundingClientRect().top;
        return [...document.querySelectorAll(".script-text .w")].find((el) => el.getBoundingClientRect().top >= top)?.textContent ?? null;
      });
    const was = await firstVisible();
    expect(Number(was!.slice(1))).toBeGreaterThan(2000);
    const before = await counters();
    await page.locator("#textoWinClose").click();
    await expect.poll(() => page.locator("#textoWin").isVisible()).toBe(false);
    await page.locator('#leftTabs [data-tab="script"]').click();
    await expect.poll(() => page.locator("#textoWin .script").isVisible()).toBe(true);
    expect(await firstVisible()).toBe(was);
    const after = await counters();
    expect(since(before, after, "text.render")).toBe(0);
    expect(since(before, after, "text.words")).toBe(0);
    expect(errors).toEqual([]);
  });
});
