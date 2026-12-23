/**
 * Updates on screen (docs/PLAN-AUTO-UPDATE.md), in headless Chrome:
 *  - the editor: "What's new" once after an update (the version's highlights,
 *    its models with a download button, "Got it" records the version), the
 *    top bar's mark with its card (the latest version's first highlights, the
 *    skipped versions as one line, "Restart and update"), and Settings ›
 *    Updates (the state, "Check now", the switches; "Always download extra
 *    resources" starts the models);
 *  - the start screen (`electron/start.html`) through a FAKE desktop bridge:
 *    the card of a version with highlights, the chip for fixes only or once
 *    the card is closed, and "What's new".
 * A real updater on a FAKE release and FAKE models: never GitHub.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import type { AppUpdateView, ReleaseNotes } from "../src/core/app-update.js";
import { makeSample } from "../examples/make-sample.js";
import { t, type MessageKey } from "../src/i18n/index.js";
import { MESSAGES } from "../src/i18n/messages/index.js";
import { AppUpdater, type UpdateResource } from "../src/server/app-update.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { fakeRelease, highlight, PLATFORM, writeTree, type FakeRelease } from "./fake-release.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let rel: FakeRelease;
let updater: AppUpdater;
let settings: UserSettings;
let browser: Browser;
let page: Page;
let quits = 0;
const errors: string[] = [];

/** A model that "downloads" in a few steps. */
function fakeModel(size: number): UpdateResource & { calls: number } {
  let installed = false;
  let downloading: { received: number; total: number } | undefined;
  const fns = new Set<() => void>();
  const changed = () => fns.forEach((f) => f());
  return {
    calls: 0,
    status: () => ({ installed, size, downloading }),
    async download() {
      this.calls++;
      for (let i = 1; i <= 4; i++) {
        downloading = { received: (size * i) / 4, total: size };
        changed();
        await new Promise((r) => setTimeout(r, 80));
      }
      downloading = undefined;
      installed = true;
      changed();
    },
    onChange(fn) {
      fns.add(fn);
      return () => fns.delete(fn);
    },
  };
}
const models = { footageModel: fakeModel(755_000_000), meaningModel: fakeModel(345_000_000), faceModel: fakeModel(5_000_000) };

/** The notes of the running version (0.5.0): what "What's new" shows. */
const RUNNING: ReleaseNotes = {
  important: false,
  highlights: [highlight("Edit with AI", "From a request to a built edit"), highlight("Find any moment", "Search by what it shows")],
  resources: ["footageModel", "meaningModel"],
};

beforeAll(async () => {
  const dir = await freshDir("app-update-ui");
  const installed = path.join(dir, "apps", "ChrisCut");
  const newApp = path.join(dir, "new-app");
  await writeTree(installed, { "resources/app.asar": "old", "a.txt": "same" });
  await writeTree(newApp, { "resources/app.asar": "new", "a.txt": "same" });
  rel = await fakeRelease({
    dir,
    version: "0.6.0",
    newApp,
    history: ["0.6.0", "0.5.1", "0.5.0"],
    notes: { highlights: [highlight("The camera follows who speaks"), highlight("Cleaner cuts"), highlight("Reverse"), highlight("Mark a frame")] },
  });
  const notesDir = path.join(dir, "notes");
  await mkdir(notesDir, { recursive: true });
  await writeFile(path.join(notesDir, "0.5.0.json"), JSON.stringify(RUNNING));
  settings = await new UserSettings(path.join(dir, "settings", "settings.json")).load();
  await settings.update({ onboarded: true, updateSeenVersion: "0.4.0" });
  updater = new AppUpdater({
    current: "0.5.0",
    platform: PLATFORM,
    appRoot: installed,
    settings,
    dir: path.join(dir, "settings", "update"),
    notesDir,
    feedUrl: rel.feedUrl,
    resources: models,
    checkDelayMs: 3_600_000,
    quit: () => void quits++,
  });
  await updater.start();
  await updater.check();
  for (let i = 0; i < 300 && updater.view().phase !== "ready"; i++) await new Promise((r) => setTimeout(r, 50));
  if (updater.view().phase !== "ready") throw new Error(`update not ready: ${JSON.stringify(updater.view())}`);

  const file = await makeSample(path.join(dir, "projeto"), { long: false });
  srv = await startServer({ projectFile: file, port: 0, log: false, settings, appUpdate: updater, renderHyperframes: false, encoderProbe: async () => false });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
  await updater?.stop();
  await rel?.close();
});

