/**
 * The animation guide (web/src/ui/anim-guide.ts) driven in headless Chrome:
 * Animation in the top bar starts a new conversation with the guide in its
 * place (the old one stays in the history), the options follow their rules,
 * what is marked goes with the message as hints for the model (the chat's
 * FAKE agent) and shows on the person's bubble, and a narration the assistant
 * records (a FAKE ElevenLabs) plays in the chat.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ChatSessionInfo, ChatState } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const KEY = "el-guide-ui-7777ffff";
let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;
let settings: UserSettings;
let keyId = "";
const errors: string[] = [];
const spoken: string[] = [];
const agent = fakeAgent();

async function fakeEleven(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if (init.headers?.["xi-api-key"] !== KEY) return json({}, 401);
  const u = new URL(url);
  if (u.pathname === "/v1/user/subscription") return json({ tier: "free", character_count: 100, character_limit: 10000 });
  if (u.pathname === "/v1/voices") return json({ voices: [{ voice_id: "clara", name: "Clara", category: "premade", preview_url: null }] });
  if (u.pathname === "/v1/shared-voices") return json({ voices: [] });
  if (u.pathname.endsWith("/with-timestamps")) {
    const body = JSON.parse(init.body ?? "{}") as { text: string };
    spoken.push(body.text);
    const characters = [...body.text];
    return json({
      audio_base64: Buffer.from("ID3voice").toString("base64"),
      alignment: { characters, character_start_times_seconds: characters.map((_, i) => i * 0.03), character_end_times_seconds: characters.map((_, i) => (i + 1) * 0.03) },
    });
  }
  return json({}, 404);
}

beforeAll(async () => {
  dir = await freshDir("anim-guide-ui");
  await mkdir(path.join(dir, "proj"), { recursive: true });
  const file = path.join(dir, "proj", "guia.chris");
  await writeFile(file, JSON.stringify({ format: { aspect: "9:16", width: 180, height: 320, fps: 30 } }));
  settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  keyId = await settings.addElevenLabsKey(KEY);
  srv = await startServer({ projectFile: file, port: 0, log: false, settings, renderHyperframes: false, encoderProbe: async () => false, agentQuery: agent.query, elevenLabsFetch: fakeEleven as never });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => !!window.chrisCut?.state());
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

const chatState = async () => (await (await fetch(srv.url + "/api/chat")).json()) as ChatState;
const idle = () => expect.poll(async () => (await chatState()).busy).toBe(false);
const guide = () => page.locator(".chat-guide");
const sec = (id: string) => guide().locator(`.guide-sec[data-sec="${id}"]`);
const openSec = async (id: string) => {
  if (!(await sec(id).evaluate((el) => el.classList.contains("open")))) await sec(id).locator(".guide-sec-head").click();
};
const opt = (id: string, o: string) => sec(id).locator(`.guide-opt[data-opt="${o}"]`);
const tags = () => page.locator(".chat-guide-tags .guide-tag").evaluateAll((els) => els.map((e) => e.getAttribute("data-guide")));
const label = (s: string, o: string) => t(`animGuide.o.${s}.${o}` as never);

describe("the animation guide in the chat", () => {
  it("Animation opens the assistant with the guide: a new conversation, the one before in the history", async () => {
    // A conversation that already has something.
    agent.script.push([{ text: "feito" }]);
    await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "corta o começo" }) });
    await idle();
    expect((await chatState()).items.length).toBeGreaterThan(0);

    // "Create animation" lives on the timeline's toolbar, next to auto edit (no longer in the top bar).
    expect(await page.locator("#newAnimation").count()).toBe(0);
    const create = page.locator('#timeline [data-act="new-animation"]');
    expect((await create.textContent())!.trim()).toBe(t("animGuide.create"));
    expect(await create.evaluate((e) => e.previousElementSibling?.getAttribute("data-act"))).toBe("auto-edit");
    await create.click();
    await expect.poll(() => guide().isVisible()).toBe(true);
    // A card like auto edit's: its title and what an animation is.
    expect(await guide().locator(".guide-title").textContent()).toBe(t("animGuide.create"));
    expect(await guide().locator(".guide-explain").textContent()).toBe(t("animGuide.explain"));
    expect(await guide().evaluate((e) => getComputedStyle(e).borderTopStyle)).toBe("solid");
    await expect.poll(async () => (await chatState()).items.length).toBe(0);
    expect(await page.locator(".chat-list").isVisible()).toBe(false);
    const sessions = (await (await fetch(srv.url + "/api/chat/sessions")).json()) as { sessions: ChatSessionInfo[] } | ChatSessionInfo[];
    expect(JSON.stringify(sessions)).toContain("corta o começo");
    // Nine sections, the first open, nothing marked: no tags, and the narration reads "off".
    expect(await guide().locator(".guide-sec").count()).toBe(9);
    expect(await sec("what").evaluate((el) => el.classList.contains("open"))).toBe(true);
    expect(await page.locator(".chat-guide-tags").isVisible()).toBe(false);
    expect(await sec("sound").locator(".sum").textContent()).toBe(t("animGuide.off"));
    expect(await sec("style").locator(".sum").textContent()).toBe(t("animGuide.auto"));
    expect(await page.locator(".chat textarea").getAttribute("placeholder")).toBe(t("animGuide.placeholder"));
  });

  it("options follow their rules, and what is marked shows as tags over the box", async () => {
    await opt("what", "chart").click();
    await opt("what", "number").click();
    expect(await sec("what").locator(".sum").textContent()).toBe(label("what", "number"));
    await openSec("style");
    // One section open at a time.
    expect(await sec("what").evaluate((el) => el.classList.contains("open"))).toBe(false);
    await opt("style", "cartoon").click();
    await opt("style", "d3").click();
    expect(await tags()).toEqual(["what.number", "style.d3", "style.cartoon"]);
    // A tag's × unmarks it.
    await page.locator('.chat-guide-tags [data-guide="style.cartoon"] button').click();
    expect(await opt("style", "cartoon").getAttribute("aria-pressed")).toBe("false");

    // "Marked range" needs a range on the timeline.
    await openSec("duration");
    await opt("duration", "range").click();
    await expect.poll(() => page.locator("#message").textContent()).toContain(t("animGuide.noRange"));
    expect(await opt("duration", "range").getAttribute("aria-pressed")).toBe("false");
    await opt("duration", "s10").click();

    // Narration: off until marked; the tone shows only with it.
    await openSec("sound");
    expect(await sec("sound").locator(".guide-group").count()).toBe(2);
    await opt("sound", "narration").click();
    await expect.poll(() => sec("sound").locator(".guide-group").count()).toBe(3);
    await opt("sound", "toneCalm").click();
    expect(await tags()).toEqual(["what.number", "duration.s10", "style.d3", "sound.narration", "sound.toneCalm"]);
  });

  it("sending: the options go as hints for the model and show on the message; the recorded narration plays in the chat", async () => {
    const folder = path.join("anim", "cofre");
    agent.script.push([{ text: "Roteiro: 1. Cofre vazio. Narração: “Cem reais por mês parece pouco.” Posso gerar?" }]);
    await page.locator(".chat textarea").fill("Mostre os R$ 100 por mês virando R$ 16.388");
    await page.locator(".chat textarea").press("Enter");
    await expect.poll(() => agent.calls.length).toBe(2);
    await idle();
    const prompt = agent.calls[1].prompt;
    expect(prompt).toContain("<animation-guide>");
    expect(prompt).toContain("- What it is: a number or data point");
    expect(prompt).toContain("- Length: about 10 seconds");
    expect(prompt).toContain("- Style: 3D");
    expect(prompt).toContain("an ElevenLabs voice-over, calm tone");
    expect(prompt).toContain("write it yourself in the script");
    expect(prompt.indexOf("</animation-guide>")).toBeLessThan(prompt.indexOf("Mostre os R$ 100"));
    // The guide gave way to the conversation; the person's message keeps its options.
    expect(await guide().isVisible()).toBe(false);
    expect(await page.locator(".chat-guide-tags").isVisible()).toBe(false);
    expect(await page.locator(".msg.user .msg-tags .guide-tag").allTextContents()).toEqual([label("what", "number"), label("duration", "s10"), label("style", "d3"), label("sound", "narration"), label("sound", "toneCalm")]);
    expect(await page.locator(".chat textarea").getAttribute("placeholder")).not.toBe(t("animGuide.placeholder"));

    // The person approves; the assistant records. Nothing marked now: no guide block.
    agent.script.push([{ tools: [{ name: "narrate", input: { folder, text: "[calm] Cem reais por mês parece pouco." } }] }, { text: "Gravei." }]);
    await page.locator(".chat textarea").fill("pode gerar");
    await page.locator(".chat textarea").press("Enter");
    await expect.poll(() => agent.calls.length).toBe(3);
    await idle();
    expect(agent.calls[2].prompt).not.toContain("<animation-guide>");
    expect(spoken).toEqual(["[calm] Cem reais por mês parece pouco."]);
    expect(existsSync(path.join(dir, "proj", folder, "sounds", "narration.mp3"))).toBe(true);
    await expect.poll(() => page.locator(".msg.audio audio").count()).toBe(1);
    expect(await page.locator(".msg.audio audio").getAttribute("src")).toMatch(/^\/tts\/[a-f0-9]{24}\.mp3$/);
    expect(await page.locator(".msg.audio .audio-label").textContent()).toBe("Cem reais por mês parece pouco.");
  });

  it("the options button reopens the guide in the same conversation; the history closes it", async () => {
    const items = (await chatState()).items.length;
    await page.locator('.chat-bar [data-act="guide"]').click();
    await expect.poll(() => guide().isVisible()).toBe(true);
    expect((await chatState()).items.length).toBe(items);
    expect(await tags()).toEqual([]);
    await guide().locator('[data-act="guide-close"]').click();
    expect(await guide().isVisible()).toBe(false);
    expect(await page.locator(".chat-list").isVisible()).toBe(true);
    await page.locator('.chat-bar [data-act="guide"]').click();
    await page.locator(".chat-history-btn").click();
    await expect.poll(() => guide().isVisible()).toBe(false);
    await page.locator(".chat-history-btn").click();
  });

  it("without an ElevenLabs key the narration is not marked: the person is sent to Settings", async () => {
    await settings.removeElevenLabsKey(keyId);
    await page.click('[data-act="new-animation"]');
    await expect.poll(() => guide().isVisible()).toBe(true);
    await openSec("sound");
    await opt("sound", "narration").click();
    await expect.poll(() => page.locator("#message").textContent()).toContain(t("animGuide.noKey"));
    expect(await opt("sound", "narration").getAttribute("aria-pressed")).toBe("false");
    await expect.poll(() => page.locator("dialog[open]").count()).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});
