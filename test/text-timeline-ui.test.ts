/**
 * The compact timeline of Text mode in the real interface (docs/TEXT-JOURNEY.md, 3.9):
 * the play and all-tracks buttons (icon only, with tooltips), the time, the rows
 * (suggestions, clips, words, speech, captions; a row with nothing is hidden), the
 * whole duration fitting the width, click and drag to seek, the playhead following
 * playback, the text's selection, the scan dimming, the all-tracks swap that keeps
 * the full timeline's state, and an hour of speech drawn in under 100 ms.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { fakeAgent } from "./fake-agent.js";
import { closeTextMode, freshDir, openTextMode } from "./helpers.js";

/** 20 words, one every 0.5 s from 0.5 s; three sentences end on a full stop. */
const TEXTS = ["Olá", "pessoal,", "tudo", "bem.", "Hoje", "vamos", "falar", "de", "edição", "porque", "é", "muito", "fácil.", "Primeiro", "escolha", "o", "que", "fica", "depois", "corte."];
function transcript(assetId: string, texts: string[], step = 0.5, first = 0.5): Transcript {
  return {
    assetId,
    language: "pt",
    duration: first + texts.length * step,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: texts.map((text, i) => ({ id: i, text, start: first + i * step, end: first + i * step + step * 0.8, type: "word" as const })),
  };
}

interface FakeCtx {
  timeline: { setRows(rows: string[]): void; setScan(f: number | null): void; setSelection(a: number, b: number): void; clearSelection(): void };
}
interface TextModeHook {
  isOpen: boolean;
  screen: string | null;
  go(screen: string): void;
  register(m: { id: string; mount(host: HTMLElement, ctx: FakeCtx): () => void }): void;
  journey: { review: unknown[] | null; sources: unknown[] | null };
}
declare global {
  interface Window {
    __ttm: () => TextModeHook;
    __ttctx: FakeCtx;
  }
}

const errors: string[] = [];
const shotDir = process.env.TEXT_SHOTS;
let browser: Browser;

async function serve(dir: string, project: unknown): Promise<RunningServer> {
  const file = path.join(dir, "Texto.chris");
  await writeFile(file, JSON.stringify(project));
  const agent = fakeAgent();
  return startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, agentQuery: agent.query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
}

async function openPage(url: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    window.__ttm = () => (window.chrisCut as unknown as { textMode: TextModeHook }).textMode;
  });
  await page.goto(url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  return page;
}

/** A screen that only hands its context to the test (the compact timeline's API as screens use it). */
async function fakeScreen(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__ttm().register({
      // A screen id of the journey (this page never opens the real one).
      id: "finding",
      mount: (_host, ctx) => {
        window.__ttctx = ctx;
        return () => {};
      },
    });
    window.__ttm().go("finding");
  });
  await page.waitForFunction(() => window.__ttm().screen === "finding");
}

