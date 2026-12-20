/**
 * Auto reframe in the editor, driven in headless Chrome: the clip's context
 * menu item (video clips only), the person-choice dialog
 * (web/src/ui/reframe-dialog.ts) offering the detector model first (a FAKE
 * download: paused, then resumed with a Range request), the people found in
 * the frame (a FAKE detector, never YOLOX), picking one, the framing window
 * and mini preview, the next frame detected again with the pick kept,
 * Enquadrar → the job (a progress bar on the clip) → keyframes on the clip,
 * and reopening the dialog with the clip's settings; a second clip of the same
 * video reframed together with it ("All 2": one job, one undo step); and the
 * timeline's keyframe diamonds drawn with a level of detail (a reframed clip
 * has many keyframes). Then the person of a reframed clip changed in the
 * browser (no new analysis), "Who speaks" with the face model offered first
 * (a FAKE download) and a FAKE mouth reader: the clip cut into pieces, each
 * with its person's dot; an unclear piece's "?" opening the window.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { reframeFolder, type ReframeDetector } from "../src/core/reframe-analyze.js";
import { t } from "../src/i18n/index.js";
import type { ModelSpec } from "../src/server/model-download.js";
import type { FaceModelSpec } from "../src/server/face-model.js";
import type { MouthReaderFactory } from "../src/core/reframe-face.js";
import { folderName } from "../src/core/folder-names.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let browser: Browser;
let page: Page;
let dir: string;
const errors: string[] = [];

/** Person A walks to the right over the 4 s clip; person B stands at the right, smaller and less sure. */
const personA = (time: number) => {
  const cx = 0.25 + 0.1 * time;
  return [cx - 0.06, 0.25, cx + 0.06, 0.95, 0.9];
};
const PERSON_B = [0.8, 0.4, 0.9, 0.8, 0.6];
const detectedAt: number[] = [];
let slow = false;
let lastTime = 0;
const fakeDetector: ReframeDetector = async (_rgb, _w, _h, time) => {
  detectedAt.push(time);
  lastTime = time;
  if (slow) await new Promise((r) => setTimeout(r, 70));
  return [personA(time), PERSON_B];
};

// The fake model: 2 MB served in small pieces, so the progress shows; a Range request resumes.
const MODEL = Buffer.alloc(2_000_000, 7);
const spec: ModelSpec = { name: "yolox_test", file: "yolox_test.onnx", url: "http://fake.invalid/yolox.onnx", sha256: createHash("sha256").update(MODEL).digest("hex"), size: MODEL.length };
const ranges: (string | undefined)[] = [];
// The face model: two files of the same fake bytes, from the same fake server.
const sha = createHash("sha256").update(MODEL).digest("hex");
const faceSpec: FaceModelSpec = {
  name: "face_test",
  base: "http://fake.invalid/",
  files: [
    { part: "detector", path: "face_detector.onnx", size: MODEL.length, sha256: sha },
    { part: "landmarks", path: "face_landmarks_detector.onnx", size: MODEL.length, sha256: sha },
  ],
};
/** Mouths: A (the surer box) speaks for the first 2 s of the source, then B. */
const fakeMouth: MouthReaderFactory = () => ({
  read: async (_rgb, _w, _h, boxes) => {
    const swing = Math.round(lastTime * 12) % 2 ? 0.35 : 0.05;
    return boxes.map((b) => ((b[4] > 0.75) === lastTime < 2 ? swing : 0.03));
  },
});
const fakeFetch = async (_url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => {
  const range = init?.headers?.range ?? init?.headers?.Range;
  ranges.push(range);
  const from = Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0);
  let at = from;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      await new Promise((r) => setTimeout(r, 40));
      if (init?.signal?.aborted) return c.error(new Error("aborted"));
      if (at >= MODEL.length) return c.close();
      const n = Math.min(50_000, MODEL.length - at);
      c.enqueue(new Uint8Array(MODEL.subarray(at, at + n)));
      at += n;
    },
  });
  return new Response(body, {
    status: from ? 206 : 200,
    headers: { "content-length": String(MODEL.length - from), ...(from ? { "content-range": `bytes ${from}-${MODEL.length - 1}/${MODEL.length}` } : {}) },
  });
};

