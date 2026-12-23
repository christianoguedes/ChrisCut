/**
 * The install helper for real (docs/PLAN-AUTO-UPDATE.md): written by the
 * updater at quit and run as its own process, it waits for the app's process
 * to end, swaps the installed app with the staged one, opens the new one when
 * asked, and the next start reads its result. When the new app cannot be moved
 * in, the old one is put back. `sh` here and on macOS; PowerShell on the
 * Windows runner of installers.yml.
 *
 * Ubuntu's helper hands the downloaded `.deb` to apt through `pkexec`: here with
 * stand-ins for the two (what they are asked, the password window closed, apt
 * failing); with CHRISCUT_REAL_DEB (a built `.deb`, the `linux-install` job of
 * installers.yml) the real `pkexec` and the real apt install the real package.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { t } from "../src/i18n/index.js";
import { AppUpdater, ownedByPackage, sidePaths } from "../src/server/app-update.js";
import { UserSettings } from "../src/server/settings.js";
import { fakeRelease, highlight, PLATFORM, writeTree, type FakeRelease } from "./fake-release.js";
import { freshDir } from "./helpers.js";

const WIN = process.platform === "win32";
let rel: FakeRelease | null = null;
const updaters: AppUpdater[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const u of updaters.splice(0)) await u.stop();
  for (const c of children.splice(0)) c.kill();
  await rel?.close();
  rel = null;
});

/** A process standing for the running app: it ends after `ms`. */
function fakeApp(ms: number): ChildProcess {
  const c = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${ms})`], { stdio: "ignore" });
  children.push(c);
  return c;
}

/** `real`: the helper is started as the app starts it (detached), not as a child the test can wait for. */
async function readyUpdate(name: string, o: { real?: boolean } = {}) {
  const base = await freshDir(`app-update-apply-${name}`);
  const installed = path.join(base, "apps", "ChrisCut");
  const newApp = path.join(base, "new-app");
  await writeTree(installed, { "resources/app.asar": "old", "keep.txt": "same", "Uninstall ChrisCut.exe": "u" });
  // What the helper opens after the swap: it leaves a mark next to itself.
  const run = WIN ? "relaunch.cmd" : "relaunch.sh";
  await writeTree(newApp, { "resources/app.asar": "new", "keep.txt": "same", [run]: WIN ? '@echo ran> "%~f0.ran"\r\n' : '#!/bin/sh\necho ran > "$0.ran"\n' });
  if (!WIN) await chmod(path.join(newApp, run), 0o755);
  rel = await fakeRelease({ dir: base, version: "0.6.0", newApp, notes: { highlights: [highlight("Edit with AI")] } });
  const settings = await new UserSettings(path.join(base, "settings", "settings.json")).load();
  await settings.update({ onboarded: true });
  const helpers: Promise<number | null>[] = [];
  const make = (current: string, pid?: number) => {
    const u = new AppUpdater({
      current,
      platform: PLATFORM,
      appRoot: installed,
      settings,
      dir: path.join(base, "settings", "update"),
      notesDir: path.join(base, "notes"),
      feedUrl: rel!.feedUrl,
      keep: (p) => /^Uninstall [^/]*\.exe$/i.test(p),
      checkDelayMs: 3_600_000,
      // macOS would `open` a script in an editor: the relaunch is checked here and on Windows.
      relaunch: process.platform === "darwin" ? undefined : path.join(installed, run),
      pid,
      quit: () => {},
      runHelper: o.real ? undefined : (command, args, cwd) => {
        const c = spawn(command, args, { cwd, stdio: "ignore", windowsHide: true });
        children.push(c);
        helpers.push(new Promise((r) => c.on("exit", (code) => r(code))));
      },
    });
    updaters.push(u);
    return u;
  };
  return { base, installed, settings, make, helpers, run };
}

describe("the install helper", () => {
  it("swaps the apps once the app has ended, opens the new one, and the next start reads the result", { timeout: 120_000 }, async () => {
    const s = await readyUpdate("ok");
    const app = fakeApp(1500);
    const u = s.make("0.5.0", app.pid);
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
    expect(u.restartAndInstall()).toBe(true);
    expect(u.installAtQuit()).toBe(true);
    // Nothing moves while the app runs.
    expect(await readFile(path.join(s.installed, "resources", "app.asar"), "utf8")).toBe("old");
    expect(await s.helpers[0]).toBe(0);
    expect(await readFile(path.join(s.installed, "resources", "app.asar"), "utf8")).toBe("new");
    expect(existsSync(path.join(s.installed, "Uninstall ChrisCut.exe"))).toBe(true);
    const { staged, old } = sidePaths(s.installed);
    expect(existsSync(staged)).toBe(false);
    expect(existsSync(old)).toBe(false);
    expect((await readFile(path.join(s.base, "settings", "update", "result.txt"), "utf8")).trim()).toBe("ok");
    if (process.platform !== "darwin") await expect.poll(() => existsSync(path.join(s.installed, `${s.run}.ran`)), { timeout: 30_000 }).toBe(true);
    await u.stop();
    // The new version starts: no error, nothing pending, What's new from its notes.
    const after = s.make("0.6.0");
    await after.start();
    expect(after.view().error).toBeUndefined();
    expect(after.view().phase).toBe("idle");
    expect(existsSync(path.join(s.base, "settings", "update", "result.txt"))).toBe(false);
  });

  it("started as the app starts it, on its own: the swap is made, in a folder whose name a shell would misread", { timeout: 120_000 }, async () => {
    const s = await readyUpdate("own A&B 100% (x)", { real: true });
    const app = fakeApp(1000);
    const u = s.make("0.5.0", app.pid);
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
    expect(u.restartAndInstall()).toBe(true);
    expect(u.installAtQuit()).toBe(true);
    const result = path.join(s.base, "settings", "update", "result.txt");
    await expect.poll(() => readFile(result, "utf8").then((x) => x.trim(), () => "no result yet"), { timeout: 60_000 }).toBe("ok");
    expect(await readFile(path.join(s.installed, "resources", "app.asar"), "utf8")).toBe("new");
    // It ends by itself: the old app is removed, the new one is opened.
    await expect.poll(() => existsSync(sidePaths(s.installed).old), { timeout: 30_000 }).toBe(false);
    if (process.platform !== "darwin") await expect.poll(() => existsSync(path.join(s.installed, `${s.run}.ran`)), { timeout: 30_000 }).toBe(true);
  });

  it("puts the old app back when the new one cannot be moved in", { timeout: 120_000 }, async () => {
    const s = await readyUpdate("fail");
    const app = fakeApp(2500);
    const u = s.make("0.5.0", app.pid);
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
    expect(u.installAtQuit()).toBe(true);
    // The staged app goes away before the helper gets to it.
    const { staged } = sidePaths(s.installed);
    await rename(staged, `${staged}-elsewhere`);
    expect(await s.helpers[0]).not.toBe(0);
    expect(await readFile(path.join(s.installed, "resources", "app.asar"), "utf8")).toBe("old");
    expect((await readFile(path.join(s.base, "settings", "update", "result.txt"), "utf8")).trim()).toBe("move-new");
    await u.stop();
    const after = s.make("0.5.0");
    await after.start();
    expect(after.view().error).toBe(t("appUpdate.errInstall", { reason: "move-new" }));
  });
});

/**
 * A copy that is a package of the system, with its update downloaded. `tools`: a folder put first in
 * the helper's PATH (stand-ins for pkexec and apt-get); without it the system's own are used.
 */
async function readyPackage(name: string, pkg: { name: string; bytes?: Buffer; file?: string }, tools?: string) {
  const base = await freshDir(`app-update-apply-${name}`);
  const newApp = path.join(base, "new-app");
  await writeTree(newApp, { "resources/app.asar": "new" });
  // What the helper opens when it is done: it leaves a mark next to itself.
  const run = path.join(base, "relaunch.sh");
  await writeFile(run, '#!/bin/sh\necho ran > "$0.ran"\n');
  await chmod(run, 0o755);
  rel = await fakeRelease({ dir: base, version: "9.9.9", newApp, package: pkg });
  const settings = await new UserSettings(path.join(base, "settings", "settings.json")).load();
  await settings.update({ onboarded: true });
  const helpers: Promise<number | null>[] = [];
  const make = (pid?: number) => {
    const u = new AppUpdater({
      current: "0.0.1",
      platform: PLATFORM,
      appRoot: path.join(base, "apps", "ChrisCut"),
      systemPackage: true,
      settings,
      dir: path.join(base, "settings", "update"),
      notesDir: path.join(base, "notes"),
      feedUrl: rel!.feedUrl,
      checkDelayMs: 3_600_000,
      relaunch: run,
      pid,
      quit: () => {},
      runHelper: (command, args, cwd) => {
        const c = spawn(command, args, { cwd, stdio: "ignore", env: tools ? { ...process.env, PATH: `${tools}${path.delimiter}${process.env.PATH}` } : process.env });
        children.push(c);
        helpers.push(new Promise((r) => c.on("exit", (code) => r(code))));
      },
    });
    updaters.push(u);
    return u;
  };
  const result = path.join(base, "settings", "update", "result.txt");
  return { base, make, helpers, run, result, deb: path.join(base, "settings", "update", "9.9.9", pkg.name) };
}

/** Stand-ins: `pkexec` writes what it was asked and runs it, or ends with `exit`; `apt-get` copies the package it is given. */
async function fakeTools(dir: string, o: { pkexec?: number; apt?: number } = {}): Promise<string> {
  await mkdir(dir, { recursive: true });
  const log = path.join(dir, "log.txt");
  await writeFile(path.join(dir, "pkexec"), `#!/bin/sh\necho "pkexec $*" >> "${log}"\n${o.pkexec ? `exit ${o.pkexec}` : 'exec "$@"'}\n`);
  await writeFile(path.join(dir, "apt-get"), `#!/bin/sh\necho "apt-get $*" >> "${log}"\nfor a in "$@"; do last="$a"; done\ncp "$last" "${path.join(dir, "installed.deb")}"\nexit ${o.apt ?? 0}\n`);
  for (const f of ["pkexec", "apt-get"]) await chmod(path.join(dir, f), 0o755);
  return dir;
}

