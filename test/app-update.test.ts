/**
 * The updater (src/server/app-update.ts, src/server/app-update-pack.ts;
 * docs/PLAN-AUTO-UPDATE.md) against a fake GitHub release and fake installed
 * apps: only what changed is downloaded, the staged app equals the new one,
 * a cut connection resumes, a server without Range, a bad piece, nothing
 * newer, a platform without a pack, the copies that cannot update themselves,
 * the holds (battery, a render), downloads off, the install at quit, the state
 * after a restart and "What's new", the extra resources, the HTTP routes; and
 * the copy that is a package of the system (Ubuntu's .deb): the whole package
 * downloaded, handed to apt only when the person asks.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppUpdateView } from "../src/core/app-update.js";
import { t } from "../src/i18n/index.js";
import { parseIndex, planUpdate, readTree, verifyTree } from "../src/server/app-update-pack.js";
import { AppUpdater, registerAppUpdateRoutes, sidePaths, type AppUpdaterOptions, type UpdateResource } from "../src/server/app-update.js";
import { UserSettings } from "../src/server/settings.js";
import { fakeRelease, highlight, PLATFORM, writeTree, type FakeRelease } from "./fake-release.js";
import { freshDir } from "./helpers.js";

let dir: string;
let n = 0;
let rel: FakeRelease | null = null;
const updaters: AppUpdater[] = [];

/** Bytes that do not compress (base64 of a fixed pseudo-random sequence), so sizes in the pack mean something. */
function noise(n: number, seed: number): string {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) b[i] = (x = (x * 1103515245 + 12345) >>> 0) >>> 24;
  return b.toString("base64");
}
/** A big file that does not change (it must never be downloaded). */
const BIG = noise(300_000, 1);
/** A macOS framework's links (a Windows app has none, and making them there needs rights a runner may lack). */
const LINKS: Record<string, { link: string }> =
  process.platform === "win32" ? {} : { "Frameworks/Lib.framework/Versions/Current": { link: "A" }, "Frameworks/Lib.framework/Lib": { link: "Versions/Current/Lib" } };
const OLD_APP = {
  "resources/app.asar": `old code ${noise(20_000, 2)}`,
  "resources/big.bin": BIG,
  "resources/gone.txt": "removed in the new version",
  "resources/moved.txt": "same content, new place",
  "locales/en.pak": "english",
  "Frameworks/Lib.framework/Versions/A/Lib": "lib binary",
  ...LINKS,
  "Uninstall ChrisCut.exe": "uninstaller",
};
const NEW_APP = {
  "resources/app.asar": `new code ${noise(20_000, 3)}`,
  "resources/big.bin": BIG,
  "resources/moved/elsewhere.txt": "same content, new place",
  "resources/added.txt": "a new file",
  "locales/en.pak": "english",
  "locales/pt.pak": "português",
  "Frameworks/Lib.framework/Versions/A/Lib": "lib binary",
  ...LINKS,
  "empty-folder": null,
};
const keep = (rel: string) => /^Uninstall [^/]*\.exe$/i.test(rel);

async function setup(o: { notes?: Parameters<typeof fakeRelease>[0]["notes"]; version?: string; history?: string[]; package?: Parameters<typeof fakeRelease>[0]["package"] } = {}) {
  const base = path.join(dir, `case-${++n}`);
  const installed = path.join(base, "apps", "ChrisCut");
  const newApp = path.join(base, "new-app");
  await writeTree(installed, OLD_APP);
  await writeTree(newApp, NEW_APP);
  if (process.platform !== "win32") {
    const { chmod } = await import("node:fs/promises");
    await chmod(path.join(newApp, "locales", "pt.pak"), 0o755);
  }
  rel = await fakeRelease({ dir: base, version: o.version ?? "0.6.0", newApp, notes: o.notes ?? { highlights: [highlight("Edit with AI")] }, history: o.history, package: o.package });
  const settings = await new UserSettings(path.join(base, "settings", "settings.json")).load();
  await settings.update({ onboarded: true });
  const notesDir = path.join(base, "notes");
  await mkdir(notesDir, { recursive: true });
  return { base, installed, newApp, settings, notesDir };
}

