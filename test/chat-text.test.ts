/**
 * The assistant in the Text screen: the same chat panel docked
 * in another screen (its own conversation per screen, the screen in every
 * message, collapsed/expanded remembered) and the script tools of the
 * `editor` MCP (get_script, cut_script_ranges, restore_script_ranges,
 * correct_script_words), driven by the fake agent. Transcripts are written
 * straight into the project's cache (no ElevenLabs).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { buildScript, correctCaptions } from "../src/core/script.js";
import type { Transcript } from "../src/core/transcript.js";
import { t, tn } from "../src/i18n/index.js";
import { ProjectSchema, type Project } from "../src/schema/project.js";
import { screenLines, transcriptForModel } from "../src/server/chat.js";
import { PAUSE_CUT_DEFAULT } from "../src/core/text-journey.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ChatState } from "../src/server/types.js";
import { fakeAgent, type FakeAgent } from "./fake-agent.js";
import { closeTextMode, freshDir, openTextMode } from "./helpers.js";

const TEXTS = ["Olá", "pessoal", "hoje", "vamos", "falar", "de", "edição", "é", "muito", "fácil"];
/** Word i at 0.5 + 0.5 i s (2 s later from the 6th word on: a pause of 2.1 s after "falar"). */
const at = (i: number) => 0.5 + i * 0.5 + (i >= 5 ? 2 : 0);
function transcript(assetId: string, texts: string[]): Transcript {
  return {
    assetId,
    language: "pt",
    duration: 10,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: texts.map((text, i) => ({ id: i, text, start: at(i), end: at(i) + 0.4, type: "word" as const })),
  };
}
/** Captions of the transcribed clip, linked to it, with word timings (as a transcription insert makes them). */
const captions = [
  { id: "s1", clip: "c1", start: at(0), end: at(4) + 0.4, words: [0, 1, 2, 3, 4] },
  { id: "s2", clip: "c1", start: at(5), end: at(9) + 0.4, words: [5, 6, 7, 8, 9] },
].map((c) => ({ id: c.id, clip: c.clip, start: c.start, end: c.end, text: c.words.map((i) => TEXTS[i]).join(" "), words: c.words.map((i) => ({ text: TEXTS[i], start: at(i), end: at(i) + 0.4 })) }));

