/**
 * The edit digest in the interface (docs/AI-JOURNEY.md 19): the render dialog's done state of a
 * final render of the whole timeline shows what stayed of this video, "Keep as an example" turns
 * the digest off and on, and a memory the render saved can go to this project or to nothing; then
 * Settings › Memories lists the recent edit, the style learned and what was forgotten, with
 * "Allow again". The digest's wording is scripted (the `editDigest: { query }` server option) and
 * the chat is the fake agent: never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { makeSample } from "../examples/make-sample.js";
import type { Learning } from "../src/core/learning.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { MemoryView } from "../src/server/types.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const msg = (m: unknown) => m as SDKMessage;
const answer = {
  summary: "Um vídeo curto de teste com tom contínuo.",
  line: "vídeo de teste, 4 s, 9:16",
  style: ["Cortes secos"],
  asked: [],
  changes: [],
  overall: "",
  memories: [{ scope: "global", text: "Legendas sempre amarelas.", kind: "style", evidence: "stated" }],
};
const query: VisionQuery = ({ prompt }) =>
  (async function* () {
    for await (const _m of prompt) void _m;
    yield msg({ type: "system", subtype: "init", session_id: "d1" });
    yield msg({ type: "result", subtype: "success", is_error: false, result: "", structured_output: answer, session_id: "d1" });
  })();

const agent = fakeAgent();
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const get = async <T,>(u: string) => (await (await fetch(srv.url + u)).json()) as T;
const dlg = () => page.locator("dialog.renderizar");

beforeAll(async () => {
  const dir = await freshDir("edit-digest-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, settings, agentQuery: agent.query, editDigest: { query, graceMs: 3000 } });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("after the render", () => {
  it("a final render of the whole timeline shows what stayed; the switch and the memory's place work", async () => {
    await page.click("#render");
    await dlg().waitFor();
    await dlg().locator(".rd-start").click();
    await dlg().locator(".rd-result.ok").waitFor({ timeout: 280_000 });
    const block = dlg().locator(".rd-digest");
    await expect.poll(() => block.locator(".rd-digest-text").textContent(), { timeout: 60_000 }).toBe(answer.summary);
    expect(await block.textContent()).toContain(t("journey.digest.title"));
    // The memory this render saved: Always, then In this project, then No.
    const row = block.locator(".rd-mem");
    await expect.poll(() => row.count(), { timeout: 30_000 }).toBe(1);
    expect(await row.locator('[data-where="global"]').getAttribute("aria-checked")).toBe("true");
    await row.locator('[data-where="project"]').click();
    await expect.poll(async () => (await get<MemoryView>("/api/memory")).project).toContain("Legendas sempre amarelas.");
    // (a move writes the new place first, then empties the old one, so nothing is ever lost between the two)
    await expect.poll(async () => (await get<MemoryView>("/api/memory")).global).not.toContain("Legendas sempre amarelas.");
    await row.locator('[data-act="memory-undo"]').click();
    await expect.poll(async () => (await get<MemoryView>("/api/memory")).project).not.toContain("Legendas sempre amarelas.");
    await expect.poll(async () => (await get<Learning>("/api/learning")).forgotten.some((f) => f.what === "memory")).toBe(true);
    // Keep as an example: off, then on again.
    const learn = block.locator('[data-act="digest-learn"]');
    expect(await learn.isChecked()).toBe(true);
    await learn.uncheck();
    await expect.poll(async () => (await get<{ digest: { off?: boolean } | null }>("/api/digest")).digest?.off).toBe(true);
    expect(await block.locator(".rd-digest-text").evaluate((e) => e.classList.contains("off"))).toBe(true);
    await learn.check();
    await expect.poll(async () => !!(await get<{ digest: { off?: boolean } | null }>("/api/digest")).digest?.off).toBe(false);
    await dlg().locator(".rd-cancel").click();
    expect(errors).toEqual([]);
  }, 300_000);
});

describe("Settings › Memories", () => {
  it("lists the recent edit, the style learned and what was forgotten; Allow again removes the tombstone", async () => {
    // Turning the switch off dropped the edit from the index: a new final render indexes it again.
    const r = await fetch(srv.url + "/api/render", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const job = (await r.json()) as { id: string };
    await expect.poll(async () => (await get<{ status: string }>(`/api/jobs/${job.id}`)).status, { timeout: 120_000 }).toBe("done");
    await expect.poll(async () => (await get<unknown[]>("/api/edits")).length, { timeout: 60_000 }).toBe(1);
    await page.click("#settings");
    const sec = page.locator('.set-sec[data-sec="memorias"]');
    await sec.waitFor();
    const edits = sec.locator('.lp-sec[data-sec="edits"]');
    await edits.locator("summary").click();
    await expect.poll(() => edits.locator('[data-act="edit-forget"]').count()).toBe(1);
    const style = sec.locator('.lp-sec[data-sec="style"]');
    await style.locator("summary").click();
    // One render is one observation: nothing reaches a habit yet, the summary may show.
    expect(await style.locator(".lp-list").count()).toBe(1);
    const forgotten = sec.locator('.lp-sec[data-sec="forgotten"]');
    await forgotten.locator("summary").click();
    const allow = forgotten.locator('[data-act="forgotten-allow"]');
    await expect.poll(() => allow.count()).toBe(1);
    await allow.click();
    await expect.poll(async () => (await get<Learning>("/api/learning")).forgotten.length).toBe(0);
    await expect.poll(() => allow.count()).toBe(0);
    // Forget the edit: the trash, then the toast's undo brings it back.
    await edits.locator(".lp-row").hover();
    await edits.locator('[data-act="edit-forget"]').click();
    await expect.poll(async () => (await get<unknown[]>("/api/edits")).length).toBe(0);
    await page.locator('.lp-toast [data-act="toast-undo"]').click();
    await expect.poll(async () => (await get<unknown[]>("/api/edits")).length).toBe(1);
    expect(await sec.locator('[data-act="learning-reset"]').count()).toBe(1);
    expect(errors).toEqual([]);
  }, 240_000);
});
