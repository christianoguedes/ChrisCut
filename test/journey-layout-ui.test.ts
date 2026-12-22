/**
 * Edit with AI's screens laid out as drawn (docs/AI-JOURNEY.md 11, 12, 13; the pictures in
 * docs/ai-journey): a source mark sits against its own control in the Text step's toolbar; the
 * Script's lines are rows of the same grid as their column titles (what is heard to the right of
 * what is seen, never stacked) and the side column's ask box stays in view; on the Framing screen each shot is a card with its window inside
 * the frame, "How it looks" stays inside the side column, and the footer's next button is on top
 * and moves on. The owner's request of 21 Dec, a 16:9 file in a 4:5 frame, the FAKE agent and a
 * fake person detector: never a real assistant or model.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const fa = fakeAgent();
const D = 40;
const SPEECH =
  "good morning what a lovely day it is out there. i think today i'll talk about the end of the year because it's close. are you all set for christmas? " +
  "i use it for speed and research and a daily briefing. if you use it as a tool you get it to enhance what you're doing. that is all for today and thank you for watching.";

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const screen = () => page.evaluate(() => window.chrisCut.journey.screen);
type Box = { x: number; y: number; width: number; height: number };
const box = async (sel: string): Promise<Box> => {
  const b = await page.locator(sel).first().boundingBox();
  if (!b) throw new Error(`${sel} is not shown`);
  return b;
};
const inside = (a: Box, b: Box) => a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.width <= b.x + b.width + 1 && a.y + a.height <= b.y + b.height + 1;

beforeAll(async () => {
  const dir = await freshDir("journey-layout-ui");
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", `testsrc2=s=320x180:r=30:d=${D}`, "-f", "lavfi", "-i", `sine=f=330:d=${D}:sample_rate=48000`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(dir, "media", "fala.mp4"),
  ]);
  let at = 0.3;
  const words = SPEECH.split(/\s+/).map((text, id) => {
    const start = at;
    const end = start + 0.12 + text.length * 0.04;
    at = end + (/[.?]$/.test(text) ? 0.9 : 0.06);
    return { id, text, start: +start.toFixed(3), end: +end.toFixed(3), type: "word" };
  });
  const tdir = path.join(dir, ".chris-cache", folderName("transcripts"));
  fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(tdir, "fala.json"), JSON.stringify({ transcript: { assetId: "fala", language: "en", duration: D, words, model: "x", engine: "local", createdAt: new Date().toISOString() }, analysis: null }));
  const file = path.join(dir, "fala.chris");
  fs.writeFileSync(file, JSON.stringify({ format: { aspect: "4:5", width: 320, height: 400, fps: 30 }, assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: D }] }));
  const model = path.join(dir, "fake-yolox.onnx");
  fs.writeFileSync(model, "not a model");
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    settings,
    agentQuery: fa.query,
    journeyPlan: { query: fa.query as unknown as VisionQuery },
    reframeModel: { override: () => model },
    // The one who speaks in the middle of every frame, somebody smaller beside: there is someone to choose.
    reframeDetector: () => async () => [[0.42, 0.1, 0.58, 0.95, 0.9], [0.1, 0.4, 0.18, 0.9, 0.8]],
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.locator('.tl-toolbar [data-act="auto-edit"]').click();
  await page.locator('[data-act="request-text"]').fill("faça um enquadramento na pessoa que fala, nao deixe muito espaço na cabeça, coloque legendas em pt-br, resuma o video para caber em 45, coloque musica tranquila");
  await page.locator('.jm-foot [data-act="propose"]').click();
  await page.waitForFunction(() => !/^(request|waiting)$/.test(window.chrisCut.journey.screen ?? ""), null, { timeout: 60_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("Edit with AI: the screens' layout", () => {
  it("Text: a source mark sits against its own control, not halfway to the next", async () => {
    await page.evaluate(() => window.chrisCut.journey.go("text"));
    await expect.poll(screen).toBe("text");
    await page.locator(".jm-target-wrap .jm-src").waitFor();
    // Measured in one go: the toolbar repaints while the plan settles.
    const gap = () =>
      page.evaluate(() => {
        const c = document.querySelector('.jm-target-wrap [data-act="target"]')?.getBoundingClientRect();
        const m = document.querySelector(".jm-target-wrap .jm-src")?.getBoundingClientRect();
        return c && m && c.width ? m.left - c.right : null;
      });
    await expect.poll(gap).not.toBeNull();
    expect(await gap()).toBeLessThan(6);
    expect(errors).toEqual([]);
  });

  it("Script: each line is a row of the columns' grid", async () => {
    await page.evaluate(() => window.chrisCut.journey.go("script"));
    await expect.poll(screen).toBe("script");
    await page.locator(".jm-beat .jm-c3").first().waitFor();
    const seen = await box(".jm-beat .jm-c2");
    const heard = await box(".jm-beat .jm-c3");
    // What is heard is to the right of what is seen, on the same line.
    expect(heard.x).toBeGreaterThanOrEqual(seen.x + seen.width);
    expect(Math.abs(heard.y - seen.y)).toBeLessThan(4);
    // Under its column title.
    const title = await box(".jm-script-cols > span:nth-child(3)");
    expect(Math.abs(title.x - heard.x)).toBeLessThan(3);
    // The number, start and length stay apart, one per line.
    const meta = await page.locator(".jm-beat .jm-c1-meta").first().evaluate((el) => [...el.children].map((c) => (c as HTMLElement).getBoundingClientRect().top));
    expect(meta[1]).toBeGreaterThan(meta[0]);
    // The side column fits: the assistant's box is in view at its bottom, not pushed under the footer.
    expect(inside(await box(".jm-side .chat-composer"), await box(".jm-side"))).toBe(true);
    expect(errors).toEqual([]);
  });

  it("Framing: the window inside each card, How it looks inside the side column, and next moves on", async () => {
    await page.evaluate(() => window.chrisCut.journey.go("framing"));
    await expect.poll(screen).toBe("framing");
    await page.locator('.jm-shot [data-act="shot-person"]').first().waitFor();
    const frame = await box(".jm-shot-frame");
    expect(inside(await box(".jm-shot-frame .jm-crop"), frame)).toBe(true);
    expect(inside(await box('.jm-shot [data-act="shot-person"]'), frame)).toBe(true);
    // The person's box is in the middle of the frame, as the detector said.
    const person = await box('.jm-shot [data-act="shot-person"]');
    expect(Math.abs(person.x + person.width / 2 - (frame.x + frame.width / 2))).toBeLessThan(frame.width * 0.05);
    const side = await box(".jm-side");
    const result = await box('[data-act="framing-result"]');
    expect(inside(result, side)).toBe(true);
    expect(result.width / result.height).toBeCloseTo(320 / 400, 1);
    expect(inside(await box(".jm-side .chat-composer"), side)).toBe(true);
    // Nothing covers the footer: the point at the middle of the next button is the button.
    const next = page.locator(".jm-foot .jm-next, .jm-foot [data-act='jm-next']").first();
    const n = (await next.boundingBox())!;
    const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".jm-foot"), [n.x + n.width / 2, n.y + n.height / 2]);
    expect(hit).toBe(true);
    await next.click();
    await expect.poll(screen).not.toBe("framing");
    expect(errors).toEqual([]);
  });
});
