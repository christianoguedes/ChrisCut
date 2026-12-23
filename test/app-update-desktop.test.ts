/**
 * The updater inside the real desktop app (Electron), against a FAKE release:
 * the start screen shows the new version once it is downloaded and staged,
 * Help has "Check for Updates…", and "Restart and update" quits and swaps the
 * app's folder. The installed app holds a real `app.asar` archive: Electron's
 * `fs` opens those as folders, so this also checks that the updater handles it
 * as a plain file (src/server/raw-fs.ts). Needs a display (on Linux CI:
 * xvfb-run) and `npm run build`; skipped without a display. With
 * CHRISCUT_PACKAGED_APP (installers.yml) it runs the packaged app, whose
 * updater code is itself inside app.asar.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createPackage } from "@electron/asar";
import { _electron as electron, type ElectronApplication } from "playwright";
import { afterEach, describe, expect, it } from "vitest";
import { t } from "../src/i18n/index.js";
import { fakeRelease, highlight, PLATFORM, writeTree, type FakeRelease } from "./fake-release.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const MAIN = path.join(ROOT, "dist", "electron", "main.js");
const PACKAGED = process.env.CHRISCUT_PACKAGED_APP ? path.resolve(process.env.CHRISCUT_PACKAGED_APP) : "";
const canRun = process.platform === "win32" || process.platform === "darwin" || !!process.env.DISPLAY;

let app: ElectronApplication | undefined;
let rel: FakeRelease | undefined;
afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  await rel?.close();
  rel = undefined;
});

/** An app folder with a real asar archive whose code says `text`. */
async function appWith(dir: string, root: string, text: string): Promise<void> {
  const src = path.join(dir, `asar-${text}`);
  await writeTree(src, { "package.json": `{"name":"x","version":"1.0.0"}`, "main.js": `// ${text}` });
  await writeTree(root, { "same.txt": "same", "locales/en.pak": text === "old" ? "en" : "en, better" });
  await mkdir(path.join(root, "resources"), { recursive: true });
  await createPackage(src, path.join(root, "resources", "app.asar"));
}

describe.skipIf(!canRun)("the desktop app updating itself", () => {
  it("downloads, shows the new version on the start screen, and Restart and update swaps the app", { timeout: 180_000 }, async () => {
    if (!PACKAGED && !existsSync(MAIN)) throw new Error("run `npm run build` first");
    const dir = path.join(ROOT, "test", ".tmp", "app-update-desktop");
    await rm(dir, { recursive: true, force: true });
    const installed = path.join(dir, "installed", "ChrisCut");
    const newApp = path.join(dir, "new");
    await appWith(dir, installed, "old");
    await appWith(dir, newApp, "new");
    // The packaged app's version is the one the build wrote (installers.yml), as in package.json.
    const current = (JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8")) as { version: string }).version;
    const next = current.replace(/\d+$/, (n) => String(Number(n) + 1));
    rel = await fakeRelease({ dir, version: next, newApp, notes: { highlights: [highlight("Edit with AI"), highlight("Find any moment")] } });
    const settings = path.join(dir, "settings", "settings.json");
    await mkdir(path.dirname(settings), { recursive: true });
    await writeFile(settings, JSON.stringify({ onboarded: true, updateSeenVersion: current }));
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "CHRISCUT_UPDATE") env[k] = v;
    Object.assign(env, {
      CHRISCUT_UPDATE_FEED: rel.feedUrl,
      CHRISCUT_UPDATE_ROOT: installed,
      CHRISCUT_UPDATE_PLATFORM: PLATFORM,
      CHRISCUT_SETTINGS: settings,
      CHRISCUT_RECURSOS: path.join(dir, "rec"),
      CHRISCUT_AGENTS_SYSTEM: "0",
    });
    // Its own profile: the app holds one instance per profile, and test/desktop.test.ts may run at the same time.
    const args = ["--no-sandbox", `--user-data-dir=${path.join(dir, "profile")}`];
    app = await electron.launch(PACKAGED ? { executablePath: PACKAGED, args, env } : { args: [ROOT, ...args], env });
    const w = await app.firstWindow();
    await w.waitForSelector("#new");
    const card = w.locator("#upd");
    const restart = card.getByRole("button", { name: t("appUpdate.restart") });
    await restart.waitFor({ timeout: 60_000 });
    expect(await card.locator(".upd-top b").textContent()).toBe(`ChrisCut ${next}`);
    expect(await card.locator(".upd-hl > div").allTextContents()).toEqual(["Edit with AI", "Find any moment"]);
    // Only what changed came down: app.asar and one locale, not the file that stayed the same.
    expect(rel.packRequests.length).toBeGreaterThan(0);
    expect(rel.packRequests.reduce((s, r) => s + r.sent, 0)).toBeLessThan(rel.packSize);
    const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.flatMap((i) => i.submenu?.items.map((s) => s.label) ?? []) ?? []);
    expect(menu).toContain(t("appUpdate.menuCheck"));

    // Restart and update: the app quits, the helper swaps the folders.
    const exited = new Promise((r) => app!.process().once("exit", r));
    // The app may be gone before Playwright hears that its click was done; a click that never happened leaves the app open and `exited` waiting.
    await restart.click().catch((e: Error) => {
      if (!/has been closed/.test(e.message)) throw e;
    });
    await exited;
    app = undefined;
    const asar = path.join(installed, "resources", "app.asar");
    const result = path.join(dir, "settings", "update", "result.txt");
    /** What the swap got to: a failure says whether the helper ran at all. */
    const swap = async () => {
      if ((await readFile(asar, "utf8").catch(() => "")).includes("// new")) return "new app in place";
      const files = async (d: string) => (await readdir(d).catch(() => [])).join(", ");
      return `not swapped; helper's result: ${await readFile(result, "utf8").catch(() => "none")}; update folder: ${await files(path.dirname(result))}; apps: ${await files(path.dirname(installed))}`;
    };
    await expect.poll(swap, { timeout: 60_000 }).toBe("new app in place");
    expect(await readFile(path.join(installed, "locales", "en.pak"), "utf8")).toBe("en, better");
    // The helper (its own process: nothing here can wait for it to end) writes the result once the new app is in
    // place, then removes the old one: wait for each rather than read them right after the swap.
    await expect.poll(async () => (await readFile(result, "utf8").catch(() => "")).trim(), { timeout: 30_000 }).toBe("ok");
    await expect.poll(() => existsSync(path.join(dir, "installed", ".ChrisCut-old")), { timeout: 30_000 }).toBe(false);
  });
});
