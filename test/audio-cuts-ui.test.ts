/**
 * Cuts that respect the sound in the Text screen: the page fetches each file's loudness
 * envelope (GET /api/envelope/:assetId) and a deletion lands on the quiet frame the
 * refiner chooses, the same one the server would. Scripted envelope (the `envelopeOf`
 * server option); transcripts written straight into the project's cache.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { fakeEnvelope, freshDir, openTextMode } from "./helpers.js";

const TEXTS = ["Olá", "pessoal", "hoje", "vamos", "falar", "de", "edição", "é", "muito", "fácil"];
const at = (i: number) => 0.5 + i * 0.5 + (i >= 5 ? 2 : 0);
const transcript: Transcript = {
  assetId: "fala",
  language: "pt",
  duration: 10,
  model: "test",
  createdAt: "2026-01-01T00:00:00Z",
  words: TEXTS.map((text, i) => ({ id: i, text, start: at(i), end: at(i) + 0.4, type: "word" as const })),
};
// The transcript says "pessoal" ends at 1.4 and "falar" starts at 2.5; the sound says 1.47 and 2.43.
const env = fakeEnvelope(10, TEXTS.map((_, i) => [i === 4 ? 2.43 : at(i), i === 1 ? 1.47 : at(i) + 0.4] as [number, number]));

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const envelopeCalls = { asked: 0, answered: 0 };

const word = (text: string) => page.locator(".script-text .w:not(.cut)", { hasText: new RegExp(`^${text}$`) }).first();

beforeAll(async () => {
  const dir = await freshDir("audio-cuts-ui");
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
  const file = path.join(dir, "Texto.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10, transcript: "t1" }],
    }),
  );
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, envelopeOf: (id) => (id === "fala" ? env : undefined) });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => r.url().includes("/api/envelope/") && envelopeCalls.asked++);
  page.on("requestfinished", (r) => r.url().includes("/api/envelope/") && envelopeCalls.answered++);
  await page.addInitScript(() => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    if (localStorage.getItem("chrisCut.textPrefs") === null) localStorage.setItem("chrisCut.textPrefs", JSON.stringify({ jumpZoom: false }));
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await openTextMode(page);
  await page.waitForFunction(() => document.querySelectorAll(".script-text .w").length > 5, null, { timeout: 15000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("Text screen: cuts placed by the sound", () => {
  it("the envelope is served for a file with sound, and not for an unknown asset", async () => {
    const r = await fetch(`${srv.url}/api/envelope/fala`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ version: 1, hop: 0.005 });
    expect((await fetch(`${srv.url}/api/envelope/nada`)).status).toBe(404);
  });

  it("deleting words cuts after the real tail of the kept word and before the real attack of the next", async () => {
    // The page asked for the envelope with the transcript, and has it.
    await expect.poll(() => envelopeCalls.asked > 0 && envelopeCalls.answered >= envelopeCalls.asked).toBe(true);
    const ra = (await word("hoje").boundingBox())!;
    const rb = (await word("vamos").boundingBox())!;
    await page.mouse.move(ra.x + 3, ra.y + ra.height / 2);
    await page.mouse.down();
    await page.mouse.move(rb.x + rb.width - 2, rb.y + rb.height / 2, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.press("Delete");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project!.clips.length)).toBe(2);
    const clips = await page.evaluate(() => window.chrisCut.store.project!.clips.map((c) => ({ id: c.id, start: c.start, in: c.in, out: c.out })));
    const [a, b] = clips.sort((x, y) => x.start - y.start);
    // Today's word-time cut would end at 1.433 and start again at 2.433: inside the sound.
    expect(a!.out).toBeCloseTo(1.5, 6);
    expect(b!.in).toBeCloseTo(2.4, 6);
    expect(b!.start * 30).toBeCloseTo(Math.round(b!.start * 30), 6);
    expect(errors).toEqual([]);
  });
});
