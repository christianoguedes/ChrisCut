/**
 * Edit with AI's summary in the real interface (bug of 21/12): the planner answered a summary
 * as one camera line that only describes it ("Resumo da fala", no words) and a closing
 * animation. The Text step must still ask the summary (the speech code turns into lines must
 * not hide that it was never written), and the closing animation stays last. The plan's
 * requests are scripted (journeyPlan.query); the assistant is the FAKE agent.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { value, type JourneyDraft } from "../src/core/journey-draft.js";
import { t, tn } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const fa = fakeAgent();
const D = 60;
const SPEECH =
  "good morning what a lovely day it is out there. i think today i'll talk about the end of the year because it's close. are you all set for christmas? " +
  "i bought everything early and thought i was ahead of the curve here. that is all for today and thank you for watching.";

let at = 0.3;
const WORDS = SPEECH.split(/\s+/).map((text, id) => {
  const start = at;
  const end = start + 0.12 + text.length * 0.04;
  at = end + (/[.?]$/.test(text) ? 0.9 : 0.06);
  return { id, text, start: +start.toFixed(3), end: +end.toFixed(3), type: "word" };
});
/** The range of the sentence that starts with this word and ends at the next . or ?. */
const sentence = (first: string) => {
  const i = WORDS.findIndex((w) => w.text === first);
  let j = i;
  while (!/[.?]$/.test(WORDS[j].text)) j++;
  return { asset: "fala", from: WORDS[i].start, to: WORDS[j].end };
};

const anim = { id: "b2", title: "Animação final", seconds: 7, shows: "entradas rápidas no ritmo", how: "", uses: ["animation"], type: "animation" };
const prompts: string[] = [];
const planQuery = ((params: { prompt: AsyncIterable<{ message: { content: unknown } }> }) =>
  (async function* () {
    let text = "";
    for await (const m of params.prompt) text += JSON.stringify(m.message.content);
    prompts.push(text);
    const answer = text.includes("<instruction>")
      ? {
          fields: [],
          because: "Resumo feito.",
          script: {
            title: "Resumo",
            seconds: 15,
            layout: "sequence",
            beats: [
              { id: "b3", title: "Bom dia", seconds: 4, shows: "fala", how: "fechado", uses: ["footage"], type: "camera", words: sentence("good") },
              { id: "b4", title: "Natal", seconds: 3, shows: "fala", how: "fechado", uses: ["footage"], type: "camera", words: sentence("are") },
              // As a real plan wrote it: something kept on screen the whole edit, as a line as long as the edit.
              { id: "b5", title: "Selo no canto", seconds: 15, shows: "o selo", how: "", uses: [], type: "overlay", source: "fala", start: 0, place: "top-right" },
              anim,
            ],
          },
        }
      : {
          kind: "talk",
          asked: [{ field: "text.level", value: "summary", quote: "resuma o vídeo" }],
          memory: [],
          suggested: [],
          script: {
            title: "Resumo",
            seconds: 45,
            layout: "sequence",
            beats: [{ id: "b1", title: "Resumo da fala", seconds: 38, shows: "fala", how: "Enquadramento fechado em quem fala", uses: ["footage"], type: "camera" }, anim],
          },
          ask: null,
        };
    yield { type: "system", subtype: "init", session_id: "p1" };
    yield { type: "result", subtype: "success", is_error: false, result: "", structured_output: answer, session_id: "p1" };
  })()) as unknown as VisionQuery;

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const draft = async () => (await page.evaluate(() => window.chrisCut.journey.draft())) as unknown as JourneyDraft;