describe("the editor", () => {
  it("shows What's new once, with the version's models", async () => {
    const dlg = page.locator("dialog.upd-new");
    await dlg.waitFor({ timeout: 20_000 });
    expect(await dlg.locator("h2").textContent()).toBe(t("appUpdate.whatsNewTitle", { version: "0.5.0" }));
    expect(await dlg.locator(".upd-hl li b").allTextContents()).toEqual(["Edit with AI", "Find any moment"]);
    const rows = dlg.locator(".upd-res-row");
    expect(await rows.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.res))).toEqual(["footageModel", "meaningModel"]);
    expect(await rows.first().locator(".upd-res-name").textContent()).toBe(t("appUpdate.res.footageModel"));
    expect(await dlg.locator('[data-act="update-resources-all"]').textContent()).toBe(t("appUpdate.downloadAll", { size: "1.1 GB" }));
    // One model now: it downloads and shows as installed.
    await rows.nth(1).locator('[data-act="update-resource"]').click();
    await rows.nth(1).locator(".state-badge.ready").waitFor();
    expect(models.meaningModel.calls).toBe(1);
    expect(await dlg.locator('[data-act="update-resources-all"]').count()).toBe(0);
    if (process.env.UPDATE_SHOT) await dlg.screenshot({ path: path.join(process.env.UPDATE_SHOT, "whats-new.png") });
    await dlg.locator('[data-act="whats-new-ok"]').click();
    await dlg.waitFor({ state: "detached" });
    await expect.poll(() => settings.value.updateSeenVersion).toBe("0.5.0");
    expect(updater.view().whatsNew).toBeUndefined();
    // Not again on the next load.
    await page.reload();
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
    await page.waitForTimeout(1500);
    expect(await page.locator("dialog.upd-new").count()).toBe(0);
  });

  it("marks a ready update in the top bar, with the latest version's card", async () => {
    const mark = page.locator(".upm");
    await mark.waitFor();
    expect(await mark.getAttribute("data-state")).toBe("ready");
    expect(await mark.getAttribute("data-tip")).toBe(t("appUpdate.tipReady", { version: "0.6.0" }));
    expect(await mark.locator(".upm-dot").isVisible()).toBe(true);
    await mark.click();
    const card = page.locator(".upd-pop");
    await card.waitFor();
    expect(await card.locator("header b").textContent()).toBe("ChrisCut 0.6.0");
    expect(await card.locator(".upd-kind").textContent()).toBe(t("appUpdate.kind.features"));
    // The first three highlights; the version skipped as one line.
    expect(await card.locator(".upd-hl li").allTextContents()).toEqual(["The camera follows who speaks", "Cleaner cuts", "Reverse"]);
    expect(await card.locator(".upd-note").textContent()).toBe(t("appUpdate.alsoIncludes", { versions: "0.5.1" }));
    expect(await card.locator(".upd-link").getAttribute("href")).toBe(rel.manifest!.url);
    if (process.env.UPDATE_SHOT) await page.screenshot({ path: path.join(process.env.UPDATE_SHOT, "mark-card.png"), clip: { x: 300, y: 0, width: 900, height: 420 } });
    // "On quit" closes the card; "Restart and update" quits the app.
    await card.locator('[data-act="update-on-quit"]').click();
    await card.waitFor({ state: "detached" });
    await mark.click();
    await card.locator('[data-act="update-restart"]').click();
    await expect.poll(() => quits).toBe(1);
  });

  it("Settings › Updates: the state, Check now and the switches", async () => {
    await page.locator("#settings").click();
    const dlg = page.locator("dialog.settings");
    await dlg.waitFor();
    await dlg.locator('.set-nav-item[data-sec="atualizacoes"]').click();
    const sec = dlg.locator('.set-sec[data-sec="atualizacoes"]');
    await sec.waitFor();
    const badge = sec.locator(".upd-badge");
    expect(await badge.textContent()).toBe("0.6.0");
    expect(await badge.getAttribute("data-tip")).toContain(t("appUpdate.tipReady", { version: "0.6.0" }));
    expect(await badge.getAttribute("data-state")).toBe("ready");
    expect(await sec.locator('[data-act="update-restart"]').isVisible()).toBe(true);
    expect(await sec.locator('[data-act="update-on-quit"]').count()).toBe(0);
    // Check now asks the feed again.
    const before = rel.requests.filter((r) => r.endsWith("update.json")).length;
    await sec.locator('[data-act="update-check"]').click();
    await expect.poll(() => rel.requests.filter((r) => r.endsWith("update.json")).length).toBe(before + 1);
    // The switches: on by default but the battery and the extras.
    const on = async (key: string) => sec.locator(`.set-${key}`).isChecked();
    expect([await on("updateCheck"), await on("updateDownload"), await on("updateInstallOnQuit"), await on("updateOnBattery"), await on("updateNotifyResources"), await on("updateExtras")]).toEqual([true, true, true, false, true, false]);
    if (process.env.UPDATE_SHOT) await sec.screenshot({ path: path.join(process.env.UPDATE_SHOT, "settings.png") });
    // "Always download extra resources": the models not there yet come down, one after the other.
    await sec.locator(".set-updateExtras").check();
    await expect.poll(() => settings.value.updateExtras).toBe(true);
    await expect.poll(() => [models.footageModel.calls, models.faceModel.calls], { timeout: 20_000 }).toEqual([1, 1]);
    expect(models.meaningModel.calls).toBe(1);
    await sec.locator(".set-updateInstallOnQuit").uncheck();
    await expect.poll(() => settings.value.updateInstallOnQuit).toBe(false);
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
  });

  it("Ubuntu's package: Restart and update says the password is asked, and installing at quit is not offered", async () => {
    // A copy installed from the .deb (`systemPackage`), with its own release, updater and editor.
    const dir = await freshDir("app-update-ui-package");
    const newApp = path.join(dir, "new-app");
    await writeTree(newApp, { "resources/app.asar": "new" });
    const debRel = await fakeRelease({ dir, version: "0.6.0", newApp, package: { name: "ChrisCut-0.6.0-linux-x64.deb", bytes: Buffer.from("a package") }, notes: { highlights: [highlight("Reverse")] } });
    const debSettings = await new UserSettings(path.join(dir, "settings", "settings.json")).load();
    await debSettings.update({ onboarded: true, updateSeenVersion: "0.5.0" });
    const debUpdater = new AppUpdater({
      current: "0.5.0",
      platform: PLATFORM,
      appRoot: path.join(dir, "apps", "ChrisCut"),
      systemPackage: true,
      settings: debSettings,
      dir: path.join(dir, "settings", "update"),
      notesDir: path.join(dir, "notes"),
      feedUrl: debRel.feedUrl,
      checkDelayMs: 3_600_000,
      quit: () => {},
    });
    let debSrv: RunningServer | undefined;
    const deb = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await debUpdater.start();
      await debUpdater.check();
      await expect.poll(() => debUpdater.view().phase).toBe("ready");
      expect(debUpdater.view()).toMatchObject({ systemPackage: true, installOnQuit: false });
      const file = await makeSample(path.join(dir, "projeto"), { long: false });
      debSrv = await startServer({ projectFile: file, port: 0, log: false, settings: debSettings, appUpdate: debUpdater, renderHyperframes: false, encoderProbe: async () => false });
      await deb.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
      await deb.goto(debSrv.url);
      await deb.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
      await deb.locator(".upm").click();
      const card = deb.locator(".upd-pop");
      await card.waitFor();
      expect(await card.locator('[data-act="update-restart"]').getAttribute("data-tip")).toBe(t("appUpdate.restartPasswordTip"));
      expect(await card.locator('[data-act="update-on-quit"]').count()).toBe(0);
      await deb.keyboard.press("Escape");
      await deb.locator("#settings").click();
      const dlg = deb.locator("dialog.settings");
      await dlg.waitFor();
      await dlg.locator('.set-nav-item[data-sec="atualizacoes"]').click();
      const sec = dlg.locator('.set-sec[data-sec="atualizacoes"]');
      await sec.waitFor();
      expect(await sec.locator('[data-act="update-restart"]').getAttribute("data-tip")).toBe(t("appUpdate.restartPasswordTip"));
      expect(await sec.locator(".set-updateDownload").count()).toBe(1);
      expect(await sec.locator(".set-updateInstallOnQuit").count()).toBe(0);
    } finally {
      await deb.close();
      await debSrv?.close();
      await debUpdater.stop();
      await debRel.close();
    }
  });
});

