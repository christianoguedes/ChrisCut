/**
 * The Text workspace end to end, on the real server (docs/TEXT-JOURNEY.md; package P13,
 * docs/TEXT-JOURNEY-AGENTS.md): every file is really transcribed by the FAKE whisper-cli
 * (test/fake-whisper.mjs: "olá, pessoal [Música] tudo bem" spread over the file) and the
 * AI pass after it is answered by the fake agent (test/fake-agent.ts) with the same
 * analysis for every file. Nothing here calls Claude, ElevenLabs or the real whisper.
 *
 * (a) Step by step: Start → check a new file and put it first → transcribe → Cuts opens
 *     on Manual → Standard → the review → Sounds off, keep one cut → next → captions with
 *     the default style → the editor. Each decision is ONE undo: undoing them all gives
 *     back the starting project (compared by value), and nothing is cut before the
 *     review's next.
 * (b) Automatic: Start → wait → the review opens by itself → next → the editor with
 *     captions (cuts and captions are one undo).
 * (c) A later visit: Text mode opens on the editor; the first sentence is deleted (the
 *     clip at time 0 with captions); the Captions tab fixes a word; Finish.
 *
 * TEXT_SHOTS=<folder> also saves a picture of every screen (S0 to E4, English,
 * 1360×900): `TEXT_SHOTS=docs/screenshots` makes the guide's pictures
 * (docs/guide/transcription.md).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { t } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import type { AgentQuery } from "../src/server/chat.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { JobSummary } from "../src/server/types.js";
import { fakeAgent, type FakeAgent } from "./fake-agent.js";
import { freshDir, openTextMode } from "./helpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_WHISPER = path.join(HERE, "fake-whisper.mjs");
/** Set to a folder to save the pictures of every screen. */
const SHOTS = process.env.TEXT_SHOTS ? path.resolve(process.env.TEXT_SHOTS) : null;

/**
 * The fake whisper-cli's words, as whisper.ts reads them: 0 "olá," · 1 "pessoal" ·
 * 2 "[Música]" (a sound) · 3 "tudo" · 4 "bem". The AI pass answers the same for every
 * file: readable text (two sentences), a sound and a filler, and one chip for Cuts.
 */
const ANALYSIS = {
  display: [
    { id: 0, text: "Olá," },
    { id: 1, text: "pessoal." },
    { id: 3, text: "Tudo" },
    { id: 4, text: "bem." },
  ],
  cuts: [
    { from: 2, to: 2, reason: "som", note: "music under the voice", confident: true },
    { from: 3, to: 3, reason: "hesitacao", note: "filler before the end", confident: true },
  ],
  summary: "A greeting; the music and a filler can go.",
  suggestions: [{ step: "cuts", title: "Standard removes the filler", prompt: "Which cuts does Standard make here?" }],
};

/** What a pass gets when the AI cannot be reached (it fails at once, as with no connection). */
const NO_CONNECTION = "connect ECONNREFUSED 127.0.0.1:443";

/**
 * The fake agent: every AI pass after a transcription gets ANALYSIS; `hold` keeps a pass
 * waiting; `fail.on` makes every pass fail at once (no connection to the AI).
 */
function analysisAgent(): { fa: FakeAgent; query: AgentQuery; passes: string[]; hold: { wait: Promise<void> | null }; fail: { on: boolean } } {
  const fa = fakeAgent();
  const passes: string[] = [];
  const hold = { wait: null as Promise<void> | null };
  const fail = { on: false };
  const query: AgentQuery = (params, helpers) => {
    const prompt = String(params.prompt);
    if (!prompt.includes("<transcript>")) return fa.query(params, helpers);
    passes.push(prompt);
    if (fail.on)
      return (async function* () {
        throw new Error(NO_CONNECTION);
      })() as ReturnType<AgentQuery>;
    fa.script.unshift([{ structured: ANALYSIS }]);
    const inner = fa.query(params, helpers);
    const wait = hold.wait;
    return (async function* () {
      if (wait) await wait;
      yield* inner;
    })();
  };
  return { fa, query, passes, hold, fail };
}

/** A small video with a test picture and a tone (the fake whisper does not listen). */
async function video(file: string, seconds: number): Promise<void> {
  await runFfmpeg([
    "-f", "lavfi", "-i", `testsrc2=s=216x384:r=30:d=${seconds}`,
    "-f", "lavfi", "-i", `sine=f=330:d=${seconds}:sample_rate=48000`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    file,
  ]);
}

/** A project folder with `fala` (6 s) and `extra` (5 s); `onTimeline` lists the files with a clip. */
async function makeProject(dir: string, name: string, onTimeline: string[]): Promise<string> {
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  await video(path.join(media, "fala.mp4"), 6);
  await video(path.join(media, "extra.mp4"), 5);
  const len: Record<string, number> = { fala: 6, extra: 5 };
  let at = 0;
  const clips = onTimeline.map((asset, i) => {
    const c = { id: `c${i + 1}`, asset, track: "v1", start: at, in: 0, out: len[asset] };
    at += len[asset];
    return c;
  });
  const file = path.join(dir, `${name}.chris`);
  await writeFile(
    file,
    JSON.stringify({
      name: "Editing tips",
      format: { aspect: "9:16", width: 216, height: 384, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "extra", type: "video", path: "media/extra.mp4" },
      ],
      tracks: [{ id: "v1" }],
      clips,
    }),
  );
  return file;
}

