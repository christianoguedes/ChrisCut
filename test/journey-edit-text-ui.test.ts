/**
 * Edit with AI's "Edit the text" (docs/AI-JOURNEY.md 11.5) in the real interface: from the
 * journey's Text step, Text mode's editor opens on the uncut speech with the journey's proposals
 * to review and a strip that names the journey; "Back to Edit with AI" applies what is struck
 * and returns to the Text step, which then shows the speech as edited by hand, its level
 * "chose", and the trail's pencil. The build's checkpoint is the project from before the editor,
 * so "Undo all" goes back past the hand edits. The assistant is the FAKE agent.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { type JourneyDraft } from "../src/core/journey-draft.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const fa = fakeAgent();
const D = 60;
const SPEECH =
  "good morning what a lovely day it is out there. i think today i'll talk about the end of the year because it's close. are you all set for christmas? " +
  "i bought everything early and thought i was ahead of the curve here. that is all for today and thank you for watching.";

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const draft = async () => (await page.evaluate(() => window.chrisCut.journey.draft())) as unknown as JourneyDraft;
const clips = () => page.evaluate(() => window.chrisCut.state().clips as number);

beforeAll(async () => {
  const dir = await freshDir("journey-edit-text-ui");
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", `testsrc2=s=320x180:r=30:d=${D}`, "-f", "lavfi", "-i", `sine=f=330:d=${D}:sample_rate=48000`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, "media", "fala.mp4"),
  ]);
  // Long pauses between sentences: the journey proposes cutting them.
  let at = 0.3;
  const words = SPEECH.split(/\s+/).map((text, id) => {
    const start = at;
    const end = start + 0.12 + text.length * 0.04;
    at = end + (/[.?]$/.test(text) ? 2.5 : 0.06);
    return { id, text, start: +start.toFixed(3), end: +end.toFixed(3), type: "word" };
  });
  const tdir = path.join(dir, ".chris-cache", folderName("transcripts"));
  fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(tdir, "fala.json"), JSON.stringify({ transcript: { assetId: "fala", language: "en", duration: D, words, model: "x", engine: "local", createdAt: new Date().toISOString() }, analysis: null }));
  const file = path.join(dir, "fala.chris");
  fs.writeFileSync(file, JSON.stringify({ format: { width: 320, height: 400, fps: 30 }, assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: D }] }));
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, agentQuery: fa.query });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 820 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.locator('.tl-toolbar [data-act="auto-edit"]').click();
  await page.locator('[data-act="request-text"]').fill("Um vídeo cortando as pausas");
  await page.locator('.jm-foot [data-act="propose"]').click();
  await page.waitForFunction(() => !/^(request|waiting)$/.test(window.chrisCut.journey.screen ?? ""), null, { timeout: 60_000 });
  await page.evaluate(() => window.chrisCut.journey.go("text"));
  await page.waitForFunction(() => window.chrisCut.journey.screen === "text");
  await page.locator(".jm-main").getByText("good morning", { exact: false }).first().waitFor();
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("Edit with AI: Edit the text", () => {
  it("opens Text mode's editor on the whole speech, with the journey's proposals and the strip that names the journey", async () => {
    expect((await clips())).toBe(1);
    await page.locator('.jm-main [data-act="edit-text"]').click();
    await page.waitForFunction(() => document.body.classList.contains("texto") && !document.body.classList.contains("journey"));
    const strip = page.locator('[data-act="ai-strip"]');
    await expect.poll(() => strip.isVisible()).toBe(true);
    expect(await strip.textContent()).toContain("Edit with AI· fala");
    // The journey's pause cuts are proposals to review, struck already; nothing is cut yet.
    const apply = page.locator('[data-act="sug-apply"]');
    await expect.poll(() => apply.isEnabled()).toBe(true);
    expect((await clips())).toBe(1);
    // The footer's next button goes back to the journey.
    expect(await page.locator('[data-act="ai-back"]').count()).toBe(1);
    if (process.env.JOURNEY_SHOT) await page.screenshot({ path: process.env.JOURNEY_SHOT.replace(/\.png$/, "-editor.png") });
    expect(errors).toEqual([]);
  });

  it("back to Edit with AI: what is struck is cut, and the Text step shows the speech edited by hand", async () => {
    await page.locator('[data-act="ai-back"]').click();
    await page.waitForFunction(() => document.body.classList.contains("journey") && window.chrisCut.journey.screen === "text");
    // The pauses were cut in the project: more clips, shorter.
    await expect.poll(async () => await clips()).toBeGreaterThan(1);
    const d = await draft();
    expect(d.text.edited).toBe(true);
    expect(d.text.cut).toEqual([]);
    expect(d.fields["text.level"]).toMatchObject({ final: "manual", how: "chose" });
    expect(await page.locator('.jm-main [data-act="text-edited"]').isVisible()).toBe(true);
    expect(await page.locator(".jm-st-edited").count()).toBe(1);
    if (process.env.JOURNEY_SHOT) await page.screenshot({ path: process.env.JOURNEY_SHOT.replace(/\.png$/, "-back.png") });
    expect(errors).toEqual([]);
  });
});