/** Left edge and width of an element as fractions of the lanes' width. */
const frac = (page: Page, sel: string) =>
  page.evaluate((sel) => {
    const over = document.querySelector(".tt-over")!.getBoundingClientRect();
    const r = document.querySelector(sel)!.getBoundingClientRect();
    return { left: (r.left - over.left) / over.width, width: r.width / over.width, center: (r.left + r.width / 2 - over.left) / over.width };
  }, sel);

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe("Text mode: the compact timeline", () => {
  let srv: RunningServer;
  let page: Page;

  beforeAll(async () => {
    const dir = path.join(await freshDir("text-timeline-ui"), "small");
    const media = path.join(dir, "media");
    await mkdir(media, { recursive: true });
    for (const [name, color, d] of [["fala", "0x336699", 12], ["nova", "0x993366", 4]] as const) {
      await runFfmpeg([
        "-f", "lavfi", "-i", `color=c=${color}:s=180x320:r=30:d=${d}`,
        "-f", "lavfi", "-i", `sine=f=330:d=${d}:sample_rate=48000`,
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
        path.join(media, `${name}.mp4`),
      ]);
    }
    const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
    await mkdir(cache, { recursive: true });
    await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript: transcript("fala", TEXTS), analysis: null }));
    // Two clips of the same file: source 4–5 s (the words "de" and "edição") is cut out.
    srv = await serve(dir, {
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "nova", type: "video", path: "media/nova.mp4" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 4 },
        { id: "c2", asset: "fala", track: "v1", start: 4, in: 5, out: 12 },
      ],
    });
    page = await openPage(srv.url);
    await page.evaluate(() => window.chrisCut.seek(1));
    await openTextMode(page);
    await page.locator(".tt-row-words .tt-sent").first().waitFor();
  });

  afterAll(async () => {
    await page?.close();
    await srv?.close();
  });

  it("controls: play and all tracks, icon only with their tooltips, side by side; then the time", async () => {
    const play = page.locator(".tm-tl [data-act=tt-play]");
    const tracks = page.locator(".tm-tl [data-act=tt-tracks]");
    expect(await play.isVisible()).toBe(true);
    expect(await tracks.isVisible()).toBe(true);
    expect((await play.textContent())!.trim()).toBe("");
    expect((await tracks.textContent())!.trim()).toBe("");
    expect(await play.getAttribute("data-tip")).toBe(t("textTimeline.play"));
    expect(await tracks.getAttribute("data-tip")).toBe(t("textTimeline.tracks"));
    expect(await tracks.getAttribute("aria-pressed")).toBe("false");
    expect(await play.locator("svg").count()).toBe(1);
    const a = (await play.boundingBox())!;
    const b = (await tracks.boundingBox())!;
    expect(b.x).toBeGreaterThan(a.x + a.width - 1);
    expect(b.x - (a.x + a.width)).toBeLessThanOrEqual(10);
    expect(Math.round(a.y)).toBe(Math.round(b.y));
    // 1 s of 11 (4 s + 7 s of clips).
    expect(await page.locator(".tm-tl .tt-time").textContent()).toBe("00:01 / 00:11");
    // The compact timeline is at the bottom of Text mode, under the columns.
    const tl = (await page.locator(".tm-tl").boundingBox())!;
    const cols = (await page.locator(".tm-cols").boundingBox())!;
    expect(Math.round(tl.y)).toBeGreaterThanOrEqual(Math.round(cols.y + cols.height));
    expect(Math.round(tl.y + tl.height)).toBe(900);
  });

  it("rows: words (one block per sentence, an orange tick where a cut was made) and speech; empty rows are hidden; the whole duration fits", async () => {
    const rows = await page.locator(".tm-tl .tt-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.row));
    expect(rows).toEqual(["words", "speech"]);
    expect(await page.locator(".tt-row-words .tt-label").textContent()).toBe(t("textTimeline.words"));
    expect(await page.locator(".tt-row-speech .tt-label").textContent()).toBe(t("textTimeline.speech"));
    // Sentences, not words: 18 words played, 4 blocks ("Olá pessoal, tudo bem." / "Hoje vamos falar" | cut | "porque é muito fácil." / "Primeiro … corte.").
    const sentences = await page.locator(".tt-row-words .tt-sent").allTextContents();
    expect(sentences).toEqual(["Olá pessoal, tudo bem.", "Hoje vamos falar", "porque é muito fácil.", "Primeiro escolha o que fica depois corte."]);
    // The cut made at 4 s (between "falar" and "porque").
    expect(await page.locator(".tt-row-words .tt-made").count()).toBe(1);
    expect((await frac(page, ".tt-row-words .tt-made")).center).toBeCloseTo(4 / 11, 1);
    // Read until it holds: the row may be drawn again between finding the tick and reading its style.
    await expect.poll(() => page.locator(".tt-row-words .tt-made").evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgb(200, 98, 46)"); // --accent
    // The speech: the waveform, green.
    await page.locator(".tt-row-speech .tt-wave svg").first().waitFor();
    // Read until it holds, like the tick: a picture found and then drawn again has no style left to read.
    await expect.poll(() => page.locator(".tt-row-speech .tt-wave svg path").first().evaluate((e) => getComputedStyle(e).fill)).toBe("rgb(63, 143, 107)");
    // Everything inside the width: no scroll, the last sentence ends before the right edge, the speech fills it.
    const fits = await page.evaluate(() => {
      const lanes = [...document.querySelectorAll<HTMLElement>(".tm-tl .tt-lane")];
      const over = document.querySelector(".tt-over")!.getBoundingClientRect();
      const blocks = [...document.querySelectorAll(".tm-tl .tt-blk, .tm-tl .tt-wave")].map((b) => b.getBoundingClientRect());
      return {
        scroll: lanes.every((l) => l.scrollWidth <= l.clientWidth + 1),
        inside: blocks.every((r) => r.left >= over.left - 1 && r.right <= over.right + 1),
        waveEnd: (Math.max(...[...document.querySelectorAll(".tt-wave")].map((b) => b.getBoundingClientRect().right)) - over.left) / over.width,
      };
    });
    expect(fits.scroll).toBe(true);
    expect(fits.inside).toBe(true);
    expect(fits.waveEnd).toBeCloseTo(1, 2);
  });

  it("clicking or dragging on the rows moves the playhead (and the preview); the playhead follows playback", async () => {
    // The rows can be drawn again while the previous step settles: measure once they are on screen.
    const box = async (sel: string) => {
      let b: { x: number; y: number; width: number; height: number } | null = null;
      await expect.poll(async () => (b = await page.locator(sel).boundingBox()) !== null).toBe(true);
      return b!;
    };
    const over = await box(".tt-over");
    const lane = await box(".tt-row-words .tt-lane");
    const y = lane.y + lane.height / 2;
    await page.mouse.click(over.x + over.width * 0.5, y);
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(5.5, 0);
    expect((await frac(page, ".tt-head")).center).toBeCloseTo(0.5, 2);
    expect(await page.locator(".tt-time").textContent()).toBe("00:05 / 00:11");
    // Drag: the playhead follows the pointer.
    await page.mouse.move(over.x + over.width * 0.2, y);
    await page.mouse.down();
    await page.mouse.move(over.x + over.width * 0.5, y, { steps: 4 });
    await page.mouse.move(over.x + over.width * 0.8, y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(8.8, 0);
    // Seeking elsewhere (the text, the preview) moves it.
    await page.evaluate(() => window.chrisCut.seek(2.2));
    await expect.poll(async () => (await frac(page, ".tt-head")).center).toBeCloseTo(0.2, 2);
    // Play from here: the button plays and pauses; the playhead moves meanwhile.
    await page.locator("[data-act=tt-play]").click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().playing)).toBe(true);
    await expect.poll(async () => (await frac(page, ".tt-head")).center).toBeGreaterThan(0.25);
    await expect.poll(() => page.locator("[data-act=tt-play]").getAttribute("data-icon")).toBe("pause");
    await page.locator("[data-act=tt-play]").click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().playing)).toBe(false);
    await expect.poll(() => page.locator("[data-act=tt-play]").getAttribute("data-icon")).toBe("play");
  });

  it("the text's selection shows on the rows; the scan dims what was not read yet, with a line where it got", async () => {
    await fakeScreen(page);
    await page.evaluate(() => window.__ttctx.timeline.setRows(["suggestions", "words", "speech", "captions"]));
    await page.evaluate(() => window.__ttctx.timeline.setSelection(2.2, 4.4));
    expect(await page.locator(".tt-sel").isVisible()).toBe(true);
    await page.evaluate(() => window.__ttctx.timeline.setScan(0.6));
    if (shotDir) await page.screenshot({ path: path.join(shotDir, "compact-timeline-scan.png") });
    await page.evaluate(() => window.__ttctx.timeline.setScan(null));
    const sel = await frac(page, ".tt-sel");
    expect(sel.left).toBeCloseTo(0.2, 2);
    expect(sel.width).toBeCloseTo(0.2, 2);
    await expect.poll(() => page.locator(".tt-sel").evaluate((e) => getComputedStyle(e).backgroundColor)).toMatch(/^(rgba|color)\(/);
    await page.evaluate(() => window.__ttctx.timeline.clearSelection());
    expect(await page.locator(".tt-sel").isVisible()).toBe(false);

    await page.evaluate(() => window.__ttctx.timeline.setScan(0.5));
    expect(await page.locator(".tt-scan").isVisible()).toBe(true);
    expect(await page.locator(".tt-scan-line").isVisible()).toBe(true);
    const scan = await frac(page, ".tt-scan");
    expect(scan.left).toBeCloseTo(0.5, 2);
    expect(scan.left + scan.width).toBeCloseTo(1, 2);
    await expect.poll(() => page.locator(".tt-scan").evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgba(0, 0, 0, 0.5)");
    expect((await frac(page, ".tt-scan-line")).center).toBeCloseTo(0.5, 2);
    // Clicking still seeks through the dimming.
    const over = (await page.locator(".tt-over").boundingBox())!;
    const lane = (await page.locator(".tt-row-words .tt-lane").boundingBox())!;
    await page.mouse.click(over.x + over.width * 0.9, lane.y + lane.height / 2);
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(9.9, 0);
    await page.evaluate(() => window.__ttctx.timeline.setScan(null));
    expect(await page.locator(".tt-scan").isVisible()).toBe(false);
    expect(await page.locator(".tt-scan-line").isVisible()).toBe(false);
    // Leaving the screen clears its scan and selection.
    await page.evaluate(() => (window.__ttctx.timeline.setScan(0.3), window.__ttctx.timeline.setSelection(1, 2)));
    await page.evaluate(() => window.__ttm().go("editor"));
    expect(await page.locator(".tt-scan").isVisible()).toBe(false);
    expect(await page.locator(".tt-sel").isVisible()).toBe(false);
  });

  it("pending cuts: a tick per cut in its kind's colour; the enabled ones hatched and struck through in the words row; found ones appear as they come", async () => {
    await fakeScreen(page);
    await page.evaluate(() => {
      window.__ttm().journey.review = [
        { id: "r1", kind: "erro", keys: ["c1:4", "c1:5"], seconds: 1, confident: true, enabled: true },
        { id: "r2", kind: "som", keys: ["c2:15"], seconds: 0.5, confident: false, enabled: false },
        // Not played any more: no tick.
        { id: "r3", kind: "pausa", keys: ["c1:99"], seconds: 2, confident: true, enabled: true },
      ];
      window.__ttctx.timeline.setRows(["suggestions", "words", "speech", "captions"]);
    });
    const rows = await page.locator(".tm-tl .tt-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.row));
    expect(rows).toEqual(["suggestions", "words", "speech"]);
    expect(await page.locator(".tt-row-suggestions .tt-label").textContent()).toBe(t("textTimeline.suggestions"));
    expect(await page.locator(".tt-row-suggestions .tt-tick").count()).toBe(2);
    await expect.poll(() => page.locator(".tt-tick[data-cut=r1]").evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgb(240, 138, 130)");
    await expect.poll(() => page.locator(".tt-tick[data-cut=r2]").evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgb(95, 208, 160)");
    // "Hoje vamos" (2.5–3.4 s) is the hatched block of r1.
    expect((await frac(page, ".tt-tick[data-cut=r1]")).center).toBeCloseTo(2.5 / 11, 1);
    const pend = page.locator(".tt-row-words .tt-sent.pend[data-cut=r1]");
    expect(await pend.textContent()).toBe("Hoje vamos");
    const look = await pend.evaluate((e) => {
      const s = getComputedStyle(e);
      return { deco: s.textDecorationLine, outline: s.outlineColor, bg: s.backgroundImage };
    });
    expect(look.deco).toBe("line-through");
    expect(look.outline).toBe("rgb(240, 138, 130)");
    expect(look.bg).toContain("repeating-linear-gradient");
    expect(await page.locator(".tt-row-words .tt-sent.pend[data-cut=r2]").count()).toBe(0);
    if (shotDir) await page.locator(".tm-tl").screenshot({ path: path.join(shotDir, "compact-timeline-review.png") });
    // The sentence around the cut is split, not lost.
    expect(await page.locator(".tt-row-words .tt-sent").allTextContents()).toContain("falar");
    // Screens change the review in place (switches, cuts found while the AI reads): the rows follow.
    await page.evaluate(() => {
      const r = window.__ttm().journey.review as { id: string; enabled: boolean }[];
      r.find((c) => c.id === "r2")!.enabled = true;
      r.push({ id: "r4", kind: "repeticao", keys: ["c2:17"], seconds: 0.5, confident: true, enabled: true } as never);
    });
    await page.locator(".tt-row-words .tt-sent.pend[data-cut=r2]").waitFor();
    await page.locator(".tt-tick[data-cut=r4]").waitFor();
    await expect.poll(() => page.locator(".tt-tick[data-cut=r4]").evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgb(197, 138, 249)");
    await page.evaluate(() => {
      window.__ttm().journey.review = null;
    });
    await expect.poll(() => page.locator(".tt-row-suggestions").count()).toBe(0);
    await page.evaluate(() => window.__ttm().go("editor"));
  });

  it("clips row (Sources): one block per checked file in order; a file not on the timeline yet is dashed and marked new; no words row", async () => {
    await fakeScreen(page);
    await page.evaluate(() => {
      const row = (assetId: string, checked: boolean, onTimeline: boolean, duration: number) => ({ assetId, checked, onTimeline, transcribed: onTimeline, hasAudio: true, kind: "video", duration, movable: true });
      window.__ttm().journey.sources = [row("fala", true, true, 12), row("nova", true, false, 4), row("fala2", false, false, 30)];
      window.__ttctx.timeline.setRows(["clips", "speech"]);
    });
    const rows = await page.locator(".tm-tl .tt-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.row));
    expect(rows).toEqual(["clips", "speech"]);
    expect(await page.locator(".tt-row-clips .tt-label").textContent()).toBe(t("textTimeline.clips"));
    const blocks = page.locator(".tt-row-clips .tt-clip");
    expect(await blocks.allTextContents()).toEqual(["1 · fala.mp4", `2 · nova.mp4 · ${t("textTimeline.new")}`]);
    expect(await blocks.nth(0).evaluate((e) => e.classList.contains("fresh"))).toBe(false);
    if (shotDir) await page.locator(".tm-tl").screenshot({ path: path.join(shotDir, "compact-timeline-sources.png") });
    await expect.poll(() => blocks.nth(1).evaluate((e) => getComputedStyle(e).borderTopStyle)).toBe("dashed");
    // 11 s on the timeline + 4 s to come: the width stands for 15 s.
    const a = await frac(page, ".tt-row-clips .tt-clip:nth-child(1)");
    const b = await frac(page, ".tt-row-clips .tt-clip:nth-child(2)");
    expect(a.left).toBeCloseTo(0, 2);
    expect(a.width).toBeCloseTo(11 / 15, 2);
    expect(b.left).toBeCloseTo(11 / 15, 2);
    expect(b.left + b.width).toBeCloseTo(1, 2);
    // Reordering the draft redraws it.
    await page.evaluate(() => {
      const s = window.__ttm().journey.sources as unknown[];
      s.unshift(s.splice(1, 1)[0]);
    });
    await expect.poll(() => blocks.allTextContents()).toEqual([`1 · nova.mp4 · ${t("textTimeline.new")}`, "2 · fala.mp4"]);
    await page.evaluate(() => {
      window.__ttm().journey.sources = null;
      window.__ttm().go("editor");
    });
  });

  it("captions row: one yellow block per caption with its text, shown once the project has captions", async () => {
    expect(await page.locator(".tt-row-captions").count()).toBe(0);
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = s.project;
      s.apply({ ...p, subtitles: { ...p.subtitles, items: [{ start: 1, end: 2.5, text: "Olá pessoal" }, { start: 5, end: 6, text: "porque é\nmuito fácil" }] } } as typeof p);
    });
    await page.locator(".tt-row-captions").waitFor();
    expect(await page.locator(".tt-row-captions .tt-label").textContent()).toBe(t("textTimeline.captions"));
    expect(await page.locator(".tt-row-captions .tt-cap").allTextContents()).toEqual(["Olá pessoal", "porque é muito fácil"]);
    await expect.poll(() => page.locator(".tt-row-captions .tt-cap").first().evaluate((e) => getComputedStyle(e).backgroundColor)).toBe("rgb(176, 138, 46)");
    const c = await frac(page, ".tt-row-captions .tt-cap:nth-child(1)");
    expect(c.left).toBeCloseTo(1 / 11, 2);
    expect(c.width).toBeCloseTo(1.5 / 11, 2);
    // One undo takes them away again.
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(() => page.locator(".tt-row-captions").count()).toBe(0);
  });

  it("all tracks: swaps the rows for the full timeline (its state kept) and back; the buttons stay", async () => {
    const tracks = page.locator("[data-act=tt-tracks]");
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "c2" }));
    await tracks.click();
    expect(await tracks.getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator(".tm-tl-full #timeline").isVisible()).toBe(true);
    expect(await page.locator(".tt-rows").isVisible()).toBe(false);
    expect(await page.locator("[data-act=tt-play]").isVisible()).toBe(true);
    expect(await tracks.isVisible()).toBe(true);
    // The controls stay above the full timeline.
    if (shotDir) await page.screenshot({ path: path.join(shotDir, "compact-timeline-all-tracks.png") });
    const ctrl = (await page.locator(".tt-ctrl").boundingBox())!;
    const full = (await page.locator(".tm-tl-full").boundingBox())!;
    expect(ctrl.y + ctrl.height).toBeLessThanOrEqual(full.y + 1);
    // Its state: the selected clip, the zoom.
    await page.locator("#timeline .tl-clip.sel[data-clip=c2]").waitFor();
    const zoomBefore = await page.evaluate(() => (window.chrisCut as unknown as { store: { view: { zoom?: number } } }).store.view.zoom ?? null);
    await tracks.click();
    expect(await tracks.getAttribute("aria-pressed")).toBe("false");
    expect(await page.locator("#timeline").isVisible()).toBe(false);
    expect(await page.locator(".tt-rows").isVisible()).toBe(true);
    await tracks.click();
    await page.locator(".tm-tl-full #timeline .tl-clip.sel[data-clip=c2]").waitFor();
    expect(await page.evaluate(() => (window.chrisCut as unknown as { store: { view: { zoom?: number } } }).store.view.zoom ?? null)).toBe(zoomBefore);
    // Leaving Text mode puts the full timeline back in its place; coming back shows the rows.
    await closeTextMode(page);
    expect(await page.locator(".tm-tl-full #timeline").count()).toBe(0);
    expect(await page.locator("#timeline").isVisible()).toBe(true);
    await openTextMode(page);
    expect(await tracks.getAttribute("aria-pressed")).toBe("false");
    expect(await page.locator(".tt-rows").isVisible()).toBe(true);
    expect(errors).toEqual([]);
  });
});