const agent: FakeAgent = fakeAgent();
let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const project = () => page.evaluate(() => window.chrisCut.store.project!) as Promise<Project>;
const chatState = async () => (await (await fetch(srv.url + "/api/chat")).json()) as ChatState;
const idle = async () => {
  for (let i = 0; i < 300; i++) {
    if (!(await chatState()).busy) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("chat still busy");
};
/** Text of a tool's reply in the last request. */
const lastResult = (n: number) => (agent.results.at(-1)![n].result as { content: { text: string }[]; isError?: boolean });
/** Index of a word in a get_script reply. */
const indexOf = (script: string, word: string) => Number(script.match(new RegExp(`(\\d+)@[\\d.]+ ${word}\\b`))![1]);
const revisionOf = (script: string) => script.match(/revision (\w+)/)![1];

beforeAll(async () => {
  dir = await freshDir("chat-text");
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
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript: transcript("fala", TEXTS), analysis: null }));
  const file = path.join(dir, "Texto.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "outra", type: "video", path: "media/outra.mp4" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10, transcript: "t1" },
        { id: "c2", asset: "outra", track: "v1", start: 10, in: 0, out: 2 },
      ],
      subtitles: { items: captions },
    }),
  );
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, agentQuery: agent.query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "1"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  // A stand-in for the Text screen's place for the assistant.
  await page.evaluate(() => {
    const host = document.createElement("div");
    host.id = "textHost";
    host.style.cssText = "position:fixed;right:0;top:40px;bottom:0;width:380px;display:flex;z-index:50";
    document.body.append(host);
  });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("core: caption text fixes", () => {
  it("changes only the caption's text (word and item), never a clip or a time", () => {
    const p = ProjectSchema.parse({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [{ id: "fala", type: "video", path: "x.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10 }],
      subtitles: { items: captions },
    });
    const sources = new Map([["fala", { kind: "video" as const, duration: 10, width: 320, height: 180, fps: 30, hasAudio: true }]]);
    const doc = buildScript(p, sources as never, new Map([["fala", { transcript: transcript("fala", TEXTS) }]]));
    const key = doc.tokens.find((k) => k.text === "edição")!.key;
    const r = correctCaptions(p, doc, [{ key, text: "Edição," }]);
    expect(r.changed).toEqual([{ key, item: 1, from: "edição", to: "Edição," }]);
    expect(r.project.subtitles.items[1].text).toBe("de Edição, é muito fácil");
    expect(r.project.subtitles.items[1].words![1]).toEqual({ text: "Edição,", start: at(6), end: at(6) + 0.4 });
    expect(r.project.clips).toEqual(p.clips);
    expect(r.project.subtitles.items.map((i) => [i.start, i.end])).toEqual(p.subtitles.items.map((i) => [i.start, i.end]));
    expect(p.subtitles.items[1].text).toBe("de edição é muito fácil"); // the input is not modified
  });

  it("the screen line tells the model where the person is", () => {
    expect(screenLines(undefined)).toEqual([]);
    expect(screenLines({ screen: "timeline" })).toEqual([]);
    expect(screenLines({ screen: "text" })[0]).toMatch(/^screen: Text/);
  });

  it("on the Text screen the model hears which screen of the workspace the person is on, and that nothing is applied without asking", () => {
    const editor = screenLines({ screen: "text", textScreen: "editor" });
    expect(editor[0]).toMatch(/^screen: Text/);
    expect(editor).toContainEqual(expect.stringMatching(/^text screen: the Text editor: .*proposed cuts/));
    expect(editor.at(-1)).toMatch(/nothing is applied without asking/);
    expect(screenLines({ screen: "text", textScreen: "cuts" })).toContainEqual(expect.stringMatching(/^text screen: Suggest cuts, a tool of the Text editor: .*Manual, Light, Standard, Tight or Summary/));
    // Text mode is the editor: no screen's line speaks of steps (docs/AI-JOURNEY.md 24).
    for (const id of ["sources", "passages", "transcribing", "cuts", "finding", "captions", "editor"] as const) {
      const line = screenLines({ screen: "text", textScreen: id }).find((l) => l.startsWith("text screen:"));
      expect(line).toMatch(/Text editor/);
      expect(line).not.toMatch(/\bstep\b|next button/i);
    }
    // Without a known screen: no screen line, the rule still holds; off the Text screen nothing at all.
    const plain = screenLines({ screen: "text" });
    expect(plain.some((l) => l.startsWith("text screen:"))).toBe(false);
    expect(plain.at(-1)).toMatch(/nothing is applied without asking/);
    expect(screenLines({ screen: "text", textScreen: "toString" as never }).some((l) => l.startsWith("text screen:"))).toBe(false);
    expect(screenLines({ screen: "timeline", textScreen: "editor" })).toEqual([]);
  });

  it("the transcript the model reads lists the pauses of the editor's pause cut (PAUSE_CUT_DEFAULT), unless told otherwise", () => {
    expect(PAUSE_CUT_DEFAULT).toBe(10);
    // 4 words, then 7.3 s of silence, then 2 words: over 5 s (the old default), under 10 s.
    const words = [0.5, 0.9, 1.3, 1.7, 9.4, 9.8].map((start, id) => ({ id, text: `w${id}`, start, end: start + 0.3, type: "word" as const }));
    const bundle = { transcript: { assetId: "x", language: "pt", duration: 10.5, model: "test", createdAt: "2026-01-01", words }, analysis: null };
    const def = transcriptForModel(bundle);
    expect(def).toContain(`Pauses longer than ${PAUSE_CUT_DEFAULT} s (0): none.`);
    const five = transcriptForModel(bundle, 5);
    expect(five).toMatch(/Pauses longer than 5 s \(1\): p3 /);
  });
});

describe("the assistant docked on the Text screen", () => {
  it("the first visit shows a new empty conversation with text examples, expanded, with the screen chip", async () => {
    // Something in the timeline's conversation first.
    agent.script.push([{ text: "Oi!" }]);
    await page.fill(".chat textarea", "oi");
    await page.press(".chat textarea", "Enter");
    await page.waitForSelector("#chat .msg.assistant");
    await idle();
    const timelineId = JSON.parse(await readFile(path.join(dir, CACHE_DIR, "chat.json"), "utf8")).current as string;

    await page.evaluate(() => window.chrisCut.assistant.enter(document.getElementById("textHost")!));
    await page.waitForSelector("#textHost > .chat.docked .chat-empty");
    // The very same panel moved: none left in the column.
    expect(await page.locator(".chat").count()).toBe(1);
    expect(await page.locator("#chat .chat").count()).toBe(0);
    await expect.poll(() => page.locator("#textHost .chat-screen-chip").isVisible()).toBe(true);
    expect(await page.locator("#textHost .chat-screen-chip").textContent()).toBe(t("chat.screenText"));
    expect(await page.locator("#textHost .msg").count()).toBe(0);
    expect(await page.locator("#textHost .chat-example").allTextContents()).toEqual([1, 2, 3, 4, 5].map((n) => t(`chat.textExample${n}` as never)));
    expect(await page.locator("#textHost .chat").evaluate((el) => el.classList.contains("collapsed"))).toBe(false);
    // An example goes into the box, ready to send.
    await page.locator("#textHost .chat-example").first().click();
    expect(await page.inputValue("#textHost textarea")).toBe(t("chat.textExample1"));
    const ptr = JSON.parse(await readFile(path.join(dir, CACHE_DIR, "chat.json"), "utf8"));
    expect(ptr.screen).toBe("text");
    expect(ptr.screens.timeline).toBe(timelineId);
    expect(ptr.current).not.toBe(timelineId);
  });

  it("a summary request cuts the edit by the script, with ripple; the message says it comes from the Text screen", async () => {
    const before = await project();
    expect(before.clips.find((c) => c.id === "c2")!.start).toBe(10);
    agent.script.push([
      { text: "Vou ler o roteiro.", tools: [{ name: "get_script", input: {} }] },
      {
        // Picks the stretch from what get_script returned (as the model would): "hoje vamos falar" and the pause after it.
        get tools() {
          const s = lastResult(0).content[0].text;
          return [{ name: "cut_script_ranges", input: { ranges: [{ from: indexOf(s, "hoje"), to: indexOf(s, "falar") + 1 }], revision: revisionOf(s) } }];
        },
      },
      { text: "Cortei **hoje vamos falar** e a pausa." },
    ]);
    await page.fill("#textHost textarea", "Resume para ~6 s");
    await page.press("#textHost textarea", "Enter");
    await page.waitForSelector("#textHost .msg.assistant b", { timeout: 20000 });
    await idle();

    const call = agent.calls.at(-1)!;
    expect(call.prompt).toContain("screen: Text");
    expect((call.options.systemPrompt as { append: string }).append).toContain("chriscut-subtitles");
    const script = agent.results.at(-1)![0].result as { content: { text: string }[] };
    expect(script.content[0].text).toMatch(/0@0\.50 Olá {2}1@1\.00 pessoal {2}2@1\.50 hoje/);
    expect(script.content[0].text).toContain("[pause 2.1 s]");
    const cut = JSON.parse(lastResult(1).content[0].text);
    expect(cut.ok).toBe(true);
    expect(cut.cut[0].text).toBe("hoje vamos falar");
    expect(cut.removedSeconds).toBeGreaterThan(3);
    expect(cut.durationAfter).toBeCloseTo(cut.durationBefore - cut.removedSeconds, 2);

    // Live in the editor: c1 cut in two, everything after pulled left (ripple), the captions of the cut words gone.
    await expect.poll(async () => (await project()).clips.filter((c) => c.asset === "fala").length).toBe(2);
    const p = await project();
    expect(p.clips.find((c) => c.id === "c2")!.start).toBeCloseTo(10 - cut.removedSeconds, 2);
    const shown = p.subtitles.items.flatMap((i) => i.words!.map((w) => w.text));
    expect(shown).not.toContain("hoje");
    expect(shown).not.toContain("falar");
    expect(shown).toContain("pessoal");
    expect(shown).toContain("edição");
    // On disk too.
    const onDisk = JSON.parse(await readFile(path.join(dir, "Texto.chris"), "utf8"));
    expect(onDisk.clips.find((c: { id: string }) => c.id === "c2").start).toBeCloseTo(10 - cut.removedSeconds, 2);
    expect(await page.locator("#textHost .msg.tool").allTextContents()).toContain(t("chatSrv.toolCutScript", { ranges: tn("chatSrv.ranges", 1) }));
  });

  it("a text correction changes only the caption text; a stale revision changes nothing", async () => {
    const before = await project();
    agent.script.push([
      { tools: [{ name: "get_script", input: {} }] },
      {
        get tools() {
          const s = lastResult(0).content[0].text;
          return [
            { name: "correct_script_words", input: { corrections: [{ index: indexOf(s, "edição"), text: "Edição" }], revision: "stale0000" } },
            { name: "correct_script_words", input: { corrections: [{ index: indexOf(s, "edição"), text: "Edição" }], revision: revisionOf(s) } },
          ];
        },
      },
      { tools: [{ name: "get_script", input: {} }] },
      { text: "Corrigi." },
    ]);
    await page.fill("#textHost textarea", "Edição com maiúscula");
    await page.press("#textHost textarea", "Enter");
    await idle();
    const res = agent.results.at(-1)!;
    expect((res[1].result as { isError?: boolean; content: { text: string }[] }).isError).toBe(true);
    expect((res[1].result as { content: { text: string }[] }).content[0].text).toMatch(/script changed since you read it/);
    const fix = JSON.parse((res[2].result as { content: { text: string }[] }).content[0].text);
    expect(fix.changed).toEqual([expect.objectContaining({ from: "edição", to: "Edição" })]);
    // The correction is kept with the transcript too: the script (and the Text screen) reads the corrected word.
    const script = (res[3].result as { content: { text: string }[] }).content[0].text;
    expect(script).toMatch(/\bEdição\b/);
    expect(script).not.toMatch(/\{caption: "Edição"\}/);
    expect((await project()).assets.find((a) => a.id === "fala")!.transcriptEdits?.text).toEqual({ "6": "Edição" });

    await expect.poll(async () => (await project()).subtitles.items.some((i) => i.text.includes("Edição"))).toBe(true);
    const p = await project();
    expect(p.clips).toEqual(before.clips);
    expect(p.subtitles.items.map((i) => [i.id, i.start, i.end, i.clip, i.words!.map((w) => [w.start, w.end])])).toEqual(
      before.subtitles.items.map((i) => [i.id, i.start, i.end, i.clip, i.words!.map((w) => [w.start, w.end])]),
    );
  });

  it("undo restores: first the text, then the cut", async () => {
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).subtitles.items.some((i) => i.text.includes("Edição"))).toBe(false);
    expect((await project()).clips.filter((c) => c.asset === "fala").length).toBe(2);
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips.find((c) => c.id === "c2")!.start).toBe(10);
    const p = await project();
    expect(p.clips.filter((c) => c.asset === "fala").length).toBe(1);
    expect(p.subtitles.items.flatMap((i) => i.words!.map((w) => w.text))).toEqual(TEXTS);
  });

  it("collapsed is remembered; leaving goes back to the timeline's conversation, coming back to the screen's last one", async () => {
    await page.click("#textHost [data-act=collapse]");
    expect(await page.locator("#textHost .chat").evaluate((el) => el.classList.contains("collapsed"))).toBe(true);
    expect(await page.locator("#textHost").evaluate((el) => el.classList.contains("assistant-collapsed"))).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem("chrisCut.textAssistantCollapsed"))).toBe("1");

    await page.evaluate(() => window.chrisCut.assistant.leave());
    await page.waitForSelector("#chat > .chat:not(.docked)");
    expect(await page.locator("#chat .chat").evaluate((el) => el.classList.contains("collapsed"))).toBe(false);
    expect(await page.locator("#chat .chat-screen-chip").isVisible()).toBe(false);
    await expect.poll(() => page.locator("#chat .msg.user").allTextContents()).toEqual(["oi"]);

    await page.evaluate(() => window.chrisCut.assistant.enter(document.getElementById("textHost")!));
    await page.waitForSelector("#textHost > .chat.docked.collapsed");
    await expect.poll(() => page.locator("#textHost .msg.user").count()).toBe(2);
    expect(await page.locator("#textHost .msg.user").first().textContent()).toContain("Resume para ~6 s");
    await page.click("#textHost [data-act=collapse]");
    expect(await page.evaluate(() => localStorage.getItem("chrisCut.textAssistantCollapsed"))).toBe("0");
    await page.evaluate(() => window.chrisCut.assistant.leave());
    await page.waitForSelector("#chat > .chat");
    expect(errors).toEqual([]);
  });
});

