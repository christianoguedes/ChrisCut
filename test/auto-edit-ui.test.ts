/**
 * The Auto edit run's card in the editor (docs/AI-JOURNEY.md 3.4, J12), driven in headless Chrome
 * with the FAKE agent and a FAKE ElevenLabs (never a real assistant or API): the notice on the
 * chat's start screen (what is sent goes to the AI provider; the terms a click away), the green
 * button opening Edit with AI (the card has no setup face any more), a request with options (as an
 * older conversation sent it) showing the steps while the assistant works and the report, the
 * refinement chips, the card drawn again after a reload, and "Undo auto edit" bringing the
 * timeline back.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import type { AutoEditRun } from "../src/core/auto-edit.js";
import type { Learning } from "../src/core/learning.js";
import { t, tn } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ChatState, ProjectSnapshot } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const GOOD = "el-good-key-2222cccc";
let scribes = 0;
/** A fake ElevenLabs API (same signature as netFetch). */
async function fakeEleven(url: string, init: { method?: string; headers?: Record<string, string> } = {}): Promise<Response> {
  const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if (init.headers?.["xi-api-key"] !== GOOD) return json(401, { detail: { status: "invalid_api_key", message: "Invalid API key" } });
  if (url.endsWith("/v1/user/subscription")) return json(200, { tier: "creator", character_count: 0, character_limit: 100000 });
  if (url.endsWith("/v1/speech-to-text") && init.method === "POST") {
    scribes++;
    return json(200, { language_code: "por", language_probability: 0.98, text: "olá pessoal", words: [{ text: "olá", start: 0.2, end: 0.5, type: "word" }, { text: "pessoal", start: 1.0, end: 1.5, type: "word" }] });
  }
  return json(404, { detail: "not found" });
}

const agent = fakeAgent();
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const get = async <T,>(u: string) => (await (await fetch(srv.url + u)).json()) as T;
const post = (u: string, body: unknown = {}) => fetch(srv.url + u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const idle = () => expect.poll(async () => (await get<ChatState>("/api/chat")).busy, { timeout: 60_000 }).toBe(false);
const run = async () => (await get<{ run: AutoEditRun | null }>("/api/auto-edit")).run;
const clips = () => page.evaluate(() => window.chrisCut.store.project.clips.map((c) => c.id));
const chatOpen = () => page.evaluate(() => document.body.classList.contains("chat-open"));
const booted = () => page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });

