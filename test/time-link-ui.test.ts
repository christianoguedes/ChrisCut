/**
 * Time links in the assistant's answers, in headless Chrome with the FAKE
 * agent: "[0:02.5](#t=2.5)" is drawn as a link with a tooltip and a click puts
 * the playhead there; the clip form maps the clip's own time to the timeline.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ChatState } from "../src/server/types.js";
import type { Project } from "../src/schema/project.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const agent = fakeAgent();
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const get = async <T,>(u: string) => (await (await fetch(srv.url + u)).json()) as T;
const say = async (text: string) => {
  agent.script.push([{ text }]);
  expect((await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "where?" }) })).status).toBe(202);
  await expect.poll(async () => (await get<ChatState>("/api/chat")).busy, { timeout: 60_000 }).toBe(false);
};
const time = () => page.evaluate(() => window.chrisCut!.state().time);

beforeAll(async () => {
  const dir = await freshDir("time-link-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, agentQuery: agent.query });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  if (!(await page.evaluate(() => document.body.classList.contains("chat-open")))) await page.click("#chatToggle");
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("time links in the chat", () => {
  it("a click on a timeline time puts the playhead there, and the page does not follow the fragment", async () => {
    await say("Look at [0:02.5](#t=2.5).");
    const link = page.locator(".chat .msg.assistant a.time-link").last();
    await link.waitFor();
    expect(await link.getAttribute("data-tip")).toBe(t("chat.timeLinkTip"));
    expect(await link.textContent()).toBe("0:02.5");
    const url = page.url();
    await link.click();
    await expect.poll(time).toBeCloseTo(2.5, 2);
    expect(page.url()).toBe(url);
  });

  it("a frame, and a clip's own time mapped through its in point and speed", async () => {
    const project = (await get<{ project: Project }>("/api/project")).project;
    const fps = project.format.fps;
    const clip = project.clips.find((c) => (c.duration ?? 0) > 1 || c.out !== undefined)!;
    await say(`[frame](#f=${fps}) and [inside](#t=${(clip.in ?? 0) + 0.5}&clip=${clip.id})`);
    // The page draws the answer after the server is free: until then the last message is the one before.
    const links = page.locator(".chat .msg.assistant", { hasText: "inside" }).locator("a.time-link");
    await links.nth(1).waitFor();
    await links.nth(0).click();
    await expect.poll(time).toBeCloseTo(1, 2);
    await links.nth(1).click();
    await expect.poll(time).toBeCloseTo(clip.start + 0.5 / (clip.speed ?? 1), 2);
    expect(errors).toEqual([]);
  });
});
