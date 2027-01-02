/**
 * The Text screen in the editor: the words of the transcribed clips, and
 * editing the video through them (delete, restore, pauses, move, copy/paste,
 * keyboard selection, follow the playhead), apart from correcting the text
 * (Fix word, find / replace, caption breaks), which never cuts. Coming
 * back to it (T, the clip's menu, its remembered place). Transcripts are
 * written straight into the project's cache (no ElevenLabs).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import { fmtNumber, t, tn } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { icon } from "../web/src/ui/icons.js";
import { closeTextMode, freshDir, openTextMode, textNextWhat } from "./helpers.js";

const TEXTS = ["Olá", "pessoal", "hoje", "vamos", "falar", "de", "edição", "é", "muito", "fácil"];
function transcript(assetId: string, texts: string[]): Transcript {
  return {
    assetId,
    language: "pt",
    duration: 10,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: texts.map((text, i) => {
      const start = 0.5 + i * 0.5 + (i >= 5 ? 2 : 0);
      return { id: i, text, start, end: start + 0.4, type: "word" as const };
    }),
  };
}

let dir: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const project = () => page.evaluate(() => window.chrisCut.store.project);
const played = () => page.locator(".script-text .w:not(.cut):not(.pause)").allTextContents();
const struck = () => page.locator(".script-text .w.cut:not(.pause)").allTextContents();
const word = (text: string) => page.locator(".script-text .w:not(.cut)", { hasText: new RegExp(`^${text}$`) }).first();
/** Captions from the text (the editor's toolbar has no button for it: S3 makes them). */
const makeCaptions = () => page.evaluate(() => (window.chrisCut.text as unknown as { makeCaptions(): void }).makeCaptions());
const falaClips = async () => (await project()).clips.filter((c) => c.asset === "fala").length;

/** The pause threshold's field (web/src/ui/pause-combo.ts): in the "Cut pauses" popover and in the cuts panel's Pauses row. */
const popPause = () => page.locator('.script-pop.te-pause-pop [data-act="text-pause-min"] .pc-input');
const panelPause = () => page.locator('.te-sugs-top [data-act="sug-pause"] .pc-input');
/** A value of the field's list, as the menu writes it. */
const pauseChoice = (v: number) => page.locator(".ctx-menu.pc-menu .ctx-item", { hasText: new RegExp(`^> ${fmtNumber(v, { maximumFractionDigits: 2 }).replace(".", "\\.")} s$`) });
/** The cuts panel above the text (Cut tab). */
const panel = () => page.locator(".te-sugs.te-sugs-top");
const cutOf = () => page.locator(".te-sugs-top .te-sug-of").textContent();
/** The next button's small line, without the shell's "Next step" in front. */
const nextWhat = () => textNextWhat(page);

const shotDir = process.env.TEXT_SHOTS;

/** Drags over words from `a` to `b` (selects them). */
async function select(a: string, b: string): Promise<void> {
  const ra = (await word(a).boundingBox())!;
  const rb = (await word(b).boundingBox())!;
  await page.mouse.move(ra.x + 3, ra.y + ra.height / 2);
  await page.mouse.down();
  await page.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2, { steps: 5 });
  await page.mouse.move(rb.x + rb.width - 2, rb.y + rb.height / 2, { steps: 2 });
  await page.mouse.up();
}