const button = () => page.locator('.tl-toolbar [data-act="auto-edit"]');
const card = () => page.locator(".chat .ae-card");
/** The card's run face (steps, report, undo). */
const ran = () => card().locator(".ae-run");
/** A finished run is one line: its arrow opens the details. */
async function expand(): Promise<void> {
  await ran().locator('[data-act="expand"]').waitFor();
  if (await card().evaluate((e) => e.classList.contains("compact"))) await ran().locator('[data-act="expand"]').click();
  await expect.poll(() => card().evaluate((e) => e.classList.contains("compact"))).toBe(false);
}
/** Opens a past conversation of the history: the first one that is not the open one. */
async function openPast(): Promise<void> {
  await page.locator(".chat-history-btn").click();
  await page.locator(".chat-session:not(.current)").first().click();
  await expect.poll(() => page.locator(".chat-history").isVisible()).toBe(false);
}
const chip = (id: string) => card().locator(`.ae-chips [data-chip="${id}"]`);
const pressed = async (id: string) => (await chip(id).getAttribute("aria-pressed")) === "true";
const seconds = () => card().locator(".ae-seconds input");
/** The chips that are on, in the card's order. */
const on = () => card().locator('.ae-chips [data-chip][aria-pressed="true"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.chip));

beforeAll(async () => {
  const dir = await freshDir("auto-edit-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, agentQuery: agent.query, elevenLabsFetch: fakeEleven as never });
  expect((await post("/api/settings/elevenlabs-keys", { key: GOOD })).status).toBe(200);
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  // The chat starts hidden (only the first time: a reload keeps what the person left).
  await page.addInitScript(() => {
    if (localStorage.getItem("chrisCut.chatOpen") === null) localStorage.setItem("chrisCut.chatOpen", "0");
  });
  await page.goto(srv.url);
  await booted();
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("auto edit in the editor", () => {
  it("the chat's start screen says where what is sent goes, with the terms a click away", async () => {
    expect(await chatOpen()).toBe(false);
    await page.click("#chatToggle");
    const note = page.locator(".chat .chat-empty .chat-sent-note");
    await note.waitFor();
    expect(await note.textContent()).toContain(t("chat.sentNotice"));
    // Small and muted: quieter than the conversation.
    const look = await note.evaluate((el) => ({ size: parseFloat(getComputedStyle(el).fontSize), body: parseFloat(getComputedStyle(document.body).fontSize) }));
    expect(look.size).toBeLessThan(look.body);
    const link = note.locator("a");
    expect(await link.textContent()).toBe(t("chat.sentTerms"));
    expect(await link.getAttribute("href")).toBe("/api/about/terms");
    expect(await link.getAttribute("target")).toBe("_blank");
    // The link opens the terms, like the one in About.
    const terms = await fetch(srv.url + (await link.getAttribute("href")));
    expect(terms.status).toBe(200);
    expect(terms.headers.get("content-type")).toContain("text/plain");
    expect((await terms.text()).length).toBeGreaterThan(500);
    await page.click("#chatToggle");
    expect(await chatOpen()).toBe(false);
  });

  it("the green button opens Edit with AI: the chat's card has no setup face", async () => {
    expect(await button().textContent()).toContain(t("journey.title"));
    expect(await button().getAttribute("data-tip")).toBe(t("journey.openTip"));
    await button().click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.journey.isOpen)).toBe(true);
    expect(await page.locator('.ae-card[data-mode="setup"], .ae-request, .ae-go, .ae-chips').count()).toBe(0);
    await page.locator('[data-act="jm-leave"]').click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.journey.isOpen)).toBe(false);
    expect(errors).toEqual([]);
  });

  it("a request with options shows the run: the steps while the assistant works, then the report", async () => {
    const before = await clips();
    expect(before).toHaveLength(5);
    const done = [
      { id: "transcripts", label: "Transcrição", state: "done", note: "2 arquivos" },
      { id: "build", label: "Montagem", state: "done" },
    ];
    agent.script.push([
      {
        text: "Plano: abrir com o b-roll.",
        tools: [
          { name: "begin_auto_edit", input: { title: "Vídeo curto" } },
          { name: "auto_edit_progress", input: { steps: [{ id: "transcripts", label: "Transcrição", state: "running" }, { id: "build", label: "Montagem", state: "pending" }] } },
          { name: "ensure_transcripts", input: {} },
        ],
      },
      {
        tools: [
          { name: "auto_edit_progress", input: { steps: [done[0], { id: "build", label: "Montagem", state: "running", progress: 0.4 }] } },
          // Asks the person: the turn waits, so the running state can be looked at.
          { name: "Bash", input: { command: "rm -rf renders" } },
        ],
      },
      {
        tools: [
          { name: "patch_project", input: { ops: [{ op: "remove", path: "/clips/4" }] } },
          { name: "auto_edit_progress", input: { steps: done, report: "**30 s**, abre com o b-roll.\n\n- Legendas em tudo" } },
        ],
      },
      { text: "Pronto." },
    ]);
    if (!(await chatOpen())) await page.click("#chatToggle");
    // The checkpoint is the file on disk: what waits to be saved goes first (as the journey's build does).
    await page.evaluate(() => window.chrisCut.store.flush());
    expect((await post("/api/chat", { text: "Um vídeo curto e animado", context: { time: 0 }, autoEdit: { captions: true, narrator: true, duration: 30, cutPauses: true, calmPace: true } })).status).toBe(202);

    // The card becomes the run; the conversation and its box are back below it.
    await page.locator('.ae-card[data-mode="run"]').waitFor();
    expect(await page.locator(".chat .chat-list").isVisible()).toBe(true);
    expect(await page.locator(".chat .chat-composer").isVisible()).toBe(true);
    // The person's message: their text, and a compact mark with the options as small tags (never the raw block).
    const mine = page.locator(".chat .msg.user").last();
    await expect.poll(() => mine.textContent()).toContain("Um vídeo curto e animado");
    expect(await mine.locator(".ae-sent-title").textContent()).toBe(t("autoEdit.title"));
    expect(await mine.locator(".ae-tag").allTextContents()).toEqual(expect.arrayContaining([t("autoEdit.chip.captions"), t("autoEdit.chip.narrator"), `30 ${t("autoEdit.seconds")}`, t("autoEdit.chip.cutPauses"), t("autoEdit.chip.calmPace")]));
    expect(await mine.textContent()).not.toContain("<auto-edit>");
    expect(await page.locator(".chat .chat-sent-note").count()).toBe(0);

    // The assistant waits for an answer: the steps as it reported them.
    await page.locator(".chat .msg.permission.pending").waitFor({ timeout: 60_000 });
    await page.locator('.ae-card[data-state="running"] [data-step="build"][data-state="running"]').waitFor();
    expect(await ran().locator(".ae-title").textContent()).toBe(t("autoEdit.running"));
    expect(await ran().locator(".ae-run-title").textContent()).toBe("Vídeo curto");
    const steps = ran().locator(".ae-step");
    expect(await steps.evaluateAll((els) => els.map((e) => [(e as HTMLElement).dataset.step, (e as HTMLElement).dataset.state]))).toEqual([["transcripts", "done"], ["build", "running"]]);
    expect(await steps.nth(0).locator(".ae-step-label").textContent()).toBe("Transcrição");
    expect(await steps.nth(0).locator(".ae-step-note").textContent()).toBe("2 arquivos");
    expect(await steps.nth(0).locator(".ae-step-mark").getAttribute("data-tip")).toBe(t("autoEdit.stepDone"));
    expect(await steps.nth(1).locator(".ae-step-pct").textContent()).toBe("40%");
    expect(await steps.nth(1).locator(".ae-step-bar i").evaluate((el) => (el as HTMLElement).style.width)).toBe("40%");
    expect(await steps.nth(1).locator(".ae-step-mark").getAttribute("data-tip")).toBe(t("autoEdit.stepRunning"));
    // Nothing to undo or refine while it works.
    expect(await ran().locator('[data-act="undo"]').count()).toBe(0);
    expect(await ran().locator("[data-refine]").count()).toBe(0);
    expect(await ran().locator(".ae-report").count()).toBe(0);
    // The options reached the model as the <auto-edit> block, after the person's own words.
    const prompt = agent.calls.at(-1)!.prompt;
    expect(prompt).toMatch(/options: captions=on narrator=on .*duration=30 /);
    expect(prompt).toContain("calm_pace=on");
    // The flow's skills come with the block, once, and the person's words stay last.
    expect(prompt).toContain('</auto-edit>\n\n<skill name="chriscut-auto-edit" file="SKILL.md">');
    expect(prompt.endsWith("\n\nUm vídeo curto e animado")).toBe(true);
    // The missing transcripts were made (the fake ElevenLabs), once per file with sound.
    expect(scribes).toBe(2);

    await page.locator(".chat .msg.permission.pending .btn.primary").click();
    await page.locator('.ae-card[data-state="done"]').waitFor({ timeout: 60_000 });
    await idle();
    expect(await ran().locator(".ae-title").textContent()).toBe(t("autoEdit.done"));
    // Finished: one compact line with the undo and the arrow; the details open on demand.
    expect(await card().evaluate((e) => e.classList.contains("compact"))).toBe(true);
    expect(await ran().locator(".ae-step").count()).toBe(0);
    expect(await ran().locator('[data-act="undo"]').getAttribute("data-tip")).toBe(t("autoEdit.undo"));
    await expand();
    expect(await steps.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.state))).toEqual(["done", "done"]);
    const report = ran().locator(".ae-report");
    expect(await report.locator("b").textContent()).toBe("30 s");
    expect(await report.textContent()).toContain("abre com o b-roll");
    expect(await report.locator("li").textContent()).toBe("Legendas em tudo");
    // The edit is on the timeline.
    await expect.poll(clips).toEqual(["c1", "c2", "c3", "t1"]);
    await expect.poll(() => page.locator('#timeline [data-clip="logo1"]').count()).toBe(0);
    // The conversation went on below the card, as always.
    expect(await page.locator(".chat .msg.assistant").last().textContent()).toContain("Pronto.");
    // The run belongs to its own conversation: not over a new one; back in it from the history.
    await page.locator(`.chat [data-tip="${t("chat.newChat")}"]`).click();
    await expect.poll(() => card().isVisible()).toBe(false);
    await openPast();
    await page.locator('.ae-card[data-mode="run"][data-state="done"]').waitFor();
  });

  it("a refinement chip sends a follow-up message: the same auto edit, the same checkpoint", async () => {
    const id = (await run())!.id;
    await expand();
    const refine = ran().locator("[data-refine]");
    // At most six: "Shorter" and "More creative" first, the last fixed ones give way.
    expect(await refine.allTextContents()).toEqual(["shorter", "creative", "simpler", "dynamic", "calmer", "music"].map((k) => t(`autoEdit.refine.${k}` as "autoEdit.refine.shorter")));
    agent.script.push([{ text: "Mais curto agora." }]);
    await ran().locator('[data-refine="shorter"]').click();
    const mine = page.locator(".chat .msg.user").last();
    await expect.poll(() => mine.textContent()).toContain(t("autoEdit.refineMsg.shorter"));
    expect(await mine.locator(".ae-sent").count()).toBe(0);
    await expect.poll(() => page.locator(".chat .msg.assistant").last().textContent()).toContain("Mais curto agora.");
    await idle();
    expect(agent.calls.at(-1)!.prompt).not.toContain("<auto-edit>");
    expect(agent.calls.at(-1)!.prompt.endsWith(t("autoEdit.refineMsg.shorter"))).toBe(true);
    expect((await run())!.id).toBe(id);
    await expect.poll(() => ran().locator('[data-refine="shorter"]').isEnabled()).toBe(true);
    // The card belongs to the conversation that made the edit: a new one is free of it; back there, it returns.
    await page.locator(`.chat [data-tip="${t("chat.newChat")}"]`).click();
    await expect.poll(() => card().isVisible()).toBe(false);
    await openPast();
    await page.locator('.ae-card[data-mode="run"][data-state="done"]').waitFor();
    await expand();
    expect(await ran().locator("[data-refine]").count()).toBe(6);
  });

  it("after a reload the card is drawn again; \"Undo auto edit\" asks first and brings the timeline back", async () => {
    await page.reload();
    await booted();
    await page.locator('.ae-card[data-mode="run"][data-state="done"]').waitFor();
    await expand();
    expect(await ran().locator(".ae-report").textContent()).toContain("abre com o b-roll");
    expect(await ran().locator(".ae-step").count()).toBe(2);
    expect(await clips()).toHaveLength(4);

    const undo = ran().locator('.ae-undo[data-act="undo"]');
    expect((await undo.textContent())!.trim()).toBe(t("autoEdit.undo"));
    expect(await undo.getAttribute("data-tip")).toBe(t("autoEdit.undoTip"));
    // "Cancel" in the confirmation: nothing changes.
    const asked: string[] = [];
    page.once("dialog", (d) => (asked.push(d.message()), void d.dismiss()));
    await undo.click();
    await expect.poll(() => asked).toEqual([t("autoEdit.undoConfirm")]);
    expect(await clips()).toHaveLength(4);
    expect((await run())!.undone).toBeUndefined();
    // Confirmed: the project is the one from before the auto edit, on the timeline and on disk.
    page.once("dialog", (d) => void d.accept());
    await undo.click();
    await page.locator('.ae-card[data-state="undone"]').waitFor();
    await expect.poll(clips).toEqual(["c1", "c2", "c3", "t1", "logo1"]);
    await expect.poll(() => page.locator('#timeline [data-clip="logo1"]').count()).toBe(1);
    expect((await get<ProjectSnapshot>("/api/project")).project.clips.map((c) => c.id)).toEqual(["c1", "c2", "c3", "t1", "logo1"]);
    expect(await ran().locator(".ae-title").textContent()).toBe(t("autoEdit.undone"));
    expect(await ran().locator('[data-act="undo"]').count()).toBe(0);
    expect(await ran().locator("[data-refine]").count()).toBe(0);
    expect((await run())!.undone).toBe(true);
    // The undo is one step of the editor's own history too: its undo brings the edit back, its redo undoes it again.
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(clips).toHaveLength(4);
    await page.evaluate(() => window.chrisCut.store.redo());
    await expect.poll(clips).toHaveLength(5);

    // Hidden: the card stays out of the way, also after a reload; the button still opens a new request.
    await ran().locator('[data-act="hide"]').click();
    expect(await card().isVisible()).toBe(false);
    await page.reload();
    await booted();
    await page.locator(".chat .chat-list").waitFor();
    await expect.poll(async () => (await run())?.undone).toBe(true);
    expect(await card().isVisible()).toBe(false);
  });
});