function updater(s: Awaited<ReturnType<typeof setup>>, extra: Partial<AppUpdaterOptions> = {}): AppUpdater {
  const u = new AppUpdater({
    current: "0.5.0",
    platform: PLATFORM,
    appRoot: s.installed,
    settings: s.settings,
    dir: path.join(s.base, "settings", "update"),
    notesDir: s.notesDir,
    feedUrl: rel!.feedUrl,
    keep,
    checkDelayMs: 3_600_000,
    holdPollMs: 50,
    retryMs: 3_600_000,
    runHelper: () => {},
    ...extra,
  });
  updaters.push(u);
  return u;
}

const packBytes = () => rel!.packRequests.reduce((s, r) => s + r.sent, 0);

beforeEach(async () => {
  dir ??= await freshDir("app-update");
});

afterEach(async () => {
  for (const u of updaters.splice(0)) await u.stop();
  await rel?.close();
  rel = null;
});

describe("download", () => {
  it("downloads only what changed and stages an app equal to the new one", async () => {
    const s = await setup();
    const u = updater(s);
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
    const v = u.view();
    expect(v.latest?.version).toBe("0.6.0");
    expect(v.latest?.notes.highlights[0].title.en).toBe("Edit with AI");
    // The big unchanged file was not fetched: far less than the whole pack.
    expect(packBytes()).toBeGreaterThan(0);
    expect(packBytes()).toBeLessThan(rel!.packSize / 2);
    const { staged } = sidePaths(s.installed);
    const index = parseIndex(await readFile(path.join(s.base, "settings", "update", "0.6.0", path.basename(rel!.manifest!.platforms[PLATFORM].index.name))), { version: "0.6.0", platform: PLATFORM });
    await verifyTree(staged, index, keep);
    // The uninstaller stays; the removed file is gone; the installed app is untouched.
    expect(existsSync(path.join(staged, "Uninstall ChrisCut.exe"))).toBe(true);
    expect(existsSync(path.join(staged, "resources", "gone.txt"))).toBe(false);
    expect(await readFile(path.join(s.installed, "resources", "app.asar"), "utf8")).toContain("old code");
    // The pieces are gone once staged; the state is saved.
    expect(existsSync(path.join(s.base, "settings", "update", "0.6.0", "pieces"))).toBe(false);
    const saved = JSON.parse(await readFile(path.join(s.base, "settings", "update", "state.json"), "utf8"));
    expect(saved.target.ready).toBe(true);
  });

  it("plans by content: a moved file is copied, an unchanged one kept", async () => {
    const s = await setup();
    const index = parseIndex(await readFile(path.join(s.base, "release-out", path.basename(rel!.manifest!.platforms[PLATFORM].index.name))), { version: "0.6.0", platform: PLATFORM });
    const plan = await planUpdate(s.installed, index, keep);
    expect([...plan.copies.keys()]).toEqual(["resources/moved/elsewhere.txt"]);
    expect(plan.skip.has("resources/gone.txt")).toBe(true);
    expect(plan.skip.has("Uninstall ChrisCut.exe")).toBe(false);
    expect(plan.blobs.length).toBe(3); // app.asar, added.txt, pt.pak
  });

  it("resumes after a cut connection, from where it stopped", async () => {
    const s = await setup();
    rel!.cutAfter = 3000;
    const u = updater(s, { retryMs: 50 });
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase, { timeout: 15_000 }).toBe("ready");
    expect(rel!.packRequests.length).toBeGreaterThanOrEqual(2);
    const first = Number(/bytes=(\d+)-/.exec(rel!.packRequests[0].range ?? "")?.[1]);
    const second = Number(/bytes=(\d+)-/.exec(rel!.packRequests[1].range ?? "")?.[1]);
    expect(second).toBe(first + 3000);
  });

  it("works with a server that ignores Range", async () => {
    const s = await setup();
    rel!.noRange = true;
    const u = updater(s);
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
    // One answer for every piece.
    expect(rel!.packRequests.length).toBe(1);
  });

  it("a piece that does not match its checksum is refused: nothing is staged", async () => {
    const s = await setup();
    const index = parseIndex(await readFile(path.join(s.base, "release-out", path.basename(rel!.manifest!.platforms[PLATFORM].index.name))), { version: "0.6.0", platform: PLATFORM });
    const asar = index.entries.find((e) => e.path === "resources/app.asar")!;
    rel!.tamperAt = asar.offset! + 2;
    const u = updater(s);
    await u.start();
    await u.check();
    await expect.poll(() => u.view().error ?? "").toContain(t("appUpdate.errDownload", { message: "" }).trim().replace(/:$/, ""));
    expect(u.view().phase).toBe("available");
    expect(existsSync(sidePaths(s.installed).staged)).toBe(false);
  });

  it("with downloads off it only tells; the download starts on demand", async () => {
    const s = await setup();
    await s.settings.update({ updateDownload: false });
    const u = updater(s);
    await u.start();
    await u.check();
    expect(u.view().phase).toBe("available");
    expect(rel!.packRequests.length).toBe(0);
    await u.download();
    expect(u.view().phase).toBe("ready");
  });

  it("waits on battery and while a render runs, then goes on", async () => {
    const s = await setup();
    let battery = true;
    let busy = false;
    const u = updater(s, { onBattery: () => battery, busy: () => busy });
    await u.start();
    await u.check();
    await expect.poll(() => u.view().progress?.holding).toBe("battery");
    expect(rel!.packRequests.length).toBe(0);
    battery = false;
    busy = true;
    u.poke();
    await expect.poll(() => u.view().progress?.holding).toBe("busy");
    busy = false;
    u.poke();
    await expect.poll(() => u.view().phase).toBe("ready");
  });

  it("downloads on battery when the person allows it", async () => {
    const s = await setup();
    await s.settings.update({ updateOnBattery: true });
    const u = updater(s, { onBattery: () => true });
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
  });
});