beforeAll(async () => {
  dir = await freshDir("script-ui");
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
  await runFfmpeg(["-f", "lavfi", "-i", "sine=f=220:d=12:sample_rate=48000", path.join(media, "musica.wav")]);
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript: transcript("fala", TEXTS), analysis: null }));
  await writeFile(path.join(cache, "outra.json"), JSON.stringify({ transcript: transcript("outra", ["um", "dois", "três", "quatro", "cinco"]), analysis: null }));
  const file = path.join(dir, "Texto.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "outra", type: "video", path: "media/outra.mp4" },
        { id: "musica", type: "audio", path: "media/musica.wav" },
      ],
      tracks: [{ id: "v1" }, { id: "a1" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10, transcript: "t1" },
        { id: "c2", asset: "outra", track: "v1", start: 10, in: 0, out: 2 },
        { id: "m", asset: "musica", track: "a1", start: 0, in: 0, out: 12 },
      ],
    }),
  );
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    // "Hide the cuts" is on by default; these tests compare clips cut without the zoom.
    if (localStorage.getItem("chrisCut.textPrefs") === null) localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ jumpZoom: false }));
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await openTextMode(page);
  await page.waitForFunction(() => document.querySelectorAll(".script-text .w").length > 10, null, { timeout: 60_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("script panel", () => {
  it("shows the words of every transcribed clip in timeline order, one paragraph per file", async () => {
    expect(await page.locator("[data-act=mode-text]").textContent()).toBe(t("script.tab"));
    expect(await played()).toEqual([...TEXTS, "um", "dois", "três"]);
    expect(await page.locator("section.script-block:not(.pending) .script-file").allTextContents()).toEqual(["fala.mp4", "outra.mp4"]);
    // The 2.1 s silence after "falar" and the 2.6 s at the end of fala.mp4.
    expect(await page.locator(".script-text .w.pause").count()).toBe(2);
    // The music has no transcript: offered to transcribe, in its place in the text.
    expect(await page.locator("section.pending .script-file").textContent()).toBe("musica.wav");
    expect(await page.locator('[data-act="script-transcribe"]').getAttribute("data-asset")).toBe("musica");
    // Text mode, full screen: the text, the preview (no caption bar over it, 3.4) and transport, the assistant.
    expect(await page.locator("#textMode").isVisible()).toBe(true);
    expect(await page.locator("#textMode #script").isVisible()).toBe(true);
    expect(await page.locator("#textMode #captionBar").isVisible()).toBe(false);
    expect(await page.locator("#textMode #stage #preview").isVisible()).toBe(true);
    expect(await page.locator("#textMode #play").isVisible()).toBe(true);
    expect(await page.evaluate(() => document.getElementById("script")!.getBoundingClientRect().width)).toBeGreaterThan(380);
    // No fixed help text: the selection's actions only show with a selection.
    expect(await page.locator(".script-sel").isVisible()).toBe(false);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, "script-ui.png") });
  });

  it("clicking a word moves the playhead there; the word being played is highlighted", async () => {
    await word("de").click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(5, 1);
    await page.evaluate(() => window.chrisCut.seek(5.6));
    await expect.poll(() => page.locator(".script-text .w.now").textContent()).toBe("edição");
  });

  it("deleting words cuts them from the video; they show struck; undo brings them back", async () => {
    await select("hoje", "vamos");
    expect(await page.locator(".script-text .w.sel").count()).toBe(2);
    await page.keyboard.press("Delete");
    await expect.poll(falaClips).toBe(2);
    expect(await played()).not.toContain("hoje");
    expect(await struck()).toEqual(["hoje", "vamos"]);
    await page.keyboard.press("Control+z");
    await expect.poll(falaClips).toBe(1);
    expect(await struck()).toEqual([]);
  });

  it("struck words come back with a click, or selected and Restore", async () => {
    await select("hoje", "vamos");
    await page.locator('[data-act="script-delete"]').click();
    await expect.poll(struck).toEqual(["hoje", "vamos"]);
    // A click on a struck word brings its stretch back.
    await page.locator(".script-text .w.cut").first().click();
    await expect.poll(struck).toEqual([]);
    await expect.poll(falaClips).toBe(1);
    await select("hoje", "vamos");
    await page.keyboard.press("Delete");
    await expect.poll(struck).toEqual(["hoje", "vamos"]);
    const cut = page.locator(".script-text .w.cut");
    const a = (await cut.first().boundingBox())!;
    const b = (await cut.last().boundingBox())!;
    await page.mouse.move(a.x + 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 5 });
    await page.mouse.up();
    await page.locator('[data-act="script-restore"]').click();
    await expect.poll(struck).toEqual([]);
    expect(await played()).toEqual([...TEXTS, "um", "dois", "três"]);
  });

  it("a trim on the timeline shows in the text as struck words", async () => {
    await page.evaluate(() => {
      const st = window.chrisCut.store;
      const p = structuredClone(st.project);
      const c = p.clips.find((x) => x.asset === "fala" && x.start === 0)!;
      c.out = 4;
      for (const o of p.clips) if (o.asset === "outra") o.start = 4;
      st.apply(p);
    });
    await expect.poll(struck).toEqual(["de", "edição", "é", "muito", "fácil"]);
    await page.keyboard.press("Control+z");
    await expect.poll(struck).toEqual([]);
  });

  it("dragging a selection onto another word moves the sentence", async () => {
    await select("Olá", "pessoal");
    const from = (await word("Olá").boundingBox())!;
    const to = (await word("fácil").boundingBox())!;
    await page.mouse.move(from.x + 4, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width - 3, to.y + to.height / 2, { steps: 8 });
    expect(await page.locator(".script-text .w.drop-after").count()).toBe(1);
    await page.mouse.up();
    await expect.poll(played).toEqual([...TEXTS.slice(2), "Olá", "pessoal", "um", "dois", "três"]);
    await page.keyboard.press("Control+z");
    await expect.poll(played).toEqual([...TEXTS, "um", "dois", "três"]);
  });

  it("Ctrl + click picks words apart from each other: delete them at once, or move them together", async () => {
    await word("Olá").click();
    await word("hoje").click({ modifiers: ["Control"] });
    await word("edição").click({ modifiers: ["Control"] });
    await word("fácil").click({ modifiers: ["Control"] });
    expect(await page.locator(".script-text .w.sel").allTextContents()).toEqual(["hoje", "edição", "fácil"]);
    // Ctrl + click again takes one out.
    await word("fácil").click({ modifiers: ["Control"] });
    expect(await page.locator(".script-text .w.sel").allTextContents()).toEqual(["hoje", "edição"]);
    await page.keyboard.press("Delete");
    await expect.poll(played).toEqual(TEXTS.filter((w) => w !== "hoje" && w !== "edição").concat(["um", "dois", "três"]));
    await page.keyboard.press("Control+z");
    await expect.poll(played).toEqual([...TEXTS, "um", "dois", "três"]);
    // Pick two, drag them after "fácil": they go there together, in their order.
    await word("Olá").click({ modifiers: ["Control"] });
    await word("vamos").click({ modifiers: ["Control"] });
    const from = (await word("vamos").boundingBox())!;
    const to = (await word("fácil").boundingBox())!;
    await page.mouse.move(from.x + 4, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width - 3, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(played).toEqual(["pessoal", "hoje", ...TEXTS.slice(4), "Olá", "vamos", "um", "dois", "três"]);
    await page.keyboard.press("Control+z");
    await expect.poll(played).toEqual([...TEXTS, "um", "dois", "três"]);
  });

  it("copies and pastes words before the cursor", async () => {
    await select("muito", "fácil");
    await page.keyboard.press("Control+c");
    await word("Olá").click();
    await page.keyboard.press("Control+v");
    await expect.poll(played).toEqual(["muito", "fácil", ...TEXTS, "um", "dois", "três"]);
    await page.keyboard.press("Control+z");
    await expect.poll(played).toEqual([...TEXTS, "um", "dois", "três"]);
  });

  it("finds words (accents ignored) and jumps to them", async () => {
    await page.evaluate(() => window.chrisCut.seek(0));
    await word("Olá").click();
    await page.keyboard.press("Control+f");
    expect(await page.locator(".script-find").isVisible()).toBe(true);
    await page.locator(".script-find").fill("edicao");
    await expect.poll(() => page.locator(".script-count").textContent()).toBe(t("script.findCount", { i: 1, n: 1 }));
    expect(await page.locator(".script-text .w.hit.cur").textContent()).toBe("edição");
    await page.locator(".script-find").press("Enter");
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(5.5, 1);
    await page.locator(".script-find").fill("nada disso");
    expect(await page.locator(".script-count").textContent()).toBe(t("script.findNone"));
    await page.locator(".script-find").press("Escape");
    expect(await page.locator(".script-findbar").isVisible()).toBe(false);
  });

  it("find and replace corrects the text everywhere, never the cut", async () => {
    const before = await project();
    await word("Olá").click();
    await page.keyboard.press("Control+h");
    await page.locator(".script-find").fill("edicao");
    await page.locator(".script-replace-in").fill("Edição");
    expect(await page.locator('[data-act="text-replace-all"]').textContent()).toBe(t("texto.replaceAll.one", { n: 1 }));
    await page.locator('[data-act="text-replace-all"]').click();
    await expect.poll(() => page.locator(".script-text .w.edited").allTextContents()).toEqual(["Edição"]);
    const after = await project();
    expect(after.assets.find((a) => a.id === "fala")!.transcriptEdits).toEqual({ text: { "6": "Edição" } });
    expect(after.clips).toEqual(before.clips);
    await page.locator(".script-find").press("Escape");
    await page.keyboard.press("Control+z");
    await expect.poll(() => page.locator(".script-text .w.edited").count()).toBe(0);
  });

  it("a double click on a word opens it for correcting (as Fix word); Tab goes to the next one; the cut and the captions' timing stay", async () => {
    // Captions from the text first: the correction shows in them.
    await makeCaptions();
    await expect.poll(async () => (await project()).subtitles.items.filter((it) => it.clip === "c1").length).toBeGreaterThan(0);
    const before = await project();
    await word("muito").dblclick();
    const input = page.locator(".script-edit");
    await expect.poll(() => input.inputValue()).toBe("muito");
    await input.fill("bem");
    await input.press("Tab");
    // On to "fácil", corrected too.
    await expect.poll(() => page.locator(".script-edit").inputValue()).toBe("fácil");
    await page.locator(".script-edit").fill("fácil!");
    await page.locator(".script-edit").press("Enter");
    await expect.poll(() => page.locator(".script-text .w.edited").allTextContents()).toEqual(["bem", "fácil!"]);
    const after = await project();
    expect(after.assets.find((a) => a.id === "fala")!.transcriptEdits?.text).toEqual({ "8": "bem", "9": "fácil!" });
    expect(after.clips).toEqual(before.clips);
    const words = after.subtitles.items.filter((it) => it.clip === "c1").flatMap((it) => it.words ?? []);
    expect(words.map((w) => w.text)).toContain("bem");
    expect(after.subtitles.items.map((it) => [it.start, it.end])).toEqual(before.subtitles.items.map((it) => [it.start, it.end]));
    expect(after.subtitles.items.map((it) => it.text).join(" ")).toContain("bem fácil!");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await project()).subtitles.items.length).toBe(0);
  });

  it("a correction draws only that word again (the others stay the same elements); the field has its own layout and widens a few letters at a time", async () => {
    await page.evaluate(() => {
      const w = [...document.querySelectorAll<HTMLElement>(".script-text .w")];
      (window as unknown as { keep: HTMLElement[] }).keep = ["Olá", "hoje", "vamos", "um"].map((x) => w.find((e) => e.textContent === x)!);
    });
    await word("pessoal").dblclick();
    const input = page.locator(".script-edit");
    await expect.poll(() => input.isVisible()).toBe(true);
    // A key typed lays out only the field (not the whole text), and its width does not follow every letter.
    expect(await input.evaluate((e) => getComputedStyle(e).contain)).toBe("strict");
    const width = await input.evaluate((e) => (e as HTMLElement).style.width);
    await input.press("End");
    await page.keyboard.type("s");
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));
    expect(await input.inputValue()).toBe("pessoals");
    expect(await input.evaluate((e) => (e as HTMLElement).style.width)).toBe(width);
    await input.fill("pessoas");
    await input.press("Enter");
    await expect.poll(() => page.locator(".script-text .w.edited").allTextContents()).toEqual(["pessoas"]);
    expect(await page.evaluate(() => (window as unknown as { keep: HTMLElement[] }).keep.map((e) => e.isConnected))).toEqual([true, true, true, true]);
    expect(await page.locator(".script-edit").count()).toBe(0);
    await page.keyboard.press("Control+z");
    await expect.poll(() => page.locator(".script-text .w.edited").count()).toBe(0);
    expect(await played()).toEqual([...TEXTS, "um", "dois", "três"]);
    expect(errors).toEqual([]);
  });

  it("Enter starts a new caption phrase at the cursor (↵); a click on ↵ takes it away", async () => {
    await makeCaptions();
    await expect.poll(async () => (await project()).subtitles.items.length).toBeGreaterThan(0);
    const phrases = async () => (await project()).subtitles.items.map((it) => it.text);
    const before = await phrases();
    const clips = (await project()).clips;
    // A word in the middle of a phrase.
    const mid = before.find((x) => x.includes(" "))!.split(" ")[1];
    await word(mid).click();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await phrases()).some((x) => x.startsWith(mid))).toBe(true);
    expect(await page.locator(".script-br").count()).toBe(1);
    expect((await project()).assets.find((a) => a.id === "fala")!.transcriptEdits).toEqual({ breaks: [TEXTS.indexOf(mid)] });
    expect((await project()).clips).toEqual(clips);
    // Captions made again keep the break.
    await makeCaptions();
    await expect.poll(async () => (await phrases()).some((x) => x.startsWith(mid))).toBe(true);
    await page.locator(".script-br").click();
    await expect.poll(() => page.locator(".script-br").count()).toBe(0);
    expect((await project()).assets.find((a) => a.id === "fala")!.transcriptEdits).toBeUndefined();
    for (let i = 0; i < 4; i++) await page.keyboard.press("Control+z");
    await expect.poll(async () => (await project()).subtitles.items.length).toBe(0);
  });

  it("selects from the keyboard (Shift + arrows, Ctrl + A) like a word processor", async () => {
    await word("hoje").click();
    // The first press takes the word at the cursor, each next one a word more.
    await page.keyboard.press("Shift+ArrowRight");
    expect(await page.locator(".script-text .w.sel").allTextContents()).toEqual(["hoje"]);
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    expect(await page.locator(".script-text .w.sel").allTextContents()).toEqual(["hoje", "vamos", "falar"]);
    await page.keyboard.press("Shift+ArrowLeft");
    expect(await page.locator(".script-text .w.sel").allTextContents()).toEqual(["hoje", "vamos"]);
    await page.keyboard.press("Backspace");
    await expect.poll(struck).toEqual(["hoje", "vamos"]);
    await page.keyboard.press("Control+z");
    await expect.poll(struck).toEqual([]);
    await word("Olá").click();
    await page.keyboard.press("Control+a");
    expect(await page.locator(".script-text .w.sel").count()).toBe(await page.locator(".script-text .w").count());
    // Ctrl+A in the text does not select the timeline's clips.
    expect(await page.evaluate(() => window.chrisCut.state().selection)).toBeFalsy();
    await page.keyboard.press("Escape");
    expect(await page.locator(".script-text .w.sel").count()).toBe(0);
  });

  it("a pause chip cuts the silence with a click, and brings it back with another; the threshold sets which show", async () => {
    const chip = () => page.locator(".script-text .w.pause").first();
    expect(await chip().textContent()).toBe("2.1 s");
    await chip().click();
    await expect.poll(falaClips).toBe(2);
    expect(await page.locator(".script-text .w.pause.cut").count()).toBe(1);
    await page.locator(".script-text .w.pause.cut").click();
    await expect.poll(falaClips).toBe(1);
    // Pauses over 2.5 s only: the 2.1 s one goes; "cut all" takes the rest.
    await page.locator('[data-act="text-pauses"]').click();
    const field = popPause();
    // The popover's label is one line whatever its length (it wrapped in two with the inspector's 92 px).
    const label = page.locator(".script-pop.te-pause-pop .f > span").first();
    const oneLine = await label.evaluate((el) => el.getBoundingClientRect().height);
    await label.evaluate((el) => (el.textContent = "Pausas de más de tanto"));
    expect(await label.evaluate((el) => el.getBoundingClientRect().height)).toBe(oneLine);
    await field.click();
    await field.fill("2.5");
    await field.press("Enter");
    await expect.poll(() => page.locator(".script-text .w.pause").count()).toBe(1);
    expect(await page.locator('[data-act="text-cut-pauses"]').textContent()).toBe(t("texto.cutPauses.one", { n: 1 }));
    await page.locator('[data-act="text-cut-pauses"]').click();
    // The last one is the clip's tail: the clip gets shorter.
    await expect.poll(async () => (await project()).clips.find((c) => c.id === "c1")!.out).toBeLessThan(9);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await project()).clips.find((c) => c.id === "c1")!.out).toBe(10);
    await page.evaluate(() => localStorage.removeItem("chrisCut.textPause"));
    await page.locator('[data-act="text-pauses"]').click();
    await popPause().click();
    await popPause().fill("1");
    await popPause().press("Enter");
    await page.locator("#textMode .tm-col-title").click(); // closes the popover, inside Text mode
    await expect
      .poll(() => page.locator(".script-text .w.pause").evaluateAll((els) => els.map((e) => e.className + ":" + e.textContent).join("|")))
      .toBe("w pause:2.1 s|w pause:2.6 s");
  });

  it("an edit redraws only what changed: the other words stay the same elements (quick on long videos)", async () => {
    await page.evaluate(() => {
      const w = [...document.querySelectorAll<HTMLElement>(".script-text .w")];
      (window as unknown as { keep: HTMLElement[] }).keep = [w.find((e) => e.textContent === "um")!, w.find((e) => e.textContent === "Olá")!];
    });
    await select("muito", "fácil");
    await page.keyboard.press("Delete");
    await expect.poll(struck).toEqual(["muito", "fácil"]);
    // "um" is another clip's (kept); "Olá" is in the clip that was cut, which is drawn again.
    expect(await page.evaluate(() => (window as unknown as { keep: HTMLElement[] }).keep.map((e) => e.isConnected))).toEqual([true, false]);
    await page.keyboard.press("Control+z");
    await expect.poll(played).toEqual([...TEXTS, "um", "dois", "três"]);
    expect(await page.locator(".script-text .w.cut").count()).toBe(0);
  });

  it("dragging a file's tag moves its whole paragraph before another one", async () => {
    const tags = page.locator("section.script-block:not(.pending) .script-tag");
    const from = (await tags.nth(1).boundingBox())!;
    const target = (await page.locator("section.script-block").first().boundingBox())!;
    expect(await tags.count()).toBe(2);
    await page.mouse.move(from.x + 10, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + 40, target.y + 6, { steps: 8 });
    // The paragraph it would go before is marked.
    expect(await page.locator("section.script-block").first().getAttribute("class")).toContain("drop-above");
    await page.mouse.up();
    await expect.poll(() => page.locator("section.script-block:not(.pending) .script-file").allTextContents()).toEqual(["outra.mp4", "fala.mp4"]);
    const p = await project();
    expect(p.clips.find((c) => c.id === "c2")!.start).toBe(0);
    expect(p.clips.find((c) => c.id === "c1")!.start).toBe(2);
    expect(p.clips.find((c) => c.id === "m")!.start).toBe(0); // the music across it stays
    await page.keyboard.press("Control+z");
    await expect.poll(() => page.locator("section.script-block:not(.pending) .script-file").allTextContents()).toEqual(["fala.mp4", "outra.mp4"]);
    // A click on a tag goes to the paragraph's start.
    await tags.nth(1).click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(10, 1);
  });

  it("follows the playhead while playing", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.4));
    await page.evaluate(() => window.chrisCut.engine.play());
    await expect.poll(() => page.locator(".script-text .w.now").textContent()).toBe("pessoal");
    await page.evaluate(() => window.chrisCut.engine.pause());
  });

  it("is easy to come back to: T, the clip's menu (at its words) and its place remembered", async () => {
    await word("muito").click();
    // Finish closes Text mode: the editor is back as it was.
    await closeTextMode(page);
    await expect.poll(() => page.locator("#textMode").isVisible()).toBe(false);
    expect(await page.locator("#captionBar").isVisible()).toBe(false);
    expect(await page.locator(".center #stage #preview").isVisible()).toBe(true);
    expect(await page.locator("#inspector").isVisible()).toBe(true);
    await page.locator("#timeline").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("t");
    await expect.poll(() => page.locator("#textMode .script").isVisible()).toBe(true);
    // The cursor is where it was.
    expect(await page.locator(".script-text .w.caret").textContent()).toBe("muito");
    // Finish goes back to the timeline; T opens it again.
    await closeTextMode(page);
    await expect.poll(() => page.locator("#library").isVisible()).toBe(true);
    expect(await page.locator("#textMode").isVisible()).toBe(false);
    // Right click on the second clip › Edit transcript: the screen opens at its words.
    await page.locator('[data-clip="c2"]').click({ button: "right" });
    await page.locator(".ctx-menu .ctx-item", { hasText: t("timeline.editTranscript") }).click();
    await expect.poll(() => page.locator(".script-text .w.caret").textContent()).toBe("um");
  });

  it("Delete with the panel focused but nothing selected does not touch the timeline", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "m" }));
    await page.locator(".script-body").click({ position: { x: 5, y: 5 } });
    expect(await page.evaluate(() => document.activeElement?.closest(".script") !== null)).toBe(true);
    await page.keyboard.press("Delete");
    expect((await project()).clips.some((c) => c.id === "m")).toBe(true);
    expect(errors).toEqual([]);
  });
});

