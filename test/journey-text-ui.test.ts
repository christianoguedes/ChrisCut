/**
 * Edit with AI's Text step in the real interface (docs/AI-JOURNEY.md 11): the footer and its
 * next button stay on screen over a long text (the shell is a flex column, never a grid whose
 * rows shift); the target length is picked from the presets or typed; the translation is made
 * side by side in the step (11.4), one row per phrase, a phrase struck in both columns by a
 * click on its words, and a translation corrected by hand stays. The assistant is the FAKE
 * agent: translate requests are answered with "[pt] …", never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { value, type JourneyDraft } from "../src/core/journey-draft.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const fa = fakeAgent();
/** Translate requests get "[pt] " + each caption; everything else goes to the fake agent's script. */
const query: typeof fa.query = (params, helpers) => {
  const prompt = String((params as { prompt: unknown }).prompt);
  if (prompt.includes("<captions>")) {
    const items = [...prompt.matchAll(/^(\d+): (.*)$/gm)].map((m) => ({ i: Number(m[1]), text: "[pt] " + m[2] }));
    fa.script.unshift([{ structured: { items } }]);
  }

  return fa.query(params, helpers);
};

/** The plan's requests (their prompt is a stream): a change asked with words gets a shorter target. */
const planQuery = ((params: { prompt: AsyncIterable<{ message: { content: unknown } }> }, helpers: unknown) =>
  (async function* () {
    const msgs: { message: { content: unknown } }[] = [];
    for await (const m of params.prompt) msgs.push(m);
    const text = JSON.stringify(msgs.map((m) => m.message.content));
    // A change asked in the assistant's box before the build: the plan's revise.
    if (text.includes("<instruction>")) fa.script.unshift([{ structured: { fields: [{ field: "text.target", value: "30" }], script: null, because: "Mais curto." } }]);
    yield* (fa.query as unknown as (p: unknown, h: unknown) => AsyncIterable<unknown>)({ ...params, prompt: (async function* () { yield* msgs; })() }, helpers);
  })()) as unknown as VisionQuery;

const D = 120;
const SPEECH =
  "good morning what a lovely day it is out there. i think today i'll talk about the end of the year because it's close. are you all set for christmas? " +
  "are you one of these people that have already bought things and got stuff in place. i bought everything early and thought i was ahead of the curve here. " +
  "this year i feel like i'm not which is odd when it's the last quarter so i need to get moving on that. i use it for speed and research and a daily briefing. " +
  "if you use it as a tool you get it to enhance what you're doing. nobody is writing your comments for you. that is all for today and thank you for watching.";

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const draft = async () => (await page.evaluate(() => window.chrisCut.journey.draft())) as unknown as JourneyDraft;
const field = async (id: string) => value(await draft(), id);

beforeAll(async () => {
  const dir = await freshDir("journey-text-ui");
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", `testsrc2=s=320x180:r=30:d=${D}`, "-f", "lavfi", "-i", `sine=f=330:d=${D}:sample_rate=48000`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, "media", "fala.mp4"),
  ]);
  let at = 0.3;
  const words = `${SPEECH} ${SPEECH}`.split(/\s+/).map((text, id) => {
    const start = at;
    const end = start + 0.12 + text.length * 0.04;
    at = end + (/[.?]$/.test(text) ? 0.9 : 0.06);
    return { id, text, start: +start.toFixed(3), end: +end.toFixed(3), type: "word" };
  });
  const tdir = path.join(dir, ".chris-cache", folderName("transcripts"));
  fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(tdir, "fala.json"), JSON.stringify({ transcript: { assetId: "fala", language: "en", duration: D, words, model: "x", engine: "local", createdAt: new Date().toISOString() }, analysis: null }));
  const file = path.join(dir, "fala.chris");
  fs.writeFileSync(file, JSON.stringify({ format: { width: 320, height: 400, fps: 30 }, assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: D }] }));
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, agentQuery: query, journeyPlan: { query: planQuery } });
  browser = await chromium.launch();
  // A short window: the text is longer than the screen.
  page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.locator('.tl-toolbar [data-act="auto-edit"]').click();
  await page.locator('[data-act="request-text"]').fill("Um vídeo de 45 s cortando as pausas, com legenda em português");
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

