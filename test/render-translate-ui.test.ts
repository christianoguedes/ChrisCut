/**
 * Translated captions in the export (docs/TEXT-JOURNEY.md, 6.4 and E2): the
 * languages chosen on the Text screen's Captions tab live in the browser's
 * preferences (`chrisCut.textPrefs.exportLanguages`); a finished render (not a
 * draft) writes one `<video name>.<lang>.srt` per language next to the video
 * (9.3 X18, through the server), translated by the AI (the fake agent here,
 * never the real one), row by row in the render dialog, with a Cancel; a
 * language that fails shows why in its row and the others go on. The project's
 * captions never change. Driven in headless Chrome.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Download, type Page, type Route } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { setEncoderProbe } from "../src/core/gpu.js";
import { parseSrt } from "../src/core/srt.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { t } from "../src/i18n/index.js";
import { fakeAgent, type FakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;
let captions: Project["subtitles"]["items"];
const agent: FakeAgent = fakeAgent();
const errors: string[] = [];
const downloads: Download[] = [];

/** The fake model's answer to a translate request: every caption, "<LANG> <n>". */
const translated = (lang: string) => [{ structured: { items: captions.map((_, i) => ({ i, text: `${lang} ${i}` })) } }];

beforeAll(async () => {
  dir = await freshDir("render-translate-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  captions = (JSON.parse(await readFile(file, "utf8")) as Project).subtitles.items;
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    agentQuery: agent.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
  });
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("download", (d) => downloads.push(d));
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    // What the Captions tab's language menu stores (E2).
    localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ exportLanguages: ["en", "es"] }));
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
  setEncoderProbe();
});

const dlg = () => page.locator("dialog.renderizar");
const project = async () => ((await (await fetch(srv.url + "/api/project")).json()) as { project: Project }).project;

