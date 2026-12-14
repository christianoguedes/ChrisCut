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
import { t, tn } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { icon } from "../web/src/ui/icons.js";
import { closeTextMode, freshDir, openTextMode } from "./helpers.js";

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
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
  await openTextMode(page);
  await page.waitForFunction(() => document.querySelectorAll(".script-text .w").length > 10, null, { timeout: 15000 });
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
    // Text mode, full screen: the text, the preview with its caption look and transport, the assistant.
    expect(await page.locator("#textMode").isVisible()).toBe(true);
    expect(await page.locator("#textMode #script").isVisible()).toBe(true);
    expect(await page.locator("#textMode #captionBar").isVisible()).toBe(true);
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

  it("Fix word (a double click selects the word) corrects its text (Tab to the next one); the cut and the captions' timing stay", async () => {
    // Captions from the text first: the correction shows in them.
    await makeCaptions();
    await expect.poll(async () => (await project()).subtitles.items.filter((it) => it.clip === "c1").length).toBeGreaterThan(0);
    const before = await project();
    await word("muito").dblclick();
    await page.locator('[data-act="text-correct"]').click();
    const input = page.locator(".script-edit");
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
    const scrub = page.locator(".script-pop .sc-in");
    await scrub.click();
    await scrub.fill("2.5");
    await scrub.press("Enter");
    await expect.poll(() => page.locator(".script-text .w.pause").count()).toBe(1);
    expect(await page.locator('[data-act="text-cut-pauses"]').textContent()).toBe(t("texto.cutPauses.one", { n: 1 }));
    await page.locator('[data-act="text-cut-pauses"]').click();
    // The last one is the clip's tail: the clip gets shorter.
    await expect.poll(async () => (await project()).clips.find((c) => c.id === "c1")!.out).toBeLessThan(9);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await project()).clips.find((c) => c.id === "c1")!.out).toBe(10);
    await page.evaluate(() => localStorage.removeItem("chrisCut.textPause"));
    await page.locator('[data-act="text-pauses"]').click();
    await page.locator(".script-pop .sc-in").click();
    await page.locator(".script-pop .sc-in").fill("1");
    await page.locator(".script-pop .sc-in").press("Enter");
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
    await expect.poll(() => page.locator(".script-text .w.now").textContent(), { timeout: 5000 }).toBe("pessoal");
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
});