/** A server for one project, with the fake whisper (and a stand-in model file) and the fake agent. */
async function serve(dir: string, file: string, query: AgentQuery): Promise<RunningServer> {
  const models = path.join(dir, "models");
  await mkdir(models, { recursive: true });
  await writeFile(path.join(models, "ggml-test.bin"), "fake model");
  const srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    agentQuery: query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    whisper: { dir: models, spec: { name: "test", file: "ggml-test.bin", url: "http://127.0.0.1:9/none", sha1: "0", size: 10 } },
  });
  return srv;
}

let browser: Browser;
let page: Page;
const errors: string[] = [];

async function openPage(url: string): Promise<void> {
  await page?.close();
  page = await browser.newPage({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => void d.accept());
  await page.goto(url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  // The light preview copies are ready, so nothing moves under the clicks.
  await page.waitForFunction(() => document.getElementById("prep")!.hidden, null, { timeout: 60_000 });
}

const project = () => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;
/** The project's content (the view state is not part of undo). */
const content = (p: Project) => JSON.stringify({ ...p, editor: undefined });
const screen = () => page.evaluate(() => window.chrisCut.textMode.screen);
const waitScreen = (s: string, timeout = 60_000) => expect.poll(screen, { timeout }).toBe(s);
const undoDepth = () => page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length);
const undo = () => page.evaluate(() => window.chrisCut.store.undo());
const redo = () => page.evaluate(() => window.chrisCut.store.redo());
const next = () => page.locator("[data-act=journey-next]").click();
const nextStep = () => page.locator("[data-act=journey-next] .tm-next-step").textContent();
/** The clips as the timeline plays them: file, where, which part. */
const clipsOf = (p: Project) =>
  p.clips.map((c) => ({ asset: c.asset, start: +c.start.toFixed(3), in: +c.in.toFixed(3), out: +(c.out ?? 0).toFixed(3) })).sort((a, b) => a.start - b.start);
/** Played seconds of each file (sum of its clips). */
const playedOf = (p: Project, asset: string) => p.clips.filter((c) => c.asset === asset).reduce((s, c) => s + ((c.out ?? 0) - c.in), 0);

async function shot(name: string): Promise<void> {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  // Tooltips and the caret do not belong in a picture.
  await page.mouse.move(1, 1);
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `text-${name}.png`) });
}

beforeAll(async () => {
  process.env.CHRIS_WHISPER = FAKE_WHISPER;
  // Slow enough to see the transcription screens, fast enough for the suite.
  process.env.FAKE_WHISPER_DELAY = "150";
  browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
});

afterAll(async () => {
  await browser?.close();
  delete process.env.CHRIS_WHISPER;
  delete process.env.FAKE_WHISPER_DELAY;
});

