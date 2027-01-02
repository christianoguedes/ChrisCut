/**
 * Edit with AI in the real interface (docs/AI-JOURNEY.md, 21.2): the green button opens the
 * journey and the timeline's keys wait; ✕ on an empty request leaves without a draft; the
 * request marks the files on the timeline; proposing goes through Waiting to the plan's first
 * step with the trail drawn; a kept draft survives a reload and continues where it was; Ctrl+Z
 * is the draft's own history; a build through the assistant (the FAKE agent) ends on the Review,
 * "Open on the timeline" lands on the stretch with the toast, and the Stretches lane draws a
 * stretch over its clips and opens it again read-only. The plan is the deterministic one (CHRISCUT_JOURNEY_AI=off): never a real
 * assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { contentKey } from "../src/core/content-key.js";
import type { JourneyPlan } from "../src/core/journey.js";
import type { ChatState, ProjectSnapshot } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const agent = fakeAgent();
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const get = async <T,>(u: string) => (await (await fetch(srv.url + u)).json()) as T;
const post = (u: string, body: unknown) => fetch(srv.url + u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const booted = () => page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
const button = () => page.locator('.tl-toolbar [data-act="auto-edit"]');
const isOpen = () => page.evaluate(() => window.chrisCut.journey.isOpen);
const screen = () => page.evaluate(() => window.chrisCut.journey.screen);
/** The draft: the open journey's, else the one kept for this project (null when none). */
const draft = () => page.evaluate(() => (window.chrisCut.journey.isOpen || window.chrisCut.journey.hasDraft() ? window.chrisCut.journey.draft() : null));
const clipCount = () => page.evaluate(() => window.chrisCut.store.project.clips.length);
const next = () => page.locator('.jm-foot [data-act="jm-next"], .jm-foot .jm-next').first();

beforeAll(async () => {
  const dir = await freshDir("journey-ui");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, agentQuery: agent.query });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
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

