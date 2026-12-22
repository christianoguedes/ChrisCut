/**
 * The Request screen of Edit with AI (docs/AI-JOURNEY.md 9): what goes in the edit as chips made
 * from the person's own videos. It opens with the usual on; the words of the request turn the
 * chips on and off without moving anything on the page; a ▾ sets a value; "Other…" adds one; a
 * past edit is a model; the ✕ takes a chip off the list; the plan is asked with exactly the
 * marks. The learned history is written before the server starts; the plan is the
 * deterministic one: never a real assistant.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import type { JourneyPlan } from "../src/core/journey.js";
import { learningDefault, recordAsks, setObs, type Learning } from "../src/core/learning.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const DAY = 86_400_000;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const chip = (id: string) => page.locator(`.jm-cs [data-chip="${id}"]`);
const byLabel = (label: string) => page.locator(".jm-cs [data-chip]", { hasText: label });
const on = () => page.locator(".jm-cs .jm-c.on b").allTextContents();
const box = () => page.locator('[data-act="request-text"]');
const learning = async () => (await (await fetch(srv.url + "/api/learning")).json()) as Learning;
/** Where the sections under the chips are: they never move. */
const places = () => page.evaluate(() => [".jm-usual-card", ".jm-cs", ".jm-edits", ".jm-material"].map((s) => Math.round(document.querySelector(s)!.getBoundingClientRect().top)));

const USUAL = [t("journey.chip.text"), t("journey.chip.framing"), t("journey.chip.music")];