describe("deleting the first words of a clip with captions", () => {
  it("selecting the first sentence and pressing Delete cuts it: struck through, the video shorter, the clip still at 0", async () => {
    await makeCaptions();
    await expect.poll(async () => (await project()).subtitles.items.filter((it) => it.clip === "c1").length).toBeGreaterThan(0);
    // The end of the speech track (the music under it keeps the project's length).
    const speechEnd = async () => Math.max(...(await project()).clips.filter((c) => c.track === "v1").map((c) => c.start + (c.out! - c.in)));
    const end = await speechEnd();
    const first = ["Olá", "pessoal", "hoje", "vamos", "falar"];
    await select("Olá", "falar");
    expect(await page.locator(".script-text .w.sel").allTextContents()).toEqual(first);
    await page.keyboard.press("Delete");
    await expect.poll(struck).toEqual(first);
    expect(await played()).toEqual([...TEXTS.slice(5), "um", "dois", "três"]);
    await expect.poll(speechEnd).toBeLessThan(end - 1);
    const p = await project();
    expect(p.clips.find((c) => c.id === "c1")!.start).toBe(0);
    const ids = new Set(p.clips.map((c) => c.id));
    expect(p.subtitles.items.length).toBeGreaterThan(0);
    for (const it of p.subtitles.items) expect(ids.has(it.clip!)).toBe(true);
    expect(p.subtitles.items.flatMap((it) => it.words ?? []).map((w) => w.text)).not.toContain("Olá");
    // One undo brings the words back; another takes the captions away.
    await page.keyboard.press("Control+z");
    await expect.poll(struck).toEqual([]);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await project()).subtitles.items.length).toBe(0);
    expect(errors).toEqual([]);
  });

  it("an edit that cannot be applied changes nothing and says so (the store returns false, never throws)", async () => {
    const before = await project();
    // The store catches an exception of its own checks and returns false.
    const applied = await page.evaluate(() => {
      const st = window.chrisCut.store;
      const p = structuredClone(st.project);
      Object.defineProperty(p.subtitles, "items", { get: () => { throw new Error("broken"); } });
      return st.apply(p);
    });
    expect(applied).toBe(false);
    expect(await project()).toEqual(before);
    // The Text screen tells the person when the store refuses an edit.
    await page.evaluate(() => {
      const st = window.chrisCut.store as unknown as { apply: (p: unknown) => boolean; realApply?: unknown };
      st.realApply = st.apply;
      st.apply = () => false;
    });
    await select("hoje", "vamos");
    await page.keyboard.press("Delete");
    await expect.poll(() => page.locator("#message .message-text").textContent()).toBe(t("script.editFailed"));
    expect(await page.locator("#message").getAttribute("class")).toContain("error");
    await page.evaluate(() => {
      const st = window.chrisCut.store as unknown as { apply: unknown; realApply?: unknown };
      st.apply = st.realApply;
      delete st.realApply;
    });
    // The content is the same (the playhead moved to the words, that is all).
    const after = await project();
    expect({ ...after, editor: null }).toEqual({ ...before, editor: null });
    expect(await struck()).toEqual([]);
    expect(errors).toEqual([]);
  });

  /** The end of the speech track (the music under it keeps the project's length). */
  const speechEnd = async () => Math.max(...(await project()).clips.filter((c) => c.track === "v1").map((c) => c.start + (c.out! - c.in)));
  /** Drags over the struck words (selects them). */
  const selectStruck = async () => {
    const cut = page.locator(".script-text .w.cut:not(.pause)");
    const a = (await cut.first().boundingBox())!;
    const b = (await cut.last().boundingBox())!;
    await page.mouse.move(a.x + 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 5 });
    await page.mouse.up();
  };

  it("the first sentence of a clip with no transcription insert id (a whole file): struck, the video shorter, Restore brings it back", async () => {
    const before = await project();
    await page.evaluate(() => {
      const st = window.chrisCut.store;
      const p = structuredClone(st.project);
      delete p.clips.find((c) => c.id === "c1")!.transcript;
      st.apply(p);
    });
    await expect.poll(async () => (await project()).clips.find((c) => c.id === "c1")!.transcript).toBeUndefined();
    const end = await speechEnd();
    await select("Olá", "pessoal");
    expect(await page.locator(".script-text .w.sel").allTextContents()).toEqual(["Olá", "pessoal"]);
    await page.keyboard.press("Delete");
    await expect.poll(struck).toEqual(["Olá", "pessoal"]);
    expect(await played()).toEqual([...TEXTS.slice(2), "um", "dois", "três"]);
    await expect.poll(speechEnd).toBeLessThan(end - 0.8);
    expect((await project()).clips.find((c) => c.id === "c1")!.start).toBe(0);
    // Selected and Restore: the words play again, the video as long as before.
    await selectStruck();
    await page.locator('[data-act="script-restore"]').click();
    await expect.poll(struck).toEqual([]);
    expect(await played()).toEqual([...TEXTS, "um", "dois", "três"]);
    expect(await speechEnd()).toBeCloseTo(end, 1);
    // Restore, delete and the first change: three undo steps back to the start.
    for (let i = 0; i < 3; i++) await page.keyboard.press("Control+z");
    await expect.poll(async () => ({ ...(await project()), editor: null })).toEqual({ ...before, editor: null });
    expect(errors).toEqual([]);
  });

  it("the first words of a clip that plays only part of its file: cut, and the rest of the file never shows as struck", async () => {
    // c2 plays “um dois três” of outra.mp4, which goes on with “quatro cinco”.
    const before = await project();
    const end = await speechEnd();
    await select("um", "dois");
    expect(await page.locator(".script-text .w.sel").allTextContents()).toEqual(["um", "dois"]);
    await page.keyboard.press("Delete");
    await expect.poll(played).toEqual([...TEXTS, "três"]);
    await expect.poll(speechEnd).toBeLessThan(end - 0.8);
    // Nothing of the file listed as cut: not the deleted words, not the words the clip never played.
    expect(await struck()).toEqual([]);
    expect(await page.locator(".script-text .w.cut").count()).toBe(0);
    const p = await project();
    expect(p.clips.filter((c) => c.asset === "outra").every((c) => !c.transcript)).toBe(true);
    expect(p.clips.find((c) => c.id === "c2")!.start).toBe(10);
    await page.keyboard.press("Control+z");
    await expect.poll(played).toEqual([...TEXTS, "um", "dois", "três"]);
    expect({ ...(await project()), editor: null }).toEqual({ ...before, editor: null });
    expect(errors).toEqual([]);
  });
});