describe("translated captions in the export", () => {
  it("the summary names the languages; a render of the marked part writes <name>.<lang>.srt next to the video for each, with the same cues moved to the part's start", async () => {
    expect(captions.length).toBe(3);
    await page.evaluate(() => window.chrisCut.store.setView({ in: 1, out: 3 }));
    await page.click("#render");
    await dlg().waitFor();
    await dlg().locator('.rd-choice[data-value="hq"]').click();
    await dlg().locator('.rd-part input[value="marks"]').check();
    // The summary says it, in a few letters (the names are in the tooltip).
    const mark = dlg().locator(".rd-summary .rd-sum-langs");
    expect(await mark.textContent()).toBe("EN ES");
    expect(await mark.getAttribute("data-tip")).toBe(t("render.translationsTip", { languages: "English, Spanish" }));
    // A draft writes none, so it does not say it.
    await dlg().locator('.rd-choice[data-value="draft"]').click();
    expect(await dlg().locator(".rd-summary .rd-sum-langs").count()).toBe(0);
    await dlg().locator('.rd-choice[data-value="hq"]').click();

    agent.script.push(translated("EN"), translated("ES"));
    await dlg().locator(".rd-folder").fill(path.join(dir, "saida"));
    await dlg().locator(".rd-name").fill("final.mp4");
    const before = await project();
    await dlg().locator(".rd-start").click();
    await dlg().locator(".rd-result.ok").waitFor({ timeout: 280_000 });

    // Row by row: one row per language, then the check on top.
    await expect.poll(() => dlg().locator(".rd-tr .ab-rows.done").count(), { timeout: 30_000 }).toBe(1);
    expect(await dlg().locator(".rd-tr .ab-line-text").textContent()).toBe(`${t("render.translating")} ${t("aiBusy.of", { done: "2", total: "2" })}`);
    expect(await dlg().locator(".rd-tr-row .rd-tr-file").allTextContents()).toEqual(["final.en.srt", "final.es.srt"]);
    // Written by the server next to the video (9.3 X18), not downloaded.
    const files = ["en", "es"].map((l) => path.join(dir, "saida", `final.${l}.srt`));
    expect(await dlg().locator(".rd-tr-row .rd-tr-file").evaluateAll((els) => els.map((e) => e.getAttribute("title")))).toEqual(files);
    for (const f of files) expect(existsSync(f), f).toBe(true);
    expect(downloads).toHaveLength(0);

    // The AI was asked once per language, with every caption.
    const asks = agent.calls.slice(-2).map((c) => c.prompt);
    expect(asks[0]).toContain("Target language: English (en)");
    expect(asks[1]).toContain("Target language: Spanish (es)");
    for (const a of asks) for (const [i] of captions.entries()) expect(a).toContain(`${i}: `);

    // Same cues, cut to the part (1 s → 3 s) and moved to its start; the text translated.
    for (const [n, lang] of ["EN", "ES"].entries()) {
      const cues = parseSrt(await readFile(files[n], "utf8"));
      const want = captions
        .map((c, i) => ({ text: `${lang} ${i}`, start: Math.max(c.start, 1) - 1, end: Math.min(c.end, 3) - 1 }))
        .filter((c) => c.end > c.start);
      expect(cues.map((c) => c.text)).toEqual(want.map((c) => c.text));
      cues.forEach((c, i) => {
        expect(c.start).toBeCloseTo(want[i].start, 2);
        expect(c.end).toBeCloseTo(want[i].end, 2);
      });
    }
    // The project's captions are untouched.
    expect((await project()).subtitles).toEqual(before.subtitles);
    expect(errors).toEqual([]);
    await dlg().locator(".rd-cancel").click();
    await expect.poll(() => dlg().count()).toBe(0);
  }, 300_000);

  it("a language that fails shows why in its row and the next goes on; Cancel stops the rest and writes nothing more", async () => {
    await page.evaluate(() => localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ exportLanguages: ["fr", "de", "it", "pt"] })));
    // fr: the AI answers badly twice → the server's localised error.
    // de: written. it: held until Cancel. pt: never asked.
    agent.script.push([{ text: "not json" }], [{ text: "still not json" }], translated("DE"));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const asked: string[] = [];
    await page.route("**/api/text-ai/translate", async (route: Route) => {
      const { language } = route.request().postDataJSON() as { language: string };
      asked.push(language);
      if (language !== "it") return route.continue();
      await held;
      await route.abort();
    });
    await page.click("#render");
    await dlg().waitFor();
    await dlg().locator('.rd-choice[data-value="hq"]').click();
    await dlg().locator('.rd-part input[value="marks"]').check();
    await dlg().locator(".rd-folder").fill(path.join(dir, "saida2"));
    await dlg().locator(".rd-name").fill("cut.mp4");
    await dlg().locator(".rd-start").click();
    await dlg().locator(".rd-result.ok").waitFor({ timeout: 280_000 });

    const row = (lang: string) => dlg().locator(`.rd-tr-row[data-lang="${lang}"]`);
    // fr failed with the reason in its row; de was written next to the video anyway.
    await row("fr").and(page.locator(".ab-row-failed")).waitFor({ timeout: 30_000 });
    const badAnswer = t("textAi.badAnswer", { detail: "" });
    expect((await row("fr").locator(".hint").textContent())!.startsWith(badAnswer)).toBe(true);
    await row("de").locator(".rd-tr-file").waitFor({ timeout: 30_000 });
    expect(await row("de").locator(".rd-tr-file").textContent()).toBe("cut.de.srt");
    expect(existsSync(path.join(dir, "saida2", "cut.de.srt"))).toBe(true);
    // it is waiting: Cancel stops it, and pt is never asked.
    await expect.poll(() => asked).toEqual(["fr", "de", "it"]);
    expect(await dlg().locator(".rd-tr .ab-line-text").textContent()).toBe(`${t("render.translating")} ${t("aiBusy.of", { done: "2", total: "4" })}`);
    await dlg().locator('.rd-tr [data-act="busy-cancel"]').click();
    release();
    for (const lang of ["it", "pt"]) {
      await row(lang).and(page.locator(".ab-row-failed")).waitFor({ timeout: 10_000 });
      expect(await row(lang).locator(".hint").textContent()).toBe(t("render.translateCanceled"));
    }
    // After a Cancel the header goes away; no other file was written, nothing was downloaded.
    await expect.poll(() => dlg().locator(".rd-tr .ab-rows").count()).toBe(0);
    expect(asked).toEqual(["fr", "de", "it"]);
    for (const lang of ["fr", "it", "pt"]) expect(existsSync(path.join(dir, "saida2", `cut.${lang}.srt`))).toBe(false);
    expect(downloads).toHaveLength(0);
    expect(errors).toEqual([]);
    await page.unroute("**/api/text-ai/translate");
    await dlg().locator(".rd-cancel").click();
  }, 300_000);
});
