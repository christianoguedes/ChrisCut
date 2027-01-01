/**
 * Who speaks, in the Text screen: a label before each turn of a transcript
 * that says who speaks, and its menu (rename, select all they say, join two
 * people). The transcript is written straight into the project's cache.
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
import { freshDir, openTextMode } from "./helpers.js";

const SAID: [string, string][] = [
  ["Como", "speaker_0"],
  ["começou?", "speaker_0"],
  ["Comecei", "speaker_1"],
  ["em", "speaker_1"],
  ["casa.", "speaker_1"],
  ["E", "speaker_0"],
  ["hoje?", "speaker_0"],
  ["Hoje", "speaker_2"],
  ["cresceu.", "speaker_2"],
];
const transcript: Transcript = {
  assetId: "fala",
  language: "pt",
  duration: 10,
  model: "scribe_v3",
  createdAt: "2026-01-01T00:00:00Z",
  words: SAID.map(([text, speaker], i) => ({ id: i, text, start: 0.5 + i, end: 0.9 + i, type: "word" as const, speaker })),
};
const person = (n: number) => t("script.person", { n });

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const project = () => page.evaluate(() => window.chrisCut.store.project);
const who = () => page.locator(".script-text .script-who").allTextContents();
const menuItem = (label: string) => page.locator(".ctx-menu .ctx-item", { hasText: label });

beforeAll(async () => {
  const dir = await freshDir("speakers-ui");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x336699:s=320x180:r=30:d=10",
    "-f", "lavfi", "-i", "sine=f=330:d=10:sample_rate=48000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    path.join(media, "fala.mp4"),
  ]);
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript, analysis: null }));
  const file = path.join(dir, "Entrevista.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10, transcript: "t1" }],
    }),
  );
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    if (localStorage.getItem("chrisCut.textPrefs") === null) localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ jumpZoom: false }));
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await openTextMode(page);
  await page.waitForFunction(() => document.querySelectorAll(".script-text .w").length >= 9, null, { timeout: 60_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("who speaks, in the Text screen", () => {
  it("labels each turn with its person, the words untouched", async () => {
    expect(await who()).toEqual([person(1), person(2), person(1), person(3)]);
    expect(await page.locator(".script-text .w:not(.pause)").allTextContents()).toEqual(SAID.map(([w]) => w));
    // The same person, the same colour; another person, another.
    const colours = await page.locator(".script-text .script-who").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.person));
    expect(colours[0]).toBe(colours[2]);
    expect(new Set(colours).size).toBe(3);
  });

  it("renames a person for the whole file, in one undo step", async () => {
    await page.locator(".script-text .script-who").nth(1).click();
    await menuItem(t("script.whoRename")).click();
    const field = page.locator(".script-who-name");
    await expect.poll(() => field.inputValue()).toBe(person(2));
    await field.fill("Ana");
    await field.press("Enter");
    await expect.poll(who).toEqual([person(1), "Ana", person(1), person(3)]);
    expect((await project()).assets[0].speakers).toEqual({ speaker_1: "Ana" });
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(who).toEqual([person(1), person(2), person(1), person(3)]);
    expect((await project()).assets[0].speakers).toBeUndefined();
    await page.evaluate(() => window.chrisCut.store.redo());
    await expect.poll(who).toEqual([person(1), "Ana", person(1), person(3)]);
  });

  it("joins a voice heard as two people", async () => {
    await page.locator(".script-text .script-who").nth(3).click();
    await menuItem(t("script.whoMerge", { name: "Ana" })).click();
    await expect.poll(who).toEqual([person(1), "Ana", person(1), "Ana"]);
    expect((await project()).assets[0].speakers).toEqual({ speaker_1: "Ana", speaker_2: "Ana" });
  });

  it("selects all a person says, to cut it at once", async () => {
    await page.locator(".script-text .script-who").first().click();
    if (process.env.TEXT_SHOTS) await page.screenshot({ path: path.join(process.env.TEXT_SHOTS, "speakers-menu.png") });
    const item = menuItem(t("script.whoSelect"));
    // Two turns, with how long they last.
    expect(await item.locator("kbd").textContent()).toMatch(/^2 · /);
    await item.click();
    await expect.poll(() => page.locator(".script-text .w.sel").allTextContents()).toEqual(["Como", "começou?", "E", "hoje?"]);
    await page.keyboard.press("Delete");
    await expect.poll(() => page.locator(".script-text .w.cut:not(.pause)").allTextContents()).toEqual(["Como", "começou?", "E", "hoje?"]);
    // The struck questions keep their label; nothing of that person is left to select.
    expect(await who()).toEqual([person(1), "Ana", person(1), "Ana"]);
    await page.locator(".script-text .script-who").first().click();
    expect(await menuItem(t("script.whoSelect")).isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.chrisCut.store.flush());
    expect(errors).toEqual([]);
  });
});