describe("(a) Step by step, from Start to the editor", () => {
  let srv: RunningServer;
  let agent: ReturnType<typeof analysisAgent>;
  let start: Project;
  let depth0 = 0;
  /** The project after each step that applies something. */
  const after: Record<string, Project> = {};

  beforeAll(async () => {
    const dir = await freshDir("text-journey-ui-steps");
    const file = await makeProject(dir, "Steps", ["fala"]);
    agent = analysisAgent();
    srv = await serve(dir, file, agent.query);
    await openPage(srv.url);
    await page.evaluate(() => localStorage.setItem("chrisCut.chatOpen", "1"));
  });
  afterAll(async () => {
    // The page first: its open requests would keep the server from closing.
    await page?.close();
    await srv?.close();
  });

  it("Start → Sources: a new file is checked and put first; the draft changes nothing", async () => {
    start = await project();
    depth0 = await undoDepth();
    await openTextMode(page);
    await waitScreen("start");
    await page.locator("[data-act=start-auto]").waitFor();
    await shot("s0-start");
    await page.locator("[data-act=start-steps]").click();
    await waitScreen("sources");
    const row = (id: string) => page.locator(`.tsa-sources .tsa-row[data-asset="${id}"]`);
    const checked = () => page.locator(".tsa-sources .tsa-row.on").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.asset));
    expect(await checked()).toEqual(["fala"]);
    await row("extra").locator("[data-act=src-check]").check();
    expect(await checked()).toEqual(["fala", "extra"]);
    await row("extra").locator("[data-act=src-drag]").focus();
    await page.keyboard.press("Alt+ArrowUp");
    expect(await checked()).toEqual(["extra", "fala"]);
    expect(await nextStep()).toBe(t("textStart.nextTranscription"));
    await shot("s1-sources");
    // A draft: nothing in the project yet.
    expect(content(await project())).toBe(content(start));
    expect(await undoDepth()).toBe(depth0);
  });

  it("next applies the sources as ONE undo (the new file first, nothing cut) and transcribes both files with the fake whisper", async () => {
    await next();
    await waitScreen("transcribing");
    expect(await undoDepth()).toBe(depth0 + 1);
    const p = await project();
    // extra (5 s) is inserted before fala, whole; fala moves after it, whole: nothing is cut.
    expect(clipsOf(p)).toEqual([
      { asset: "extra", start: 0, in: 0, out: 5 },
      { asset: "fala", start: 5, in: 0, out: 6 },
    ]);
    after.sources = p;
    await page.locator('.tsa-trn-row[data-asset="fala"]').waitFor();
    await shot("s1c-transcribing");
    const state = (id: string) => page.locator(`.tsa-trn-row[data-asset="${id}"]`).getAttribute("data-state");
    await expect.poll(() => state("extra"), { timeout: 60_000 }).toBe("ready");
    await expect.poll(() => state("fala"), { timeout: 60_000 }).toBe("ready");
    // One AI pass per file, after its transcription.
    expect(agent.passes).toHaveLength(2);
    // The second file's pass got the first file's suggestions, so it does not repeat them (6.2, A2).
    expect(agent.passes[0]).not.toContain("Suggestions already made");
    expect(agent.passes[1]).toContain("Suggestions already made for the other files of this project");
    expect(agent.passes[1]).toContain(`cuts · ${ANALYSIS.suggestions[0].title}`);
    // Transcribing changed nothing in the project.
    expect(content(await project())).toBe(content(after.sources));
    expect(await undoDepth()).toBe(depth0 + 1);
  });

  it("Cuts opens on Manual; Standard goes straight to the review (the AI pass is ready); nothing is cut yet", async () => {
    await next();
    await waitScreen("cuts");
    const level = (lv: string) => page.locator(`[data-act=cut-level][data-level=${lv}]`);
    expect(await level("manual").getAttribute("aria-checked")).toBe("true");
    expect(await nextStep()).toBe(t("textShell.step3"));
    // The AI pass prepared a chip for this step: it comes first, under "AI suggestions for this step".
    await expect.poll(() => page.locator("[data-act=assistant-chip]").first().textContent()).toBe("Standard removes the filler");
    expect(await page.locator(".tm-chips-line").textContent()).toBe(t("textShell.chipsAi"));
    await shot("s2-cuts-manual");
    await level("standard").click();
    expect(await level("standard").getAttribute("aria-checked")).toBe("true");
    expect(await nextStep()).toBe(t("textCuts.reviewCuts"));
    await shot("s2-cuts-level");
    await next();
    await waitScreen("review");
    const kind = (k: string) => page.locator(`[data-act=rev-kind][data-kind=${k}]`);
    await expect.poll(() => kind("som").getAttribute("aria-checked")).toBe("true");
    expect(await kind("hesitacao").getAttribute("aria-checked")).toBe("true");
    const struck = () => page.locator(".tc-review .sv-mark.sv-struck[data-mark]").evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLElement).dataset.mark))].length);
    // Two files × (a sound and a filler).
    await expect.poll(struck).toBe(4);
    await shot("s2c-review");
    expect(content(await project())).toBe(content(after.sources));
    expect(await undoDepth()).toBe(depth0 + 1);
  });

  it("the review: Sounds off and one cut kept; next applies the other cut as ONE undo and opens Captions", async () => {
    await page.locator("[data-act=rev-kind][data-kind=som]").click();
    const struck = page.locator(".tc-review .sv-mark.sv-struck[data-mark]");
    await expect.poll(() => struck.evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLElement).dataset.mark))].length)).toBe(2);
    // Keep the first one (the filler of the first file, extra) in the video.
    await struck.first().click();
    await page.locator(".rev-pop [data-act=rev-keep]").click();
    await expect.poll(() => struck.evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLElement).dataset.mark))].length)).toBe(1);
    // Still nothing cut before the next button.
    expect(content(await project())).toBe(content(after.sources));
    await next();
    await waitScreen("captions");
    expect(await undoDepth()).toBe(depth0 + 2);
    const p = await project();
    after.review = p;
    // extra is whole; fala lost "tudo" (one word, about 0.7 s) and is now two clips.
    expect(playedOf(p, "extra")).toBeCloseTo(5, 3);
    expect(playedOf(p, "fala")).toBeLessThan(6 - 0.3);
    expect(playedOf(p, "fala")).toBeGreaterThan(6 - 1.2);
    expect(p.clips.filter((c) => c.asset === "fala")).toHaveLength(2);
    expect(p.clips.filter((c) => c.asset === "extra")).toHaveLength(1);
    expect(p.subtitles.items).toEqual([]);
  });

  it("Captions with the default style: next creates linked captions for both files as ONE undo, then the editor", async () => {
    await page.locator("[data-act=cap-preset]").first().waitFor();
    expect(await page.locator("[data-act=cap-what][data-what=all]").getAttribute("aria-checked")).toBe("true");
    await shot("s3-captions");
    // Opening the step applied nothing (the starting look waits until next).
    expect(content(await project())).toBe(content(after.review));
    await next();
    await waitScreen("editor");
    expect(await undoDepth()).toBe(depth0 + 3);
    const p = await project();
    after.captions = p;
    expect(p.subtitles.items.length).toBeGreaterThan(0);
    const clipIds = new Set(p.clips.map((c) => c.id));
    for (const it of p.subtitles.items) expect(clipIds.has(it.clip!)).toBe(true);
    const words = p.subtitles.items.flatMap((it) => it.words ?? []).map((w) => w.text);
    // The kept filler of extra is captioned, fala's cut one is not.
    expect(words.filter((w) => w === "Tudo")).toHaveLength(1);
    expect(words.filter((w) => w === "Olá,")).toHaveLength(2);
    expect(p.clips).toEqual(after.review.clips);
    await page.locator(".script-text .w").first().waitFor();
    await shot("e1-editor-cut");
    expect(errors).toEqual([]);
  });

  it("each step was one undo: three undos give back the starting project, two do not; redo brings the edit back", async () => {
    await undo();
    expect(content(await project())).toBe(content(after.review));
    await undo();
    expect(content(await project())).toBe(content(after.sources));
    expect(content(await project())).not.toBe(content(start));
    await undo();
    expect(content(await project())).toBe(content(start));
    expect(await undoDepth()).toBe(depth0);
    for (let i = 0; i < 3; i++) await redo();
    expect(content(await project())).toBe(content(after.captions));
    expect(errors).toEqual([]);
  });
});