describe("the editor's toolbars (E1.1, E1.2) and views", () => {
  const ROW1 = ["tab-cut", "tab-captions", "view-clean", "view-spoken", "text-find", "text-pauses", "text-more"];
  const ROW2 = ["sel-listen", "script-delete", "script-restore", "script-copy", "script-cutsel", "script-paste", "text-correct", "sel-ask"];
  const acts = (sel: string) => page.locator(sel).evaluateAll((els) => els.map((e) => e.getAttribute("data-act")));
  /** Whether the button's icon is that icon of icons.ts. */
  const hasIcon = (act: string, name: string) =>
    page.evaluate(
      ([a, svg]) => {
        const s = document.createElement("span");
        s.innerHTML = svg;
        return document.querySelector(`.te-tools [data-act="${a}"] .ii`)?.innerHTML === s.innerHTML;
      },
      [act, icon(name, 14)],
    );
  const prefs = () => page.evaluate(() => JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}") as { view?: string; pauseCut?: number });

  it("the two rows sit in the shell's bar with their data-act and icons (trash removes, scissors cut to move)", async () => {
    await openTextMode(page);
    // A click on a word: the cursor there, nothing selected.
    await word("Olá").click();
    expect(await page.locator(".script-text .w.sel").count()).toBe(0);
    expect(await page.locator("#textMode .tm-bar.tools .te-tools").isVisible()).toBe(true);
    expect((await acts(".te-row1 [data-act]")).filter((a) => a !== "text-suggestions")).toEqual(ROW1);
    expect(await acts(".te-selrow [data-act]")).toEqual(ROW2);
    expect(await hasIcon("script-delete", "trash")).toBe(true);
    expect(await hasIcon("script-cutsel", "razor")).toBe(true);
    expect(await hasIcon("sel-listen", "play")).toBe(true);
    expect(await hasIcon("sel-ask", "spark")).toBe(true);
    expect(await hasIcon("tab-cut", "razor")).toBe(true);
    expect(await hasIcon("text-find", "search")).toBe(true);
    // Nothing selected: the selection's actions are there, disabled.
    for (const a of ["sel-listen", "script-delete", "script-restore", "script-copy", "script-cutsel", "text-correct", "sel-ask"])
      expect(await page.locator(`.te-selrow [data-act="${a}"]`).isDisabled()).toBe(true);
  });

  it("the selection row never changes height or order; the floating bar has two buttons; the timeline shows the selection", async () => {
    const row = page.locator(".te-selrow");
    const h0 = (await row.boundingBox())!.height;
    await select("hoje", "vamos");
    expect((await row.boundingBox())!.height).toBe(h0);
    expect(await acts(".te-selrow [data-act]")).toEqual(ROW2);
    for (const a of ["sel-listen", "script-delete", "script-copy", "script-cutsel", "sel-ask"]) expect(await page.locator(`.te-selrow [data-act="${a}"]`).isEnabled()).toBe(true);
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

  it("the pause popover opens at the saved threshold and saves every change (D1)", async () => {
    const was = (await prefs()).pauseCut;
    await page.evaluate(() => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: 4 })));
    await page.locator('[data-act="text-pauses"]').click();
    const scrub = page.locator(".script-pop .sc-in");
    expect(Number.parseFloat(await scrub.inputValue())).toBe(4);
    await scrub.click();
    await scrub.fill("3");
    await scrub.press("Enter");
    expect((await prefs()).pauseCut).toBe(3);
    await page.locator("#textMode .tm-col-title").click();
    expect(await page.locator('[data-act="text-pauses"]').textContent()).toBe(t("script.cutPausesOver", { n: "3" }));
    await page.evaluate((v) => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: v })), was ?? 1);
    expect(errors).toEqual([]);
  });

  it("Suggestions · N opens the right column's tab: switches per kind, cut i of N, Remove N in one undo (E1.5)", async () => {
    // Pauses over 2 s are suggested: the 2.1 s and the 2.6 s.
    await page.evaluate(() => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: 2 })));
    await page.locator('[data-act="text-pauses"]').click();
    await page.locator("#textMode .tm-col-title").click();
    const btn = page.locator('[data-act="text-suggestions"]');
    await expect.poll(() => btn.textContent()).toBe(t("script.suggestionsBtn", { n: 2 }));
    expect(await page.locator(".script-text .w.pause[data-sug=pausa]").count()).toBe(2);
    const before = await project();
    await btn.click();
    await page.locator(".te-sugs").waitFor({ state: "visible" });
    expect(await page.locator(".te-sug-kind[data-kind]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.kind))).toEqual(["pausa", "hesitacao", "som", "repeticao", "erro", "fora"]);
    expect(await page.locator('.te-sug-kind[data-kind="pausa"] input.te-switch').isChecked()).toBe(true);
    // With the tab open, what will go is struck in the text.
    expect(await page.locator('.script-text .w.pause[data-sug-on="1"]').count()).toBe(2);
    expect(await page.locator(".te-sug-of").textContent()).toBe(t("script.cutOf", { i: 1, n: 2 }));
    await page.locator('[data-act="sug-next"]').click();
    expect(await page.locator(".te-sug-of").textContent()).toBe(t("script.cutOf", { i: 2, n: 2 }));
    // A switch off: those stay (dotted) and Remove has nothing to do.
    await page.locator('.te-sug-kind[data-kind="pausa"] input.te-switch').uncheck();
    expect(await page.locator('.script-text .w.pause[data-sug-on="0"]').count()).toBe(2);
    expect(await page.locator('[data-act="sug-apply"]').isDisabled()).toBe(true);
    await page.locator('.te-sug-kind[data-kind="pausa"] input.te-switch').check();
    expect(await page.locator('[data-act="sug-apply"]').textContent()).toBe(tn("script.removeN", 2));
    await page.locator('[data-act="sug-apply"]').click();
    await expect.poll(() => page.locator(".script-text .w.pause.cut").count()).toBe(2);
    expect(await btn.isVisible()).toBe(false);
    // One undo brings both back.
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips).toEqual(before.clips);
    await page.evaluate(() => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("chrisCut.textPrefs") ?? "{}"), pauseCut: 1 })));
    expect(errors).toEqual([]);
  });
});
