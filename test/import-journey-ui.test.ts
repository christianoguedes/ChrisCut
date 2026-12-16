/**
 * The import journey in the interface, driven in headless Chrome:
 *  - a drop on the library in the desktop app (the bridge simulated in the
 *    page: `window.chrisDesktop.pathForFile`) registers the file where it is,
 *    with no upload and no copy; a dropped folder gives its media files; a
 *    file without a path (dragged from another app) is still uploaded;
 *  - with "Copy into the project" (Settings, `importCopy`) the drop copies, as
 *    before;
 *  - in a browser (no bridge) the drop uploads, as before;
 *  - Settings: the "Files dragged in" and "Background work on battery" lines,
 *    and the project's cache block (sizes by kind, costly kinds unchecked with
 *    a warning, Clean for what is checked, a question before a costly kind).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { t } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { CacheUsage, ProjectSnapshot } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
/** The desktop app's page (with the bridge) and a plain browser's. */
let page: Page;
let web: Page;
let dir: string;
let proj: string;
let card: string;
let settings: UserSettings;
const errors: string[] = [];
/** Requests that carried a file's bytes to the server. */
const uploads: string[] = [];

const snapshot = async () => (await (await fetch(`${srv.url}/api/project`)).json()) as ProjectSnapshot;
const assetByName = async (name: string) => (await snapshot()).project.assets.find((a) => a.name === name);
const mediaDir = () => path.join(proj, "media");
const mediaFiles = async () => (existsSync(mediaDir()) ? (await readdir(mediaDir())).sort() : []);

/** Drops files on the library, as the system would: `paths` is what the desktop bridge knows of each (by name). */
async function drop(p: Page, files: { name: string; type?: string; bytes?: Buffer }[], paths: Record<string, string> = {}): Promise<void> {
  await p.evaluate(
    ({ files, paths }) => {
      (window as unknown as { __dropPaths: Record<string, string> }).__dropPaths = paths;
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      document.querySelector(".lib")!.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    },
    { files: files.map((f) => ({ name: f.name, type: f.type ?? "", b64: (f.bytes ?? Buffer.alloc(0)).toString("base64") })), paths },
  );
}

async function openPage(desktop: boolean): Promise<Page> {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (r) => {
    if (r.url().includes("/api/upload")) uploads.push(decodeURIComponent(r.url().split("name=")[1] ?? ""));
  });
  await p.addInitScript((isDesktop) => {
    localStorage.setItem("chrisCut.chatOpen", "0");
    if (!isDesktop) return;
    // The desktop app's bridge, with what a drop needs: where a dropped file is on this computer.
    const w = window as unknown as { chrisDesktop: unknown; __dropPaths?: Record<string, string> };
    w.chrisDesktop = { onMenu: () => {}, pathForFile: (f: File) => w.__dropPaths?.[f.name] ?? "" };
  }, desktop);
  await p.goto(srv.url);
  // The project is loaded (an empty one: no clip to wait for).
  await p.waitForFunction(() => !!window.chrisCut?.store.project);
  await p.locator(".lib").waitFor();
  return p;
}

