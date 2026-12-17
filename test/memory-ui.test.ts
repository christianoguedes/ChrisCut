/**
 * The assistant's memories in the chat, in headless Chrome with the FAKE agent
 * (never a real assistant): the line a saved memory leaves, with its scope mark
 * and its two icon buttons (undo, move to the other memory); undo strikes the
 * line and takes the item out of the memory; the "applied" line with one tag
 * per memory, a click opening Settings on the memories; and the "Learn by
 * itself" switch there.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ChatState, MemoryView, SettingsView } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const agent = fakeAgent();
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const get = async <T,>(u: string) => (await (await fetch(srv.url + u)).json()) as T;
const idle = () => expect.poll(async () => (await get<ChatState>("/api/chat")).busy, { timeout: 60_000 }).toBe(false);
/** One turn of the assistant: the tools it calls, then a word. */
const turn = async (tools: { name: string; input: Record<string, unknown> }[]) => {
  agent.script.push([{ tools }, { text: "ok" }]);
  expect((await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "go on" }) })).status).toBe(202);
  await idle();
};
const line = (id: string) => page.locator(`.chat .msg.memory[data-memory="${id}"]`);
const memory = () => get<MemoryView>("/api/memory");

beforeAll(async () => {
  const dir = await freshDir("memory-ui");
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

describe("memories in the chat", () => {
  it("a saved memory leaves one line: its scope, its text and two icon buttons", async () => {
    await turn([
      { name: "remember", input: { scope: "project", text: "Captions in yellow, two lines at most", kind: "style", evidence: "stated" } },
      { name: "remember", input: { scope: "global", text: "Never use stock music", kind: "avoid", evidence: "stated" } },
    ]);
    const mine = line("p1");
    await mine.waitFor();
    expect(await mine.getAttribute("data-memory-action")).toBe("saved");
    expect(await mine.locator(".mem-scope").textContent()).toBe(t("memory.scopeProject"));
    expect(await mine.locator(".mem-text").textContent()).toBe("Captions in yellow, two lines at most");
    expect(await mine.locator(".mem-ico").getAttribute("data-tip")).toBe(t("memory.saved"));
    // No sentence on screen: the two actions are icons with a tooltip.
    const buttons = mine.locator(".mem-actions button");
    expect(await buttons.evaluateAll((els) => els.map((e) => [(e as HTMLElement).dataset.act, (e as HTMLElement).dataset.tip, e.textContent!.trim()]))).toEqual([
      ["memory-undo", t("memory.undo"), ""],
      ["memory-move", t("memory.moveToGlobal"), ""],
    ]);
    const general = line("g1");
    expect(await general.locator(".mem-scope").textContent()).toBe(t("memory.scopeGlobal"));
    expect(await general.locator('[data-act="memory-move"]').getAttribute("data-tip")).toBe(t("memory.moveToProject"));
    // Quieter than a message of the conversation.
    const look = await mine.evaluate((el) => ({ size: parseFloat(getComputedStyle(el).fontSize), body: parseFloat(getComputedStyle(document.querySelector(".chat .msg.assistant")!).fontSize) }));
    expect(look.size).toBeLessThan(look.body);
    const m = await memory();
    expect(m.project).toContain("- [p1] Captions in yellow, two lines at most");
    expect(m.global).toContain("- [g1] Never use stock music");
  });

  it("undo strikes the line and takes the item out of the memory", async () => {
    await line("g1").locator('[data-act="memory-undo"]').click();
    await expect.poll(() => line("g1").getAttribute("data-undone")).toBe("");
    expect(await line("g1").evaluate((el) => el.classList.contains("gone"))).toBe(true);
    expect(await line("g1").locator(".mem-text").evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("line-through");
    expect(await line("g1").locator(".mem-actions").count()).toBe(0);
    expect((await memory()).global).not.toContain("Never use stock music");
    // The other one is as it was.
    expect(await line("p1").locator(".mem-actions button").count()).toBe(2);
    expect((await memory()).project).toContain("- [p1] Captions in yellow, two lines at most");
  });

  it("the other button moves the memory to the general ones: the line follows", async () => {
    await line("p1").locator('[data-act="memory-move"]').click();
    const moved = page.locator('.chat .msg.memory[data-memory-action="saved"]:not(.gone)');
    await expect.poll(() => moved.locator(".mem-scope").textContent()).toBe(t("memory.scopeGlobal"));
    const id = (await moved.getAttribute("data-memory"))!;
    expect(id).toMatch(/^g\d+$/);
    const m = await memory();
    expect(m.global).toContain(`- [${id}] Captions in yellow, two lines at most`);
    expect(m.project).not.toContain("Captions in yellow");
    expect(await moved.locator('[data-act="memory-move"]').getAttribute("data-tip")).toBe(t("memory.moveToProject"));
  });

  it("the memories the assistant is following show as tags; a click opens Settings on the memories", async () => {
    const id = (await page.locator('.chat .msg.memory[data-memory-action="saved"]:not(.gone)').getAttribute("data-memory"))!;
    await turn([{ name: "memory_applied", input: { ids: [id] } }]);
    const applied = page.locator('.chat .msg.memory.applied[data-memory-action="applied"]');
    await applied.waitFor();
    expect(await applied.locator(".mem-ico").getAttribute("data-tip")).toBe(t("memory.applied"));
    const tag = applied.locator(".mem-tag");
    expect(await tag.count()).toBe(1);
    expect(await tag.getAttribute("data-memory")).toBe(id);
    expect(await tag.getAttribute("data-tip")).toBe("Captions in yellow, two lines at most");
    expect(await tag.locator(".mem-scope").textContent()).toBe(t("memory.scopeGlobal"));
    expect(await tag.textContent()).toContain("Captions in yellow, two lines at most");
    await tag.click();
    const section = page.locator('.set-sec[data-sec="memorias"]');
    await section.waitFor();
    // "Learn by itself" lives there, on unless the person turns it off.
    const auto = section.locator(".set-memory-auto");
    expect(await auto.isChecked()).toBe(true);
    await auto.uncheck();
    await expect.poll(async () => (await get<SettingsView>("/api/settings")).memoryAuto).toBe(false);
    expect(errors).toEqual([]);
  });
});
