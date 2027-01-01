/**
 * The Multicam window in the editor, driven in headless Chrome
 * (web/src/ui/multicam-dialog.ts): "Multicam…" in a library file's menu (not
 * on a photo), the files marked, lined up by their sound (really measured on
 * files made with ffmpeg: one camera started 2.5 s later), the state mark of
 * each file, the roles proposed from a FAKE detector and a scripted mouth
 * reader, the sentence when the cuts cannot be made, Create → the shots on the
 * timeline in ONE undo step, and "Camera" in a clip's menu. Never a real model.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import type { ReframeDetector } from "../src/core/reframe-analyze.js";
import type { MouthReaderFactory } from "../src/core/reframe-face.js";
import { t } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { boxOf, freshDir, talkWav } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

/** Ana (speaker_0) then Bia (speaker_1) then Ana, on the clock of camera A. */
const TALKS: [number, number, string][] = [
  [0.5, 5.5, "speaker_0"],
  [6, 11, "speaker_1"],
  [11.5, 15.5, "speaker_0"],
];
const LENGTH = 16;
const B_STARTS = 2.5;

// The fakes know a camera by its colour: A red (shows Ana), B green (shows Bia).
let seen = { cam: "A", time: 0 };
const fakeDetector: ReframeDetector = async (rgb, _w, _h, time) => {
  let r = 0;
  let g = 0;
  for (let i = 0; i < rgb.length; i += 3 * 53) {
    r += rgb[i]!;
    g += rgb[i + 1]!;
  }
  seen = { cam: r > g ? "A" : "B", time };
  return [[0.3, 0.2, 0.7, 0.95, 0.9]];
};
const fakeMouth: MouthReaderFactory = () => ({
  read: async (_rgb, _w, _h, boxes) => {
    const at = seen.time + (seen.cam === "B" ? B_STARTS : 0);
    const who = seen.cam === "A" ? "speaker_0" : "speaker_1";
    const speaking = TALKS.some(([a, b, s]) => s === who && at >= a && at <= b);
    return boxes.map(() => (speaking ? (Math.round(seen.time * 12) % 2 ? 0.35 : 0.05) : 0.03));
  },
});

const dlg = () => page.locator("dialog.multicam-dlg");
const row = (id: string) => dlg().locator(`.mc-row[data-file="${id}"]`);
const project = () => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;
async function libraryMenu(name: string): Promise<string[]> {
  await page.locator(".lib-item", { hasText: name }).first().click({ button: "right" });
  const menu = page.locator(".ctx-menu");
  if (!(await menu.isVisible().catch(() => false))) return [];
  return menu.locator(".ctx-label").allTextContents();
}
/** The analysis is done: no row is being read and the button knows what it will do. */
const settled = () => expect.poll(async () => (await dlg().locator(".mc-state.working").count()) === 0 && (await dlg().locator("[data-act=multicam-go]").isEnabled()), { timeout: 60_000 }).toBe(true);