// ------------------------------------------------------------------ the start screen

const START = pathToFileURL(path.join(import.meta.dirname, "..", "electron", "start.html")).href;
const messages = Object.fromEntries(
  (Object.keys(MESSAGES) as MessageKey[]).filter((k) => k.startsWith("start.") || k.startsWith("appUpdate.")).map((k) => [k, t(k)]),
);

function view(o: Partial<AppUpdateView>): AppUpdateView {
  return { supported: true, current: "0.5.0", phase: "idle", resources: [], installOnQuit: true, notifyResources: true, extras: false, ...o };
}
const latest = (notes: Partial<ReleaseNotes>, skipped: string[] = []) => ({
  version: "0.6.0",
  date: "2026-12-01",
  notes: { important: false, highlights: [], resources: [], ...notes },
  changes: 12,
  skipped,
  url: "https://example.invalid/v0.6.0",
});

/** The start screen with a fake bridge that answers `state` and records every action. */
async function startScreen(state: AppUpdateView): Promise<Page> {
  const p = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  p.on("pageerror", (e) => errors.push(e.message));
  await p.addInitScript(
    ({ messages, state }) => {
      const w = window as unknown as Record<string, unknown>;
      w.__acts = [];
      w.__state = state;
      const ok = async () => undefined;
      w.chrisDesktop = {
        strings: async () => ({ messages, locale: "en-US" }),
        recentInfo: async () => [],
        version: async () => "0.5.0",
        update: async () => w.__state,
        updateAction: async (action: string, arg?: unknown) => {
          (w.__acts as unknown[]).push(arg === undefined ? [action] : [action, arg]);
          return w.__state;
        },
        onUpdate: (fn: unknown) => void (w.__push = fn),
        openProject: ok,
        openRecent: ok,
        driveImport: ok,
        forgetRecent: ok,
        showInFolder: ok,
        projectsDir: async () => "/tmp",
        pickFolder: async () => null,
        newProject: ok,
      };
    },
    { messages, state },
  );
  await p.goto(START);
  return p;
}
const acts = (p: Page) => p.evaluate(() => (window as unknown as { __acts: unknown[] }).__acts);