beforeAll(async () => {
  dir = await freshDir("import-journey-ui");
  proj = path.join(dir, "proj");
  card = path.join(dir, "card");
  await mkdir(proj, { recursive: true });
  await mkdir(path.join(card, "shoot", "day 2"), { recursive: true });
  const video = (out: string) => runFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x90:r=15:d=1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", out]);
  const image = (out: string) => runFfmpeg(["-f", "lavfi", "-i", "color=c=red:s=64x64", "-frames:v", "1", out]);
  await video(path.join(card, "take one.mp4"));
  await video(path.join(card, "copied.mp4"));
  await image(path.join(card, "pasted.png"));
  await image(path.join(card, "browser.png"));
  await video(path.join(card, "shoot", "a.mp4"));
  await image(path.join(card, "shoot", "day 2", "b.png"));
  await writeFile(path.join(card, "shoot", "notes.txt"), "not media");
  await writeFile(path.join(card, "shoot", "page.html"), "<p>not media</p>");
  const file = path.join(proj, "drop.chris");
  await writeFile(file, JSON.stringify({ assets: [], tracks: [{ id: "v1" }], clips: [] }));
  settings = await new UserSettings(path.join(dir, "settings", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, settings, desktop: true });
  browser = await chromium.launch();
  page = await openPage(true);
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("dropping files on the library", () => {
  it("desktop app: a dropped file is used where it is, with no upload and no copy", async () => {
    const src = path.join(card, "take one.mp4");
    // The page's File carries no bytes here: only its path is used.
    await drop(page, [{ name: "take one.mp4", type: "video/mp4" }], { "take one.mp4": src });
    await expect.poll(async () => (await assetByName("take one.mp4"))?.path).toBe(path.resolve(src));
    await page.locator(".lib-item", { hasText: "take one.mp4" }).waitFor();
    expect(await page.locator(".lib-item.missing").count()).toBe(0);
    expect(uploads).toEqual([]);
    expect(await mediaFiles()).toEqual([]);
    // The hint says so in its tooltip.
    expect(await page.locator(".lib-drop-hint").getAttribute("title")).toBe(t("importing.dropHintTip"));
  });

  it("desktop app: a dropped folder gives its media files, where they are", async () => {
    await drop(page, [{ name: "shoot" }], { shoot: path.join(card, "shoot") });
    await expect.poll(async () => (await assetByName("a.mp4"))?.path).toBe(path.join(card, "shoot", "a.mp4"));
    expect((await assetByName("b.png"))?.path).toBe(path.join(card, "shoot", "day 2", "b.png"));
    const names = (await snapshot()).project.assets.map((a) => a.name);
    expect(names).not.toContain("notes.txt");
    expect(names).not.toContain("page.html");
    expect(uploads).toEqual([]);
    expect(await mediaFiles()).toEqual([]);
  });

  it("desktop app: a file with no place on disk (dragged from another app) is uploaded", async () => {
    await drop(page, [{ name: "pasted.png", type: "image/png", bytes: await readFile(path.join(card, "pasted.png")) }]);
    await expect.poll(async () => (await assetByName("pasted.png"))?.path).toBe("media/pasted.png");
    expect(uploads).toEqual(["pasted.png"]);
    expect(await mediaFiles()).toEqual(["pasted.png"]);
  });

  it("desktop app with “Copy into the project”: the drop copies, as before", async () => {
    uploads.length = 0;
    await settings.update({ importCopy: true });
    const src = path.join(card, "copied.mp4");
    await drop(page, [{ name: "copied.mp4", type: "video/mp4", bytes: await readFile(src) }], { "copied.mp4": src });
    await expect.poll(async () => (await assetByName("copied.mp4"))?.path).toBe("media/copied.mp4");
    expect(uploads).toEqual(["copied.mp4"]);
    expect(await mediaFiles()).toEqual(["copied.mp4", "pasted.png"]);
    expect((await readFile(path.join(mediaDir(), "copied.mp4"))).equals(await readFile(src))).toBe(true);
    await settings.update({ importCopy: false });
  });

  it("browser (no desktop bridge): the drop uploads, as before", async () => {
    uploads.length = 0;
    web = await openPage(false);
    expect(await web.locator(".lib-drop-hint").getAttribute("title")).toBe(t("library.dropHintTip"));
    await drop(web, [{ name: "browser.png", type: "image/png", bytes: await readFile(path.join(card, "browser.png")) }]);
    await expect.poll(async () => (await assetByName("browser.png"))?.path).toBe("media/browser.png");
    expect(uploads).toEqual(["browser.png"]);
    expect(await mediaFiles()).toEqual(["browser.png", "copied.mp4", "pasted.png"]);
    await web.close();
    expect(errors).toEqual([]);
  });
});

describe("Settings: importing, battery and the project's cache", () => {
  const cacheFile = async (rel: string, bytes: number) => {
    const f = path.join(proj, ".chris-cache", ...rel.split("/"));
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, Buffer.alloc(bytes, 1));
    return f;
  };
  const usage = async () => (await (await fetch(`${srv.url}/api/cache`)).json()) as CacheUsage;
  const bytesOf = async (id: string) => (await usage()).kinds.find((k) => k.id === id)!.bytes;
  const row = (id: string) => page.locator(`.cache-panel .cache-row[data-kind="${id}"]`);
  const jobsDone = async () => ((await (await fetch(`${srv.url}/api/jobs`)).json()) as { status: string }[]).every((j) => j.status !== "queued" && j.status !== "running");

  it("the desktop app's lines: what a drop does, and background work on battery", async () => {
    await page.click("#settings");
    await page.locator("dialog.settings[open]").waitFor();
    const copy = page.locator("dialog.settings select.set-import-copy");
    expect(await copy.inputValue()).toBe("0");
    // The trade-off is in the tooltip, not on the page.
    expect(await copy.getAttribute("data-tip")).toBe(t("importing.dropTip"));
    await copy.selectOption("1");
    await expect.poll(() => settings.value.importCopy).toBe(true);
    await copy.selectOption("0");
    await expect.poll(() => settings.value.importCopy).toBe(false);

    const battery = page.locator("dialog.settings select.set-battery");
    expect(await battery.inputValue()).toBe("0");
    expect(await battery.getAttribute("data-tip")).toBe(t("importing.batteryTip"));
    await battery.selectOption("1");
    await expect.poll(() => settings.value.backgroundOnBattery).toBe(true);
    await battery.selectOption("0");
    await expect.poll(() => settings.value.backgroundOnBattery).toBe(false);
    await page.keyboard.press("Escape");
    await page.locator("dialog.settings").waitFor({ state: "detached" });
  });

  it("the cache block: sizes by kind, costly kinds kept unless checked, Clean", async () => {
    // The proxies of the videos dropped above are made; nothing else is running.
    await expect.poll(jobsDone, { timeout: 90_000 }).toBe(true);
    await cacheFile("waveforms/w.json", 2048);
    await cacheFile("transcripts/take.json", 640);
    await cacheFile("tts/line.mp3", 3 * 1024 * 1024);
    const transcript = path.join(proj, ".chris-cache", "transcripts", "take.json");
    expect(await bytesOf("proxies")).toBeGreaterThan(0);

    await page.click("#settings");
    await page.locator("dialog.settings[open]").waitFor();
    await row("waveforms").waitFor();
    // A row per kind that holds something, each with its size; nothing for the empty ones.
    expect(await row("waveforms").locator(".sz").textContent()).toBe("2.0 KB");
    expect(await row("transcripts").locator(".sz").textContent()).toBe("640 B");
    expect(await row("tts").locator(".sz").textContent()).toBe("3.0 MB");
    expect(await row("proxies").count()).toBe(1);
    expect(await row("cutout").count()).toBe(0);
    expect((await page.locator(".cache-panel .cache-total").textContent())!.length).toBeGreaterThan(0);
    // What cost money or long work: unchecked, with a warning mark that says why.
    expect(await row("waveforms").locator("input").isChecked()).toBe(true);
    expect(await row("proxies").locator("input").isChecked()).toBe(true);
    expect(await row("transcripts").locator("input").isChecked()).toBe(false);
    expect(await row("tts").locator("input").isChecked()).toBe(false);
    expect(await row("transcripts").locator(".ii[data-tip]").getAttribute("data-tip")).toBe(t("cache.costlyTranscripts"));
    expect(await row("tts").locator(".ii[data-tip]").getAttribute("data-tip")).toBe(t("cache.costlyTts"));
    expect(await row("waveforms").locator(".ii[data-tip]").count()).toBe(0);

    // Clean: what is checked goes, no question asked; the costly kinds stay.
    const dialogs: string[] = [];
    page.on("dialog", (d) => {
      dialogs.push(d.message());
      void d.accept();
    });
    await page.click('.cache-panel [data-act="cache-clean"]');
    await row("waveforms").waitFor({ state: "detached" });
    expect(dialogs).toEqual([]);
    expect(await page.locator("dialog.settings .set-status").textContent()).toContain(t("cache.done", { size: "#" }).split("#")[0]);
    expect(await row("transcripts").count()).toBe(1);
    expect(await row("tts").count()).toBe(1);
    expect(existsSync(transcript)).toBe(true);
    expect(await bytesOf("waveforms")).toBe(0);
    // Nothing checked now: nothing to clean.
    expect(await page.locator('.cache-panel [data-act="cache-clean"]').isDisabled()).toBe(true);

    // A costly kind, checked by the person: asked first, with the reason.
    await row("transcripts").locator("input").check();
    expect(await page.locator('.cache-panel [data-act="cache-clean"]').isDisabled()).toBe(false);
    await page.click('.cache-panel [data-act="cache-clean"]');
    await row("transcripts").waitFor({ state: "detached" });
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]).toContain(t("cache.kindTranscripts"));
    expect(dialogs[0]).toContain(t("cache.costlyTranscripts"));
    expect(dialogs[0]).not.toContain(t("cache.kindTts"));
    expect(existsSync(transcript)).toBe(false);
    // The text to speech was never checked: still there.
    expect(await row("tts").count()).toBe(1);
    expect(await bytesOf("tts")).toBe(3 * 1024 * 1024);

    // The proxies the project still needs are made again by themselves, and "measure again" shows them.
    await expect.poll(jobsDone, { timeout: 90_000 }).toBe(true);
    await expect.poll(() => bytesOf("proxies")).toBeGreaterThan(0);
    await page.click('.cache-panel [data-act="cache-refresh"]');
    await row("proxies").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("dialog.settings").waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  });
});