beforeAll(async () => {
  dir = await freshDir("reframe-ui");
  const media = path.join(dir, "proj", "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "walk.mp4")]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x30a040:s=64x64", "-frames:v", "1", path.join(media, "still.png")]);
  const file = path.join(dir, "proj", "enquadrar.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [
        { id: "v", type: "video", path: "media/walk.mp4" },
        { id: "img", type: "image", path: "media/still.png" },
        // The same video again, for "Who speaks" (its own group of clips).
        { id: "w", type: "video", path: "media/walk.mp4" },
      ],
      tracks: [{ id: "v1" }, { id: "v2" }, { id: "v3" }],
      clips: [
        { id: "c", asset: "v", track: "v1", start: 0, in: 0, out: 4 },
        { id: "pic", asset: "img", track: "v2", start: 0, duration: 2 },
        { id: "c2", asset: "v", track: "v2", start: 2, in: 1, out: 3 },
        { id: "s", asset: "w", track: "v3", start: 0, in: 0, out: 4 },
      ],
      editor: { playhead: 1 },
    }),
  );
  // What is said in "w": one speaker before 2 s, the other after.
  const words = [
    ...["so", "what", "do", "you", "think"].map((text, i) => ({ text, start: 0.2 + i * 0.3, end: 0.4 + i * 0.3, speaker: "speaker_0" })),
    ...["well", "I", "think", "it", "works"].map((text, i) => ({ text, start: 2.2 + i * 0.3, end: 2.4 + i * 0.3, speaker: "speaker_1" })),
  ].map((w, id) => ({ id, type: "word", ...w }));
  const trDir = path.join(dir, "proj", ".chris-cache", folderName("transcripts"));
  await mkdir(trDir, { recursive: true });
  await writeFile(
    path.join(trDir, "w.json"),
    JSON.stringify({ transcript: { assetId: "w", language: "en", duration: 4, words, model: "scribe_v1", engine: "elevenlabs", createdAt: new Date().toISOString() }, analysis: null }),
  );
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    reframeModel: { dir: path.join(dir, "model"), spec, fetch: fakeFetch, override: () => null },
    reframeDetector: () => fakeDetector,
    faceModel: { dir: path.join(dir, "face"), spec: faceSpec, fetch: fakeFetch, override: () => null },
    reframeMouth: fakeMouth,
  });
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
});

/** The analyses are cached per file (every person in them): a test that needs a new analysis clears them first. */
async function clearTracks(): Promise<void> {
  const folder = reframeFolder(path.join(dir, "proj"));
  for (const n of await readdir(folder).catch(() => [] as string[])) await rm(path.join(folder, n), { force: true });
}