describe("(b) Automatic and (c) a later visit", () => {
  let srv: RunningServer;
  let agent: ReturnType<typeof analysisAgent>;
  let start: Project;
  let depth0 = 0;
  let auto: Project;

  beforeAll(async () => {
    const dir = await freshDir("text-journey-ui-auto");
    const file = await makeProject(dir, "Auto", ["fala", "extra"]);
    agent = analysisAgent();
    srv = await serve(dir, file, agent.query);
    await openPage(srv.url);
  });
  afterAll(async () => {
    // The page first: its open requests would keep the server from closing.
    await page?.close();
    await srv?.close();
  });

  it("(b) Automatic: Start → the stages work → the review opens by itself, nothing applied → next → the editor with captions, ONE undo", async () => {
    start = await project();
    depth0 = await undoDepth();
    await openTextMode(page);
    await waitScreen("start");
    await page.locator("[data-act=start-auto]").click();
    await waitScreen("auto");
    await page.locator(".tsa-stages").waitFor();
    await shot("s0b-automatic");
    // Transcription and the AI pass of both files, then S2c by itself.
    await waitScreen("review", 90_000);
    expect(agent.passes).toHaveLength(2);
    // Standard: the sounds and the fillers of both files are struck; nothing applied yet.
    await expect
      .poll(() => page.locator(".tc-review .sv-mark.sv-struck[data-mark]").evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLElement).dataset.mark))].length))
      .toBe(4);
    expect(await nextStep()).toBe(t("textCuts.editor"));
    expect(content(await project())).toBe(content(start));
    expect(await undoDepth()).toBe(depth0);
    await next();
    await waitScreen("editor");
    auto = await project();
    expect(await undoDepth()).toBe(depth0 + 1);
    // Both files lost "tudo"; each is two clips now.
    for (const id of ["fala", "extra"]) {
      expect(auto.clips.filter((c) => c.asset === id)).toHaveLength(2);
    }
    expect(playedOf(auto, "fala")).toBeLessThan(6 - 0.3);
    expect(playedOf(auto, "extra")).toBeLessThan(5 - 0.3);
    // Hide the jumps (on in Automatic): a cut is covered by a zoom.
    expect(auto.clips.some((c) => c.autoZoom !== undefined)).toBe(true);
    // Captions for every speech clip, linked to their clips, none with a cut word.
    expect(auto.subtitles.items.length).toBeGreaterThan(0);
    const clipIds = new Set(auto.clips.map((c) => c.id));
    for (const it of auto.subtitles.items) expect(clipIds.has(it.clip!)).toBe(true);
    const words = auto.subtitles.items.flatMap((it) => it.words ?? []).map((w) => w.text);
    expect(words).not.toContain("Tudo");
    expect(words.filter((w) => w === "Olá,")).toHaveLength(2);
    // One undo: the project as it was before Automatic.
    await undo();
    expect(content(await project())).toBe(content(start));
    await redo();
    expect(content(await project())).toBe(content(auto));
    expect(errors).toEqual([]);
  });

  it("(c) a later visit opens on the editor; deleting the first sentence (clip at 0, with captions) keeps the captions in step", async () => {
    // Automatic made the captions with the default look, never shown: Finish shows the look first,
    // as the last step (no step bar, "Back to the text"); its button finishes.
    await page.locator("[data-act=text-finish]").click();
    await page.locator(".tm-screen-captions .s3 .csp").waitFor();
    expect(await page.locator("#textMode .tm-steps").isVisible()).toBe(false);
    expect(await page.locator("[data-act=journey-back]").textContent()).toBe(t("textMore.back"));
    expect(await page.locator("[data-act=journey-next] .tm-next-step").textContent()).toBe(t("textShell.finish"));
    const look = await project();
    // E4: Finish shows what the journey added in this visit.
    await page.locator("[data-act=journey-next]").click();
    await page.locator("#textMode").waitFor({ state: "hidden" });
    expect(content(await project())).toBe(content(look));
    await page.locator(".tm-toast").waitFor();
    expect(await page.locator("[data-act=mode-timeline]").getAttribute("aria-pressed")).toBe("true");
    await shot("e4-back-to-timeline");
    // The later visit: straight to the editor.
    await page.locator("[data-act=mode-text]").click();
    await waitScreen("editor");
    const words = page.locator(".script-text .w:not(.cut):not(.pause)");
    await expect.poll(() => words.count()).toBeGreaterThan(0);
    // The first file's words (keys are "<clip>:<word id>"; both files say the same words).
    const word = (text: string) => page.locator('.script-text .w[data-k^="c1:"]:not(.cut)', { hasText: new RegExp(`^${text}$`) }).first();
    // The text is settled (no repaint moves it between the measure and the drag). The editor loads
    // the text as it opens (the transcripts, then their tidied display): two equal measures in a row,
    // however long that takes (the poll's 1 s default allows only three measures).
    await word("pessoal.").waitFor();
    let box = "";
    await expect.poll(async () => {
      const b = JSON.stringify(await word("pessoal.").boundingBox({ timeout: 2_000 }).catch(() => null));
      const same = b === box && b !== "null";
      box = b;
      return same;
    }, { interval: 300, timeout: 20_000 }).toBe(true);
    // Drag over "Olá, pessoal." (the first file's first sentence) and delete it.
    const a = (await word("Olá,").boundingBox())!;
    const b = (await word("pessoal.").boundingBox())!;
    await page.mouse.move(a.x + 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
    await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 2 });
    await page.mouse.up();
    expect(await page.locator(".script-text .w.sel").allTextContents()).toEqual(["Olá,", "pessoal."]);
    expect(await page.locator(".script-text .w.sel").evaluateAll((els) => els.every((e) => (e as HTMLElement).dataset.k!.startsWith("c1:")))).toBe(true);
    const before = await undoDepth();
    await page.keyboard.press("Delete");
    await expect.poll(undoDepth).toBe(before + 1);
    const p = await project();
    // The first clip still starts at 0, and the video is shorter.
    expect(Math.min(...p.clips.map((c) => c.start))).toBe(0);
    expect(playedOf(p, "fala")).toBeLessThan(playedOf(auto, "fala") - 0.5);
    // Captions follow their clips: every one is linked to a clip, and the deleted words are gone from them.
    const ids = new Set(p.clips.map((c) => c.id));
    for (const it of p.subtitles.items) expect(ids.has(it.clip!)).toBe(true);
    const capWords = p.subtitles.items.flatMap((it) => it.words ?? []).map((w) => w.text);
    expect(capWords.filter((w) => w === "Olá,")).toHaveLength(1);
    for (const it of p.subtitles.items) {
      const clip = p.clips.find((c) => c.id === it.clip)!;
      const end = clip.start + ((clip.out ?? 0) - clip.in);
      expect(it.start).toBeGreaterThanOrEqual(clip.start - 1e-6);
      expect(it.end).toBeLessThanOrEqual(end + 1e-6);
    }
    expect(errors).toEqual([]);
  });

  it("(c) the Captions tab fixes a word (captions only, the clips stay); Finish goes back to the timeline", async () => {
    const before = await project();
    await page.locator("[data-act=tab-captions]").click();
    const row0 = page.locator('.capl-row[data-index="0"]');
    await row0.waitFor();
    await shot("e2-editor-captions");
    await row0.locator(".capl-w[data-w='0']").click();
    await expect.poll(() => row0.evaluate((e) => e.classList.contains("on"))).toBe(true);
    const old = (await row0.locator(".capl-w[data-w='0']").textContent())!;
    await page.evaluate(() => {
      const span = document.querySelector('.capl-row[data-index="0"] .capl-w[data-w="0"]')!;
      const r = document.createRange();
      r.selectNodeContents(span);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
    });
    await page.keyboard.type("Bem!");
    await page.keyboard.press("ArrowDown");
    await expect.poll(async () => (await project()).subtitles.items[0].words![0].text).toBe("Bem!");
    const p = await project();
    expect(old).not.toBe("Bem!");
    expect(p.clips).toEqual(before.clips);
    expect(p.subtitles.items.map((it) => [it.start, it.end, it.clip])).toEqual(before.subtitles.items.map((it) => [it.start, it.end, it.clip]));
    expect(Object.values(p.assets.flatMap((a) => Object.values(a.transcriptEdits?.text ?? {})))).toContain("Bem!");
    await page.locator("[data-act=text-finish]").click();
    await page.locator("#textMode").waitFor({ state: "hidden" });
    expect(await page.locator("[data-act=mode-timeline]").getAttribute("aria-pressed")).toBe("true");
    // Everything done in Text mode is in the project the timeline shows.
    expect((await project()).subtitles.items[0].words![0].text).toBe("Bem!");
    expect(errors).toEqual([]);
  });

  // Only for the guide's pictures: the screens the three flows do not pass through
  // (More actions, Passages, Finding cuts), opened from More actions; nothing is applied.
  it.runIf(!!SHOTS)("pictures of E3, S1b and S2b (TEXT_SHOTS only)", async () => {
    const before = content(await project());
    await page.locator("[data-act=mode-text]").click();
    await waitScreen("editor");
    // E3: More actions.
    await page.locator("[data-act=text-more]").click();
    await page.locator(".tmo:not([hidden])").waitFor();
    await shot("e3-more-actions");
    // S1b: Sources (alone) → Only passages of fala, one passage marked by a drag.
    await page.locator("[data-act=more-sources]").click();
    await waitScreen("sources");
    await page.locator('.tsa-sources .tsa-row[data-asset="fala"] [data-act=src-passages]').click();
    await waitScreen("passages");
    const words = page.locator(".tsa-pas-text .sv-w:not(.sv-pause)");
    await expect.poll(() => words.count()).toBeGreaterThan(3);
    const a = (await words.nth(0).boundingBox())!;
    const b = (await words.nth(1).boundingBox())!;
    await page.mouse.move(a.x + 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.locator(".tsa-pas-count").waitFor();
    await shot("s1b-passages");
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("sources");
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("editor");
    // S2b: Suggest cuts (alone) → Standard with instructions: the AI pass runs again (held here).
    let release = () => {};
    agent.hold.wait = new Promise<void>((r) => (release = r));
    await page.locator("[data-act=text-more]").click();
    await page.locator("[data-act=more-cuts]").click();
    await waitScreen("cuts");
    await page.locator("[data-act=cut-level][data-level=standard]").click();
    await page.locator("[data-act=cut-instructions]").fill("Keep the greeting");
    await next();
    await waitScreen("finding");
    await page.locator(".tf-card").waitFor();
    await page.waitForTimeout(1200);
    await shot("s2b-finding-cuts");
    agent.hold.wait = null;
    release();
    await waitScreen("review", 60_000);
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("editor");
    // Pictures only: the project is as it was.
    expect(content(await project())).toBe(before);
    expect(errors).toEqual([]);
  });
});