describe("the assistant in Text mode", () => {
  it("each message from Text mode carries the screen of the workspace; the prompt knows the five cut levels and the pause cut", async () => {
    await openTextMode(page);
    await page.waitForSelector("#textMode .chat.docked");
    const screen = await page.evaluate(() => (window.chrisCut as unknown as { textMode: { screen: string | null } }).textMode.screen);
    expect(screen).toBe("editor");
    agent.script.push([{ text: "Certo." }]);
    await page.fill("#textMode .chat textarea", "Qual nível você recomenda?");
    await page.press("#textMode .chat textarea", "Enter");
    await page.waitForSelector("#textMode .msg.assistant", { timeout: 20000 });
    await idle();
    const call = agent.calls.at(-1)!;
    expect(call.prompt).toContain("screen: Text");
    expect(call.prompt).toContain("text screen: the Text editor");
    expect(call.prompt).toContain("nothing is applied without asking");
    const prompt = (call.options.systemPrompt as { append: string }).append;
    expect(prompt).toContain("five cut levels");
    for (const level of ["Manual:", "Light:", "Standard:", "Tight:", "Summary:"]) expect(prompt).toContain(level);
    expect(prompt).toContain(`Light: pauses longer than ${PAUSE_CUT_DEFAULT} s, fillers and sounds (reasons pausa, hesitacao, som)`);
    expect(prompt).toContain(`The pause cut is ${PAUSE_CUT_DEFAULT} s unless the person asks for another value`);
    expect(prompt).toContain("show the plan first");
    await closeTextMode(page);
    await page.waitForSelector("#chat > .chat:not(.docked)");
  });

  it("the transcript tools cut pauses from PAUSE_CUT_DEFAULT unless the person asks for another value", async () => {
    // "outra": 4 words, 7.3 s of silence, 2 words (over the old default of 5 s, under 10 s).
    const words = [0.5, 0.9, 1.3, 1.7, 9.4, 9.8].map((start, id) => ({ id, text: `p${id}`, start, end: start + 0.3, type: "word" as const }));
    await writeFile(
      path.join(dir, CACHE_DIR, folderName("transcripts"), "outra.json"),
      JSON.stringify({ transcript: { assetId: "outra", language: "pt", duration: 10, model: "test", createdAt: "2026-01-01T00:00:00Z", words }, analysis: null }),
    );
    const before = await project();
    agent.script.push([
      { tools: [{ name: "read_transcript", input: { asset: "outra" } }] },
      { tools: [{ name: "apply_transcript_cuts", input: { asset: "outra", captions: false } }] },
      { tools: [{ name: "apply_transcript_cuts", input: { asset: "outra", captions: false, pauseMin: 5 } }] },
      { text: "Pronto." },
    ]);
    await page.fill("#chat textarea", "Insira a outra");
    await page.press("#chat textarea", "Enter");
    await idle();
    const res = agent.results.at(-1)!;
    expect((res[0].result as { content: { text: string }[] }).content[0].text).toContain(`Pauses longer than ${PAUSE_CUT_DEFAULT} s (0): none.`);
    const byDefault = JSON.parse((res[1].result as { content: { text: string }[] }).content[0].text) as { removedSeconds: number };
    const withFive = JSON.parse((res[2].result as { content: { text: string }[] }).content[0].text) as { removedSeconds: number };
    // The 7.3 s silence stays by default and goes with pauseMin 5.
    expect(withFive.removedSeconds - byDefault.removedSeconds).toBeGreaterThan(6.5);
    expect(byDefault.removedSeconds).toBeLessThan(2);
    // One clip by default (the silence stays), two with pauseMin 5; both inserts are undone: the project is as it was.
    await expect.poll(async () => (await project()).clips.length).toBe(before.clips.length + 3);
    await page.evaluate(() => window.chrisCut.store.undo());
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips.map((c) => c.id)).toEqual(before.clips.map((c) => c.id));
    expect(errors).toEqual([]);
  });
});
