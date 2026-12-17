/**
 * The visual log in the editor, driven in headless Chrome: the mark of a
 * library item (nothing, waiting, being made with its %, ready, failed), which
 * follows the snapshot without rebuilding the list, its tooltip, the item's
 * context menu (make, open, make again), the dialog with the scenes and the
 * summary, and the Settings line that turns the automatic logs off. The
 * footage is described by a scripted one-shot runtime (the `visualLog.query`
 * server option): never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import type { VisualLog } from "../src/core/visual-log.js";
import { t, tn } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ProjectSnapshot, SettingsView } from "../src/server/types.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];
let signedIn = false;

/** The scripted assistant: a caption per scene it is shown; `hold` keeps an answer back until released. */
const vision = {
  calls: 0,
  fail: false,
  hold: null as Promise<void> | null,
  query: null as unknown as VisionQuery,
};
vision.query = ({ prompt }) =>
  (async function* () {
    let text = "";
    for await (const m of prompt) text = (m.message.content as { type: string; text?: string }[]).find((b) => b.type === "text")?.text ?? "";
    vision.calls++;
    yield { type: "system", subtype: "init", session_id: "v1" } as unknown as SDKMessage;
    await vision.hold;
    if (vision.fail) throw new Error("the model fell over");
    const scenes = [...text.matchAll(/^(\d+): [\d.]+–[\d.]+ s/gm)].map((x) => ({ index: Number(x[1]), caption: `Fake caption of scene ${x[1]}.`, tags: ["fake", `shot ${x[1]}`] }));
    const answer = { scenes, ...(text.includes('Also write "summary"') ? { summary: "A fake summary." } : {}) };
    yield { type: "result", subtype: "success", is_error: false, result: "", structured_output: answer, session_id: "v1" } as unknown as SDKMessage;
  })();

const api = async <T,>(method: string, url: string, body?: unknown): Promise<T> => {
  const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return (await r.json()) as T;
};
const stateOf = async (id: string) => (await api<ProjectSnapshot>("GET", "/api/project")).visualLog?.[id];
const item = (name: string): Locator => page.locator("#library .lib-item", { has: page.locator(".name", { hasText: new RegExp(`^${name}$`) }) });
const markState = (name: string) => item(name).locator(".vl-mark").getAttribute("data-state", { timeout: 500 }).catch(() => null);
/** The visual log's entries of an item's menu (the first entry, the media window, is the footage search's; the last, "Save to library…", the Library's). */
const menuLabels = async () => {
  const all = await page.locator(".ctx-menu .ctx-item .ctx-label").allTextContents();
  expect(all[0]).toBe(t("footageUi.mediaMenu"));
  expect(all.at(-1)).toBe(t("recursos.saveClip"));
  return all.slice(1, -1);
};

