/**
 * Edit with AI on the marked range (docs/PLAN-PREVIEW-SPEED-MARKS.md, package G), in the real
 * interface: opened with a range marked it works on that range (the Request screen's fourth
 * "Where" choice), its messages carry it, and a new project never has it. The assistant is the
 * FAKE agent, never a real one.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { t } from "../src/i18n/index.js";
import { parseProject } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ChatState } from "../src/server/types.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const agent = fakeAgent();
/** Asked for the plan: its answer is no plan, so the deterministic one is used; with it, the build goes through the assistant. */
const planner = fakeAgent();
let srv: RunningServer;
let fresh: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const button = () => page.locator('.tl-toolbar [data-act="auto-edit"]');
const isOpen = () => page.evaluate(() => window.chrisCut.journey.isOpen);
const screen = () => page.evaluate(() => window.chrisCut.journey.screen);
const draft = (p = page) => p.evaluate(() => window.chrisCut.journey.draft());
const where = (value: string) => page.locator(`[data-act="where"] [data-value="${value}"], [data-act="where"][data-value="${value}"]`);
const chosen = async (value: string) => (await where(value).getAttribute("class"))?.split(" ").includes("on");
const next = () => page.locator('.jm-foot [data-act="jm-next"], .jm-foot .jm-next').first();

/** The range marked with the keys, on the timeline. */
async function mark(a: number | null, b = 0): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+Shift+x");
  if (a === null) return;
  await page.evaluate((x) => window.chrisCut.seek(x), a);
  await page.keyboard.press("i");
  await page.evaluate((x) => window.chrisCut.seek(x), b);
  await page.keyboard.press("o");
  expect(await page.evaluate(() => [window.chrisCut.store.view.in, window.chrisCut.store.view.out])).toEqual([a, b]);
}
async function open(): Promise<void> {
  await button().click();
  await expect.poll(isOpen).toBe(true);
  await expect.poll(screen).toBe("request");
}
/** Out of the journey: an untouched request leaves at once, one with words asks. */
async function leave(how: "keep" | "discard" = "discard"): Promise<void> {
  await page.locator('[data-act="jm-leave"]').click();
  const item = page.getByRole("menuitem", { name: t(`journey.leave.${how}`) });
  await expect.poll(async () => !(await isOpen()) || (await item.count()) > 0).toBe(true);
  if (await isOpen()) await item.click();
  await expect.poll(isOpen).toBe(false);
}
/** The media files of the clips that cross [a, b], from the project itself. */
const crossed = (a: number, b: number) =>
  page.evaluate(
    ([from, to]) => {
      const p = window.chrisCut.store.project;
      const media = new Set(p.assets.filter((x) => ["video", "audio", "image"].includes(x.type)).map((x) => x.id));
      const len = (c: (typeof p.clips)[number]) => c.duration ?? ((c.out ?? 0) - (c.in ?? 0)) / (c.speed ?? 1);
      return [...new Set(p.clips.filter((c) => media.has(c.asset) && c.start < to! && c.start + len(c) > from!).map((c) => c.asset))].sort();
    },
    [a, b],
  );

beforeAll(async () => {
  const dir = await freshDir("journey-range-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: true });
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, agentQuery: agent.query, journeyPlan: { query: planner.query as unknown as VisionQuery } });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (localStorage.getItem("chrisCut.chatOpen") === null) localStorage.setItem("chrisCut.chatOpen", "0");
  });
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
  await fresh?.close();
});

describe("Edit with AI on the marked range: the request", () => {
  it("JU7: with nothing marked, the choice is not there", async () => {
    await open();
    expect(await where("video").count()).toBe(1);
    expect(await where("marks").count()).toBe(0);
    expect((await draft()).request.scope).toBe("video");
    await leave();
  });

  it("JU1, JU2: with a range marked it is chosen, with the files it crosses", async () => {
    await mark(2, 6);
    await open();
    expect(await chosen("marks")).toBe(true);
    const { request } = await draft();
    expect(request).toMatchObject({ scope: "stretch", range: { start: 2, end: 6 }, rangeFrom: "marks" });
    expect([...request.material].sort()).toEqual(await crossed(2, 6));
    const tip = await where("marks").getAttribute("data-tip");
    expect(tip).toContain("0:02");
    expect(tip).toContain("0:06");
  });

  it("JU6: another choice drops it, and it can be picked again", async () => {
    await where("video").click();
    const other = (await draft()).request;
    expect(other.scope).toBe("video");
    expect(other.range).toBeUndefined();
    expect(other.rangeFrom).toBeUndefined();
    expect(await chosen("marks")).toBe(false);
    // The assistant is not told of a range this journey does not work on.
    expect(await page.evaluate(() => document.querySelector<HTMLElement>(".chat-range")!.hidden)).toBe(true);
    await where("marks").click();
    expect((await draft()).request).toMatchObject({ scope: "stretch", range: { start: 2, end: 6 }, rangeFrom: "marks" });
    expect(await page.evaluate(() => document.querySelector<HTMLElement>(".chat-range")!.hidden)).toBe(false);
  });

  it("JU9: the four choices fit on one line", async () => {
    for (const [width, height] of [[1440, 900], [1280, 720]] as const) {
      await page.setViewportSize({ width, height });
      const boxes = [];
      for (const v of ["video", "stretch", "selection", "marks"]) boxes.push(await where(v).boundingBox());
      const row = await page.evaluate(() => document.querySelector('[data-act="where"][data-value="marks"], [data-act="where"] [data-value="marks"]')!.parentElement!.getBoundingClientRect().toJSON() as DOMRect);
      for (const b of boxes) {
        expect(b!.y).toBe(boxes[0]!.y);
        expect(b!.height).toBe(boxes[0]!.height);
        expect(b!.x).toBeGreaterThanOrEqual(row.x);
        expect(b!.x + b!.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await leave();
  });

  it("JU8: a kept request follows the marks as they are when it is opened again", async () => {
    await open();
    await page.locator('[data-act="request-text"]').fill("Deixa mais dinâmico");
    await expect.poll(async () => (await draft()).request.text).toBe("Deixa mais dinâmico");
    await leave("keep");
    await mark(3, 5);
    await open();
    expect((await draft()).request).toMatchObject({ text: "Deixa mais dinâmico", range: { start: 3, end: 5 }, rangeFrom: "marks" });
    await leave("keep");
    await mark(null);
    await open();
    const { request } = await draft();
    expect(request.scope).toBe("video");
    expect(request.range).toBeUndefined();
    await leave("discard");
  });

  it("JU10: the selection works as before", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "c1" }));
    await open();
    await where("selection").click();
    const { request } = await draft();
    expect(request).toMatchObject({ scope: "stretch", range: { start: 0, end: 6 } });
    expect(request.rangeFrom).toBeUndefined();
    await leave();
    await page.evaluate(() => window.chrisCut.store.select(null));
  });
});

