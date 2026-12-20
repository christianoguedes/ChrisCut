/**
 * The text on screen in the editor, driven in headless Chrome: a hit found on
 * screen (its icon and tooltip, Enter goes to it), the offer to download the
 * model under the results (only when neither the pictures' nor the meaning
 * offer shows; dismissed for good), the model's row in Settings, and the
 * first-run setup's choice (ticked by default).
 *
 * A FAKE reader (test/helpers.ts) stands in for PP-OCRv6: never the real model.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { startSetupServer } from "../src/server/setup-server.js";
import type { ProjectSnapshot } from "../src/server/types.js";
import { fakeScreenReader, fakeScreenTextModel, freshDir, screenTextVideo, type ScreenReaderLog } from "./helpers.js";

const WRITTEN = (s: number) => (s >= 4 && s <= 7 ? [{ text: "Bruna Costa", box: [0.05, 0.82, 0.3, 0.05] as [number, number, number, number] }] : []);

let dir: string;
let sources: string;
let browser: Browser;
const errors: string[] = [];

async function start(name: string, o: { model: boolean }): Promise<RunningServer> {
  const root = path.join(dir, name);
  await mkdir(path.join(root, "media"), { recursive: true });
  await copyFile(path.join(sources, "title.mp4"), path.join(root, "media", "title.mp4"));
  const file = path.join(root, `${name}.chris`);
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [{ id: "title", type: "video", path: "media/title.mp4", name: "title.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "title", track: "v1", start: 2, in: 0, out: 10 }],
    }),
  );
  const settings = await new UserSettings(path.join(root, "user", "settings.json")).load();
  await settings.update({ visualLogAuto: false });
  const fake = await fakeScreenTextModel(path.join(root, "model"));
  if (!o.model) fake.box.dir = null;
  const log: ScreenReaderLog = { seconds: [], made: 0, released: 0 };
  return startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    renderHyperframes: false,
    encoderProbe: async () => false,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    agents: { dir: path.join(root, "agentes"), searchSystem: false, env: {}, home: path.join(root, "home") },
    footageModel: { override: () => null, fetch: async () => new Response("no", { status: 503 }) },
    meaningModel: { override: () => null, fetch: async () => new Response("no", { status: 503 }) },
    screenTextModel: o.model ? fake.options : { override: () => null, fetch: async () => new Response("no", { status: 503 }) },
    screenTextReader: fakeScreenReader(log, WRITTEN),
    screenTextTuning: { saveEvery: 2 },
  });
}

/** A page of its own, the pictures' and the meaning offers dismissed unless asked. */
async function openPage(srv: RunningServer, o: { otherOffers?: boolean } = {}): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((show) => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    if (!show) {
      localStorage.setItem("chrisCut.footageOfferDismissed", "1");
      localStorage.setItem("chrisCut.meaningOfferDismissed", "1");
    }
  }, !!o.otherOffers);
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips === 1, null, { timeout: 90_000 });
  await page.waitForFunction(() => document.querySelectorAll("#library .lib-item:not(.missing)").length === 1, null, { timeout: 90_000 });
  return page;
}

async function ask(page: Page, q: string): Promise<Locator> {
  await page.locator(".tl-toolbar .fq-input").fill(q);
  const drop = page.locator(`.fq-drop[data-q="${q}"]`);
  await drop.waitFor({ state: "visible" });
  return drop;
}

beforeAll(async () => {
  dir = await freshDir("screen-text-ui");
  sources = path.join(dir, "sources");
  await mkdir(sources, { recursive: true });
  await runFfmpeg(screenTextVideo(path.join(sources, "title.mp4"), 10));
  browser = await chromium.launch();
}, 180_000);

afterAll(async () => {
  await browser?.close();
});

