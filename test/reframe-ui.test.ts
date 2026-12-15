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
 * has many keyframes).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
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
        { id: "c2", asset: "v", track: "v2", start: 2, in: 1, out: 3 },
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
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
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
/** An element's box once it is on screen (a timeline re-render may replace it meanwhile). */
async function boxOf(l: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  for (let i = 0; i < 100; i++) {
    const b = await l.boundingBox();
    if (b) return b;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("element not shown");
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