describe("Edit with AI on the marked range: the plan and the build", () => {
  it("JU3, JU5: the plan is asked for that range, and the docked assistant shows it", async () => {
    await mark(2, 6);
    await open();
    await page.locator('[data-act="request-text"]').fill("Um vídeo curto com legenda");
    const propose = page.locator('.jm-foot [data-act="propose"]');
    await expect.poll(() => propose.isDisabled()).toBe(false);
    const [asked] = await Promise.all([page.waitForRequest((r) => r.url().endsWith("/api/journey/plan")), propose.click()]);
    expect(asked.postDataJSON()).toMatchObject({ scope: "stretch", range: { start: 2, end: 6 } });
    await expect.poll(screen, { timeout: 60_000 }).not.toMatch(/^(request|waiting)$/);
    const chip = page.locator(".jm-talk .chat-range");
    // The first step with the assistant in its side column.
    for (let i = 0; i < 8 && !(await chip.isVisible()); i++) {
      const s = await screen();
      if (s === "summary") break;
      await next().click();
      await expect.poll(screen).not.toBe(s);
    }
    expect(await chip.isVisible()).toBe(true);
    expect(await chip.textContent()).toBe("00:02:00 → 00:06:00");
  });

  it("JU4: the build's message carries the range", async () => {
    agent.script.push([{ tools: [{ name: "auto_edit_progress", input: { steps: [{ id: "cap", label: "Legenda", state: "done" }], report: "Feito." } }] }, { text: "Pronto." }]);
    for (let i = 0; i < 12; i++) {
      const s = await screen();
      if (s === "building" || s === "review") break;
      await expect.poll(() => next().isDisabled()).toBe(false);
      await next().click();
      const ok = page.locator("dialog[open] .btn.primary, dialog[open] [data-act=ok]");
      if (await ok.count()) await ok.first().click();
      await expect.poll(screen).not.toBe(s);
    }
    await expect.poll(screen, { timeout: 60_000 }).toBe("review");
    await expect.poll(async () => ((await (await fetch(srv.url + "/api/chat")).json()) as ChatState).busy, { timeout: 60_000 }).toBe(false);
    const { prompt } = agent.calls.at(-1)!;
    expect(prompt).toMatch(/<journey-plan id="[^"]+"/);
    expect(prompt).toContain("marked range: 00:02.000 → 00:06.000");
  });
});

describe("a new project", () => {
  it("JU11: its journey never has a range, even with marks in the file", async () => {
    const dir = await freshDir("journey-range-ui-new");
    const file = await makeSample(path.join(dir, "proj"), { long: false });
    const p = parseProject(JSON.parse(await readFile(file, "utf8")));
    await writeFile(file, JSON.stringify({ ...p, clips: [], transitions: undefined, subtitles: { ...p.subtitles, items: [] }, editor: { in: 1, out: 3 } }));
    const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
    fresh = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, agentQuery: agent.query });
    const other = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    other.on("pageerror", (e) => errors.push(e.message));
    await other.goto(`${fresh.url}/?journey=new`);
    await other.waitForFunction(() => window.chrisCut?.journey?.isOpen, null, { timeout: 90_000 });
    await other.locator('[data-act="request-text"]').waitFor();
    expect(await other.locator('[data-value="marks"]').count()).toBe(0);
    const d = await draft(other);
    expect(d.newVideo).toBe(true);
    expect(d.request.range).toBeUndefined();
    await other.close();
  });

  it("JU12: no errors in the page", () => expect(errors).toEqual([]));
});