describe("the start screen", () => {
  it("shows the card of a version with highlights, then the chip once it is closed", async () => {
    const p = await startScreen(view({ phase: "ready", latest: latest({ highlights: [highlight("One"), highlight("Two"), highlight("Three"), highlight("Four")] }, ["0.5.1"]) }));
    const card = p.locator("#upd");
    await card.waitFor();
    expect(await card.locator(".upd-top b").textContent()).toBe("ChrisCut 0.6.0");
    expect(await card.locator(".upd-kind").textContent()).toBe(t("appUpdate.kind.features"));
    expect(await card.locator(".upd-hl > div").allTextContents()).toEqual(["One", "Two", "Three"]);
    expect(await card.locator(".upd-note").textContent()).toBe(t("appUpdate.alsoIncludes", { versions: "0.5.1" }));
    expect(await p.locator("#upd-chip").isHidden()).toBe(true);
    if (process.env.UPDATE_SHOT) await p.screenshot({ path: path.join(process.env.UPDATE_SHOT, "start-card.png") });
    await card.getByRole("button", { name: t("appUpdate.restart") }).click();
    await expect.poll(() => acts(p)).toEqual([["install"]]);
    // Closed for this version: the chip at the foot, which installs.
    await card.locator(".upd-x").click();
    await card.waitFor({ state: "hidden" });
    const chip = p.locator("#upd-chip");
    expect(await chip.textContent()).toBe(t("appUpdate.chipReady", { version: "0.6.0" }));
    await chip.click();
    await expect.poll(() => acts(p)).toEqual([["install"], ["install"]]);
    await p.close();
  });

  it("only a chip for a version of fixes; the card while it downloads", async () => {
    const p = await startScreen(view({ phase: "available", latest: latest({}) }));
    const chip = p.locator("#upd-chip");
    await chip.waitFor();
    expect(await chip.textContent()).toBe(t("appUpdate.chipAvailable", { version: "0.6.0" }));
    expect(await p.locator("#upd").isHidden()).toBe(true);
    // A version with highlights downloading: its bar and %.
    await p.evaluate((s) => (window as unknown as { __push: (v: unknown) => void }).__push(s), view({ phase: "downloading", progress: { received: 40, total: 100 }, latest: latest({ highlights: [highlight("One")] }) }));
    await p.locator("#upd .upd-bar").waitFor();
    expect(await p.locator("#upd .upd-acts .upd-note").textContent()).toBe(t("appUpdate.downloadingPct", { pct: 40 }));
    expect(await p.locator("#upd-chip").isHidden()).toBe(true);
    await p.close();
  });

  it("shows What's new with the models, and Got it records it", async () => {
    const p = await startScreen(
      view({
        whatsNew: { version: "0.5.0", notes: RUNNING, skipped: [] },
        resources: [
          { id: "footageModel", size: 755_000_000, installed: false },
          { id: "meaningModel", size: 345_000_000, installed: true },
        ],
      }),
    );
    const card = p.locator("#upd");
    await card.waitFor();
    expect(await card.locator(".upd-top b").textContent()).toBe(t("appUpdate.whatsNewTitle", { version: "0.5.0" }));
    expect(await card.locator(".upd-res > div").allTextContents()).toEqual([
      `${t("appUpdate.res.footageModel")}755 MB${t("appUpdate.download")}`,
      `${t("appUpdate.res.meaningModel")}345 MB✓ ${t("appUpdate.installed")}`,
    ]);
    if (process.env.UPDATE_SHOT) await p.screenshot({ path: path.join(process.env.UPDATE_SHOT, "start-whats-new.png") });
    await card.locator(".upd-res").getByRole("button", { name: t("appUpdate.download") }).click();
    await card.getByRole("button", { name: t("appUpdate.gotIt") }).click();
    await expect.poll(() => acts(p)).toEqual([["resources", ["footageModel"]], ["seen"]]);
    await p.close();
    expect(errors).toEqual([]);
  });

  it("a model's download says how it goes: %, why it failed, and Downloaded for the last one too", async () => {
    const notes: ReleaseNotes = { ...RUNNING, resources: ["screenTextModel", "faceModel"] };
    const state = (screen: Partial<AppUpdateView["resources"][number]>, face: Partial<AppUpdateView["resources"][number]>) =>
      view({
        whatsNew: { version: "0.5.0", notes, skipped: [] },
        resources: [
          { id: "screenTextModel", size: 31_000_000, installed: false, ...screen },
          { id: "faceModel", size: 5_000_000, installed: false, ...face },
        ],
      });
    const p = await startScreen(state({ downloading: { received: 10, total: 100 } }, {}));
    const push = (v: AppUpdateView) =>
      p.evaluate((s) => {
        const w = window as unknown as { __state: unknown; __push: (v: unknown) => void };
        w.__state = s;
        w.__push(s);
      }, v);
    const rows = p.locator("#upd .upd-res > div");
    await rows.first().waitFor();
    const name = [t("appUpdate.res.screenTextModel"), t("appUpdate.res.faceModel")];
    expect(await rows.allTextContents()).toEqual([`${name[0]}31 MB10%`, `${name[1]}5 MB${t("appUpdate.download")}`]);
    // The % moves between the press and the release of a click: the click still counts.
    const box = (await rows.nth(1).locator("button").boundingBox())!;
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.down();
    await push(state({ downloading: { received: 55, total: 100 } }, {}));
    await p.mouse.up();
    expect(await rows.first().textContent()).toBe(`${name[0]}31 MB55%`);
    await expect.poll(() => acts(p)).toEqual([["resources", ["faceModel"]]]);
    // Failed: a mark with the reason, and Try again.
    await push(state({ installed: true }, { error: "no network" }));
    expect(await rows.allTextContents()).toEqual([`${name[0]}31 MB✓ ${t("appUpdate.installed")}`, `${name[1]}5 MB${t("appUpdate.tryAgain")}`]);
    expect(await rows.nth(1).locator(".bad").getAttribute("data-tip")).toBe(t("appUpdate.resFailed", { message: "no network" }));
    if (process.env.UPDATE_SHOT) await p.screenshot({ path: path.join(process.env.UPDATE_SHOT, "start-models.png") });
    // The last one here: the list stays and says so.
    await push(state({ installed: true }, { installed: true }));
    expect(await rows.allTextContents()).toEqual(name.map((n, i) => `${n}${i ? 5 : 31} MB✓ ${t("appUpdate.installed")}`));
    await p.close();
    expect(errors).toEqual([]);
  });
});