describe("check", () => {
  it("nothing newer: idle, nothing downloaded", async () => {
    const s = await setup({ version: "0.5.0" });
    const u = updater(s);
    await u.start();
    await u.check();
    expect(u.view().phase).toBe("idle");
    expect(u.view().latest).toBeUndefined();
    expect(u.view().lastCheck).toBeGreaterThan(0);
    expect(rel!.packRequests.length).toBe(0);
  });

  it("no update.json published yet: idle, no error", async () => {
    const s = await setup();
    rel!.manifest = null;
    const u = updater(s);
    await u.start();
    await u.check();
    expect(u.view().phase).toBe("idle");
    expect(u.view().error).toBeUndefined();
  });

  it("a platform without a pack, or a copy that cannot replace itself: the download page", async () => {
    const s = await setup();
    const u = updater(s, { platform: "linux-riscv64" });
    await u.start();
    await u.check();
    expect(u.view().phase).toBe("manual");
    expect(u.view().manual).toBe("platform");
    const dmg = updater(s, { manual: "dmg", dir: path.join(s.base, "settings", "update-dmg") });
    await dmg.start();
    await dmg.check();
    expect(dmg.view().phase).toBe("manual");
    expect(dmg.view().manual).toBe("dmg");
    // Linux, a copy that cannot hand a .deb to apt (not installed from it, no pkexec): the install command again.
    const deb = updater(s, { platform: "linux-x64", manual: "package", dir: path.join(s.base, "settings", "update-deb") });
    await deb.start();
    await deb.check();
    expect(deb.view().phase).toBe("manual");
    expect(deb.view().manual).toBe("package");
    expect(t("appUpdate.manual.package")).toContain("install command");
    expect(rel!.packRequests.length).toBe(0);
  });

  it("names the versions skipped in between", async () => {
    const s = await setup({ version: "0.8.0", history: ["0.8.0", "0.7.0", "0.6.0", "0.5.0"] });
    await s.settings.update({ updateDownload: false });
    const u = updater(s);
    await u.start();
    await u.check();
    expect(u.view().latest?.skipped).toEqual(["0.7.0", "0.6.0"]);
  });
});