describe("the editor's toolbars (E1.1, E1.2) and views", () => {
  const ROW1 = ["text-tab", "text-tab", "view-clean", "view-spoken", "text-find", "text-pauses", "cut-suggest", "cut-fit", "cut-hide", "cut-keywords", "text-translate", "text-more"];
  /** The editor's two tabs (the switch at the left of the toolbar row): 3 the text (Cut), 5 the captions. */
  const step = async (n: 3 | 5) => {
    const tab = n === 3 ? "cut" : "captions";
    await page.locator(`[data-act=text-tab][data-tab="${tab}"]`).click();
    await expect.poll(() => page.locator(`[data-act=text-tab][data-tab="${tab}"]`).getAttribute("aria-checked")).toBe("true");
  };
  const ROW2 = ["sel-listen", "script-delete", "script-restore", "script-copy", "script-cutsel", "script-paste", "text-correct"];
  const acts = (sel: string) => page.locator(sel).evaluateAll((els) => els.map((e) => e.getAttribute("data-act")));
  /** Whether the button's icon is that icon of icons.ts. */
  const hasIcon = (act: string, name: string, size = 14) =>
    page.evaluate(
      ([a, svg]) => {
        const s = document.createElement("span");
        s.innerHTML = svg;
        return document.querySelector(`.te-tools [data-act="${a}"] .ii`)?.innerHTML === s.innerHTML;
      },
      [act, icon(name, size)],
    );
  const prefs = () => page.evaluate(() => JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}") as { view?: string; pauseCut?: number });
  /** The word a toolbar button shows (its label span). */
  const wordOf = (act: string) => page.locator(`.te-tools [data-act="${act}"]`).evaluate((b) => b.querySelector(":scope > span:not(.ii)")?.textContent ?? "");
  const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  it("the two rows sit in the shell's bar with their data-act and icons (trash removes, scissors cut to move)", async () => {
    await openTextMode(page);
    // A click on a word: the cursor there, nothing selected.
    await word("Olá").click();
    expect(await page.locator(".script-text .w.sel").count()).toBe(0);
    expect(await page.locator("#textMode .tm-bar.tools .te-tools").isVisible()).toBe(true);
    expect(await acts(".te-row1 [data-act]")).toEqual(ROW1);
    // The cuts have no toolbar button nor side tab: their panel is above the text.
    expect(await page.locator('[data-act="text-suggestions"]').count()).toBe(0);
    expect(await page.locator('.tm-assist [data-act="side-tab"]').count()).toBe(0);
    expect(await panel().isVisible()).toBe(true);
    expect(await acts(".te-selrow [data-act]")).toEqual(ROW2);
    // E1.1: every button with its icon and its word (the views are words only).
    const row1: [string, string | null, string][] = [
      ["view-clean", null, t("script.viewClean")],
      ["view-spoken", null, t("script.viewSpoken")],
      ["text-find", "search", t("script.findBtn")],
      ["text-translate", "globe", t("textCaptions.translate")],
      ["text-more", "chevronDown", t("script.more")],
    ];
    for (const [act, name, label] of row1) {
      if (name) expect(await hasIcon(act, name), act).toBe(true);
      expect(await wordOf(act), act).toBe(label);
    }
    expect(await hasIcon("text-pauses", "pause")).toBe(true);
    // "Cut pauses > N s", N the remembered threshold.
    expect(await wordOf("text-pauses")).toMatch(new RegExp(`^${escapeRe(t("script.cutPausesOver", { n: "@" })).replace("@", "[\\d.,]+")}$`));
    expect(await page.locator(".te-row1 .te-length").textContent()).toMatch(new RegExp(`^${escapeRe(t("script.length"))} \\d+:\\d\\d$`));
    // E1.2: icons only (no text on the row, no "Ask the AI": the assistant is beside it); the name, what it does and the key in the tooltip.
    expect(await page.locator(".te-selrow").textContent()).toBe("");
    const row2: [string, string, string][] = [
      ["sel-listen", "play", t("script.listen")],
      ["script-delete", "trash", t("script.remove")],
      ["script-restore", "restore", t("script.restore")],
      ["script-copy", "copy", t("script.copy")],
      ["script-cutsel", "razor", t("script.cutToMove")],
      ["script-paste", "paste", t("script.pasteHere")],
      ["text-correct", "pencil", t("script.fixWord")],
    ];
    for (const [act, name, label] of row2) {
      expect(await hasIcon(act, name, 16), act).toBe(true);
      const b = page.locator(`.te-selrow [data-act="${act}"]`);
      expect(await b.getAttribute("aria-label"), act).toBe(label);
      expect((await b.getAttribute("data-tip"))!.split("\n")[0], act).toBe(label);
    }
    expect(await page.locator('.te-selrow [data-act="script-delete"]').getAttribute("data-key")).toBe("Del");
    expect(await page.locator('.te-selrow [data-act="text-correct"]').getAttribute("data-key")).toBe("F2");
    // The Captions tab: Find in the same row, no style button (the look is a tool of More actions); back to the text.
    await step(5);
    expect(await page.locator('.te-row1 [data-act="text-find"]').count()).toBe(1);
    for (const a of ["tab-cut", "tab-captions", "cap-style"]) expect(await page.locator(`[data-act="${a}"]`).count(), a).toBe(0);
    await step(3);
    await page.locator(".script-text .w").first().waitFor({ state: "visible" });
    // Nothing selected: the selection's actions are there, disabled.
    for (const a of ["sel-listen", "script-delete", "script-restore", "script-copy", "script-cutsel", "text-correct"])
      expect(await page.locator(`.te-selrow [data-act="${a}"]`).isDisabled()).toBe(true);
  });

  it("the Cut tab's tools are in view, icons only (Suggest cuts, Fit, Hide the cuts, Key words); Hide the cuts is on by default", async () => {
    const tools: [string, string, string][] = [
      ["cut-suggest", "wand", t("textMore.cuts")],
      ["cut-fit", "stopwatch", t("textMore.fit")],
      ["cut-hide", "zoomIn", t("textMore.jumps")],
      ["cut-keywords", "star", t("textMore.keywords")],
    ];
    expect(await page.locator(".te-tools-cut").textContent()).toBe("");
    for (const [act, , label] of tools) {
      const b = page.locator(`.te-row1 [data-act="${act}"]`);
      expect(await b.getAttribute("aria-label"), act).toBe(label);
      expect((await b.getAttribute("data-tip"))!.split("\n")[0], act).toBe(label);
    }
    expect(t("textMore.jumps")).toBe("Hide the cuts");
    const hide = page.locator('.te-row1 [data-act="cut-hide"]');
    // These tests turned it off; with the preference unset (the default) a project with no cut shows it on.
    expect(await hide.getAttribute("aria-pressed")).toBe("false");
    const keep = await page.evaluate(() => localStorage.getItem("chrisCut.textPrefs"));
    await page.evaluate(() => {
      const p = JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}");
      delete p.jumpZoom;
      localStorage.setItem("chrisCut.textPrefs", JSON.stringify(p));
    });
    await step(5);
    await step(3);
    await expect.poll(() => hide.getAttribute("aria-pressed")).toBe("true");
    // The first cut made by text gets the alternating zoom in the same undo step.
    const before = await project();
    await select("hoje", "vamos");
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await project()).clips.some((c) => c.autoZoom)).toBe(true);
    await expect.poll(() => hide.getAttribute("aria-pressed")).toBe("true");
    // Turned off: the zoom goes (one undo step) and the next cuts follow.
    await hide.click();
    await expect.poll(async () => (await project()).clips.some((c) => c.autoZoom)).toBe(false);
    expect(await hide.getAttribute("aria-pressed")).toBe("false");
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem("chrisCut.textPrefs")))!).jumpZoom).toBe(false);
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips.some((c) => c.autoZoom)).toBe(true);
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips).toEqual(before.clips);
    await page.evaluate((k) => localStorage.setItem("chrisCut.textPrefs", k ?? "{}"), keep);
    await step(5);
    await step(3);
    await page.locator(".script-text .w").first().waitFor({ state: "visible" });
  });

  it("the selection row never changes height or order; the floating bar has two buttons; the timeline shows the selection", async () => {
    const row = page.locator(".te-selrow");
    const h0 = (await row.boundingBox())!.height;
    await select("hoje", "vamos");
    expect((await row.boundingBox())!.height).toBe(h0);
    expect(await acts(".te-selrow [data-act]")).toEqual(ROW2);
    for (const a of ["sel-listen", "script-delete", "script-copy", "script-cutsel"]) expect(await page.locator(`.te-selrow [data-act="${a}"]`).isEnabled()).toBe(true);
    // Restore only with struck words in the selection.
    expect(await page.locator('.te-selrow [data-act="script-restore"]').isDisabled()).toBe(true);
    expect(await page.locator(".script-sel").isVisible()).toBe(true);
    expect(await acts(".script-sel [data-act]")).toEqual(["sel-float-delete", "sel-float-listen"]);
    await expect.poll(() => page.locator("#textMode .tt-sel").isVisible()).toBe(true);
    // The row's Remove from the video is the same edit as Delete.
    await page.locator('.te-selrow [data-act="script-delete"]').click();
    await expect.poll(struck).toEqual(["hoje", "vamos"]);
    expect((await row.boundingBox())!.height).toBe(h0);
    await page.keyboard.press("Control+z");
    await expect.poll(struck).toEqual([]);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator("#textMode .tt-sel").isVisible()).toBe(false);
    expect(await page.locator(".script-sel").isVisible()).toBe(false);
  });

  it("plain click and drag selects across paragraphs with the I-beam cursor, no modifier key", async () => {
    expect(await word("fácil").evaluate((e) => getComputedStyle(e).cursor)).toBe("text");
    expect(await page.locator(".script-body").evaluate((e) => getComputedStyle(e).cursor)).toBe("text");
    // From the last word of fala.mp4 to the second word of outra.mp4 (another paragraph).
    await select("fácil", "dois");
    const sel = await page.locator(".script-text .w.sel:not(.pause)").allTextContents();
    expect(sel).toEqual(["fácil", "um", "dois"]);
    expect(await page.locator('.te-selrow [data-act="script-delete"]').isEnabled()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await page.locator(".script-text .w.sel").count()).toBe(0);
  });

  it("a drag past a line's end, into the blank or below the text selects up to the nearest word; it can start in the blank; a click there only clears", async () => {
    const sel = () => page.locator(".script-text .w.sel:not(.pause)").allTextContents();
    const center = async (w: string) => {
      const r = (await word(w).boundingBox())!;
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, right: r.x + r.width };
    };
    const body = (await page.locator(".script-body").boundingBox())!;
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();
    };
    const fala = ["hoje", "vamos", "falar", "de", "edição", "é", "muito", "fácil"];
    // From "hoje" to the blank right of "fácil", the last word of its paragraph.
    const f = await center("fácil");
    const blank = { x: Math.min(body.x + body.width - 30, f.right + 120), y: f.y };
    await drag(await center("hoje"), blank);
    expect(await sel()).toEqual(fala);
    await page.keyboard.press("Escape");
    // Started in that blank, back to "hoje": the same words.
    await drag(blank, await center("hoje"));
    expect(await sel()).toEqual(fala);
    // From "um" to below the whole text: every word to the end, struck ones too.
    const last = (await page.locator(".script-text .w:not(.pause)").last().textContent())!;
    await drag(await center("um"), { x: body.x + body.width / 2, y: body.y + body.height - 6 });
    const all = await sel();
    expect(all[0]).toBe("um");
    expect(all.at(-1)).toBe(last);
    // A click in the blank: the selection goes, the playhead stays.
    const at = await page.evaluate(() => window.chrisCut.state().time);
    await page.mouse.click(blank.x, blank.y);
    expect(await page.locator(".script-text .w.sel").count()).toBe(0);
    expect(await page.evaluate(() => window.chrisCut.state().time)).toBe(at);
  });

  it("As spoken changes only how the text is drawn: the project stays the same; the view is remembered", async () => {
    const before = await project();
    await page.locator('[data-act="view-spoken"]').click();
    expect(await page.locator(".script.texto").getAttribute("class")).toContain("view-spoken");
    expect(await page.locator('[data-act="view-spoken"]').getAttribute("aria-pressed")).toBe("true");
    expect((await prefs()).view).toBe("spoken");
    expect(await played()).toEqual([...TEXTS, "um", "dois", "três"]);
    expect(await project()).toEqual(before);
    await page.locator('[data-act="view-clean"]').click();
    expect((await prefs()).view).toBe("clean");
    expect(await project()).toEqual(before);
  });

  it("the pause popover opens at the saved threshold and saves every change, typed or picked from its list (D1)", async () => {
    const was = (await prefs()).pauseCut;
    await page.evaluate(() => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: 4 })));
    await page.locator('[data-act="text-pauses"]').click();
    const field = popPause();
    // Just the number, in the interface's number format.
    expect(await field.inputValue()).toBe(fmtNumber(4));
    // Typing does not save on every key: the value is kept when the field is left or Enter is pressed.
    await field.click();
    await field.fill("3");
    expect((await prefs()).pauseCut).toBe(4);
    await field.press("Enter");
    await expect.poll(async () => (await prefs()).pauseCut).toBe(3);
    await page.locator("#textMode .tm-col-title").click();
    expect(await page.locator('[data-act="text-pauses"]').textContent()).toBe(t("script.cutPausesOver", { n: "3" }));
    // The list: the nine values, the current one among them; picking one saves it.
    await page.locator('[data-act="text-pauses"]').click();
    await page.locator('.script-pop.te-pause-pop [data-act="text-pause-min"] .pc-open').click();
    await page.locator(".ctx-menu.pc-menu").waitFor({ state: "visible" });
    expect(await page.locator(".ctx-menu.pc-menu .ctx-item").allTextContents()).toEqual([0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10].map((v) => `> ${fmtNumber(v, { maximumFractionDigits: 2 })} s`));
    await pauseChoice(2).click();
    await expect.poll(async () => (await prefs()).pauseCut).toBe(2);
    await page.locator("#textMode .tm-col-title").click();
    await expect.poll(() => page.locator('[data-act="text-pauses"]').textContent()).toBe(t("script.cutPausesOver", { n: "2" }));
    await page.evaluate((v) => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: v })), was ?? 1);
    expect(errors).toEqual([]);
  });

  it("the cuts panel above the text: switches per kind, cut i of N, the length after, Remove N in one undo (E1.5)", async () => {
    // Pauses over 2 s are proposed: the 2.1 s and the 2.6 s.
    await page.evaluate(() => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: 2 })));
    await page.locator('[data-act="text-pauses"]').click();
    await page.locator("#textMode .tm-col-title").click();
    await expect.poll(() => page.locator(".script-text .w.pause[data-sug=pausa]").count()).toBe(2);
    // The panel is always there on the Cut tab, above the text: no toolbar button, no side tab.
    expect(await panel().isVisible()).toBe(true);
    expect(await page.locator('[data-act="text-suggestions"]').count()).toBe(0);
    const [panelBox, bodyBox] = [(await panel().boundingBox())!, (await page.locator(".script-body").boundingBox())!];
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(bodyBox.y + 1);
    const before = await project();
    expect(await page.locator(".te-sug-kind[data-act=sug-kind][data-kind]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.kind))).toEqual(["pausa", "hesitacao", "som", "repeticao", "erro", "fora"]);
    for (const part of ["input.te-switch", ".te-sug-name", ".te-sug-count"]) expect(await page.locator(`.te-sug-kind[data-kind] ${part}`).count(), part).toBe(6);
    const sw = page.locator('.te-sug-kind[data-kind="pausa"] input.te-switch');
    const apply = page.locator('[data-act="sug-apply"]');
    // No review from the journey: the pauses start off (dotted, they stay) until the Pauses switch is turned on.
    expect(await sw.isChecked()).toBe(false);
    expect(await page.locator('.script-text .w.pause[data-sug-on="0"]').count()).toBe(2);
    expect(await page.locator('.te-sug-kind[data-kind="pausa"] .te-sug-count').textContent()).toBe(t("script.kindStays", { n: 2 }));
    expect(await apply.isDisabled()).toBe(true);
    expect(await page.locator(".te-sug-len").isVisible()).toBe(false);
    // Nothing struck: the green Finish only leaves.
    expect(await nextWhat()).toBe("");
    expect(await page.locator(".tm-steps").count()).toBe(0);
    expect(await cutOf()).toBe(t("script.cutOf", { i: 1, n: 2 }));
    await page.locator('[data-act="sug-next"]').click();
    expect(await cutOf()).toBe(t("script.cutOf", { i: 2, n: 2 }));
    await page.locator('[data-act="sug-prev"]').click();
    expect(await cutOf()).toBe(t("script.cutOf", { i: 1, n: 2 }));
    // The switch on: what will go is struck in the text, the length after shows, and the next button says what it applies.
    await sw.check();
    await expect.poll(() => page.locator('.script-text .w.pause[data-sug-on="1"]').count()).toBe(2);
    expect(await apply.textContent()).toBe(tn("script.removeN", 2));
    expect(await page.locator(".te-sug-len").textContent()).toMatch(/^\d+:\d\d → \d+:\d\d$/);
    expect(await nextWhat()).toBe(tn("textCuts.applies", 2));
    // Off again: those stay (dotted) and Remove has nothing to do.
    await sw.uncheck();
    await expect.poll(() => page.locator('.script-text .w.pause[data-sug-on="0"]').count()).toBe(2);
    expect(await apply.isDisabled()).toBe(true);
    await sw.check();
    await expect.poll(() => apply.textContent()).toBe(tn("script.removeN", 2));
    await apply.click();
    await expect.poll(() => page.locator(".script-text .w.pause.cut").count()).toBe(2);
    // Nothing pending: no counter, no Dismiss all, Remove off.
    expect(await page.locator(".script-text .w[data-sug]").count()).toBe(0);
    expect(await cutOf()).toBe("");
    expect(await page.locator('[data-act="sug-dismiss-all"]').isVisible()).toBe(false);
    expect(await apply.isDisabled()).toBe(true);
    // One undo brings both back.
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips).toEqual(before.clips);
    await page.evaluate(() => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: 1 })));
    expect(errors).toEqual([]);
  });

  it("the cursor is the accent bar and moves the playhead; a triple click selects the paragraph", async () => {
    await page.keyboard.press("Escape");
    await word("edição").click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeCloseTo(5.5, 1);
    const caret = page.locator(".script-text .w.caret");
    expect(await caret.allTextContents()).toEqual(["edição"]);
    // Its left edge is a bar in the accent colour.
    const look = await caret.evaluate((el) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--accent)";
      document.body.append(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      return { accent, shadow: getComputedStyle(el).boxShadow };
    });
    expect(look.accent).toBe("rgb(200, 98, 46)");
    expect(look.shadow).toContain(look.accent);
    expect(look.shadow).toMatch(/inset/);
    // Three clicks: every word of that paragraph, nothing of the next file.
    await word("pessoal").click({ clickCount: 3 });
    expect(await page.locator(".script-text .w.sel:not(.pause)").allTextContents()).toEqual(TEXTS);
    expect(await page.locator(".script-text .w.caret").count()).toBe(0);
    await page.keyboard.press("Escape");
    expect(await page.locator(".script-text .w.sel").count()).toBe(0);
  });

  it("a pending cut's popover: Dismiss leaves it in the video, Remove cuts it in one undo; Dismiss all clears the rest", async () => {
    const setPauseCut = (v: number) =>
      page.evaluate((x) => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: x })), v);
    await setPauseCut(2);
    await page.locator('[data-act="text-pauses"]').click();
    await page.locator("#textMode .tm-col-title").click();
    const pending = page.locator(".script-text .w.pause[data-sug=pausa]");
    const dismissAll = page.locator('[data-act="sug-dismiss-all"]');
    await expect.poll(cutOf).toBe(t("script.cutOf", { i: 1, n: 2 }));
    const content = async () => ({ ...(await project()), editor: null });
    const before = await content();
    // The popover of a pending cut: Listen without it, Remove, Dismiss.
    await pending.first().click();
    const pop = page.locator(".te-sugpop");
    await pop.waitFor({ state: "visible" });
    expect(await acts(".te-sugpop [data-act]")).toEqual(["rev-listen", "sug-cut", "sug-dismiss"]);
    await page.locator('.te-sugpop [data-act="sug-dismiss"]').click();
    expect(await pop.count()).toBe(0);
    await expect.poll(() => pending.count()).toBe(1);
    await expect.poll(cutOf).toBe(t("script.cutOf", { i: 1, n: 1 }));
    // Dismissing changes nothing in the project.
    expect(await content()).toEqual(before);
    // Remove: that pause leaves the video now, one undo brings it back.
    await pending.first().click();
    await pop.waitFor({ state: "visible" });
    await page.locator('.te-sugpop [data-act="sug-cut"]').click();
    await expect.poll(() => page.locator(".script-text .w.pause.cut").count()).toBe(1);
    expect(await pop.count()).toBe(0);
    expect(await pending.count()).toBe(0);
    expect(await dismissAll.isVisible()).toBe(false);
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips).toEqual(before.clips);
    // It is pending again (it was removed, not dismissed); Dismiss all in the panel clears it.
    await expect.poll(() => pending.count()).toBe(1);
    await dismissAll.click();
    await expect.poll(() => pending.count()).toBe(0);
    expect(await dismissAll.isVisible()).toBe(false);
    expect(await cutOf()).toBe("");
    expect((await project()).clips).toEqual(before.clips);
    await setPauseCut(1);
    expect(errors).toEqual([]);
  });
});