beforeAll(async () => {
  const dir = await freshDir("journey-summary-ui");
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", `testsrc2=s=320x180:r=30:d=${D}`, "-f", "lavfi", "-i", `sine=f=330:d=${D}:sample_rate=48000`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, "media", "fala.mp4"),
  ]);
  const tdir = path.join(dir, ".chris-cache", folderName("transcripts"));
  fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(tdir, "fala.json"), JSON.stringify({ transcript: { assetId: "fala", language: "en", duration: D, words: WORDS, model: "x", engine: "local", createdAt: new Date().toISOString() }, analysis: null }));
  const file = path.join(dir, "fala.chris");
  fs.writeFileSync(file, JSON.stringify({ format: { width: 320, height: 400, fps: 30 }, assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: D }] }));
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, agentQuery: fa.query, journeyPlan: { query: planQuery } });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 820 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.locator('.tl-toolbar [data-act="auto-edit"]').click();
  await page.locator('[data-act="request-text"]').fill("Por favor resuma o vídeo e coloque uma animação final");
  await page.locator('.jm-foot [data-act="propose"]').click();
  await page.waitForFunction(() => !/^(request|waiting)$/.test(window.chrisCut.journey.screen ?? ""), null, { timeout: 60_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("Edit with AI: a summary the planner only described", () => {
  it("the Text step asks the summary, and the script keeps the closing animation last", async () => {
    expect(value(await draft(), "text.level")).toBe("summary");
    await page.evaluate(() => window.chrisCut.journey.go("text"));
    await page.waitForFunction(() => window.chrisCut.journey.screen === "text");
    // The summary was asked once, with the instruction, though the step first turned the speech into lines.
    await expect.poll(() => prompts.filter((p) => p.includes("<instruction>")).length).toBe(1);
    expect(prompts.find((p) => p.includes("<instruction>"))).toMatch(/summary/i);
    await expect.poll(async () => (await draft()).script?.beats.map((b) => b.id)).toEqual(["b3", "b4", "b5", "b2"]);
    // What the summary leaves out is struck in the text.
    await expect.poll(() => page.locator(".jm-main .sv-mark.sv-struck").count()).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  it("what stays on screen over the lines adds no length and is no shot: the footer, the band and the summary say the edit's own numbers", async () => {
    const s = (await draft()).script!;
    const row = s.beats.filter((b) => b.id !== "b5");
    const long = Math.round(row.reduce((n, b) => n + b.seconds, 0) * 10) / 10;
    expect(s.seconds).toBe(long);
    await page.evaluate(() => window.chrisCut.journey.go("script"));
    await page.waitForFunction(() => window.chrisCut.journey.screen === "script");
    // Three lines in a row share the band; the insert is a strip over them, from the start.
    await expect.poll(() => page.locator(".jm-band .jm-band-seg").count()).toBe(4);
    const over = page.locator('.jm-band .jm-band-seg.over[data-beat="b5"]');
    expect(await page.locator(".jm-band .jm-band-seg.over").count()).toBe(1);
    const band = (await page.locator(".jm-band").boundingBox())!;
    const strip = (await over.boundingBox())!;
    expect(Math.abs(strip.x - band.x)).toBeLessThan(2);
    expect(strip.width).toBeGreaterThan(band.width - 3);
    expect(strip.height).toBeLessThan(band.height / 2);
    expect(await page.locator(".jm-foot .jm-count").textContent()).toContain(tn("journey.count.beats", 3));
    await page.evaluate(() => window.chrisCut.journey.go("summary"));
    await page.waitForFunction(() => window.chrisCut.journey.screen === "summary");
    const tiles = await page.locator(".jm-tiles .jm-tile").evaluateAll((els) => els.map((e) => [e.querySelector("b")!.textContent, e.querySelector("span")!.textContent]));
    expect(tiles).toContainEqual(["3", tn("journey.review.beats", 3)]);
    // One animation to make (the closing one): the insert shows a file.
    expect(tiles).toContainEqual(["1", tn("journey.review.animations", 1)]);
    expect(tiles[0]).toEqual([`0:${String(Math.floor(long + 1e-6)).padStart(2, "0")}`, t("journey.review.length")]);
    // Every line is still listed, the insert at its own time.
    expect(await page.locator(".jm-rline").count()).toBe(4);
    expect(errors).toEqual([]);
  });
});