describe("Text mode: the compact timeline's speech row draws only what goes into the text (W12)", () => {
  let srv: RunningServer;
  let page: Page;

  beforeAll(async () => {
    const dir = path.join(await freshDir("text-timeline-ui-speech"), "speech");
    const media = path.join(dir, "media");
    await mkdir(media, { recursive: true });
    for (const name of ["fala", "outra"]) {
      await runFfmpeg([
        "-f", "lavfi", "-i", "color=c=0x336699:s=180x320:r=30:d=4",
        "-f", "lavfi", "-i", "sine=f=330:d=4:sample_rate=48000",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
        path.join(media, `${name}.mp4`),
      ]);
    }
    for (const [name, d] of [["voz", 2], ["musica", 10]] as const) {
      await runFfmpeg(["-f", "lavfi", "-i", `sine=f=220:d=${d}:sample_rate=8000`, "-ac", "1", "-c:a", "pcm_u8", path.join(media, `${name}.wav`)]);
    }
    const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
    await mkdir(cache, { recursive: true });
    await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript: transcript("fala", TEXTS.slice(0, 6)), analysis: null }));
    await writeFile(path.join(cache, "voz.json"), JSON.stringify({ transcript: transcript("voz", ["Narração", "final."]), analysis: null }));
    // A transcribed video, a video not transcribed yet, a transcribed narration (audio) and a music bed (audio, no transcript).
    srv = await serve(dir, {
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "outra", type: "video", path: "media/outra.mp4" },
        { id: "voz", type: "audio", path: "media/voz.wav" },
        { id: "musica", type: "audio", path: "media/musica.wav" },
      ],
      tracks: [{ id: "v1" }, { id: "a1" }, { id: "m" }],
      clips: [
        { id: "c-fala", asset: "fala", track: "v1", start: 0, in: 0, out: 4 },
        { id: "c-outra", asset: "outra", track: "v1", start: 4, in: 0, out: 4 },
        { id: "c-voz", asset: "voz", track: "a1", start: 8, in: 0, out: 2 },
        { id: "c-mus", asset: "musica", track: "m", start: 0, in: 0, out: 10 },
      ],
    });
    page = await openPage(srv.url);
    await openTextMode(page);
    await page.locator(".tt-row-speech .tt-wave").first().waitFor();
  });

  afterAll(async () => {
    await page?.close();
    await srv?.close();
  });

  const waves = () => page.locator(".tt-row-speech .tt-wave").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.wave));

  it("videos with sound and transcribed audio files; never an untranscribed audio file (a music bed)", async () => {
    // (the narration joins the row once its transcript was read)
    await expect.poll(waves).toEqual(["c-fala", "c-outra", "c-voz"]);
    // The clips row without a draft lists the same files.
    await fakeScreen(page);
    await page.evaluate(() => window.__ttctx.timeline.setRows(["clips", "speech"]));
    expect(await page.locator(".tt-row-clips .tt-clip").allTextContents()).toEqual(["1 · fala.mp4", "2 · outra.mp4", "3 · voz.wav"]);
    expect(await waves()).toEqual(["c-fala", "c-outra", "c-voz"]);
    expect(errors).toEqual([]);
  });

  it("in Sources: what is checked in the draft, live", async () => {
    await fakeScreen(page);
    await page.evaluate(() => {
      const row = (assetId: string, checked: boolean, kind: string) => ({ assetId, checked, onTimeline: true, transcribed: assetId !== "outra" && assetId !== "musica", hasAudio: true, kind, duration: 4, movable: true });
      window.__ttm().journey.sources = [row("fala", true, "video"), row("musica", true, "audio"), row("outra", false, "video"), row("voz", false, "audio")];
      window.__ttctx.timeline.setRows(["clips", "speech"]);
    });
    expect(await waves()).toEqual(["c-fala", "c-mus"]);
    expect(await page.locator(".tt-row-clips .tt-clip").allTextContents()).toEqual(["1 · fala.mp4", "2 · musica.wav"]);
    // Checking and unchecking in the draft redraws the row.
    await page.evaluate(() => {
      const s = window.__ttm().journey.sources as { assetId: string; checked: boolean }[];
      s.find((r) => r.assetId === "musica")!.checked = false;
      s.find((r) => r.assetId === "outra")!.checked = true;
    });
    await expect.poll(waves).toEqual(["c-fala", "c-outra"]);
    // Out of Sources (no clips row) the draft no longer decides.
    await page.evaluate(() => window.__ttctx.timeline.setRows(["words", "speech"]));
    expect(await waves()).toEqual(["c-fala", "c-outra", "c-voz"]);
    await page.evaluate(() => {
      window.__ttm().journey.sources = null;
      window.__ttm().go("editor");
    });
    expect(errors).toEqual([]);
  });
});