describe("Edit with AI: the shell and the request", () => {
  it("the green button opens the journey; the timeline's keys wait; ✕ on an empty request leaves with no draft", async () => {
    expect(await button().textContent()).toContain(t("journey.title"));
    // A selected clip: Delete inside the journey must not remove it.
    const first = await page.evaluate(() => window.chrisCut.store.project.clips[0].id);
    await page.evaluate((id) => window.chrisCut.store.select({ kind: "clip", id }), first);
    const before = await clipCount();
    await button().click();
    await expect.poll(isOpen).toBe(true);
    await expect.poll(screen).toBe("request");
    expect(await page.evaluate(() => document.body.classList.contains("journey"))).toBe(true);
    expect(await page.locator("#journeyMode").isVisible()).toBe(true);
    await page.locator(".jm-head").click({ position: { x: 600, y: 10 } });
    await page.keyboard.press("Delete");
    expect(await clipCount()).toBe(before);
    // Nothing written: ✕ leaves at once and keeps nothing.
    await page.locator('[data-act="jm-leave"]').click();
    await expect.poll(isOpen).toBe(false);
    expect(await page.evaluate(() => window.chrisCut.journey.hasDraft())).toBe(false);
    expect(await page.locator("#journeyMode").isVisible()).toBe(false);
    expect(errors).toEqual([]);
  });

  it("the request marks the files on the timeline; proposing reaches the plan's first step with its trail", async () => {
    await button().click();
    await expect.poll(screen).toBe("request");
    const onTimeline = await page.evaluate(() => {
      const p = window.chrisCut.store.project;
      const media = new Set(p.assets.filter((a) => a.type === "video" || a.type === "audio" || a.type === "image").map((a) => a.id));
      return [...new Set(p.clips.map((c) => c.asset))].filter((id) => media.has(id)).sort();
    });
    expect([...(await draft())!.request.material].sort()).toEqual(onTimeline);
    await page.locator('[data-act="request-text"]').fill("Um vídeo curto com legenda");
    await expect.poll(() => page.locator('.jm-foot [data-act="propose"]').isDisabled()).toBe(false);
    await page.locator('.jm-foot [data-act="propose"]').click();
    await expect.poll(screen, { timeout: 60_000 }).not.toMatch(/^(request|waiting)$/);
    const d = (await draft())!;
    expect(d.plan).toBeTruthy();
    expect(d.request.text).toBe("Um vídeo curto com legenda");
    // The trail: request first, review last, the review not reachable yet.
    const steps = await page.locator('.jm-trail [data-act="trail-step"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.step));
    expect(steps[0]).toBe("request");
    expect(steps.at(-1)).toBe("review");
    expect(await page.locator('.jm-trail [data-step="review"]').isDisabled()).toBe(true);
    expect(errors).toEqual([]);
  });

  it("a kept draft survives a reload and continues on the same step", async () => {
    const at = await screen();
    await page.locator('[data-act="jm-leave"]').click();
    await page.getByRole("menuitem", { name: t("journey.leave.keep") }).click();
    await expect.poll(isOpen).toBe(false);
    await expect.poll(() => button().evaluate((e) => e.classList.contains("has-draft"))).toBe(true);
    await page.reload();
    await booted();
    await expect.poll(() => button().evaluate((e) => e.classList.contains("has-draft"))).toBe(true);
    await button().click();
    await expect.poll(screen).toBe("request");
    await page.locator('[data-act="draft-continue"]').click();
    await expect.poll(screen).toBe(at);
    expect(errors).toEqual([]);
  });

  it("Ctrl+Z is the draft's history, not the editor's", async () => {
    const clips = await clipCount();
    const text = (await draft())!.request.text;
    await page.evaluate(() => window.chrisCut.journey.go("request"));
    await page.locator('[data-act="request-text"]').fill(`${text} e música`);
    await page.locator(".jm-head").click({ position: { x: 600, y: 10 } });
    await expect.poll(async () => (await draft())!.request.text).toBe(`${text} e música`);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await draft())!.request.text).toBe(text);
    expect(await clipCount()).toBe(clips);
  });

  it("T opens the Text editor and keeps the draft (docs/AI-JOURNEY.md 8.5)", async () => {
    const kept = (await draft())!;
    await page.locator(".jm-head").click({ position: { x: 600, y: 10 } });
    await page.keyboard.press("t");
    await expect.poll(isOpen).toBe(false);
    await expect.poll(() => page.evaluate(() => window.chrisCut.textMode.screen)).toBe("editor");
    expect(await page.evaluate(() => window.chrisCut.journey.hasDraft())).toBe(true);
    // Back on the timeline, the green button finds the draft as it was.
    await page.locator('[data-act="text-finish"]').click();
    await page.locator("#textMode").waitFor({ state: "hidden" });
    await button().click();
    await expect.poll(screen).toBe("request");
    expect((await draft())!.request.text).toBe(kept.request.text);
    expect((await draft())!.plan?.id).toBe(kept.plan?.id);
    expect(errors).toEqual([]);
  });
});

