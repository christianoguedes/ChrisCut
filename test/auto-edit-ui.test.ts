/**
 * Auto edit in the editor, driven in headless Chrome with the FAKE agent and a
 * FAKE ElevenLabs (never a real assistant or API): the notice on the chat's
 * start screen (what is sent goes to the AI provider; the terms a click away),
 * the green wand button of the timeline toolbar opening the hidden chat with
 * the card (web/src/ui/auto-edit.ts), the media marks, the option chips
 * (toggles, the duration field, "more…", remembered per project), sending the
 * request with the options, the steps while the assistant works, the report
 * with its refinement chips, the card drawn again after a reload, "Undo auto
 * edit" bringing the timeline back, and the empty timeline. Then what the card
 * learns (learning.json, shared by every project of the person): the marks,
 * the creativity and the style in another project, the old per-project marks
 * taken over once, the reset button, an option that moves to the main row by
 * use, the options a timeline cannot use, the options the assistant or the
 * person created, and the follow-ups the assistant made for one edit.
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

  it("the green wand button on the timeline opens the hidden chat with the card", async () => {
    const b = button();
    await b.waitFor();
    expect((await b.textContent())!.trim()).toBe(t("autoEdit.title"));
    expect(await b.getAttribute("data-tip")).toBe(t("autoEdit.buttonTip"));
    expect(await b.getAttribute("data-icon")).toBe("wand");
    // Green, like "Create animation" beside it (each opens a job of its own in the assistant), unlike every other button of the toolbar.
    const colors = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".tl-toolbar .ib")].map((el) => [el.dataset.act ?? "", getComputedStyle(el).color] as const));
    expect(colors.find(([act]) => act === "auto-edit")![1]).toBe("rgb(143, 227, 184)");
    expect(colors.filter(([, c]) => c === "rgb(143, 227, 184)").map(([act]) => act)).toEqual(["auto-edit", "new-animation"]);
    expect(await card().isVisible()).toBe(false);
    // Closed, the card adds no second message box to the panel.
    expect(await page.locator(".chat textarea").count()).toBe(1);

    await b.click();
    expect(await chatOpen()).toBe(true);
    await page.locator('.ae-card[data-mode="setup"]').waitFor();
    expect(await card().locator(".ae-explain").textContent()).toBe(t("autoEdit.explain"));
    // While choosing, the card is the panel: its own request box, not the chat's.
    expect(await page.locator(".chat .chat-list").isVisible()).toBe(false);
    expect(await page.locator(".chat .chat-composer").isVisible()).toBe(false);
    const request = card().locator(".ae-request");
    expect(await request.getAttribute("placeholder")).toBe(t("autoEdit.placeholder"));
    expect(await request.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await request.evaluate((el) => (el as HTMLTextAreaElement).rows)).toBeGreaterThan(1);
    // The timeline's media: four files; two have sound and no transcript yet; three have a picture and no visual log yet.
    expect(await card().locator(".ae-mark.files").textContent()).toBe(tn("autoEdit.files", 4));
    const tr = card().locator(".ae-mark.transcribed");
    expect(await tr.textContent()).toBe(t("autoEdit.transcribed", { ready: 0, total: 2 }));
    expect(await tr.getAttribute("data-tip")).toBe(t("autoEdit.transcribedTip"));
    expect(await card().locator(".ae-mark.visual-log").textContent()).toBe(t("autoEdit.visualLog", { ready: 0, total: 3 }));
    // A visual log shows as ready as soon as the snapshot has it (set and read in one go: the next
    // snapshot from the server has none).
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.chrisCut.store as unknown as { snapshot: { visualLog?: unknown }; select(s: unknown): void };
          store.snapshot.visualLog = { bruto: { state: "ready" }, broll: { state: "working" } };
          store.select({ kind: "clip", id: "c1" });
          store.select(null);
          return document.querySelector(".ae-card .ae-mark.visual-log")?.textContent;
        }),
      )
      .toBe(t("autoEdit.visualLog", { ready: 1, total: 3 }));
    // Closed: the conversation is back; the button opens it again.
    await card().locator('[data-act="close"]').click();
    expect(await card().isVisible()).toBe(false);
    expect(await page.locator(".chat .chat-list").isVisible()).toBe(true);
    expect(await page.locator(".chat .chat-composer").isVisible()).toBe(true);
    await b.click();
    await page.locator('.ae-card[data-mode="setup"]').waitFor();
    expect(await card().locator(".ae-go").isEnabled()).toBe(true);
    expect((await card().locator(".ae-go").textContent())!.trim()).toBe(t("autoEdit.go"));
  });

  it("the card and the animation guide give way to each other: one thing at a time in the conversation's place", async () => {
    const setup = page.locator('.ae-card[data-mode="setup"]');
    const guide = page.locator(".chat-guide");
    await setup.waitFor();
    // "Create animation": the guide opens, the card's setup face leaves.
    await page.click('[data-act="new-animation"]');
    await guide.waitFor();
    await expect.poll(() => setup.count()).toBe(0);
    expect(await page.locator(".chat .chat-composer").isVisible()).toBe(true);
    // The wand again: the card, and the guide closes.
    await button().click();
    await setup.waitFor();
    await expect.poll(() => guide.isVisible()).toBe(false);
    // With the list of past conversations open, the wand brings the card back in front of it.
    await page.click(".chat .chat-history-btn");
    await page.locator(".chat.show-history").waitFor();
    expect(await setup.isVisible()).toBe(false);
    await button().click();
    await expect.poll(() => page.locator(".chat.show-history").count()).toBe(0);
    await expect.poll(() => setup.isVisible()).toBe(true);
  });

  it("the chips toggle, the duration has its field in seconds, \"more…\" shows the rest, and the choices stay for the next edit", async () => {
    // Defaults: captions and cut pauses.
    expect(await on()).toEqual(["captions", "cutPauses"]);
    expect((await chip("captions").textContent())!.trim()).toBe(t("autoEdit.chip.captions"));
    expect(await chip("narrator").getAttribute("data-tip")).toBe(t("autoEdit.tip.narrator"));
    // The sample is vertical: reframe goes to 16:9.
    expect((await chip("reframe").textContent())!.trim()).toBe(t("autoEdit.chip.reframe", { format: "16:9" }));
    await chip("narrator").click();
    expect(await pressed("narrator")).toBe(true);
    await chip("captions").click();
    expect(await pressed("captions")).toBe(false);
    await chip("captions").click();

    // Duration: a number field in seconds shows with the chip on.
    expect(await seconds().count()).toBe(0);
    await chip("duration").click();
    expect(await pressed("duration")).toBe(true);
    expect(await seconds().inputValue()).toBe("60");
    expect(await seconds().getAttribute("aria-label")).toBe(t("autoEdit.durationField"));
    await seconds().fill("1");
    await seconds().press("Enter");
    expect(await seconds().inputValue()).toBe("3"); // the shortest edit it takes
    await seconds().fill("30");
    await seconds().press("Enter");
    expect(await seconds().inputValue()).toBe("30");
    // Off and on again: the length typed comes back.
    await chip("duration").click();
    expect(await seconds().count()).toBe(0);
    await chip("duration").click();
    expect(await seconds().inputValue()).toBe("30");

    // "more…" shows the rest; the two paces exclude each other.
    expect(await chip("calmPace").count()).toBe(0);
    const more = card().locator('[data-act="more"]');
    expect(await more.textContent()).toBe(t("autoEdit.more"));
    await more.click();
    expect(await more.textContent()).toBe(t("autoEdit.less"));
    for (const id of ["removeBackground", "endLogo", "calmPace", "dynamicPace", "bestTakes", "speechZoom", "broll", "beatCuts"]) expect(await chip(id).count(), id).toBe(1);
    // Every file of the library is on the timeline: "use library media too" has nothing to offer here.
    expect(await chip("libraryMedia").count()).toBe(0);
    await chip("dynamicPace").click();
    await chip("calmPace").click();
    expect(await pressed("calmPace")).toBe(true);
    expect(await pressed("dynamicPace")).toBe(false);
    expect(await on()).toEqual(["captions", "narrator", "duration", "cutPauses", "calmPace"]);

    // Remembered for the next edit, in any project (learning.json, not this browser).
    await expect.poll(async () => [...((await get<Learning>("/api/learning")).autoEdit.last?.on ?? [])].sort()).toEqual(["calmPace", "captions", "cutPauses", "narrator"]);
    const last = (await get<Learning>("/api/learning")).autoEdit.last!;
    expect(last).toMatchObject({ duration: 30, seconds: 30, more: true });
    expect(last.reframeTarget).toBeUndefined();
    expect(await page.evaluate(() => localStorage.getItem("chrisCut.autoEdit"))).toBeNull();
    await page.reload();
    await booted();
    expect(await chatOpen()).toBe(true);
    expect(await card().isVisible()).toBe(false);
    await button().click();
    await page.locator('.ae-card[data-mode="setup"]').waitFor();
    expect(await on()).toEqual(["captions", "narrator", "duration", "cutPauses", "calmPace"]);
    expect(await seconds().inputValue()).toBe("30");
  });

  it("\"Edit\" sends the request with the options; the card shows the steps while the assistant works, then the report", async () => {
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
    await card().locator(".ae-request").fill("Um vídeo curto e animado");
    await card().locator(".ae-go").click();

    // The card becomes the run; the conversation and its box are back below it.
    await page.locator('.ae-card[data-mode="run"]').waitFor();
    expect(await page.locator(".chat .chat-list").isVisible()).toBe(true);
    expect(await page.locator(".chat .chat-composer").isVisible()).toBe(true);
    // The person's message: their text, and a compact mark with the options as small tags (never the raw block).
    const mine = page.locator(".chat .msg.user").last();
    await expect.poll(() => mine.textContent()).toContain("Um vídeo curto e animado");
    expect(await mine.locator(".ae-sent-title").textContent()).toBe(t("autoEdit.title"));
    expect(await mine.locator(".ae-tag").allTextContents()).toEqual([t("autoEdit.chip.captions"), t("autoEdit.chip.narrator"), `30 ${t("autoEdit.seconds")}`, t("autoEdit.chip.cutPauses"), t("autoEdit.chip.calmPace")]);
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
    expect(prompt).toContain("options: captions=on narrator=on animations=off duration=30 ");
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
    // The transcripts made on the way count on the next visit to the card, in a new conversation.
    await button().click();
    await expect.poll(() => page.locator(".chat .msg.user").count()).toBe(0);
    await page.locator('.ae-card[data-mode="setup"]').waitFor();
    const tr = card().locator(".ae-mark.transcribed");
    await expect.poll(() => tr.textContent()).toBe(t("autoEdit.transcribed", { ready: 2, total: 2 }));
    expect(await tr.evaluate((el) => el.classList.contains("ready"))).toBe(true);
    await card().locator('[data-act="close"]').click();
    // The run belongs to its own conversation: not over the new one; back in it from the history.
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

  it("an empty timeline: the card says so and \"Edit\" is disabled", async () => {
    await button().click();
    await page.locator('.ae-card[data-mode="setup"]').waitFor();
    expect(await card().locator(".ae-go").isEnabled()).toBe(true);
    expect(await card().locator(".ae-empty").isVisible()).toBe(false);
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, clips: [] });
    });
    await expect.poll(() => card().locator(".ae-go").isDisabled()).toBe(true);
    expect(await card().locator(".ae-empty").textContent()).toBe(t("autoEdit.empty"));
    expect(await card().locator(".ae-marks").isVisible()).toBe(false);
    // Media back on the timeline: it can be sent again.
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(() => card().locator(".ae-go").isEnabled()).toBe(true);
    expect(await card().locator(".ae-empty").isVisible()).toBe(false);
    expect(errors).toEqual([]);
  });
});

describe("what the card learns goes to every project", () => {
  const bot = fakeAgent();
  let a: RunningServer;
  let b: RunningServer;
  /** A project with no speech: only the logo on the timeline. */
  let silent: RunningServer;
  let tab: Page;
  let chrome: Browser;
  const bad: string[] = [];
  let at: RunningServer;

  const learned = async () => (await (await fetch(a.url + "/api/learning")).json()) as Learning;
  const box = () => tab.locator(".chat .ae-card");
  const opt = (id: string) => box().locator(`.ae-chips [data-chip="${id}"]`);
  const marked = () => box().locator('.ae-chips [data-chip][aria-pressed="true"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.chip));
  const quiet = (s: RunningServer) => expect.poll(async () => ((await (await fetch(s.url + "/api/chat")).json()) as ChatState).busy, { timeout: 60_000 }).toBe(false);
  /** Opens a project's editor with the card in its setup face. */
  const open = async (s: RunningServer) => {
    at = s;
    await tab.goto(s.url);
    await tab.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await tab.locator('.tl-toolbar [data-act="auto-edit"]').click();
    await tab.locator('.ae-card[data-mode="setup"]').waitFor();
  };
  /** One auto edit, answered at once with a report. */
  const edit = async (more: Record<string, unknown> = {}) => {
    bot.script.push([{ tools: [{ name: "begin_auto_edit", input: { title: "Edit" } }, { name: "auto_edit_progress", input: { steps: [{ id: "build", label: "Build", state: "done" }], report: "Done.", ...more } }] }, { text: "ok" }]);
    await box().locator(".ae-go").click();
    await tab.locator('.ae-card[data-mode="run"][data-state="done"]').waitFor({ timeout: 60_000 });
    await quiet(at);
    return bot.calls.at(-1)!.prompt;
  };

  beforeAll(async () => {
    const dir = await freshDir("auto-edit-ui-learned");
    const file = await makeSample(path.join(dir, "a"), { long: false });
    const name = path.basename(file);
    await cp(path.join(dir, "a"), path.join(dir, "b"), { recursive: true });
    await cp(path.join(dir, "a"), path.join(dir, "silent"), { recursive: true });
    const quietFile = path.join(dir, "silent", name);
    const doc = JSON.parse(await readFile(quietFile, "utf8")) as { clips: { id: string }[] };
    doc.clips = doc.clips.filter((c) => c.id === "logo1");
    await writeFile(quietFile, JSON.stringify(doc));
    // One person, three projects: the same settings folder, so the same learning.json.
    const start = async (f: string) => startServer({ projectFile: f, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings: await new UserSettings(path.join(dir, "user", "settings.json")).load(), agentQuery: bot.query, elevenLabsFetch: fakeEleven as never });
    a = await start(file);
    b = await start(path.join(dir, "b", name));
    silent = await start(quietFile);
    chrome = await chromium.launch();
    tab = await chrome.newPage({ viewport: { width: 1440, height: 900 } });
    tab.on("pageerror", (e) => bad.push(e.message));
  });

  afterAll(async () => {
    await chrome?.close();
    await Promise.all([a, b, silent].map((s) => s?.close()));
  });

  it("marks kept per project by an older version are taken over once", async () => {
    await tab.goto(a.url);
    await tab.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    expect((await learned()).autoEdit.last).toBeUndefined();
    const file = ((await (await fetch(a.url + "/api/project")).json()) as ProjectSnapshot).file;
    await tab.evaluate((f) => localStorage.setItem("chrisCut.autoEdit", JSON.stringify({ [f]: { options: { captions: false, cutPauses: true, voice: true, duration: 45 }, seconds: 45, more: false } })), file);
    await open(a);
    expect(await marked()).toEqual(["duration", "cutPauses", "voice"]);
    expect(await box().locator(".ae-seconds input").inputValue()).toBe("45");
    // From now on they are the person's marks, wherever the project is.
    await expect.poll(async () => (await learned()).autoEdit.last).toEqual({ on: ["cutPauses", "voice"], duration: 45, seconds: 45, more: false });
    await open(b);
    expect(await marked()).toEqual(["duration", "cutPauses", "voice"]);
  });

  it("the marks of one project are on in the next; the reset button brings the factory ones back", async () => {
    await open(a);
    await opt("music").click();
    await opt("hook").click();
    const sent = await edit();
    expect(sent).toContain("music=on");
    expect(sent).toContain("hook=on");
    // Another project, another folder: the same marks, and the request carries them.
    await open(b);
    expect(await marked()).toEqual(["duration", "music", "cutPauses", "hook", "voice"]);
    const again = await edit();
    expect(again).toContain("duration=45 ");
    expect(again).toContain("music=on");
    expect(again).toContain("hook=on");
    expect(again).toContain("voice=on");
    expect(again).toContain("captions=off");

    await open(b);
    const reset = box().locator('[data-act="reset"]');
    expect(await reset.getAttribute("data-tip")).toBe(t("autoEdit.resetMarks"));
    await reset.click();
    expect(await marked()).toEqual(["captions", "cutPauses"]);
    await expect.poll(async () => (await learned()).autoEdit.last?.on).toEqual(["captions", "cutPauses"]);
    await open(a);
    expect(await marked()).toEqual(["captions", "cutPauses"]);
  });

  it("creativity starts balanced; the level and the style chosen go with the request and to the next project", async () => {
    await open(a);
    const level = (n: number) => box().locator(`.ae-creativity [data-level="${n}"]`);
    const style = box().locator("select.ae-style");
    expect(await box().locator('.ae-creativity [aria-pressed="true"]').getAttribute("data-level")).toBe("2");
    expect(await level(2).textContent()).toBe(t("autoEdit.creativity.2"));
    expect(await level(3).getAttribute("data-tip")).toBe(t("autoEdit.creativityTip.3"));
    expect(await style.inputValue()).toBe("auto");
    expect(await style.locator("option").count()).toBe(10);
    await level(3).click();
    expect(await box().locator('.ae-creativity [aria-pressed="true"]').getAttribute("data-level")).toBe("3");
    await style.selectOption("interview");
    await expect.poll(async () => (await learned()).autoEdit).toMatchObject({ creativity: 3, style: "interview" });
    const sent = await edit();
    expect(sent).toContain("creativity: 3 ");
    expect(sent).toContain("style=interview");
    // The person's message says so too, as tags.
    const tags = await tab.locator(".chat .msg.user .ae-sent").last().locator(".ae-tag").allTextContents();
    expect(tags).toContain(t("autoEdit.creativity.3"));
    expect(tags).toContain(t("autoEdit.style.interview"));

    await open(b);
    expect(await box().locator('.ae-creativity [aria-pressed="true"]').getAttribute("data-level")).toBe("3");
    expect(await box().locator("select.ae-style").inputValue()).toBe("interview");
    // Reset brings these two back as well.
    await box().locator('[data-act="reset"]').click();
    expect(await box().locator('.ae-creativity [aria-pressed="true"]').getAttribute("data-level")).toBe("2");
    expect(await box().locator("select.ae-style").inputValue()).toBe("auto");
    await expect.poll(async () => (await learned()).autoEdit).toMatchObject({ creativity: 2, style: "auto" });
  });

  it("an option used three times leaves \"more…\" for the main row", async () => {
    await open(a);
    expect(await opt("bestTakes").count()).toBe(0);
    await box().locator('[data-act="more"]').click();
    await opt("bestTakes").click();
    for (let i = 0; i < 3; i++) {
      if (i) await open(a);
      expect(await edit()).toContain("best_takes=on");
    }
    expect((await learned()).autoEdit.runs.slice(-3).every((r) => r.on.includes("bestTakes") && r.shown.includes("bestTakes"))).toBe(true);
    // Off and with "more…" closed, it is still in the first row now.
    await open(a);
    await opt("bestTakes").click();
    expect(await opt("bestTakes").getAttribute("aria-pressed")).toBe("false");
    await box().locator('[data-act="more"]').click();
    expect(await box().locator('[data-act="more"]').textContent()).toBe(t("autoEdit.more"));
    expect(await opt("bestTakes").count()).toBe(1);
    expect(await opt("calmPace").count()).toBe(0);
    await expect.poll(async () => (await learned()).autoEdit.last).toMatchObject({ on: ["captions", "cutPauses"], more: false });
  });

  it("a timeline with no speech has no Captions option; the mark waits for the next project that has speech", async () => {
    await open(silent);
    expect(await opt("captions").count()).toBe(0);
    expect(await opt("cutPauses").count()).toBe(0);
    expect(await opt("music").count()).toBe(1);
    await opt("music").click();
    const sent = await edit();
    expect(sent).toContain("captions=off");
    expect(sent).toContain("music=on");
    // What could not show was not forgotten.
    expect([...(await learned()).autoEdit.last!.on].sort()).toEqual(["captions", "cutPauses", "music"]);
    await open(b);
    expect(await marked()).toEqual(["captions", "music", "cutPauses"]);
    await opt("music").click();
    await expect.poll(async () => (await learned()).autoEdit.last?.on).toEqual(["captions", "cutPauses"]);
  });

  it("an option the assistant saved shows on the card with its mark, goes with the request, and ✕ removes it", async () => {
    await open(a);
    expect(await box().locator(".ae-custom").count()).toBe(0);
    const meaning = "the person's logo from the resources in the top right corner for the whole video";
    bot.script.push([{ tools: [{ name: "save_auto_edit_chip", input: { label: "Logo in the corner", meaning, scope: "global" } }] }, { text: "ok" }]);
    expect((await fetch(a.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "save that as an option" }) })).status).toBe(202);
    await quiet(a);
    const id = (await learned()).autoEdit.chips[0].id;
    // The open card draws it by itself (the server's "learning" event).
    const mine = opt(id);
    await mine.waitFor();
    expect((await mine.textContent())!.trim()).toBe("Logo in the corner");
    expect(await mine.evaluate((el) => el.parentElement!.classList.contains("ae-custom"))).toBe(true);
    expect(await mine.getAttribute("data-custom")).toBe("assistant");
    expect(await mine.locator(".ae-chip-mark").count()).toBe(1);
    expect(await mine.getAttribute("data-tip")).toBe(meaning);
    expect(await mine.getAttribute("aria-pressed")).toBe("false");
    await mine.click();
    const sent = await edit();
    expect(sent).toContain(`- custom "Logo in the corner": ${meaning}`);
    expect(await tab.locator(".chat .msg.user .ae-sent").last().locator(".ae-tag").allTextContents()).toContain("Logo in the corner");
    // On in the other project too (a general option), and gone everywhere once removed.
    await open(b);
    expect(await opt(id).getAttribute("aria-pressed")).toBe("true");
    // The ✕ shows with the pointer over the option.
    const x = box().locator(`.ae-custom:has([data-chip="${id}"]) .ae-chip-x`);
    expect(await x.getAttribute("data-tip")).toBe(t("autoEdit.removeChip"));
    // Hover and press until it is gone: the card is drawn again when the server's "learning" event arrives, and
    // the new buttons are not under the pointer until it moves again.
    await expect
      .poll(async () => {
        if (await opt(id).count()) {
          await opt(id).hover({ timeout: 2000 }).catch(() => undefined);
          await x.click({ timeout: 2000 }).catch(() => undefined);
        }
        return opt(id).count();
      })
      .toBe(0);
    await expect.poll(async () => (await learned()).autoEdit.chips).toEqual([]);
    await expect.poll(async () => (await learned()).autoEdit.last?.on).toEqual(["captions", "cutPauses"]);
  });

  it("the person adds an option with ＋: a label, what it means, this project or all", async () => {
    await open(a);
    await box().locator('[data-act="more"]').click();
    const add = box().locator('[data-act="new-chip"]');
    expect(await add.getAttribute("data-tip")).toBe(t("autoEdit.newChip"));
    await add.click();
    const form = box().locator(".ae-new");
    await form.waitFor();
    const save = form.locator('[data-act="save-chip"]');
    expect(await save.isDisabled()).toBe(true);
    await form.locator(".ae-new-label").fill("Client sting");
    await form.locator(".ae-new-meaning").fill("end with the client's sting from the resources folder");
    // For every project unless told otherwise.
    expect(await form.locator('[data-scope][aria-pressed="true"]').getAttribute("data-scope")).toBe("global");
    await form.locator('[data-scope="project"]').click();
    expect(await form.locator(".ae-new-label").inputValue()).toBe("Client sting");
    await save.click();
    await expect.poll(async () => (await learned()).autoEdit.chips.map((c) => [c.label, c.by, c.scope])).toEqual([["Client sting", "person", "project"]]);
    const id = (await learned()).autoEdit.chips[0].id;
    await opt(id).waitFor();
    expect(await opt(id).getAttribute("data-custom")).toBe("person");
    expect(await form.count()).toBe(0);
    // This project's own: the other one does not show it.
    await open(b);
    expect(await opt(id).count()).toBe(0);
    expect((await fetch(a.url + `/api/learning/chips/${id}`, { method: "DELETE" })).status).toBe(200);
  });

  it("the finished card offers the follow-ups the assistant made for this edit, and a press sends one", async () => {
    await open(a);
    await edit({ refinements: [{ label: "Drop the intro", message: "Remove the first shot and start on the second sentence." }, { label: "Calmer", message: "Slow the middle part down." }] });
    // Finished, the card is one line: its arrow opens the follow-ups.
    await tab.locator('.chat .ae-card.compact [data-act="expand"]').click();
    const buttons = tab.locator(".chat .ae-card .ae-run [data-refine]");
    // The edit's own first; a fixed one with the same label gives way; six at most.
    expect(await buttons.allTextContents()).toEqual(["Drop the intro", "Calmer", t("autoEdit.refine.shorter"), t("autoEdit.refine.creative"), t("autoEdit.refine.simpler"), t("autoEdit.refine.dynamic")]);
    bot.script.push([{ text: "Sem a abertura." }]);
    await tab.locator('.chat .ae-card .ae-run [data-refine="own-0"]').click();
    await expect.poll(() => tab.locator(".chat .msg.user").last().textContent()).toContain("Remove the first shot and start on the second sentence.");
    await quiet(a);
    expect(bot.calls.at(-1)!.prompt.endsWith("Remove the first shot and start on the second sentence.")).toBe(true);
    // Counted on the run as a refinement, by its label.
    expect((await learned()).autoEdit.runs.at(-1)!.refinements).toEqual(["Drop the intro"]);
    expect(bad).toEqual([]);
  });
});