beforeAll(async () => {
  const dir = await freshDir("multicam-ui");
  const media = path.join(dir, "proj", "media");
  await mkdir(media, { recursive: true });
  const talk = path.join(dir, "talk.wav");
  const other = path.join(dir, "other.wav");
  await writeFile(talk, talkWav(LENGTH, 7));
  await writeFile(other, talkWav(LENGTH, 777));
  const video = (colour: string, seconds: number) => ["-f", "lavfi", "-i", `color=c=${colour}:s=320x180:r=30:d=${seconds}`];
  const enc = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-shortest"];
  await runFfmpeg([...video("red", LENGTH), "-i", talk, ...enc, path.join(media, "ana.mp4")]);
  await runFfmpeg([...video("green", LENGTH - B_STARTS), "-ss", String(B_STARTS), "-i", talk, "-af", "volume=0.5", ...enc, path.join(media, "bia.mp4")]);
  await runFfmpeg([...video("white", LENGTH), "-i", other, ...enc, path.join(media, "other.mp4")]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=yellow:s=64x64:d=1", "-frames:v", "1", path.join(media, "photo.png")]);
  const file = path.join(dir, "proj", "podcast.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "A", type: "video", path: "media/ana.mp4", name: "Camera Ana", speakers: { speaker_0: "Ana", speaker_1: "Bia" } },
        { id: "B", type: "video", path: "media/bia.mp4", name: "Camera Bia" },
        { id: "X", type: "video", path: "media/other.mp4", name: "Another day" },
        { id: "photo", type: "image", path: "media/photo.png", name: "Photo" },
      ],
      tracks: [{ id: "v1" }],
      clips: [],
    }),
  );
  const words: { id: number; text: string; start: number; end: number; type: "word"; speaker: string }[] = [];
  for (const [from, to, who] of TALKS) for (let at = from; at + 0.3 <= to + 1e-9; at += 0.4) words.push({ id: words.length, text: `w${words.length}`, start: Math.round(at * 1000) / 1000, end: Math.round((at + 0.3) * 1000) / 1000, type: "word", speaker: who });
  const trDir = path.join(dir, "proj", ".chris-cache", folderName("transcripts"));
  await mkdir(trDir, { recursive: true });
  await writeFile(path.join(trDir, "A.json"), JSON.stringify({ transcript: { assetId: "A", language: "en", duration: LENGTH, words, model: "scribe_v3", engine: "elevenlabs", createdAt: new Date().toISOString() }, analysis: null }));
  const face = path.join(dir, "face");
  await mkdir(face, { recursive: true });
  for (const f of ["face_detector.onnx", "face_landmarks_detector.onnx"]) await writeFile(path.join(face, f), "not a model");
  const fakeModel = path.join(dir, "fake-yolox.onnx");
  await writeFile(fakeModel, "not a model");
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    reframeModel: { override: () => fakeModel },
    reframeDetector: () => fakeDetector,
    reframeMouth: fakeMouth,
    faceModel: { override: () => face },
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => !!window.chrisCut?.store && document.querySelectorAll(".lib-item").length >= 4, null, { timeout: 90_000 });
  // The files' media info (sound or not) decides what the menu offers.
  await page.waitForFunction(() => Object.keys((window.chrisCut.store as unknown as { media: object }).media).length >= 4, null, { timeout: 60_000 });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("the Multicam window", () => {
  it("is offered on a video of the library, not on a photo; it opens with that file marked and nothing to create yet", async () => {
    expect(await libraryMenu("Photo")).not.toContain(t("multicam.menu"));
    await page.keyboard.press("Escape");
    const labels = await libraryMenu("Camera Ana");
    expect(labels).toContain(t("multicam.menu"));
    await page.locator(".ctx-menu .ctx-item", { hasText: t("multicam.menu") }).click();
    await dlg().waitFor();
    // The videos with sound, not the photo.
    expect(await dlg().locator(".mc-row").count()).toBe(3);
    expect(await row("A").locator("[data-pick]").isChecked()).toBe(true);
    expect(await row("B").locator("[data-pick]").isChecked()).toBe(false);
    expect(await dlg().locator("[data-act=multicam-go]").isDisabled()).toBe(true);
    // No role to pick for a file that is not part of it.
    expect(await row("B").locator(".mc-role").count()).toBe(0);
  });

  it("a second camera: lined up by the sound, with where it starts; the roles are proposed from the mouths", async () => {
    await row("B").locator("[data-pick]").check();
    await settled();
    const mark = row("B").locator(".mc-state");
    expect(await mark.getAttribute("data-state")).toBe("ready");
    expect(await mark.getAttribute("data-tip")).toMatch(/2[.,]5/);
    // The sound is the first file; it has no mark of its own.
    expect(await row("A").locator(".mc-sound").getAttribute("aria-pressed")).toBe("true");
    expect(await row("B").locator(".mc-sound").getAttribute("aria-pressed")).toBe("false");
    expect(await row("A").locator(".mc-state").count()).toBe(0);
    expect(await row("A").locator(".mc-role").inputValue()).toBe("speaker_0");
    expect(await row("B").locator(".mc-role").inputValue()).toBe("speaker_1");
    expect(await row("A").locator(".mc-role option").allTextContents()).toEqual([t("multicam.roleNone"), "Ana", "Bia", t("multicam.roleWide")]);
    expect((await dlg().locator(".mc-note").textContent())?.trim()).toBe("");
    expect(await dlg().locator("[data-act=multicam-go]").getAttribute("data-mode")).toBe("cut");
  });

  it("a file of another conversation is marked as not lined up; with no person picked the window says what is missing", async () => {
    await row("X").locator("[data-pick]").check();
    await settled();
    expect(await row("X").locator(".mc-state").getAttribute("data-state")).toBe("error");
    expect(await row("X").locator(".mc-state").getAttribute("data-tip")).toBe(t("multicam.unsure"));
    expect(await row("X").locator(".mc-role").inputValue()).toBe("");
    expect(await row("B").locator(".mc-state").getAttribute("data-state")).toBe("ready");
    await row("A").locator(".mc-role").selectOption("");
    expect((await dlg().locator(".mc-note").textContent())?.trim()).toBe(t("multicam.pickRoles"));
    expect(await dlg().locator("[data-act=multicam-go]").getAttribute("data-mode")).toBe("stack");
    await row("A").locator(".mc-role").selectOption("speaker_0");
    expect((await dlg().locator(".mc-note").textContent())?.trim()).toBe("");
    await row("X").locator("[data-pick]").uncheck();
    await settled();
    // The person's pick is kept through a new analysis.
    expect(await row("A").locator(".mc-role").inputValue()).toBe("speaker_0");
  });

  it("Create: the sound file and Bia's shot on the timeline, in one undo step", async () => {
    await dlg().locator("[data-act=multicam-go]").click();
    await dlg().waitFor({ state: "detached" });
    await expect.poll(async () => (await project()).clips.length, { timeout: 30_000 }).toBe(2);
    const p = await project();
    const shot = p.clips.find((c) => c.multicam)!;
    const base = p.clips.find((c) => !c.multicam)!;
    expect(base).toMatchObject({ asset: "A", start: 0 });
    expect(shot.asset).toBe("B");
    expect(shot.audio.muted).toBe(true);
    expect(shot.start).toBeCloseTo(5.85, 1);
    expect(shot.start - shot.in).toBeCloseTo(B_STARTS, 1);
    expect(p.multicam![0]!.cameras.map((c) => [c.asset, c.shows])).toEqual([
      ["A", "speaker_0"],
      ["B", "speaker_1"],
    ]);
    await page.locator(`[data-clip="${shot.id}"]`).waitFor();
    // One step back: everything it made is gone.
    await page.locator("body").click({ position: { x: 700, y: 12 } });
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await project()).clips.length).toBe(0);
    expect((await project()).multicam ?? []).toEqual([]);
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => (await project()).clips.length).toBe(2);
  });

  it("a shot's menu switches the camera for its stretch; the base clip's menu puts a camera over it", async () => {
    const shot = (await project()).clips.find((c) => c.multicam)!;
    const b = await boxOf(page, `[data-clip="${shot.id}"]`);
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: "right" });
    await page.locator(".ctx-menu").waitFor();
    const labels = await page.locator(".ctx-menu .ctx-label").allTextContents();
    // On B's shot: back to the sound file's own picture.
    expect(labels).toContain(t("multicam.camera", { name: "Camera Ana" }));
    expect(labels).not.toContain(t("multicam.camera", { name: "Camera Bia" }));
    await page.locator(".ctx-menu .ctx-item", { hasText: t("multicam.camera", { name: "Camera Ana" }) }).click();
    await expect.poll(async () => (await project()).clips.filter((c) => c.multicam).length).toBe(0);
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await project()).clips.filter((c) => c.multicam).length).toBe(1);
    // The window opens again with what the project holds.
    await libraryMenu("Camera Bia");
    await page.locator(".ctx-menu .ctx-item", { hasText: t("multicam.menu") }).click();
    await dlg().waitFor();
    expect(await row("A").locator("[data-pick]").isChecked()).toBe(true);
    expect(await row("B").locator("[data-pick]").isChecked()).toBe(true);
    expect(await row("X").locator("[data-pick]").isChecked()).toBe(false);
    await settled();
    expect(await row("B").locator(".mc-role").inputValue()).toBe("speaker_1");
    await page.keyboard.press("Escape");
    await dlg().waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  });
});