describe("install", () => {
  it("at quit: the helper starts only when the update is ready and the setting (or the person) asks", async () => {
    const s = await setup();
    const runs: { command: string; args: string[] }[] = [];
    let quit = 0;
    const u = updater(s, { runHelper: (command, args) => runs.push({ command, args }), quit: () => quit++, relaunch: "/the/app", pid: 4242 });
    await u.start();
    expect(u.installAtQuit()).toBe(false);
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
    await s.settings.update({ updateInstallOnQuit: false });
    expect(u.installAtQuit()).toBe(false);
    // "Restart and update": the app quits, then the install runs with the relaunch.
    expect(u.restartAndInstall()).toBe(true);
    expect(quit).toBe(1);
    expect(u.installAtQuit()).toBe(true);
    expect(runs).toHaveLength(1);
    const { staged, old } = sidePaths(s.installed);
    const args = runs[0].args.join("\n");
    for (const part of ["4242", s.installed, staged, old, "/the/app"]) expect(args).toContain(part);
    const saved = JSON.parse(await readFile(path.join(s.base, "settings", "update", "state.json"), "utf8"));
    expect(saved.installing).toEqual({ version: "0.6.0", from: "0.5.0", skipped: [] });
  });

  it("after the restart: the new version reads the result and shows What's new once", async () => {
    const s = await setup({ version: "0.7.0", history: ["0.7.0", "0.6.0", "0.5.0"] });
    const u = updater(s);
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
    expect(u.installAtQuit()).toBe(true);
    await u.stop();
    // The helper swapped the apps and wrote its result.
    await writeFile(path.join(s.base, "settings", "update", "result.txt"), "ok\n");
    await writeFile(path.join(s.notesDir, "next.json"), JSON.stringify({ highlights: [highlight("Edit with AI"), highlight("Find any moment")], resources: ["meaningModel"] }));
    const after = updater(s, { current: "0.7.0" });
    await after.start();
    const v = after.view();
    expect(v.whatsNew?.version).toBe("0.7.0");
    expect(v.whatsNew?.skipped).toEqual(["0.6.0"]);
    expect(v.whatsNew?.notes.highlights.map((h) => h.title.en)).toEqual(["Edit with AI", "Find any moment"]);
    expect(v.latest).toBeUndefined();
    expect(v.error).toBeUndefined();
    await after.markSeen();
    expect(after.view().whatsNew).toBeUndefined();
    expect(s.settings.value.updateSeenVersion).toBe("0.7.0");
    const again = updater(s, { current: "0.7.0" });
    await again.start();
    expect(again.view().whatsNew).toBeUndefined();
  });

  it("a failed install keeps the old app and says so; the update stays ready", async () => {
    const s = await setup();
    const u = updater(s);
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
    expect(u.installAtQuit()).toBe(true);
    await u.stop();
    await writeFile(path.join(s.base, "settings", "update", "result.txt"), "move-old\n");
    const after = updater(s);
    await after.start();
    expect(after.view().error).toBe(t("appUpdate.errInstall", { reason: "move-old" }));
    expect(after.view().phase).toBe("ready");
  });

  it("a fresh install records its version without showing What's new", async () => {
    const s = await setup();
    await s.settings.update({ onboarded: false });
    await writeFile(path.join(s.notesDir, "0.5.0.json"), JSON.stringify({ highlights: [highlight("A")] }));
    const u = updater(s);
    await u.start();
    expect(u.view().whatsNew).toBeUndefined();
    await expect.poll(() => s.settings.value.updateSeenVersion).toBe("0.5.0");
  });
});