/** POST /api/transcripts/:assetId as the page sends them: the file and the engine it names (none: only the AI pass again). */
type Start = { id: string; engine?: string };
const isStart = (method: string, url: string) => method === "POST" && /\/api\/transcripts\/[^/]+$/.test(new URL(url).pathname);
const startOf = (url: string, body: unknown): Start => ({ id: decodeURIComponent(new URL(url).pathname.split("/").pop()!), engine: (body as { engine?: string } | null)?.engine });

/**
 * Holds the answer to every POST /api/transcripts/:assetId until its job has ended on the
 * server, so the job's end event reaches the page BEFORE the "running" answer to its start:
 * what happens when an AI pass fails (no connection) or answers at once.
 */
async function holdStarts(url: string, starts: Start[]): Promise<void> {
  await page.route(/\/api\/transcripts\/[^/]+$/, async (route) => {
    const req = route.request();
    if (!isStart(req.method(), req.url())) return route.fallback();
    starts.push(startOf(req.url(), req.postDataJSON()));
    const res = await route.fetch();
    const job = (await res.json()) as JobSummary;
    for (let i = 0; i < 1200; i++) {
      const j = (await (await fetch(`${url}/api/jobs/${job.id}`)).json()) as JobSummary;
      if (j.status !== "queued" && j.status !== "running") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    // The end event goes out over the socket as the job ends; give it a moment to arrive first.
    await new Promise((r) => setTimeout(r, 250));
    await route.fulfill({ response: res, json: job });
  });
}

/** The review's struck cuts (one per mark). */
const struckMarks = () => page.locator(".tc-review .sv-mark.sv-struck[data-mark]").evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLElement).dataset.mark))].length);

