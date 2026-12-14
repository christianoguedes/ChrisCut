/**
 * Auto reframe in the editor, driven in headless Chrome: the clip's context
 * menu item (video clips only), the person-choice dialog
 * (web/src/ui/reframe-dialog.ts) offering the detector model first (a FAKE
 * download: paused, then resumed with a Range request), the people found in
 * the frame (a FAKE detector, never YOLOX), picking one, the framing window
 * and mini preview, the next frame detected again with the pick kept,
 * Enquadrar → the job (a progress bar on the clip) → keyframes on the clip,
 * and reopening the dialog with the clip's settings.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import type { ReframeDetector } from "../src/core/reframe-analyze.js";
import { t } from "../src/i18n/index.js";
import type { ModelSpec } from "../src/server/model-download.js";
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
const fakeDetector: ReframeDetector = async (_rgb, _w, _h, time) => {
  detectedAt.push(time);
  if (slow) await new Promise((r) => setTimeout(r, 70));
  return [personA(time), PERSON_B];
};

// The fake model: 2 MB served in small pieces, so the progress shows; a Range request resumes.
const MODEL = Buffer.alloc(2_000_000, 7);
const spec: ModelSpec = { name: "yolox_test", file: "yolox_test.onnx", url: "http://fake.invalid/yolox.onnx", sha256: createHash("sha256").update(MODEL).digest("hex"), size: MODEL.length };
const ranges: (string | undefined)[] = [];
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
      ],
      tracks: [{ id: "v1" }, { id: "v2" }],
      clips: [
        { id: "c", asset: "v", track: "v1", start: 0, in: 0, out: 4 },
        { id: "pic", asset: "img", track: "v2", start: 0, duration: 2 },
      ],
      editor: { playhead: 1 },
    }),
  );
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    reframeModel: { dir: path.join(dir, "model"), spec, fetch: fakeFetch, override: () => null },
    reframeDetector: () => fakeDetector,
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

const dlg = () => page.locator("dialog.reframe-dlg");
async function menuOf(clipId: string): Promise<string[]> {
  const b = (await page.locator(`[data-clip="${clipId}"]`).boundingBox())!;
  await page.mouse.click(b.x + Math.min(30, b.width / 2), b.y + b.height / 2, { button: "right" });
  await page.locator(".ctx-menu").waitFor();
  const labels = await page.locator(".ctx-menu .ctx-label").allTextContents();
  return labels;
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
    expect(await dlg().locator(".rf-chip").textContent()).toBe("—");
    // Person 1 is A (the best score), drawn where the detector put it.
    expect(await pct('.rf-box[data-person="1"]', "left")).toBeCloseTo((0.35 - 0.06) * 100, 1);
  });

  it("picking a person: orange 'Following', the 9:16 window over them, the mini preview, Reframe on", async () => {
    await dlg().locator('.rf-box[data-person="1"]').click();
    const box = dlg().locator('.rf-box[data-person="1"]');
    expect(await box.getAttribute("class")).toContain("sel");
    expect(await box.locator(".rf-tag").textContent()).toBe(t("reframe.following"));
    expect(await dlg().locator(".rf-box.pulse").count()).toBe(0);
    expect(await dlg().locator(".rf-chip").textContent()).toBe(t("reframe.person", { n: 1 }));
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
  });

  it("reopened with the clip's settings: the target's frame, the person picked, the same smoothness and framing", async () => {
    const before = detectedAt.length;
    await page.evaluate(() => {
      const c = window.chrisCut.store.project.clips.find((x) => x.id === "c")!;
      window.chrisCut.reframe("c", c.reframe);
    });
    await dlg().waitFor();
    await dlg().locator(".rf-box.sel").waitFor();
    expect(detectedAt.length).toBe(before + 1);
    expect(detectedAt.at(-1)).toBeCloseTo(2 + 1 / 30, 3);
    expect(await dlg().locator(".rf-box.sel").getAttribute("data-person")).toBe("1");
    expect(await dlg().locator(".rf-go").isEnabled()).toBe(true);
    expect(await dlg().locator(".rf-val").textContent()).toBe("80%");
    expect(await dlg().locator(".rf-framing button.on").getAttribute("data-framing")).toBe("wide");
    // Escape closes it, nothing changes.
    await page.keyboard.press("Escape");
    await dlg().waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  });
});