describe("Edit with AI: the Text step", () => {
  it("what the request says is already filled in: the target, and the captions translated side by side", async () => {
    // Read from the request's own words (journey-request.ts), whatever the planner answered.
    expect(await field("text.target")).toBe("45");
    expect(await page.locator('.jm-main [data-act="target"]').textContent()).toContain("0:45");
    expect(await field("captions.language")).toBe("pt-BR");
    expect(await field("text.pause")).toBe("1");
    await expect.poll(() => page.locator(".jm-both .jm-tr").first().textContent(), { timeout: 30_000 }).toBe("[pt] good morning what a lovely day it is out there.");
    expect(errors).toEqual([]);
  });

  it("the side column holds the assistant itself, small: the whole conversation, without opening anything", async () => {
    const chat = page.locator('.jm-side [data-act="journey-talk"] > .chat.compact');
    await expect.poll(() => chat.locator(".msg.user").first().textContent()).toContain("Um vídeo de 45 s cortando as pausas, com legenda em português");
    await expect.poll(() => chat.locator(".msg.assistant").first().textContent()).toContain("From your request:");
    // The same panel as everywhere: its history, new conversation, attach and model.
    for (const sel of [".chat-history-btn", ".chat-attach", ".chat-model"]) expect(await chat.locator(sel).count(), sel).toBe(1);
    expect(await chat.locator(".chat-list").evaluate((el) => getComputedStyle(el).overflowY)).toBe("auto");
    if (process.env.JOURNEY_SHOT) await page.screenshot({ path: process.env.JOURNEY_SHOT });
    expect(errors).toEqual([]);
  });

  it("expanded, the same panel is over the screen (not one more column); shrunk, it is back in the side column", async () => {
    const sideBox = (await page.locator(".jm-side").boundingBox())!;
    await page.locator('.jm-side [data-act="chat-expand"]').click();
    const over = page.locator(".jm-assist > .chat");
    await expect.poll(() => over.isVisible()).toBe(true);
    expect(await page.locator(".jm-side .chat").count()).toBe(0);
    // The side column and the main column keep their places: the panel lies over them.
    expect((await page.locator(".jm-side").boundingBox())!).toEqual(sideBox);
    const o = (await over.boundingBox())!;
    expect(o.x + o.width).toBeCloseTo(page.viewportSize()!.width, 0);
    expect(o.x).toBeLessThan(sideBox.x);
    await page.locator('.jm-assist [data-act="chat-expand"]').click();
    await expect.poll(() => page.locator('.jm-side [data-act="journey-talk"] > .chat').count()).toBe(1);
    expect(await page.locator(".jm-assist").isHidden()).toBe(true);
    expect(errors).toEqual([]);
  });

  it("before the build, what is written in the side's box changes the plan, and both go in the conversation", async () => {
    const chat = page.locator('.jm-side [data-act="journey-talk"] > .chat');
    await chat.locator("textarea").fill("mais curto, 30 s");
    await chat.locator("textarea").press("Enter");
    await expect.poll(() => field("text.target"), { timeout: 30_000 }).toBe("30");
    await expect.poll(() => chat.locator(".msg.user:not(.pending)").last().textContent()).toBe("mais curto, 30 s");
    await expect.poll(() => chat.locator(".msg.assistant").last().textContent()).toContain("Mais curto.");
    expect(await chat.locator("textarea").inputValue()).toBe("");
    // Put back as the request asked, for the tests after this one.
    await page.evaluate(() => window.chrisCut.journey.undo(false));
    await expect.poll(() => field("text.target")).toBe("45");
    expect(errors).toEqual([]);
  });

  it("the request is in the assistant's conversation, with what it fixed", async () => {
    await page.locator('[data-act="assistant"]').click();
    const user = page.locator(".jm-assist .msg.user").first();
    await expect.poll(() => user.textContent()).toContain("Um vídeo de 45 s cortando as pausas, com legenda em português");
    await expect.poll(() => page.locator(".jm-assist .msg.assistant").first().textContent()).toContain("From your request:");
    await page.locator('[data-act="assistant"]').click();
    expect(errors).toEqual([]);
  });

  it("the footer and its next button stay inside the window over a long text", async () => {
    const vh = page.viewportSize()!.height;
    const foot = (await page.locator(".jm-foot").boundingBox())!;
    expect(foot.y + foot.height).toBeLessThanOrEqual(vh + 1);
    expect(foot.y).toBeGreaterThan(vh / 2);
    const nextBtn = page.locator(".jm-foot .jm-next").first();
    expect(await nextBtn.isVisible()).toBe(true);
    // The text is longer than the window: it scrolls inside the page, the footer does not move.
    expect(await page.locator(".jm-main").evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
    await page.locator(".jm-main").evaluate((e) => (e.scrollTop = e.scrollHeight));
    expect((await page.locator(".jm-foot").boundingBox())!.y).toBeCloseTo(foot.y, 0);
    expect(errors).toEqual([]);
  });

  it("the target length: a preset, a typed m:ss, then free", async () => {
    await page.locator('.jm-main [data-act="target"]').click();
    await page.locator('[data-act="target-preset"][data-value="60"]').click();
    await expect.poll(() => field("text.target")).toBe("60");
    await page.locator('.jm-main [data-act="target"]').click();
    await page.locator('[data-act="target-input"]').fill("1:30");
    await page.locator('[data-act="target-ok"]').click();
    await expect.poll(() => field("text.target")).toBe("90");
    await page.locator('.jm-main [data-act="target"]').click();
    await page.locator('[data-act="target-preset"][data-value="0"]').click();
    await expect.poll(() => field("text.target")).toBe("0");
    expect(errors).toEqual([]);
  });

  it("translate: side by side, a phrase struck in both columns, a translation corrected by hand", async () => {
    await page.locator('.jm-main [data-act="jm-translate"]').click();
    await page.locator('[data-act="capl-lang"][data-lang="pt-BR"]').click();
    await expect.poll(() => field("captions.language")).toBe("pt-BR");
    await expect.poll(() => page.locator(".jm-both .jm-tr").first().textContent(), { timeout: 30_000 }).toBe("[pt] good morning what a lovely day it is out there.");
    const rows = page.locator(".jm-both-row[data-phrase]");
    expect(await rows.count()).toBeGreaterThan(5);
    // A click on a word strikes its whole phrase, in both columns.
    const row = rows.nth(2);
    await row.locator(".jm-said .jm-w").nth(1).click();
    await expect.poll(() => row.evaluate((e) => e.classList.contains("all-cut"))).toBe(true);
    expect(await row.locator(".jm-tr").evaluate((e) => e.classList.contains("cut"))).toBe(true);
    // Corrected by hand: kept as the person's own.
    const first = rows.first().locator('[data-act="translation"]');
    await first.click();
    await page.locator(".jm-tr-input").fill("Bom dia, que dia lindo lá fora.");
    await page.keyboard.press("Enter");
    await expect.poll(() => first.textContent()).toBe("Bom dia, que dia lindo lá fora.");
    expect(await first.evaluate((e) => e.classList.contains("fixed"))).toBe(true);
    const d = await draft();
    const key = (await rows.first().getAttribute("data-phrase"))!;
    expect(d.text.translation?.phrases[key]).toMatchObject({ text: "Bom dia, que dia lindo lá fora.", fixed: true });
    // The footer is still there with the side-by-side view.
    expect(await page.locator(".jm-foot .jm-next").first().isVisible()).toBe(true);
    expect(errors).toEqual([]);
  });
});