describe("(d) Automatic when the AI pass ends at once: it fails (no connection), then it answers (its end arrives before the answer to its start)", () => {
  let srv: RunningServer;
  let agent: ReturnType<typeof analysisAgent>;
  let start: Project;
  const starts: Start[] = [];
  const failed = () => page.locator(".tsa-auto .ab-card.failed");

  beforeAll(async () => {
    const dir = await freshDir("text-journey-ui-fast");
    const file = await makeProject(dir, "Fast", ["fala", "extra"]);
    agent = analysisAgent();
    agent.fail.on = true;
    srv = await serve(dir, file, agent.query);
    await openPage(srv.url);
    await holdStarts(srv.url, starts);
  });
  afterAll(async () => {
    await page?.close();
    await srv?.close();
  });

  /** Pattern 6 in S0b's busy card: the reason in plain words, Try again and Switch to step by step; nothing loading, and it stays. */
  async function expectFailure(): Promise<void> {
    await failed().waitFor({ timeout: 30_000 });
    expect(await failed().textContent()).toContain(t("textCuts.failed", { reason: t("textCuts.noConnection") }));
    expect(await failed().textContent()).not.toContain("ECONNREFUSED");
    expect(await failed().locator("[data-act=busy-retry]").count()).toBe(1);
    expect(await failed().locator("[data-act=auto-steps]").count()).toBe(1);
    // Well past the grace of a pass that ended: still the failure, the next button is not loading, the review does not open.
    await page.waitForTimeout(2500);
    expect(await screen()).toBe("auto");
    expect(await failed().count()).toBe(1);
    expect(await page.locator("[data-act=journey-next].busy").count()).toBe(0);
    expect(await page.locator("[data-act=journey-next]").isDisabled()).toBe(true);
  }

  it("both passes fail at once: pattern 6 in the busy card, nothing loading, and it stays", async () => {
    start = await project();
    await openTextMode(page);
    await waitScreen("start");
    await page.locator("[data-act=start-auto]").click();
    await waitScreen("auto");
    // Each file is transcribed (the fake whisper, with the engine), then its pass fails at once.
    await expect.poll(() => agent.passes.length, { timeout: 60_000 }).toBe(2);
    expect(starts.map((x) => x.id).sort()).toEqual(["extra", "fala"]);
    expect(starts.every((x) => x.engine === "local")).toBe(true);
    await expectFailure();
    expect(content(await project())).toBe(content(start));
  });

  it("Cancel, then Automatic again with the AI still out: only the passes run again, and the failure shows again (not a loading screen)", async () => {
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("start");
    const n = starts.length;
    await page.locator("[data-act=start-auto]").click();
    await waitScreen("auto");
    // The transcripts are kept: the two passes alone (no engine), and both fail at once.
    await expect.poll(() => starts.length, { timeout: 20_000 }).toBe(n + 2);
    expect(starts.slice(n).map((x) => x.id).sort()).toEqual(["extra", "fala"]);
    expect(starts.slice(n).every((x) => x.engine === undefined)).toBe(true);
    await expect.poll(() => agent.passes.length).toBe(4);
    await expectFailure();
  });

  it("Try again reruns the pass of EVERY failed file at once; it answers at once and the review opens by itself", async () => {
    agent.fail.on = false;
    const n = starts.length;
    await failed().locator("[data-act=busy-retry]").click();
    await expect.poll(() => starts.length, { timeout: 20_000 }).toBe(n + 2);
    expect(starts.slice(n).map((x) => x.id).sort()).toEqual(["extra", "fala"]);
    expect(starts.slice(n).every((x) => x.engine === undefined)).toBe(true);
    await waitScreen("review", 30_000);
    // Standard: the sound and the filler of both files; nothing applied yet.
    await expect.poll(struckMarks).toBe(4);
    expect(agent.passes).toHaveLength(6);
    expect(content(await project())).toBe(content(start));
    expect(errors).toEqual([]);
  });
});