describe("with the model", () => {
  let srv: RunningServer;
  let page: Page;
  beforeAll(async () => {
    srv = await start("ready", { model: true });
    page = await openPage(srv);
  }, 240_000);
  afterAll(async () => {
    await page?.close();
    await srv?.close();
  });

  it("a hit found on screen has the text icon with its tooltip; Enter goes to it on the timeline", async () => {
    await expect.poll(async () => ((await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot).screenText?.title?.state, { timeout: 60_000 }).toBe("ready");
    const drop = await ask(page, "bruna costa");
    const row = drop.locator(".fq-hit").first();
    await row.waitFor();
    const how = row.locator(".fq-how");
    expect(await how.getAttribute("data-how")).toBe("screen");
    expect(await how.getAttribute("data-tip")).toBe(t("screenText.onScreen"));
    expect(await row.locator(".fq-text").textContent()).toBe("Bruna Costa");
    expect(await drop.locator(".fq-offer:visible").count()).toBe(0);
    await page.locator(".tl-toolbar .fq-input").press("Enter");
    // The text is on screen from 4 to 8 s of the file; the clip starts at 2 s on the timeline.
    await expect.poll(() => page.evaluate(() => window.chrisCut.state().time)).toBeGreaterThanOrEqual(6);
    expect(await page.evaluate(() => window.chrisCut.state().time)).toBeLessThan(10);
  });

  it("Settings shows the model's row: ready", async () => {
    await page.click("#settings");
    const line = page.locator("dialog.settings .stm-row");
    await line.waitFor();
    expect((await line.locator("span").first().textContent())?.trim()).toBe(t("screenText.title"));
    await expect.poll(() => line.locator(".stm-state").getAttribute("data-state")).toBe("ready");
    await page.keyboard.press("Escape");
  });
});

describe("without the model", () => {
  let srv: RunningServer;
  const offerOf = (page: Page) => page.locator('.fq-drop .fq-offer[data-offer="screen-text-offer"]');
  beforeAll(async () => {
    srv = await start("offer", { model: false });
  }, 240_000);
  afterAll(async () => {
    await srv?.close();
  });

  it("offered under the results only when no other offer shows; dismissed, never again", async () => {
    const first = await openPage(srv, { otherOffers: true });
    try {
      await ask(first, "bruna costa");
      await first.locator('.fq-drop .fq-offer[data-offer="footage-offer"]').waitFor({ state: "visible" });
      expect(await offerOf(first).isVisible()).toBe(false);
    } finally {
      await first.close();
    }
    const page = await openPage(srv);
    try {
      await ask(page, "bruna costa");
      await offerOf(page).waitFor({ state: "visible" });
      expect(await offerOf(page).locator(".fq-offer-text").textContent()).toBe(t("screenText.offer", { size: "31 MB" }));
      expect(await offerOf(page).locator(".fq-offer-ico").getAttribute("data-tip")).toBe(t("screenText.onboardingTip"));
      await offerOf(page).locator('[data-act="screen-text-offer-dismiss"]').click();
      await offerOf(page).waitFor({ state: "hidden" });
      expect(await page.evaluate(() => localStorage.getItem("chrisCut.screenTextOfferDismissed"))).toBe("1");
      // The offer rows are decided with the answer that sets the list's data-q (ask waits for it).
      await ask(page, "bruna costa hoje");
      expect(await offerOf(page).isVisible()).toBe(false);
    } finally {
      await page.close();
    }
  });
});

describe("the first-run setup", () => {
  it("lists the model under the local models, ticked (it is small); the choice is saved at once", async () => {
    const root = path.join(dir, "onboarding");
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    const no = { override: () => null, fetch: async () => new Response("no", { status: 503 }) };
    const setup = await startSetupServer({
      settings,
      agents: { dir: path.join(root, "agentes"), searchSystem: false, env: {}, home: path.join(root, "home") },
      agentAuthStatus: async () => ({ loggedIn: false }),
      reframeModel: no,
      footageModel: no,
      meaningModel: no,
      screenTextModel: no,
    });
    const page = await browser.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.goto(`${setup.url}/onboarding.html?passo=desempenho`);
      const box = page.locator('[data-act="ob-screen-text-model"]');
      await box.waitFor();
      expect(await box.isChecked()).toBe(true);
      expect(await page.locator(".ob-model-name").nth(3).textContent()).toBe(t("screenText.title"));
      expect(await page.locator(".ob-models .ii.info").nth(3).getAttribute("data-tip")).toBe(t("screenText.onboardingTip"));
      await expect.poll(() => page.locator(".ob-model-size").nth(3).textContent()).toBe("31 MB");
      await box.uncheck();
      await expect.poll(async () => (await new UserSettings(settings.file).load()).value.downloadScreenTextModel).toBe(false);
    } finally {
      await page.close();
      await setup.close();
    }
  });
});

describe("the pages", () => {
  it("had no script error", () => {
    expect(errors).toEqual([]);
  });
});