beforeAll(async () => {
  const dir = await freshDir("journey-chips-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  const past = await makeSample(path.join(dir, "past"), { long: false });
  const l = learningDefault();
  // Three exported videos with a length, framing, music and the logo; a QR code in the last.
  for (let n = 1; n <= 3; n++) {
    // The sample's tone reads as speech: its kind is "talk".
    const id = `e0000000${n}`;
    const at = Date.now() - (4 - n) * DAY;
    l.edits.unshift({ id, file: n === 3 ? past : path.join(dir, `gone-${n}.chris`), title: `Video ${n}`, kind: "talk", rendered: at, renders: 1, aspect: "9:16", duration: 45, line: "", reuse: {} });
    const f: Record<string, string> = { "text.on": "yes", "text.level": "summary", "text.target": "45", "framing.on": "yes", "framing.framing": "tight", "music.on": "yes", "music.mood": "calm" };
    setObs(l, id, "talk", Object.entries(f).map(([field, value]) => ({ field, value, how: "result" as const })), at);
    recordAsks(l, { id, kind: "talk", title: `Video ${n}`, at }, [{ label: "Logo in the corner", meaning: "Put the logo in the top right corner", type: "logo" }, ...(n === 3 ? [{ label: "QR code at the end", meaning: "Show a QR code in the last 3 seconds", type: "code" as const }] : [])], []);
  }
  await mkdir(path.join(dir, "user"), { recursive: true });
  await writeFile(path.join(dir, "user", "learning.json"), JSON.stringify(l));
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, agentQuery: fakeAgent().query });
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

beforeEach(async () => {
  await page?.close();
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.locator('.tl-toolbar [data-act="auto-edit"]').click();
  await expect.poll(() => page.locator(".jm-cs [data-chip]").count()).toBeGreaterThan(0);
});

describe("the chips of the Request screen", () => {
  it("opens with the usual on; the words change the marks and nothing on the page moves", async () => {
    expect((await on()).sort()).toEqual([...USUAL, "Logo in the corner"].sort());
    expect(await page.locator(".jm-usual-card.on").count()).toBe(1);
    expect(await page.locator(".jm-usual-main > span").textContent()).toContain("Logo in the corner");
    expect(await byLabel("QR code").locator("[data-act=chip]").getAttribute("aria-pressed")).toBe("false");
    const at = await places();
    await box().fill("A 30 second summary with music and a countdown at the start");
    await expect.poll(on).toEqual([t("journey.chip.text"), t("journey.chip.music"), "Countdown at the start"]);
    expect(await chip("set:text").locator(".jm-c-v").textContent()).toBe("30 s");
    expect(await page.locator(".jm-usual-card.on").count()).toBe(0);
    // The usual ones that went off say so with the star.
    expect(await chip("set:framing").locator(".jm-c-star:not(.ghost)").count()).toBe(1);
    expect(await places()).toEqual(at);
    // The card brings the usual back, with what was asked.
    await page.locator('[data-act="usual-switch"]').click();
    await expect.poll(async () => (await on()).length).toBe(5);
    await page.locator('[data-act="chips-off"]').click();
    await expect.poll(on).toEqual([]);
    expect(await page.locator('[data-act="chips-off"]').isDisabled()).toBe(true);
    expect(await places()).toEqual(at);
    expect(errors).toEqual([]);
  });

  it("a value from the ▾, a length typed by hand, \"Other…\", and the plan gets exactly the marks", async () => {
    await chip("set:text").locator('[data-act="chip-value"]').click();
    // The usual value has the star.
    expect(await page.locator(".jm-c-menu .ctx-item:has(.jm-c-star)").getAttribute("data-value")).toBe("45");
    await page.locator('[data-act="chip-length"]').fill("abc");
    await page.keyboard.press("Enter");
    expect(await page.locator(".jm-c-length.bad").count()).toBe(1);
    await page.locator('[data-act="chip-length"]').fill("1:15");
    await page.keyboard.press("Enter");
    await expect.poll(() => chip("set:text").locator(".jm-c-v").textContent()).toBe("75 s");
    await chip("set:music").locator('[data-act="chip"]').click();
    await page.locator('[data-act="chip-other"]').click();
    await page.locator('[data-act="chip-new"]').fill("map of the city");
    await page.keyboard.press("Enter");
    await expect.poll(on).toContain("Map of the city");
    // Reopened, the marks are the same: they are the draft's.
    await page.reload();
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await page.locator('.tl-toolbar [data-act="auto-edit"]').click();
    await expect.poll(on).toContain("Map of the city");
    const sent = page.waitForRequest((r) => r.url().endsWith("/api/journey/plan") && r.method() === "POST");
    await page.locator('.jm-foot [data-act="propose"]').click();
    const body = (await sent).postDataJSON() as Record<string, unknown>;
    expect(body.only).toBe(true);
    expect(body.chosen).toMatchObject({ "text.target": "75", "music.on": "no", "framing.on": "yes" });
    const asks = body.asks as { id?: string; label?: string }[];
    expect(asks).toHaveLength(2);
    expect(asks[1]).toEqual({ label: "Map of the city" });
    await expect.poll(() => page.evaluate(() => window.chrisCut.journey.draft().plan as JourneyPlan | null), { timeout: 30_000 }).toBeTruthy();
    const plan = (await page.evaluate(() => window.chrisCut.journey.draft().plan)) as JourneyPlan;
    // The learned one goes with its whole instruction, resolved on the server.
    expect(plan.asks?.map((a) => a.meaning)).toEqual(["Put the logo in the top right corner", "Map of the city"]);
    expect(plan.steps.find((s) => s.id === "music")?.on).toBe(false);
    expect(errors).toEqual([]);
  });

  it("a past edit as the model turns on what it had; a request taken off the list leaves, and comes back with undo", async () => {
    const cards = page.locator('[data-act="example"]');
    expect(await cards.count()).toBe(3);
    // The project that is there shows a frame; the ones that are gone, an icon.
    await expect.poll(() => cards.first().locator("img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    await expect.poll(() => cards.nth(1).locator("img").count()).toBe(0);
    await cards.first().click();
    await expect.poll(on).toContain("QR code at the end");
    expect(await cards.first().getAttribute("aria-pressed")).toBe("true");
    await cards.first().click();
    await expect.poll(on).not.toContain("QR code at the end");
    const c = byLabel("QR code");
    expect(await c.locator('[data-act="chip"]').getAttribute("data-tip")).toContain("Video 3");
    await c.hover();
    await c.locator('[data-act="chip-remove"]').click();
    await expect.poll(() => byLabel("QR code").count()).toBe(0);
    expect((await learning()).asks.map((a) => a.label)).toEqual(["Logo in the corner"]);
    await page.locator(".jm-toast [data-act=toast-undo]").click();
    await expect.poll(() => byLabel("QR code").count()).toBe(1);
    expect(errors).toEqual([]);
  });
});