describe("a package of the system (Ubuntu's .deb)", () => {
  const DEB = { name: "ChrisCut-0.6.0-linux-x64.deb", bytes: Buffer.from(noise(150_000, 9)) };
  const debFile = (s: Awaited<ReturnType<typeof setup>>) => path.join(s.base, "settings", "update", "0.6.0", DEB.name);

  it("downloads the whole package, going on from where a cut connection stopped, and checks it", async () => {
    const s = await setup({ package: DEB });
    rel!.cutAfter = 40_000;
    const u = updater(s, { systemPackage: true, retryMs: 50 });
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase, { timeout: 15_000 }).toBe("ready");
    expect((await readFile(debFile(s))).equals(DEB.bytes)).toBe(true);
    expect(existsSync(`${debFile(s)}.part`)).toBe(false);
    // The second request asks for the rest only; the pack of the other systems is never touched.
    expect(rel!.packRequests).toHaveLength(2);
    expect(rel!.packRequests[0].range).toBeUndefined();
    const from = Number(/^bytes=(\d+)-$/.exec(rel!.packRequests[1].range ?? "")?.[1]);
    expect(from).toBeGreaterThan(0);
    expect(from).toBeLessThanOrEqual(40_000);
    expect(rel!.requests.filter((r) => r.endsWith(".pack") || r.endsWith(".index.json.gz"))).toEqual([]);
    expect(existsSync(sidePaths(s.installed).staged)).toBe(false);
    const v = u.view();
    expect(v.systemPackage).toBe(true);
    // The setting is on, but a package never installs by itself (it asks for the password).
    expect(s.settings.value.updateInstallOnQuit).toBe(true);
    expect(v.installOnQuit).toBe(false);
    // A second start finds it there: ready at once, nothing downloaded again.
    await u.stop();
    const before = rel!.packRequests.length;
    const again = updater(s, { systemPackage: true });
    await again.start();
    expect(again.view().phase).toBe("ready");
    expect(rel!.packRequests.length).toBe(before);
  });

  it("a package that does not match its checksum is refused and not kept", async () => {
    const s = await setup({ package: DEB });
    rel!.tamperAt = 1234;
    const u = updater(s, { systemPackage: true });
    await u.start();
    await u.check();
    await expect.poll(() => u.view().error ?? "").toContain("checksum");
    expect(u.view().phase).toBe("available");
    expect(existsSync(debFile(s))).toBe(false);
    expect(existsSync(`${debFile(s)}.part`)).toBe(false);
  });

  it("is handed to apt only on Restart and update, never by itself when the app quits", async () => {
    const s = await setup({ package: DEB });
    const runs: { command: string; args: string[] }[] = [];
    let quit = 0;
    const u = updater(s, { systemPackage: true, runHelper: (command, args) => runs.push({ command, args }), quit: () => quit++, relaunch: "/opt/ChrisCut/chriscut", pid: 4242 });
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
    expect(u.installAtQuit()).toBe(false);
    expect(runs).toHaveLength(0);
    expect(u.restartAndInstall()).toBe(true);
    expect(quit).toBe(1);
    expect(u.installAtQuit()).toBe(true);
    const result = path.join(s.base, "settings", "update", "result.txt");
    expect(runs).toEqual([{ command: "/bin/sh", args: [path.join(s.base, "settings", "update", "install-package.sh"), "4242", debFile(s), result, "/opt/ChrisCut/chriscut"] }]);
    const script = await readFile(runs[0].args[0], "utf8");
    expect(script).toContain('pkexec apt-get install -y -o DPkg::Lock::Timeout=120 "$DEB"');
    await u.stop();

    // The password window closed: no failure, the update is still ready.
    await writeFile(result, "cancelled\n");
    const cancelled = updater(s, { systemPackage: true });
    await cancelled.start();
    expect(cancelled.view().error).toBe(t("appUpdate.errInstallCancelled"));
    expect(cancelled.view().phase).toBe("ready");
    expect(cancelled.restartAndInstall()).toBe(true);
    await cancelled.stop();
    // apt refused it.
    await writeFile(result, "package\n");
    const failed = updater(s, { systemPackage: true });
    await failed.start();
    expect(failed.view().error).toBe(t("appUpdate.errInstallPackage", { reason: "package" }));
    expect(failed.view().phase).toBe("ready");
    expect(failed.restartAndInstall()).toBe(true);
    await failed.stop();
    // Installed: the new version starts, the package is gone.
    await writeFile(result, "ok\n");
    const after = updater(s, { systemPackage: true, current: "0.6.0" });
    await after.start();
    expect(after.view().error).toBeUndefined();
    expect(after.view().latest).toBeUndefined();
    expect(existsSync(debFile(s))).toBe(false);
  });

  it("a release with no package for it: the install command", async () => {
    const s = await setup();
    const u = updater(s, { systemPackage: true });
    await u.start();
    await u.check();
    expect(u.view().phase).toBe("manual");
    expect(u.view().manual).toBe("package");
    expect(rel!.packRequests.length).toBe(0);
  });
});