describe("Edit with AI: the build, the Review, the timeline", () => {
  it("builds through the assistant, reviews, lands on the timeline with the toast", async () => {
    // From the plan's first step to the build: the footer's button, step after step.
    await page.locator('.jm-foot [data-act="propose"]').click();
    await expect.poll(screen, { timeout: 60_000 }).not.toMatch(/^(request|waiting)$/);
    agent.script.push([{ tools: [{ name: "auto_edit_progress", input: { steps: [{ id: "cap", label: "Legenda", state: "done" }], report: "Feito." } }] }, { text: "Pronto." }]);
    let summed = false;
    for (let i = 0; i < 12; i++) {
      const s = await screen();
      if (s === "building" || s === "review") break;
      // The build starts on the summary, never before it: no other step's button builds.
      expect(await page.locator(".jm-foot .jm-next.build").count()).toBe(s === "summary" ? 1 : 0);
      if (s === "summary") summed = true;
      await expect.poll(() => next().isDisabled()).toBe(false);
      await next().click();
      // A rebuild or a big change asks first: say yes.
      const ok = page.locator("dialog[open] .btn.primary, dialog[open] [data-act=ok]");
      if (await ok.count()) await ok.first().click();
      await expect.poll(screen).not.toBe(s);
    }
    expect(summed).toBe(true);
    await expect.poll(screen, { timeout: 60_000 }).toBe("review");
    await expect.poll(async () => (await get<ChatState>("/api/chat")).busy, { timeout: 60_000 }).toBe(false);
    expect((await draft())!.build?.run).toBeTruthy();
    expect(await page.locator(".jm-tile").count()).toBeGreaterThan(0);
    // What a build changes on the timeline is never "the timeline changed under the plan" (here: as a hand edit after it).
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, clips: s.project.clips.map((c, i) => (i ? c : { ...c, transform: { ...c.transform, scale: 1.25 } })) });
    });
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips[0].transform.scale)).toBe(1.25);
    expect(await page.locator('[data-bar="stale"]').count()).toBe(0);
    await page.evaluate(() => window.chrisCut.store.undo());
    // Built by the assistant (the <journey-plan> block), or in code when no assistant is signed in ("basic").
    if ((await draft())!.build?.basic) await page.locator('.jm-main [data-act="connect"]').waitFor();
    else expect(agent.calls.at(-1)!.prompt).toMatch(/<journey-plan id="[^"]+"/);

    // "Read the caption lines" (the Captions block): the Text editor on its Captions tab; the draft waits.
    await page.locator('.jm-main [data-act="captions-lines"]').click();
    await expect.poll(isOpen).toBe(false);
    await expect.poll(() => page.evaluate(() => window.chrisCut.textMode.screen)).toBe("editor");
    await expect.poll(() => page.locator("[data-act=text-tab][data-tab=captions]").getAttribute("aria-checked")).toBe("true");
    await page.locator('[data-act="text-finish"]').click();
    await page.locator("#textMode").waitFor({ state: "hidden" });
    await button().click();
    await expect.poll(isOpen).toBe(true);
    if ((await screen()) === "request") await page.locator('[data-act="draft-continue"]').click();
    await expect.poll(screen).toBe("review");

    // Open on the timeline: the journey closes, the draft is gone, the toast says what was done.
    await page.locator('.jm-foot [data-act="open-timeline"]').click();
    await expect.poll(isOpen).toBe(false);
    expect(await page.evaluate(() => window.chrisCut.journey.hasDraft())).toBe(false);
    await page.locator("#stage .tm-toast").waitFor();
    // Its length reads as a clock (59.6 s is 1:00, never 0:60).
    expect(await page.locator("#stage .tm-toast").textContent()).toMatch(/\b\d+:[0-5]\d\b/);
    expect(errors).toEqual([]);
  }, 120_000);

  it("the Stretches lane draws a stretch over its clips and opens its Review read-only", async () => {
    // A build that changed one clip (the apply route, as the journey does without an assistant).
    const now = (await get<ProjectSnapshot>("/api/project")).project;
    const c = now.clips[0];
    const plan = (await (await post("/api/journey/plan", { request: "Só monte", material: [c.asset] })).json()) as JourneyPlan;
    const r = await post("/api/journey/apply", {
      plan: plan.id,
      base: contentKey(now),
      prebuilt: { ...now, clips: now.clips.map((x) => (x.id === c.id ? { ...x, audio: { ...x.audio, volume: 0.3 } } : x)) },
      fields: [],
      steps: [],
      script: plan.script,
    });
    expect(r.status).toBe(200);
    const lane = page.locator('.tl-stretches [data-act="stretch"]');
    await expect.poll(() => lane.count()).toBeGreaterThan(0);
    expect(await lane.last().textContent()).toMatch(/^\d+ · /);
    // Every lane is beside its name: the Stretches lane is as tall as its head (it was a track's height, and every name below it sat 32 px above its lane).
    const tops = await page.evaluate(() => {
      const top = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].map((e) => Math.round(e.getBoundingClientRect().top));
      return { heads: top("#timeline .tl-head:not(.tl-head-ruler)"), lanes: top("#timeline .tl-lane") };
    });
    expect(tops.heads.length).toBeGreaterThan(2);
    expect(tops.lanes).toEqual(tops.heads);
    await lane.last().click();
    await expect.poll(isOpen).toBe(true);
    await expect.poll(screen).toBe("review");
    await page.locator('[data-act="stretch-redo"]').waitFor();
    await page.locator('[data-act="jm-leave"]').click();
    await expect.poll(isOpen).toBe(false);
    expect(errors).toEqual([]);
  }, 120_000);
});