describe("Text mode: the compact timeline with an hour of speech", () => {
  let srv: RunningServer;
  let page: Page;
  const WORDS = 9000;

  beforeAll(async () => {
    const dir = path.join(await freshDir("text-timeline-ui-long"), "long");
    const media = path.join(dir, "media");
    await mkdir(media, { recursive: true });
    await runFfmpeg(["-f", "lavfi", "-i", "sine=f=220:d=3600:sample_rate=8000", "-ac", "1", "-c:a", "pcm_u8", path.join(media, "aula.wav")]);
    const texts = Array.from({ length: WORDS }, (_, i) => (i % 15 === 14 ? `fim${i}.` : `palavra${i}`));
    const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
    await mkdir(cache, { recursive: true });
    await writeFile(path.join(cache, "aula.json"), JSON.stringify({ transcript: transcript("aula", texts, 0.4, 0), analysis: null }));
    srv = await serve(dir, {
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [{ id: "aula", type: "audio", path: "media/aula.wav" }],
      tracks: [{ id: "a1" }],
      clips: [{ id: "c1", asset: "aula", track: "a1", start: 0, in: 0, out: 3600 }],
    });
    page = await openPage(srv.url);
    await openTextMode(page);
    await page.locator(".tt-row-words .tt-sent").first().waitFor({ timeout: 30_000 });
  }, 120_000);

  afterAll(async () => {
    await page?.close();
    await srv?.close();
  });

  it("60 minutes (9 000 words) render in under 100 ms, as sentences", async () => {
    expect(await page.locator(".tt-time").textContent()).toMatch(/ \/ 60:00$/);
    await fakeScreen(page);
    const times = await page.evaluate(() => {
      const out: number[] = [];
      for (let i = 0; i < 7; i++) {
        const t0 = performance.now();
        window.__ttctx.timeline.setRows(["suggestions", "words", "speech", "captions"]);
        // Layout included.
        void document.querySelector(".tm-tl")!.getBoundingClientRect();
        out.push(performance.now() - t0);
      }
      return out.sort((a, b) => a - b);
    });
    expect(times[Math.floor(times.length / 2)], `render times ${times.map((x) => x.toFixed(1)).join(", ")}`).toBeLessThan(100);
    const n = await page.locator(".tt-row-words .tt-sent").count();
    expect(n).toBe(WORDS / 15);
    // Each block starts with its sentence's first words.
    expect(await page.locator(".tt-row-words .tt-sent").last().textContent()).toMatch(new RegExp(`^palavra${WORDS - 15} `));
    console.log(`compact timeline, ${WORDS} words: render ${times.map((x) => x.toFixed(1)).join(", ")} ms`);
  });
});