describe("(e) Step by step: S1b transcribes a new file right there; an AI pass that fails in S1c and in S2b", () => {
  let srv: RunningServer;
  let agent: ReturnType<typeof analysisAgent>;
  const starts: Start[] = [];
  const trnRow = (id: string) => page.locator(`.tsa-trn-row[data-asset="${id}"]`);

  beforeAll(async () => {
    const dir = await freshDir("text-journey-ui-fail");
    const file = await makeProject(dir, "Fail", ["fala"]);
    agent = analysisAgent();
    srv = await serve(dir, file, agent.query);
    await openPage(srv.url);
    page.on("request", (r) => {
      if (isStart(r.method(), r.url())) starts.push(startOf(r.url(), r.postDataJSON()));
    });
  });
  afterAll(async () => {
    await page?.close();
    await srv?.close();
  });

  it("S1b on a file with no transcript: the transcription POST goes out (with the engine), the busy card, then its text", async () => {
    await openTextMode(page);
    await waitScreen("start");
    await page.locator("[data-act=start-steps]").click();
    await waitScreen("sources");
    await page.locator('.tsa-sources .tsa-row[data-asset="fala"] [data-act=src-passages]').click();
    await waitScreen("passages");
    await expect.poll(() => starts.filter((x) => x.id === "fala").length).toBe(1);
    expect(starts.find((x) => x.id === "fala")!.engine).toBe("local");
    await expect.poll(() => page.locator(".tsa-pas-text .ab-card .ab-card-title").first().textContent()).toBe(t("textStart.transcribingFile", { name: "fala.mp4" }));
    // The text takes the card's place: the fake whisper's five words (one is a sound).
    await expect.poll(() => page.locator(".tsa-pas-text .sv-w:not(.sv-pause)").count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(4);
    expect(await page.locator(".tsa-pas-text .ab-card").count()).toBe(0);
    await expect.poll(() => agent.passes.length, { timeout: 30_000 }).toBe(1);
    expect(starts.filter((x) => x.id === "fala")).toHaveLength(1);
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("sources");
  });

  it("S1c: a pass that fails shows the file's reason with Try again while next goes on; Try again runs the pass alone", async () => {
    agent.fail.on = true;
    await page.locator('.tsa-sources .tsa-row[data-asset="extra"] [data-act=src-check]').check();
    await next();
    await waitScreen("transcribing");
    const row = trnRow("extra");
    await expect.poll(() => row.getAttribute("data-pass"), { timeout: 60_000 }).toBe("failed");
    expect(await row.getAttribute("data-state")).toBe("ready");
    expect(await row.locator(".tsa-trn-state").textContent()).toBe(t("textStart.passFailed", { reason: t("textCuts.noConnection") }));
    expect(await row.getAttribute("data-tip")).toBe(t("textStart.passFailedTip"));
    expect(await row.locator("[data-act=trn-retry]").count()).toBe(1);
    // The way forward without the AI: the next button (Cuts) works.
    expect(await page.locator("[data-act=journey-next]").isDisabled()).toBe(false);
    expect(await nextStep()).toBe(t("textStart.nextCuts"));
    agent.fail.on = false;
    const n = starts.length;
    await row.locator("[data-act=trn-retry]").click();
    await expect.poll(() => starts.length).toBe(n + 1);
    expect(starts[n]).toEqual({ id: "extra", engine: undefined });
    await expect.poll(() => row.getAttribute("data-pass"), { timeout: 30_000 }).toBe(null);
    await expect.poll(() => row.getAttribute("data-state"), { timeout: 30_000 }).toBe("ready");
  });

  it("S2b: a re-pass with instructions that fails shows the reason; Back, a level without instructions: S2c keeps the earlier analysis (X9)", async () => {
    await next();
    await waitScreen("cuts");
    const level = (lv: string) => page.locator(`[data-act=cut-level][data-level=${lv}]`);
    await level("standard").click();
    await page.locator("[data-act=cut-instructions]").fill("Keep the greeting");
    agent.fail.on = true;
    const passes = agent.passes.length;
    await next();
    await waitScreen("finding");
    const failed = page.locator(".tc-finding .ab-card.failed");
    await failed.waitFor({ timeout: 30_000 });
    expect(await failed.textContent()).toContain(t("textCuts.failed", { reason: t("textCuts.noConnection") }));
    expect(await failed.locator("[data-act=busy-retry]").count()).toBe(1);
    expect(agent.passes.length).toBeGreaterThan(passes);
    // Back, Standard without instructions: nothing is asked again, and the review has the earlier cuts of both files.
    agent.fail.on = false;
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("cuts");
    await level("standard").click();
    await page.locator("[data-act=cut-instructions]").fill("");
    const asked = agent.passes.length;
    await next();
    await waitScreen("review");
    await expect.poll(struckMarks).toBe(4);
    expect(agent.passes.length).toBe(asked);
    expect(errors).toEqual([]);
  });
});

describe("(f) the text follows the AI pass even when the transcript's fetch answers after the pass stored its analysis", () => {
  let srv: RunningServer;
  let agent: ReturnType<typeof analysisAgent>;
  /** GET /api/transcripts/fala answers held back until the server has the analysis (they carry the bundle as it was when asked). */
  let held = 0;

  beforeAll(async () => {
    const dir = await freshDir("text-journey-ui-stale");
    const file = await makeProject(dir, "Stale", ["fala"]);
    agent = analysisAgent();
    // The AI pass answers once the page has asked for the transcript without its analysis.
    let asked!: () => void;
    agent.hold.wait = new Promise<void>((res) => (asked = res));
    srv = await serve(dir, file, agent.query);
    await openPage(srv.url);
    await page.route(/\/api\/transcripts\/fala$/, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = (await res.json()) as { analysis?: unknown };
      if (!body.analysis) {
        // The transcript without its analysis: answered once the AI pass has stored it (a slow answer under load).
        held++;
        asked();
        for (let i = 0; i < 1200; i++) {
          const now = (await (await fetch(`${srv.url}/api/transcripts/fala`)).json()) as { analysis?: unknown };
          if (now.analysis) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      await route.fulfill({ response: res, json: body });
    });
  });
  afterAll(async () => {
    await page?.close();
    await srv?.close();
  });

  it("S1b transcribes the file: the shell and the editor end with the tidied text, not the bundle fetched before the analysis", async () => {
    await openTextMode(page);
    await waitScreen("start");
    await page.locator("[data-act=start-steps]").click();
    await waitScreen("sources");
    await page.locator('.tsa-sources .tsa-row[data-asset="fala"] [data-act=src-passages]').click();
    await waitScreen("passages");
    await expect.poll(() => agent.passes.length, { timeout: 60_000 }).toBe(1);
    await expect.poll(() => held, { timeout: 30_000 }).toBeGreaterThan(0);
    // The shell's text: the AI pass's display ("pessoal." ends the first sentence).
    const shown = () =>
      page.evaluate(() => (window.chrisCut.textMode as unknown as { doc(): { tokens: { kind: string; text: string }[] } }).doc().tokens.filter((k) => k.kind === "word").map((k) => k.text));
    await expect.poll(shown, { timeout: 20_000 }).toContain("pessoal.");
    // The editor too (it keeps its own copy of the bundles).
    await page.locator("[data-act=journey-back]").click();
    await waitScreen("sources");
    await page.evaluate(() => window.chrisCut.textMode.go("editor"));
    await waitScreen("editor");
    await expect.poll(() => page.locator('.script-text .w:not(.cut)', { hasText: /^pessoal\.$/ }).count(), { timeout: 20_000 }).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});