describe("Clean and As spoken on a take with a filler, a sound and a short pause", () => {
  /** What the view draws (hidden tokens stay in the DOM): words, events and pause pills, in order. */
  const shown = () =>
    page.locator(".script-text .w").evaluateAll((els) => els.filter((e) => e.getClientRects().length > 0).map((e) => (e.textContent ?? "").trim()));
  const setView = async (v: "clean" | "spoken") => {
    await page.locator(`[data-act="view-${v}"]`).click();
    await expect.poll(() => page.locator(".script.texto").getAttribute("class")).toContain(`view-${v}`);
  };

  beforeAll(async () => {
    // Another project in the same folder: "né" (blanked by the tidy-up), "(tosse)" and a 0.6 s pause.
    const w = (id: number, text: string, start: number, end: number, type: "word" | "event" = "word") => ({ id, text, start, end, type });
    const take: Transcript = {
      assetId: "take",
      language: "pt",
      duration: 4,
      model: "test",
      createdAt: "2026-01-01T00:00:00Z",
      words: [w(0, "Olá", 0.1, 0.6), w(1, "né", 0.7, 0.9), w(2, "pessoal", 1.0, 1.4), w(3, "(tosse)", 1.5, 1.9, "event"), w(4, "hoje", 2.0, 2.3), w(5, "vamos", 2.9, 3.2), w(6, "editar.", 3.3, 3.8)],
    };
    // The analysis proposes two cuts (the sound, an off-topic end): the editor must not show them unasked.
    const analysis = {
      display: { 1: "" },
      cuts: [
        { id: "c1", reason: "som", from: 3, to: 3, start: 1.5, end: 1.9, note: "tosse", enabled: true },
        { id: "c2", reason: "fora", from: 5, to: 6, start: 2.9, end: 3.8, note: "fora do assunto", enabled: true },
      ],
      summary: "",
      createdAt: "2026-01-01T00:01:00Z",
    };
    await writeFile(path.join(dir, CACHE_DIR, folderName("transcripts"), "take.json"), JSON.stringify({ transcript: take, analysis }));
    const file = path.join(dir, "Falado.chris");
    await writeFile(
      file,
      JSON.stringify({
        format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
        assets: [{ id: "take", type: "video", path: "media/fala.mp4" }],
        tracks: [{ id: "v1" }],
        clips: [{ id: "t1", asset: "take", track: "v1", start: 0, in: 0, out: 3.9 }],
      }),
    );
    const r = await fetch(srv.url + "/api/project/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file }) });
    expect(r.status).toBe(200);
    await page.reload();
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await openTextMode(page);
    // A busy machine can take long to draw the words; if they never come, say what the screen shows instead.
    await page.waitForFunction(() => document.querySelectorAll('.script-text .w[data-k^="t1:"]').length > 5, null, { timeout: 60_000 }).catch(async (e: Error) => {
      throw new Error(`${e.message}\ntext mode shows: ${(await page.locator("#textMode").innerText()).slice(0, 600)}`);
    });
  });

  it("As spoken shows the filler, the sound and the 0.6 s pause; Clean hides them; the project never changes", async () => {
    await setView("clean");
    const before = await project();
    expect(await shown()).toEqual(["Olá", "pessoal", "hoje", "vamos", "editar."]);
    await setView("spoken");
    expect(await shown()).toEqual(["Olá", "né", "pessoal", "(tosse)", "hoje", "0.6 s", "vamos", "editar."]);
    expect(await project()).toEqual(before);
    await setView("clean");
    expect(await shown()).toEqual(["Olá", "pessoal", "hoje", "vamos", "editar."]);
    expect(await project()).toEqual(before);
  });

  it("proposes no AI cut by itself: only the cuts a review left pending, and it never writes the review", async () => {
    type Hook = { textMode: { journey: { review: unknown[] | null } } };
    const review = () => page.evaluate(() => (window.chrisCut as unknown as Hook).textMode.journey.review);
    await setView("spoken");
    // No review in this visit: the analysis' cuts are not marked nor counted (pauses under the threshold neither).
    expect(await page.locator(".script-text [data-sug]").count()).toBe(0);
    expect(await cutOf()).toBe("");
    expect(await page.locator(".te-sugs-top .te-sug-count").allTextContents()).toEqual(["0", "0", "0", "0", "0", "0"]);
    expect(await page.locator('[data-act="sug-apply"]').isDisabled()).toBe(true);
    expect(await review()).toBeNull();
    // What the journey's review (step 2) leaves: both proposals are pending in the text.
    await page.evaluate(() => {
      const left = [
        { id: "take:c1", kind: "som", keys: ["t1:3"], seconds: 0.4, confident: true, enabled: true },
        { id: "take:c2", kind: "fora", keys: ["t1:5", "t1:6"], seconds: 0.9, confident: true, enabled: true },
      ];
      (window as unknown as { __left: unknown[] }).__left = left;
      (window.chrisCut as unknown as Hook).textMode.journey.review = left;
    });
    await setView("clean");
    await setView("spoken");
    expect(await page.locator(".script-text [data-sug=som]").allTextContents()).toEqual(["(tosse)"]);
    expect(await page.locator(".script-text [data-sug=fora]").allTextContents()).toEqual(["vamos", "editar."]);
    expect(await cutOf()).toBe(t("script.cutOf", { i: 1, n: 2 }));
    // Always in their review look: struck, since both are on.
    expect(await page.locator('.script-text .w[data-sug-on="1"]').allTextContents()).toEqual(["(tosse)", "vamos", "editar."]);
    expect(await page.locator('[data-act="sug-apply"]').textContent()).toBe(tn("script.removeN", 2));
    // The editor reads the review; it does not replace it with a list of its own.
    expect(await page.evaluate(() => (window.chrisCut as unknown as Hook).textMode.journey.review === (window as unknown as { __left: unknown[] }).__left)).toBe(true);
    await page.evaluate(() => ((window.chrisCut as unknown as Hook).textMode.journey.review = null));
    await setView("clean");
    expect(await page.locator(".script-text [data-sug]").count()).toBe(0);
  });

  it("the Pauses field re-marks the pauses at once, also over a review's cuts (D1); the review stays the same", async () => {
    type Hook = { textMode: { journey: { review: unknown[] | null; level: string } } };
    const setPauseCut = (v: number) =>
      page.evaluate((x) => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: x })), v);
    const pauseCut = () => page.evaluate(() => (JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}") as { pauseCut?: number }).pauseCut);
    await setPauseCut(1);
    await setView("spoken");
    // A Light review (its level cuts pauses) left one cut pending (the sound); the 0.6 s pause is under the 1 s threshold.
    await page.evaluate(() => {
      const left = [{ id: "take:c1", kind: "som", keys: ["t1:3"], seconds: 0.4, confident: true, enabled: true }];
      (window as unknown as { __left: unknown[] }).__left = left;
      const j = (window.chrisCut as unknown as Hook).textMode.journey;
      j.review = left;
      j.level = "light";
    });
    await setView("clean");
    await setView("spoken");
    const pauses = page.locator(".script-text .w.pause[data-sug=pausa]");
    await expect.poll(cutOf).toBe(t("script.cutOf", { i: 1, n: 1 }));
    expect(await pauses.count()).toBe(0);
    expect(await panelPause().inputValue()).toBe(fmtNumber(1));
    await panelPause().click();
    await panelPause().fill("0.5");
    await panelPause().press("Enter");
    // At once: the pause is marked, counted, and the pref is the same one as the toolbar's.
    await expect.poll(() => pauses.count()).toBe(1);
    expect((await pauses.textContent())?.trim()).toBe("0.6 s");
    expect(await cutOf()).toBe(t("script.cutOf", { i: 1, n: 2 }));
    expect(await pauseCut()).toBe(0.5);
    expect(await page.locator('[data-act="text-pauses"]').textContent()).toBe(t("script.cutPausesOver", { n: fmtNumber(0.5) }));
    // A pause the review did not have follows the journey's level: Light cuts pauses, so it is struck.
    expect(await page.locator('.te-sug-kind[data-kind="pausa"] input.te-switch').isChecked()).toBe(true);
    expect(await pauses.getAttribute("data-sug-on")).toBe("1");
    // The editor never writes the review.
    const same = await page.evaluate(() => {
      const r = (window.chrisCut as unknown as Hook).textMode.journey.review;
      return r === (window as unknown as { __left: unknown[] }).__left && r?.length === 1;
    });
    expect(same).toBe(true);
    // A threshold under 1 s marks the short pause in the Clean view too.
    await setView("clean");
    await expect.poll(() => pauses.evaluateAll((els) => els.filter((e) => e.getClientRects().length > 0).map((e) => (e.textContent ?? "").trim()))).toEqual(["0.6 s"]);
    await setView("spoken");
    // Back over the pause's length: unmarked again.
    await panelPause().click();
    await panelPause().fill("1");
    await panelPause().press("Enter");
    await expect.poll(() => pauses.count()).toBe(0);
    expect(await cutOf()).toBe(t("script.cutOf", { i: 1, n: 1 }));
    await page.evaluate(() => {
      const j = (window.chrisCut as unknown as Hook).textMode.journey;
      j.review = null;
      j.level = "manual";
    });
    await setView("clean");
    expect(await page.locator(".script-text [data-sug]").count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it("the file header shows · N passages when only some passages of the file were chosen (S1b)", async () => {
    type Hook = { textMode: { journey: { sources: unknown[] | null } } };
    const passages = page.locator('section.script-block[data-asset="take"] .script-head .script-passages');
    expect(await passages.count()).toBe(0);
    await page.evaluate(() => {
      (window.chrisCut as unknown as Hook).textMode.journey.sources = [
        { assetId: "take", checked: true, onTimeline: true, transcribed: true, hasAudio: true, kind: "video", duration: 3.9, movable: true, picks: [{ from: 0, to: 2 }, { from: 4, to: 6 }] },
      ];
    });
    await setView("spoken");
    await setView("clean");
    await expect.poll(() => passages.textContent()).toBe(tn("script.filePassages", 2));
    await page.evaluate(() => ((window.chrisCut as unknown as Hook).textMode.journey.sources = null));
    await setView("spoken");
    await setView("clean");
    await expect.poll(() => passages.count()).toBe(0);
  });

  it("in Clean, ← / → skip what the view does not draw (the filler, the sound)", async () => {
    await setView("clean");
    const time = () => page.evaluate(() => window.chrisCut.state().time);
    await word("Olá").click();
    await expect.poll(time).toBeCloseTo(0.1, 1);
    // → goes to "pessoal" (1.0 s), not to the hidden "né" (0.7 s).
    await page.keyboard.press("ArrowRight");
    await expect.poll(time).toBeCloseTo(1.0, 1);
    // → goes to "hoje" (2.0 s), not to the hidden "(tosse)" (1.5 s).
    await page.keyboard.press("ArrowRight");
    await expect.poll(time).toBeCloseTo(2.0, 1);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(time).toBeCloseTo(1.0, 1);
    // Shift+→ selects "pessoal"; again, the selection ends on "hoje", a word the view draws.
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    const sel = await page.locator(".script-text .w.sel").evaluateAll((els) => els.filter((e) => e.getClientRects().length > 0).map((e) => e.textContent));
    expect(sel).toEqual(["pessoal", "hoje"]);
    // As spoken draws them: → stops on the sound.
    await page.keyboard.press("Escape");
    await setView("spoken");
    await word("pessoal").click();
    await page.keyboard.press("ArrowRight");
    await expect.poll(time).toBeCloseTo(1.5, 1);
    await setView("clean");
    expect(errors).toEqual([]);
  });
});

describe("P13c: the Pauses field, the cursor in Clean, a stale highlights answer, S1b alone", () => {
  type Hook = { textMode: { screen: string | null; go(s: string, params?: Record<string, unknown>): void; journey: { review: unknown[] | null } } };
  const tm = () => page.evaluate(() => (window.chrisCut as unknown as Hook).textMode.screen);
  const setView = async (v: "clean" | "spoken") => {
    await page.locator(`[data-act="view-${v}"]`).click();
    await expect.poll(() => page.locator(".script.texto").getAttribute("class")).toContain(`view-${v}`);
  };
  const pauseCut = () => page.evaluate(() => (JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}") as { pauseCut?: number }).pauseCut);
  const setPauseCut = (v: number) =>
    page.evaluate((x) => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: x })), v);

  it("the panel's Pauses field saves a typed value and one picked from its list (E1.5, D1)", async () => {
    await setPauseCut(1);
    await setView("spoken");
    await page.evaluate(() => {
      (window.chrisCut as unknown as Hook).textMode.journey.review = [{ id: "take:c1", kind: "som", keys: ["t1:3"], seconds: 0.4, confident: true, enabled: true }];
    });
    await setView("clean");
    await setView("spoken");
    await expect.poll(() => page.locator(".script-text [data-sug=som]").count()).toBe(1);
    expect(await panelPause().inputValue()).toBe(fmtNumber(1));
    // Typed, with a comma and the sign and unit around it: kept when the field is left (not on every key).
    await panelPause().click();
    await panelPause().fill("> 1,5 s");
    expect(await pauseCut()).toBe(1);
    await panelPause().press("Enter");
    await expect.poll(pauseCut).toBe(1.5);
    expect(await panelPause().inputValue()).toBe(fmtNumber(1.5));
    // No number in it: the field goes back to its value.
    await panelPause().click();
    await panelPause().fill("abc");
    await panelPause().press("Enter");
    await expect.poll(() => panelPause().inputValue()).toBe(fmtNumber(1.5));
    expect(await pauseCut()).toBe(1.5);
    // Under the shortest value: the shortest (0.2 s).
    await panelPause().click();
    await panelPause().fill(".05");
    await panelPause().press("Enter");
    await expect.poll(pauseCut).toBe(0.2);
    // The 0.6 s pause is proposed now, off (no level, the switch not touched).
    const sw = page.locator('.te-sug-kind[data-kind="pausa"] input.te-switch');
    await expect.poll(() => page.locator('.script-text .w.pause[data-sug=pausa][data-sug-on="0"]').count()).toBe(1);
    expect(await sw.isChecked()).toBe(false);
    // Picked from the list; the field sits in the switch's row, and a click on it is not a click on the switch.
    await page.locator('.te-sugs-top [data-act="sug-pause"] .pc-open').click();
    await page.locator(".ctx-menu.pc-menu").waitFor({ state: "visible" });
    expect(await sw.isChecked()).toBe(false);
    await pauseChoice(2).click();
    await expect.poll(pauseCut).toBe(2);
    await expect.poll(() => panelPause().inputValue()).toBe(fmtNumber(2));
    expect(await page.locator(".ctx-menu.pc-menu").count()).toBe(0);
    await setPauseCut(1);
    await page.evaluate(() => ((window.chrisCut as unknown as Hook).textMode.journey.review = null));
    await setView("clean");
    expect(errors).toEqual([]);
  });

  it("in Clean the cursor never sits on what the view hides: from the sound it moves to the next word drawn", async () => {
    await setView("spoken");
    await word("\\(tosse\\)").click();
    await expect.poll(() => page.locator(".script-text .w.caret").textContent()).toBe("(tosse)");
    await setView("clean");
    await expect.poll(() => page.locator(".script-text .w.caret").textContent()).toBe("hoje");
    expect(errors).toEqual([]);
  });

  it("Highlights refuse an answer about another revision of the script (6.4)", async () => {
    let asked: { revision?: string } | null = null;
    await page.route("**/api/text-ai/highlights", async (route) => {
      asked = route.request().postDataJSON() as { revision?: string };
      await route.fulfill({ json: { job: "x", revision: "another-revision", items: [{ title: "Abertura", from: 0, to: 2, quote: "Olá né pessoal" }] } });
    });
    if ((await page.locator('[data-act="text-more"]').getAttribute("aria-expanded")) !== "true") await page.locator('[data-act="text-more"]').click();
    await page.locator(".tmo-groups").waitFor({ state: "visible" });
    await page.locator('.tmo-item[data-act="more-highlights"]').click();
    await page.locator(".tmo-hl .ab-skel.failed").waitFor({ state: "visible" });
    expect(asked).not.toBeNull();
    expect(asked!.revision).toBeTruthy();
    expect(asked!.revision).not.toBe("another-revision");
    expect(await page.locator(".tmo-hl .ab-skel.failed").textContent()).toContain(t("textAi.stale"));
    expect(await page.locator(".tmo-card").count()).toBe(0);
    await page.locator('.tmo-hl [data-act="more-back-fail"]').click();
    await page.unroute("**/api/text-ai/highlights");
    await expect.poll(() => page.locator(".script-body").isVisible()).toBe(true);
  });

  it("S1b opened alone on a file: no step bar, “Back to the text”, and its next applies the marks in one undo, then the editor", async () => {
    /** The project without the view state (undo does not cover it). */
    const content = async () => JSON.stringify({ ...(await project()), editor: undefined });
    const before = await content();
    const depth = await page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length);
    await page.evaluate(() => (window.chrisCut as unknown as Hook).textMode.go("passages", { alone: true, assetId: "take" }));
    await expect.poll(tm).toBe("passages");
    expect(await page.locator(".tm-steps").count()).toBe(0);
    expect(await page.locator("[data-act=journey-back]").textContent()).toBe(t("textMore.back"));
    expect(await page.locator("[data-act=journey-secondary]").count()).toBe(0);
    expect(await page.locator("[data-act=journey-next] .tm-next-step").textContent()).toBe(t("textStart.nextEditor"));
    const words = page.locator(".tsa-pas-text .sv-w:not(.sv-pause)");
    await expect.poll(() => words.count()).toBeGreaterThan(4);
    // Mark "hoje vamos editar." (from 2.0 s).
    const texts = await words.allTextContents();
    const a = (await words.nth(texts.findIndex((x) => x.trim() === "hoje")).boundingBox())!;
    const b = (await words.nth(texts.findIndex((x) => x.trim() === "editar.")).boundingBox())!;
    await page.mouse.move(a.x + 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => page.locator(".tsa-pas-count").isVisible()).toBe(true);
    await page.locator("[data-act=journey-next]").click();
    await expect.poll(tm).toBe("editor");
    expect(await page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length)).toBe(depth + 1);
    const clips = (await project()).clips.filter((c) => c.asset === "take");
    expect(clips.length).toBe(1);
    expect(clips[0].in).toBeGreaterThan(1.4);
    expect(clips[0].start).toBe(0);
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(content).toBe(before);
    // Back to the text: nothing applied.
    await page.evaluate(() => (window.chrisCut as unknown as Hook).textMode.go("passages", { alone: true, assetId: "take" }));
    await expect.poll(tm).toBe("passages");
    await page.locator("[data-act=journey-back]").click();
    await expect.poll(tm).toBe("editor");
    expect(await content()).toBe(before);
    await page.evaluate(() => window.chrisCut.store.flush());
    expect(errors).toEqual([]);
  });
});