describe("extra resources", () => {
  function fakeResource(size: number, log: string[], id: string, fail = false): UpdateResource & { installed: boolean } {
    const fns = new Set<() => void>();
    const r = {
      installed: false,
      status: () => ({ installed: r.installed, size }),
      download: async () => {
        log.push(id);
        await new Promise((res) => setTimeout(res, 20));
        if (!fail) r.installed = true;
        for (const f of fns) f();
      },
      onChange: (fn: () => void) => {
        fns.add(fn);
        return () => fns.delete(fn);
      },
    };
    return r;
  }

  it("off by default; on, every optional model is downloaded, one at a time", async () => {
    const s = await setup();
    expect(s.settings.value.updateExtras).toBe(false);
    const log: string[] = [];
    const resources = { meaningModel: fakeResource(345e6, log, "meaningModel"), faceModel: fakeResource(5e6, log, "faceModel"), footageModel: fakeResource(755e6, log, "footageModel", true) };
    const u = updater(s, { resources });
    await u.start();
    await u.extras();
    expect(log).toEqual([]);
    await s.settings.update({ updateExtras: true });
    await expect.poll(() => log.length).toBe(3);
    await u.extras();
    expect(resources.meaningModel.installed && resources.faceModel.installed).toBe(true);
    // One that failed is not tried again in a loop.
    expect(log.filter((x) => x === "footageModel")).toHaveLength(1);
    expect(u.view().extras).toBe(true);
    expect(u.view().resources.map((r) => r.id)).toEqual(["faceModel", "footageModel", "meaningModel"]);
  });

  it("What's new's buttons download the asked models", async () => {
    const s = await setup();
    const log: string[] = [];
    const resources = { meaningModel: fakeResource(345e6, log, "meaningModel"), faceModel: fakeResource(5e6, log, "faceModel") };
    const u = updater(s, { resources });
    await u.start();
    u.downloadResources(["meaningModel"]);
    await expect.poll(() => u.view().resources.find((r) => r.id === "meaningModel")?.installed).toBe(true);
    expect(log).toEqual(["meaningModel"]);
  });

  it("models asked for and not finished go on at the next start; one paused or here does not", async () => {
    const s = await setup();
    const log: string[] = [];
    // The app closes while the first one downloads: the second never started.
    let release = () => {};
    const held = { ...fakeResource(755e6, log, "footageModel"), download: () => new Promise<void>((r) => (release = r)) };
    const first = updater(s, { resources: { footageModel: held, faceModel: fakeResource(5e6, log, "faceModel") } });
    await first.start();
    first.downloadResources(["footageModel", "faceModel"]);
    expect(first.view().resources.map((r) => r.queued)).toEqual([true, true]);
    await first.stop();
    release();
    expect(log).toEqual([]);
    const again = { footageModel: fakeResource(755e6, log, "footageModel"), faceModel: fakeResource(5e6, log, "faceModel") };
    const second = updater(s, { resources: again });
    await second.start();
    await expect.poll(() => second.view().resources.map((r) => r.installed)).toEqual([true, true]);
    expect(log).toEqual(["footageModel", "faceModel"]);
    // Both are here: removing one later does not bring it back by itself.
    again.faceModel.installed = false;
    await second.stop();
    const third = updater(s, { resources: again });
    await third.start();
    await new Promise((r) => setTimeout(r, 60));
    expect(log).toHaveLength(2);
    // Paused in Settings (over, not installed, no error): not asked for any more.
    const paused = { ...again.faceModel, status: () => ({ installed: false, size: 5e6 }), download: async () => void log.push("paused") };
    await third.stop();
    const fourth = updater(s, { resources: { faceModel: paused } });
    await fourth.start();
    fourth.downloadResources(["faceModel"]);
    await expect.poll(() => fourth.view().resources[0]).toEqual({ id: "faceModel", size: 5e6, installed: false });
    await fourth.stop();
    const fifth = updater(s, { resources: { faceModel: paused } });
    await fifth.start();
    await new Promise((r) => setTimeout(r, 60));
    expect(log.filter((x) => x === "paused")).toHaveLength(1);
  });

  it("one that failed says why, and is tried again when asked and at the next start", async () => {
    const s = await setup();
    const log: string[] = [];
    let fail = true;
    let error: string | undefined;
    const r = fakeResource(5e6, log, "faceModel");
    const flaky: UpdateResource = {
      ...r,
      status: () => ({ installed: r.installed, size: 5e6, ...(error ? { error } : {}) }),
      download: async () => {
        error = undefined;
        if (fail) {
          log.push("failed");
          error = "no network";
        } else await r.download();
      },
    };
    const u = updater(s, { resources: { faceModel: flaky } });
    await u.start();
    u.downloadResources(["faceModel"]);
    await expect.poll(() => u.view().resources[0]).toEqual({ id: "faceModel", size: 5e6, installed: false, error: "no network" });
    u.downloadResources(["faceModel"]);
    await expect.poll(() => log).toEqual(["failed", "failed"]);
    await u.stop();
    fail = false;
    const next = updater(s, { resources: { faceModel: flaky } });
    await next.start();
    await expect.poll(() => next.view().resources[0].installed).toBe(true);
  });
});