beforeAll(async () => {
  const dir = await freshDir("visual-log-ui");
  const media = path.join(dir, "proj", "media");
  await mkdir(media, { recursive: true });
  // 6 s, three shots: blue, a test pattern, red (cuts at 2 and 4 s).
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x2050c0:s=320x180:r=30:d=2",
    "-f", "lavfi", "-i", "testsrc=s=320x180:r=30:d=2",
    "-f", "lavfi", "-i", "color=c=0xd02020:s=320x180:r=30:d=2",
    "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p",
    "-c:v", "libx264", "-preset", "ultrafast", path.join(media, "shots.mp4"),
  ]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x30a0c0:s=400x300", "-frames:v", "1", path.join(media, "still.png")]);
  await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=1", path.join(media, "beep.wav")]);
  const file = path.join(dir, "proj", "decupagem.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "v", type: "video", path: "media/shots.mp4", name: "shots" },
        { id: "img", type: "image", path: "media/still.png", name: "still" },
        { id: "snd", type: "audio", path: "media/beep.wav", name: "beep" },
      ],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c", asset: "v", track: "v1", start: 0, in: 0, out: 6 }],
    }),
  );
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    visualLog: { query: vision.query, settleMs: 150 },
    agentAuthStatus: async () => ({ loggedIn: signedIn }),
    agents: { dir: path.join(dir, "agentes"), searchSystem: false, env: {}, home: path.join(dir, "home") },
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  await page.waitForFunction(() => document.querySelectorAll("#library .lib-item:not(.missing)").length === 3, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("visual log in the editor", () => {
  it("a file without a log has no mark; a sound has neither mark nor log entries in its menu", async () => {
    expect(await item("shots").locator(".vl-slot").count()).toBe(1);
    expect(await item("shots").locator(".vl-mark").count()).toBe(0);
    expect(await item("still").locator(".vl-mark").count()).toBe(0);
    expect(await item("beep").locator(".vl-slot").count()).toBe(0);
    await item("beep").click({ button: "right" });
    // Only the Library's entry.
    expect(await page.locator(".ctx-menu .ctx-item .ctx-label").allTextContents()).toEqual([t("recursos.saveClip")]);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator(".ctx-menu").count()).toBe(0);
  });

  it("the mark follows the log being made, in place: waiting, being made with its %, ready", async () => {
    // The item is not rebuilt while its mark changes (a rebuild would cancel a drag).
    await item("shots").evaluate((el) => ((el as HTMLElement & { kept?: boolean }).kept = true));
    await api("POST", "/api/background", { paused: true });
    let release = () => {};
    vision.hold = new Promise<void>((r) => (release = r));
    // Signing in is what lets the automatic log of the file on the timeline start.
    signedIn = true;
    expect((await api<{ loggedIn: boolean }>("GET", "/api/agent")).loggedIn).toBe(true);

    await expect.poll(() => markState("shots")).toBe("queued");
    const mark = item("shots").locator(".vl-mark");
    expect(await mark.getAttribute("data-tip")).toBe(t("visualLog.markQueued"));
    // Only the file on the timeline is logged by itself.
    expect(await item("still").locator(".vl-mark").count()).toBe(0);

    await api("POST", "/api/background", { paused: false });
    await expect.poll(() => vision.calls, { timeout: 60_000 }).toBe(1);
    await expect.poll(() => markState("shots")).toBe("running");
    expect(await mark.evaluate((el) => el.classList.contains("working"))).toBe(true);
    await expect.poll(async () => mark.getAttribute("data-tip")).toBe(t("visualLog.markRunning", { pct: Math.round(((await stateOf("v"))?.progress ?? 0) * 100) }));
    // While it runs, the menu offers nothing to press.
    await item("shots").click({ button: "right" });
    expect(await menuLabels()).toEqual([t("visualLog.menuMake")]);
    expect(await page.locator(".ctx-menu .ctx-item", { hasText: t("visualLog.menuMake") }).isDisabled()).toBe(true);
    await page.keyboard.press("Escape");

    release();
    vision.hold = null;
    await expect.poll(() => markState("shots"), { timeout: 60_000 }).toBe("ready");
    expect(await mark.getAttribute("data-tip")).toBe(tn("visualLog.markReady", 3));
    expect(await item("shots").evaluate((el) => (el as HTMLElement & { kept?: boolean }).kept)).toBe(true);

    // The sentence is in the tooltip, not on the screen.
    await mark.hover();
    await expect.poll(() => page.locator(".tip.on").textContent()).toBe(tn("visualLog.markReady", 3));
    expect(await item("shots").textContent()).not.toContain(t("visualLog.title"));
  });

  it("the mark opens the dialog: the summary and each scene with its time, caption and tags", async () => {
    await item("shots").locator(".vl-mark").click();
    const dlg = page.locator("dialog.vl-dlg[open]");
    await dlg.waitFor();
    expect(await dlg.locator("h2").textContent()).toBe(t("visualLog.title"));
    expect(await dlg.locator(".vl-sub").textContent()).toBe("shots");
    expect(await dlg.locator(".vl-summary p").textContent()).toBe("A fake summary.");
    const log = await api<VisualLog>("GET", "/api/visual-log/v");
    expect(log.scenes.map((s) => [s.start, s.end])).toEqual([[0, 2], [2, 4], [4, 6]]);
    expect(await dlg.locator(".vl-scene").count()).toBe(3);
    expect(await dlg.locator(".vl-scene .vl-time").allTextContents()).toEqual(["0:00 – 0:02", "0:02 – 0:04", "0:04 – 0:06"]);
    expect(await dlg.locator(".vl-scene .vl-what p").allTextContents()).toEqual([0, 1, 2].map((i) => `Fake caption of scene ${i}.`));
    expect(await dlg.locator(".vl-scene").nth(1).locator(".vl-tags span").allTextContents()).toEqual(["fake", "shot 1"]);
    // Who described it and when: in the ⓘ, with the assistant's name once it is known.
    await expect.poll(() => dlg.locator("header .info").getAttribute("data-tip")).toContain("Claude");
    await dlg.locator('[data-act="close"]').click();
    await expect.poll(() => page.locator("dialog.vl-dlg").count()).toBe(0);
  });

  it("the context menu makes the log of a file that is not on the timeline, then opens it: an image is one scene with no time", async () => {
    await item("still").click({ button: "right" });
    expect(await menuLabels()).toEqual([t("visualLog.menuMake")]);
    await page.locator(".ctx-menu .ctx-item", { hasText: t("visualLog.menuMake") }).click();
    await expect.poll(() => markState("still"), { timeout: 60_000 }).toBe("ready");
    expect(await item("still").locator(".vl-mark").getAttribute("data-tip")).toBe(tn("visualLog.markReady", 1));

    await item("still").click({ button: "right" });
    expect(await menuLabels()).toEqual([t("visualLog.menuOpen"), t("visualLog.menuRedo")]);
    await page.locator(".ctx-menu .ctx-item", { hasText: t("visualLog.menuOpen") }).click();
    const dlg = page.locator("dialog.vl-dlg[open]");
    await dlg.waitFor();
    expect(await dlg.locator(".vl-sub").textContent()).toBe("still");
    expect(await dlg.locator(".vl-scene").count()).toBe(1);
    expect(await dlg.locator(".vl-time").count()).toBe(0);
    expect(await dlg.locator(".vl-scene .vl-what p").textContent()).toBe("Fake caption of scene 0.");
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator("dialog.vl-dlg").count()).toBe(0);
  });

  it("a failure shows as a warning with its reason, and the menu tries again", async () => {
    vision.fail = true;
    await item("shots").click({ button: "right" });
    await page.locator(".ctx-menu .ctx-item", { hasText: t("visualLog.menuRedo") }).click();
    await expect.poll(() => markState("shots"), { timeout: 60_000 }).toBe("error");
    const error = (await stateOf("v"))?.error ?? "";
    expect(error).not.toBe("");
    expect(await item("shots").locator(".vl-mark").getAttribute("data-tip")).toBe(t("visualLog.markError", { error }));

    vision.fail = false;
    await item("shots").click({ button: "right" });
    expect(await menuLabels()).toEqual([t("visualLog.menuRedo")]);
    await page.locator(".ctx-menu .ctx-item", { hasText: t("visualLog.menuRedo") }).click();
    await expect.poll(() => markState("shots"), { timeout: 60_000 }).toBe("ready");
  });

  it("without an assistant signed in, asking says so", async () => {
    signedIn = false;
    expect((await api<{ loggedIn: boolean }>("GET", "/api/agent")).loggedIn).toBe(false);
    await item("still").click({ button: "right" });
    await page.locator(".ctx-menu .ctx-item", { hasText: t("visualLog.menuRedo") }).click();
    await expect.poll(() => page.locator("body").textContent()).toContain(t("visualLog.noAssistant"));
    expect(await markState("still")).toBe("ready");
    signedIn = true;
    await api("GET", "/api/agent");
  });

  it("Settings has one line to turn the automatic logs off: a short label, the explanation in its tooltip", async () => {
    await page.click("#settings");
    const box = page.locator("dialog.settings input.set-visual-log");
    await box.waitFor();
    expect(await box.isChecked()).toBe(true);
    const row = page.locator("dialog.settings .set-row", { has: page.locator("input.set-visual-log") });
    expect((await row.locator("span").first().textContent())?.trim()).toBe(t("visualLog.auto"));
    expect(await row.locator(".info").getAttribute("data-tip")).toBe(t("visualLog.autoTip"));
    expect(await row.textContent()).not.toContain(t("visualLog.autoTip").split("\n")[0]);
    await box.uncheck();
    await expect.poll(async () => (await api<SettingsView>("GET", "/api/settings")).visualLogAuto).toBe(false);
    await box.check();
    await expect.poll(async () => (await api<SettingsView>("GET", "/api/settings")).visualLogAuto).toBe(true);
  });

  it("no script error on the page", () => {
    expect(errors).toEqual([]);
  });
});