describe.skipIf(WIN)("the package helper (Ubuntu's .deb)", () => {
  const DEB = { name: "ChrisCut-9.9.9-linux-x64.deb", bytes: Buffer.from("a package, as far as this test goes") };

  it("waits for the app to end, has apt install the package through pkexec, and opens the app again", { timeout: 120_000 }, async () => {
    const tools = await fakeTools(path.join(await freshDir("app-update-apply-pkg-tools"), "bin"));
    const s = await readyPackage("pkg-ok", DEB, tools);
    const app = fakeApp(1500);
    const u = s.make(app.pid);
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase).toBe("ready");
    expect(u.restartAndInstall()).toBe(true);
    expect(u.installAtQuit()).toBe(true);
    // Nothing is asked while the app runs.
    expect(existsSync(path.join(tools, "log.txt"))).toBe(false);
    expect(await s.helpers[0]).toBe(0);
    expect((await readFile(path.join(tools, "log.txt"), "utf8")).trim().split("\n")).toEqual([
      `pkexec apt-get install -y -o DPkg::Lock::Timeout=120 ${s.deb}`,
      `apt-get install -y -o DPkg::Lock::Timeout=120 ${s.deb}`,
    ]);
    expect((await readFile(path.join(tools, "installed.deb"))).equals(DEB.bytes)).toBe(true);
    expect((await readFile(s.result, "utf8")).trim()).toBe("ok");
    await expect.poll(() => existsSync(`${s.run}.ran`), { timeout: 30_000 }).toBe(true);
  });

  it("the password window closed, or apt failing: the app opens again, says which, and the update stays ready", { timeout: 120_000 }, async () => {
    for (const [name, tool, word, message] of [
      ["pkg-cancel", { pkexec: 126 }, "cancelled", t("appUpdate.errInstallCancelled")],
      ["pkg-apt", { apt: 100 }, "package", t("appUpdate.errInstallPackage", { reason: "package" })],
    ] as const) {
      const tools = await fakeTools(path.join(await freshDir(`app-update-apply-${name}-tools`), "bin"), tool);
      const s = await readyPackage(name, DEB, tools);
      const u = s.make(fakeApp(300).pid);
      await u.start();
      await u.check();
      await expect.poll(() => u.view().phase).toBe("ready");
      expect(u.restartAndInstall()).toBe(true);
      expect(u.installAtQuit()).toBe(true);
      expect(await s.helpers[0], name).not.toBe(0);
      expect((await readFile(s.result, "utf8")).trim()).toBe(word);
      await expect.poll(() => existsSync(`${s.run}.ran`), { timeout: 30_000 }).toBe(true);
      await u.stop();
      const after = s.make();
      await after.start();
      expect(after.view().error).toBe(message);
      expect(after.view().phase).toBe("ready");
      await after.stop();
      await rel?.close();
      rel = null;
    }
  });

  // installers.yml, on Ubuntu: nothing stands in for anything.
  it.skipIf(!process.env.CHRISCUT_REAL_DEB)("for real: the real pkexec and apt install the built .deb, and the app is the package's", { timeout: 600_000 }, async () => {
    const file = process.env.CHRISCUT_REAL_DEB!;
    const s = await readyPackage("pkg-real", { name: path.basename(file), file });
    const u = s.make(fakeApp(1500).pid);
    await u.start();
    await u.check();
    await expect.poll(() => u.view().phase, { timeout: 300_000, interval: 500 }).toBe("ready");
    expect(u.restartAndInstall()).toBe(true);
    expect(u.installAtQuit()).toBe(true);
    const code = await s.helpers[0];
    const log = await readFile(`${s.result}.log`, "utf8").catch(() => "(no log)");
    expect(code, log).toBe(0);
    expect((await readFile(s.result, "utf8")).trim()).toBe("ok");
    expect(log).toMatch(/Setting up chriscut/);
    await expect.poll(() => existsSync(`${s.run}.ran`), { timeout: 30_000 }).toBe(true);
    // The installed program is the package's: the desktop app then updates this way.
    expect(ownedByPackage("/opt/ChrisCut/chriscut")).toBe(true);
    expect(ownedByPackage(s.run)).toBe(false);
  });
});