const dlg = () => page.locator("dialog.reframe-dlg");
async function menuOf(clipId: string): Promise<string[]> {
  // A timeline re-render may replace the clip right then: its box once it is on screen.
  const b = await boxOf(page.locator(`[data-clip="${clipId}"]`));
  await page.mouse.click(b.x + Math.min(30, b.width / 2), b.y + b.height / 2, { button: "right" });
  await page.locator(".ctx-menu").waitFor();
  const labels = await page.locator(".ctx-menu .ctx-label").allTextContents();
  return labels;
}
/** An element's box once it is on screen (a timeline re-render may replace it meanwhile). */
async function boxOf(l: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  for (let i = 0; i < 100; i++) {
    const b = await l.boundingBox();
    if (b) return b;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("element not shown");
}
/** An element's box once it stopped moving (the frame and its handle glide to a new place). */
async function restingBox(l: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  let last = await boxOf(l);
  await expect
    .poll(async () => {
      const now = await boxOf(l);
      const still = Math.abs(now.x - last.x) < 0.01 && Math.abs(now.y - last.y) < 0.01;
      last = now;
      return still;
    })
    .toBe(true);
  return last;
}
/** Left % / width % of an element's inline style. */
const pct = async (sel: string, prop: "left" | "width" | "top" | "height") => parseFloat(await page.locator(sel).evaluate((e, p) => (e as HTMLElement).style[p as "left"], prop));

describe("auto reframe dialog", () => {
  it("only video clips have the menu item", async () => {
    expect(await menuOf("pic")).not.toContain(t("reframe.menu"));
    await page.keyboard.press("Escape");
    const labels = await menuOf("c");
    expect(labels).toContain(t("reframe.menu"));
    // Right after "Edit transcript", with no separator between them.
    expect(labels.indexOf(t("reframe.menu"))).toBe(labels.indexOf(t("timeline.editTranscript")) + 1);
    expect(await page.locator(".ctx-menu > *").nth(labels.indexOf(t("reframe.menu"))).getAttribute("class")).toContain("ctx-item");
  });

  it("offers the model first: download, pause, resume, then the people of the frame at the playhead", async () => {
    await page.locator(".ctx-menu .ctx-item", { hasText: t("reframe.menu") }).click();
    await dlg().waitFor();
    expect(await dlg().locator("h2").textContent()).toBe(t("reframe.title"));
    expect(await dlg().locator(".rf-sub").textContent()).toBe("walk · 16:9 → 9:16");
    const get = dlg().locator('[data-act="reframe-model-download"]');
    await get.waitFor();
    expect(await get.textContent()).toBe(t("reframe.modelDownload", { size: "2 MB" }));
    expect(await dlg().locator(".rf-go").isDisabled()).toBe(true);
    expect(detectedAt).toHaveLength(0);
    // The frame shows already (no model needed for it).
    await expect.poll(() => dlg().locator(".rf-img").evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

    await get.click();
    await dlg().locator(".rf-model-bar").waitFor();
    await expect.poll(async () => Number(await dlg().locator(".rf-model-bar").getAttribute("aria-valuenow")), { timeout: 10_000 }).toBeGreaterThan(0);
    await dlg().locator('[data-act="reframe-model-cancel"]').click();
    await get.waitFor();
    expect(await get.textContent()).toMatch(/\d+%/);
    await get.click();

    // Downloaded: the dialog goes on to detect the frame at the playhead (1 s).
    await dlg().locator(".rf-box").nth(1).waitFor({ timeout: 20_000 });
    expect(ranges[0]).toBeUndefined();
    expect(ranges.at(-1)).toMatch(/^bytes=\d+-$/);
    expect(await dlg().locator(".rf-model").isHidden()).toBe(true);
    expect(detectedAt).toHaveLength(1);
    expect(detectedAt[0]).toBeCloseTo(1, 2);
    expect(await dlg().locator(".rf-tc").textContent()).toBe("00:01:00");
    expect(await dlg().locator(".rf-box.pulse").count()).toBe(2);
    expect(await dlg().locator(".rf-box .rf-tag").allTextContents()).toEqual(["1", "2"]);
    expect(await dlg().locator(".rf-win").isHidden()).toBe(true);
    // One person (the default) and its hint; no change of person row.
    expect(await dlg().locator(".rf-follow button.on").getAttribute("data-follow")).toBe("person");
    expect(await dlg().locator(".rf-trans").isHidden()).toBe(true);
    expect(await dlg().locator(".rf-hint").textContent()).toBe(t("reframe.hintPerson"));
    // Person 1 is A (the best score), drawn where the detector put it.
    expect(await pct('.rf-box[data-person="1"]', "left")).toBeCloseTo((0.35 - 0.06) * 100, 1);
  });

  it("picking a person: orange 'Following', the 9:16 window over them, the mini preview, Reframe on", async () => {
    await dlg().locator('.rf-box[data-person="1"]').click();
    const box = dlg().locator('.rf-box[data-person="1"]');
    expect(await box.getAttribute("class")).toContain("sel");
    expect(await box.locator(".rf-tag").textContent()).toBe(t("reframe.following"));
    expect(await dlg().locator(".rf-box.pulse").count()).toBe(0);
    expect(await dlg().locator(".rf-go").isEnabled()).toBe(true);
    expect(await dlg().locator(".rf-win").isVisible()).toBe(true);
    expect(await dlg().locator(".rf-mini-img").isVisible()).toBe(true);
    // Medium framing (the default): the window is 1/1.3 of the frame's share of the cover width, centred on A.
    const cover = 180 / (320 * (320 / 180)); // the frame's width over the cover width of the source
    const left = await pct(".rf-win", "left");
    const width = await pct(".rf-win", "width");
    expect(width).toBeCloseTo((cover / 1.3) * 100, 1);
    expect(left + width / 2).toBeCloseTo(35, 1);
    expect(await dlg().locator('.rf-framing button.on').getAttribute("data-framing")).toBe("medium");
    await dlg().locator('.rf-framing button[data-framing="wide"]').click();
    expect(await pct(".rf-win", "width")).toBeCloseTo(cover * 100, 1);
    // Wide: the whole height.
    expect(await pct(".rf-win", "height")).toBeCloseTo(100, 1);
  });

  it("the frame can be dragged by its handle; Center locks it", async () => {
    await dlg().locator('.rf-framing button[data-framing="medium"]').click();
    const grip = dlg().locator(".rf-grip");
    expect(await grip.isVisible()).toBe(true);
    expect(await grip.locator("svg").count()).toBe(1);
    expect(await grip.getAttribute("data-tip")).toBe(t("reframe.moveTip"));
    expect(await dlg().locator(".rf-win").getAttribute("class")).toContain("movable");
    expect(await dlg().locator('[data-act="reframe-offset-reset"]').isVisible()).toBe(false);
    const top0 = await pct(".rf-win", "top");
    const left0 = await pct(".rf-win", "left");
    // Dragged down and a little to the right.
    const g = await restingBox(grip);
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2 + 6, g.y + g.height / 2 + 12, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => pct(".rf-win", "top")).toBeGreaterThan(top0 + 2);
    expect(await pct(".rf-win", "left")).toBeGreaterThan(left0 + 0.5);
    const moved = await pct(".rf-win", "top");
    // The arrows move it too, without changing the frame shown.
    const seen = detectedAt.length;
    await grip.focus();
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => pct(".rf-win", "top")).toBeLessThan(moved);
    expect(detectedAt.length).toBe(seen);
    // Back to the default.
    await dlg().locator('[data-act="reframe-offset-reset"]').click();
    await expect.poll(() => pct(".rf-win", "top")).toBeCloseTo(top0, 3);
    expect(await pct(".rf-win", "left")).toBeCloseTo(left0, 3);
    // Automatic centring: a lock, and a drag does nothing.
    await dlg().locator('[data-act="reframe-center"]').check();
    expect(await grip.getAttribute("class")).toContain("locked");
    expect(await grip.getAttribute("data-tip")).toBe(t("reframe.lockedTip"));
    expect(await dlg().locator(".rf-win").getAttribute("class")).toContain("locked");
    const locked = await pct(".rf-win", "top");
    const g2 = await restingBox(grip);
    await page.mouse.move(g2.x + g2.width / 2, g2.y + g2.height / 2);
    await page.mouse.down();
    await page.mouse.move(g2.x + g2.width / 2, g2.y + g2.height / 2 - 15, { steps: 3 });
    await page.mouse.up();
    expect(await pct(".rf-win", "top")).toBeCloseTo(locked, 3);
    await dlg().locator('[data-act="reframe-center"]').uncheck();
    await expect.poll(() => pct(".rf-win", "top")).toBeCloseTo(top0, 3);
    await dlg().locator('.rf-framing button[data-framing="wide"]').click();
    expect(errors).toEqual([]);
  });

  it("the next frame is detected again and the pick follows the person", async () => {
    await dlg().locator(".rf-nav .ib").last().click();
    await expect.poll(() => detectedAt.length).toBe(2);
    expect(detectedAt[1]).toBeCloseTo(1 + 1 / 30, 3);
    await dlg().locator(".rf-box.sel").waitFor();
    expect(await dlg().locator(".rf-box.sel").getAttribute("data-person")).toBe("1");
    expect(await dlg().locator(".rf-tc").textContent()).toBe("00:01:01");
    // Shift: one second.
    await dlg().locator(".rf-nav .ib").last().click({ modifiers: ["Shift"] });
    await expect.poll(() => detectedAt.length).toBe(3);
    expect(detectedAt[2]).toBeCloseTo(2 + 1 / 30, 3);
    await dlg().locator(".rf-box.sel").waitFor();
    expect(await dlg().locator(".rf-tc").textContent()).toBe("00:02:01");
  });

  it("Reframe: the job shows on the clip, then the clip has keyframes and its settings", async () => {
    await dlg().locator(".rf-smooth").evaluate((e) => {
      (e as HTMLInputElement).value = "80";
      e.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(await dlg().locator(".rf-val").textContent()).toBe("80%");
    // Another clip plays the same video: this one only, unless asked.
    expect(await dlg().locator(".rf-scope button.on").getAttribute("data-scope")).toBe("one");
    slow = true;
    await dlg().locator(".rf-go").click();
    await dlg().waitFor({ state: "detached" });
    await page.locator('[data-clip="c"] .tl-reframe-bar').waitFor({ timeout: 10_000 });
    await page.waitForFunction(() => !!window.chrisCut.store.project.clips.find((c) => c.id === "c")?.reframe, null, { timeout: 60_000 });
    slow = false;
    const clip = await page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "c")!);
    expect(clip.reframe).toMatchObject({ smoothness: 0.8, framing: "wide", target: { t: expect.closeTo(2 + 1 / 30, 3) } });
    expect(clip.reframe!.target!.box[0]).toBeCloseTo(personA(2 + 1 / 30)[0], 3);
    expect(clip.transform.fit).toBe("cover");
    expect(clip.keyframes?.x?.length).toBeGreaterThan(1);
    await expect.poll(() => page.locator(".tl-reframe-bar").count()).toBe(0);
    expect(await page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "c2")!.reframe)).toBeUndefined();
  });

  it("reopened on the reframed clip: the target's frame, the person picked, only the person to change", async () => {
    const before = detectedAt.length;
    await page.evaluate(() => window.chrisCut.reframe("c"));
    await dlg().waitFor();
    await dlg().locator(".rf-box.sel").waitFor();
    expect(detectedAt.length).toBe(before + 1);
    expect(detectedAt.at(-1)).toBeCloseTo(2 + 1 / 30, 3);
    expect(await dlg().locator(".rf-box.sel").getAttribute("data-person")).toBe("1");
    expect(await dlg().locator(".rf-go").isEnabled()).toBe(true);
    expect(await dlg().locator(".rf-go").textContent()).toBe(t("reframe.followThis"));
    expect(await dlg().locator(".rf-chip").textContent()).toBe(t("reframe.person", { n: 1 }));
    for (const gone of [".rf-follow", ".rf-hint", ".rf-scope", ".rf-framing", ".rf-smooth"]) expect(await dlg().locator(gone).count()).toBe(0);
    // Escape closes it, nothing changes.
    await page.keyboard.press("Escape");
    await dlg().waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  });

  it("another person for the reframed clip: 'current' on the one followed now, the keyframes at once, no new analysis", async () => {
    const posts: string[] = [];
    const onRequest = (r: { method(): string; url(): string }) => {
      if (r.method() === "POST" && /\/api\/reframe\/c(\?|$)/.test(new URL(r.url()).pathname)) posts.push(r.url());
    };
    page.on("request", onRequest);
    try {
      const keysBefore = await page.evaluate(() => JSON.stringify(window.chrisCut.store.project.clips.find((x) => x.id === "c")!.keyframes?.x));
      await page.evaluate(() => window.chrisCut.reframe("c"));
      await dlg().locator(".rf-box.sel").waitFor();
      await dlg().locator('.rf-box[data-person="2"]').click();
      // The one followed now keeps a tag that says so.
      await expect.poll(() => dlg().locator('.rf-box[data-person="1"] .rf-tag').textContent()).toBe(`1 · ${t("reframe.current")}`);
      expect(await dlg().locator('.rf-box[data-person="2"] .rf-tag').textContent()).toBe(t("reframe.following"));
      await dlg().locator(".rf-go").click();
      await dlg().waitFor({ state: "detached" });
      const c = await page.evaluate(() => window.chrisCut.store.project.clips.find((x) => x.id === "c")!);
      expect(c.reframe!.target!.box[0]).toBeCloseTo(PERSON_B[0], 3);
      expect(c.reframe).toMatchObject({ smoothness: 0.8, framing: "wide" });
      expect(JSON.stringify(c.keyframes?.x)).not.toBe(keysBefore);
      expect(posts).toEqual([]);
    } finally {
      page.off("request", onRequest);
    }
  });

  it("the clips of the same video: 'All 2' reframes both from one job, in one undo step", async () => {
    // A photo has no siblings to offer; c2 has c.
    await page.evaluate(() => window.chrisCut.reframe("c2"));
    await dlg().waitFor();
    const scope = dlg().locator(".rf-scope");
    expect(await scope.locator("button").allTextContents()).toEqual([t("reframe.scopeOne"), t("reframe.scopeAll", { n: 2 })]);
    expect(await scope.locator("button.on").getAttribute("data-scope")).toBe("one");
    expect(await scope.locator('[data-scope="all"]').getAttribute("data-tip")).toBe(t("reframe.scopeAllTip", { n: 2 }));
    await dlg().locator('.rf-box[data-person="1"]').click();
    await scope.locator('[data-scope="all"]').click();
    expect(await scope.locator("button.on").getAttribute("data-scope")).toBe("all");
    expect(await scope.locator('[data-scope="all"]').getAttribute("aria-checked")).toBe("true");
    await dlg().locator('.rf-framing button[data-framing="tight"]').click();
    const before = await page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "c")!.reframe);
    // A new analysis (one for both): nothing cached.
    await clearTracks();
    slow = true;
    await dlg().locator(".rf-go").click();
    await dlg().waitFor({ state: "detached" });
    // Both clips show the job.
    await page.locator('[data-clip="c"] .tl-reframe-bar').waitFor({ timeout: 10_000 });
    await page.locator('[data-clip="c2"] .tl-reframe-bar').waitFor({ timeout: 10_000 });
    await page.waitForFunction(() => window.chrisCut.store.project.clips.filter((c) => c.reframe?.framing === "tight").length === 2, null, { timeout: 60_000 });
    slow = false;
    const [c, c2] = await page.evaluate(() => ["c", "c2"].map((id) => window.chrisCut.store.project.clips.find((x) => x.id === id)!));
    expect(c2.reframe).toEqual(c.reframe);
    expect(c2.reframe).toMatchObject({ framing: "tight", smoothness: 0.5, target: { t: expect.closeTo(2, 3) } });
    expect(c.transform.scale).toBe(1.75);
    expect(c2.transform.scale).toBe(1.75);
    expect(c.keyframes?.x?.length).toBeGreaterThan(1);
    expect(c2.keyframes?.x?.length).toBeGreaterThan(1);
    await expect.poll(() => page.locator(".tl-reframe-bar").count()).toBe(0);
    // One undo step: both back.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Control+z");
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips.find((x) => x.id === "c2")!.reframe)).toBeUndefined();
    expect(await page.evaluate(() => window.chrisCut.store.project.clips.find((x) => x.id === "c")!.reframe)).toEqual(before);
  });

  it("Who speaks: the face model first, then the clip cut where the speaker changes, each piece with its person's dot", async () => {
    await page.evaluate(() => window.chrisCut.reframe("s"));
    await dlg().waitFor();
    await dlg().locator('.rf-follow [data-follow="speaker"]').click();
    expect(await dlg().locator(".rf-trans").isVisible()).toBe(true);
    expect(await dlg().locator(".rf-trans button.on").getAttribute("data-trans")).toBe("cut");
    expect(await dlg().locator(".rf-trans").getAttribute("data-tip")).toBe(t("reframe.transTip"));
    expect(await dlg().locator(".rf-hint").textContent()).toBe(t("reframe.hintSpeaker"));
    expect(await dlg().locator(".rf-ask").textContent()).toBe(t("reframe.askSpeaker"));
    // No face model yet: the card offers it, and the button waits for it.
    const get = dlg().locator('[data-act="face-model-download"]');
    await get.waitFor();
    expect(await dlg().locator(".rf-model-card p").textContent()).toBe(t("reframe.faceModelAsk"));
    expect(await dlg().locator(".rf-go").isDisabled()).toBe(true);
    await get.click();
    await dlg().locator(".rf-model").waitFor({ state: "hidden", timeout: 30_000 });
    await expect.poll(() => dlg().locator(".rf-go").isEnabled()).toBe(true);
    // The people are shown, not chosen.
    await dlg().locator(".rf-box").first().waitFor();
    expect(await dlg().locator(".rf-box.dim").count()).toBe(await dlg().locator(".rf-box").count());
    await dlg().locator('.rf-trans [data-trans="smooth"]').click();
    await dlg().locator(".rf-go").click();
    await dlg().waitFor({ state: "detached" });
    await page.waitForFunction(() => window.chrisCut.store.project.clips.filter((c) => c.asset === "w").length >= 2, null, { timeout: 60_000 });
    const pieces = await page.evaluate(() => window.chrisCut.store.project.clips.filter((c) => c.asset === "w").sort((a, b) => a.start - b.start));
    expect(pieces).toHaveLength(2);
    for (const p of pieces) expect(p.reframe).toMatchObject({ by: "speaker" });
    // The first piece is selected when the job ends.
    await expect.poll(() => page.evaluate(() => (window.chrisCut.state().selection as { id?: string } | null)?.id)).toBe(pieces[0].id);
    // Two people: two colours.
    const colours = await Promise.all(pieces.map((p) => page.locator(`[data-clip="${p.id}"] .tl-rf-who`).evaluate((e) => (e as HTMLElement).style.background)));
    expect(colours[0]).not.toBe(colours[1]);
    expect(await page.locator(`[data-clip="${pieces[0].id}"] .tl-rf-who`).getAttribute("data-tip")).toBe(t("reframe.whoTip", { n: 1 }));
    expect(errors).toEqual([]);
  });

  it("an unclear piece shows '?', which opens the window; choosing someone clears it", async () => {
    const id = await page.evaluate(() => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      const c = p.clips.filter((x) => x.asset === "w").sort((a, b) => b.start - a.start)[0];
      c.reframe = { ...c.reframe!, unsure: true };
      s.apply(p);
      return c.id;
    });
    const q = page.locator(`[data-clip="${id}"] .tl-rf-unsure`);
    await q.waitFor();
    expect(await q.textContent()).toBe("?");
    expect(await q.getAttribute("data-tip")).toBe(t("reframe.unsureTip"));
    expect(await page.locator(`[data-clip="${id}"] .tl-rf-who`).count()).toBe(0);
    await q.click();
    await dlg().waitFor();
    await dlg().locator(".rf-box.sel").waitFor();
    await dlg().locator(".rf-box:not(.sel)").first().click();
    await dlg().locator(".rf-go").click();
    await dlg().waitFor({ state: "detached" });
    await expect.poll(() => page.evaluate((cid) => window.chrisCut.store.project.clips.find((x) => x.id === cid)!.reframe?.unsure, id)).toBeUndefined();
    expect(await page.evaluate((cid) => window.chrisCut.store.project.clips.find((x) => x.id === cid)!.reframe?.by, id)).toBeUndefined();
    await q.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  });

  it("keyframe diamonds: zoomed out only some, never overlapping; all at the maximum zoom; a shown one drags its real keyframe", async () => {
    // c gets a key every 0.1 s (as many as a reframe makes), x only.
    const N = 40;
    await page.evaluate((n) => {
      const s = window.chrisCut.store;
      const p = structuredClone(s.project);
      const c = p.clips.find((x) => x.id === "c")!;
      c.keyframes = { x: Array.from({ length: n }, (_, i) => ({ t: Math.round(i * 1000) / 10000, v: 100 + i, ease: "linear" as const })) };
      s.apply(p);
      s.select({ kind: "clip", id: "c" });
    }, N);
    await page.waitForFunction(() => window.chrisCut.state().saveState === "saved");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const diamonds = page.locator('[data-clip="c"] .tl-kf');
    const lefts = async () => (await diamonds.evaluateAll((els) => els.map((e) => parseFloat((e as HTMLElement).style.left)))).sort((a, b) => a - b);
    const pps = async () => ((await page.locator('[data-clip="c"]').boundingBox())!.width) / 4;
    await page.keyboard.press("Backslash");
    for (let i = 0; i < 6; i++) await page.keyboard.press("Minus");
    await expect.poll(async () => (await pps()) * 0.1).toBeLessThan(12);
    const few = await lefts();
    expect(few.length).toBeGreaterThan(1);
    expect(few.length).toBeLessThan(N);
    expect(Math.min(...few.slice(1).map((x, i) => x - few[i]))).toBeGreaterThanOrEqual(12 - 0.01);
    // A diamond standing for hidden ones says so in its tooltip.
    const more = page.locator('[data-clip="c"] .tl-kf.more').first();
    expect(await more.getAttribute("title")).toMatch(/\+\d+/);

    // Zooming in shows more, then all of them.
    await page.keyboard.press("Equal");
    await page.keyboard.press("Equal");
    expect((await lefts()).length).toBeGreaterThanOrEqual(few.length);
    for (let i = 0; i < 20; i++) await page.keyboard.press("Equal");
    await expect.poll(async () => (await lefts()).length).toBe(N);
    expect(await page.locator('[data-clip="c"] .tl-kf.more').count()).toBe(0);

    // Zoomed out again, a shown diamond (not the first) drags its own keyframe.
    await page.keyboard.press("Backslash");
    for (let i = 0; i < 4; i++) await page.keyboard.press("Minus");
    await expect.poll(async () => (await pps()) * 0.1).toBeLessThan(12);
    const k = diamonds.nth(2);
    const from = Number(await k.getAttribute("data-kf"));
    const box = await boxOf(k);
    const clipBox = await boxOf(page.locator('[data-clip="c"]'));
    const scale = await pps();
    // 0.5 s and one frame later: between two keys of the list.
    const to = Math.round((from + 0.5 + 1 / 30) * 30) / 30;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(clipBox.x + to * scale, box.y + box.height / 2, { steps: 6 });
    // While dragged it is always drawn, wherever it goes.
    await expect.poll(() => page.locator(`[data-clip="c"] .tl-kf[data-kf="${to}"]`).count()).toBe(1);
    await page.mouse.up();
    const times = await page.evaluate(() => window.chrisCut.store.project.clips.find((x) => x.id === "c")!.keyframes!.x!.map((x) => x.t));
    expect(times).toHaveLength(N);
    expect(times.some((x) => Math.abs(x - from) < 1e-6)).toBe(false);
    expect(times.some((x) => Math.abs(x - to) < 1e-3)).toBe(true);
    expect(errors).toEqual([]);
  });
});