describe("Captions made right after transcribing a file from the editor (D2)", () => {
  const history = () => page.evaluate(() => (window.chrisCut.store as unknown as { past: unknown[] }).past.length);

  beforeAll(async () => {
    // A project with captions nowhere yet, and a last look used (D2) in the settings the app reads when it starts.
    const file = path.join(dir, "Novo.chris");
    await writeFile(
      file,
      JSON.stringify({
        format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
        assets: [{ id: "nova", type: "video", path: "media/fala.mp4" }],
        tracks: [{ id: "v1" }],
        clips: [{ id: "n1", asset: "nova", track: "v1", start: 0, in: 0, out: 9 }],
      }),
    );
    const r = await fetch(srv.url + "/api/project/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file }) });
    expect(r.status).toBe(200);
    const last = { ref: 180, style: { fontSize: 22, animation: "caixa", lines: "two", color: "#FFD400", wordsPerGroup: 12 } };
    const s = await fetch(srv.url + "/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ captionStyleLast: last }) });
    expect(s.status).toBe(200);
    await page.reload();
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await openTextMode(page);
  });

  it("a file transcribed in place gets its captions in the last look used, look and captions in one undo step", async () => {
    const before = await project();
    expect(before.subtitles.items).toEqual([]);
    expect(before.subtitles.style.animation).not.toBe("caixa");
    const steps = await history();
    // The transcript arrives (as when the job started from the file's place ends).
    await writeFile(path.join(dir, CACHE_DIR, folderName("transcripts"), "nova.json"), JSON.stringify({ transcript: transcript("nova", TEXTS), analysis: null }));
    await page.evaluate(() => {
      const text = window.chrisCut.text as unknown as { autoCaption: Set<string>; onTranscript(id: string): void };
      text.autoCaption.add("nova");
      text.onTranscript("nova");
    });
    await expect.poll(async () => (await project()).subtitles.items.filter((it) => it.clip === "n1").length, { timeout: 15_000 }).toBeGreaterThan(0);
    const after = await project();
    expect(after.subtitles.style).toMatchObject({ fontSize: 22, animation: "caixa", lines: "two", color: "#FFD400" });
    expect(after.subtitles.items.flatMap((it) => it.words!.map((w) => w.text))).toEqual(TEXTS);
    expect(after.clips).toEqual(before.clips);
    expect(await history()).toBe(steps + 1);
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => JSON.stringify((await project()).subtitles)).toBe(JSON.stringify(before.subtitles));
    await page.evaluate(() => window.chrisCut.store.flush());
    expect(errors).toEqual([]);
  });
});