describe("routes", () => {
  it("GET /api/app-update, check, download, seen, and the browser's answer", async () => {
    const s = await setup();
    await s.settings.update({ updateDownload: false });
    const u = updater(s);
    await u.start();
    const app = express();
    app.use(express.json());
    registerAppUpdateRoutes(app, { updater: u, current: "0.5.0", settings: s.settings });
    const plain = express();
    plain.use(express.json());
    registerAppUpdateRoutes(plain, { current: "0.5.0", settings: s.settings });
    const listen = (a: express.Express) =>
      new Promise<{ url: string; close: () => void }>((r) => {
        const srv = a.listen(0, "127.0.0.1", () => r({ url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close() }));
      });
    const a = await listen(app);
    const b = await listen(plain);
    try {
      const get = async (url: string, method = "GET") => (await (await fetch(url, { method })).json()) as AppUpdateView;
      expect((await get(`${a.url}/api/app-update`)).supported).toBe(true);
      expect((await get(`${a.url}/api/app-update/check`, "POST")).phase).toBe("available");
      await get(`${a.url}/api/app-update/download`, "POST");
      await expect.poll(async () => (await get(`${a.url}/api/app-update`)).phase).toBe("ready");
      const browser = await get(`${b.url}/api/app-update`);
      expect(browser.supported).toBe(false);
      expect(browser.phase).toBe("idle");
      expect((await fetch(`${b.url}/api/app-update/install`, { method: "POST" })).status).toBe(409);
    } finally {
      a.close();
      b.close();
    }
  });
});

describe("the app's tree", () => {
  it.skipIf(process.platform === "win32")("lists files, links and empty folders, never following a link", async () => {
    const root = path.join(dir, "tree");
    await rm(root, { recursive: true, force: true });
    await writeTree(root, { "a/b.txt": "b", "a/link": { link: "b.txt" }, "e": null });
    const tree = await readTree(root);
    expect(tree.map((e) => `${e.kind}:${e.path}`)).toEqual(["file:a/b.txt", "link:a/link", "dir:e"]);
  });
});