describe("auto reframe dialog on a flipped clip", () => {
  it("shows the picture mirrored and each person's box on the mirrored side", async () => {
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      const s = window.chrisCut.store;
      s.apply({ ...s.project, clips: s.project.clips.map((c) => (c.id === "c2" ? { ...c, transform: { ...c.transform, flipH: true } } : c)) });
    });
    await page.evaluate(() => window.chrisCut.reframe("c2"));
    await dlg().waitFor();
    await dlg().locator('.rf-box[data-person="2"]').waitFor({ timeout: 20_000 });
    expect(await dlg().locator(".rf-img").evaluate((i) => (i as HTMLElement).style.transform)).toBe("scale(-1, 1)");
    // B stands at 0.8–0.9 of the file: on screen it is at 0.1–0.2.
    expect(await pct('.rf-box[data-person="2"]', "left")).toBeCloseTo(10, 1);
    expect(await pct('.rf-box[data-person="2"]', "width")).toBeCloseTo(10, 1);
    // Picked, the frame is drawn around the mirrored person, and the target stays in the file's coordinates.
    await dlg().locator('.rf-box[data-person="2"]').click();
    const left = await pct(".rf-win", "left");
    const width = await pct(".rf-win", "width");
    expect(left + width / 2).toBeLessThan(40);
    await page.keyboard.press("Escape");
    await dlg().waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  });
});
