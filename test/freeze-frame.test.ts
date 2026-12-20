/**
 * Freeze frame (src/server/freeze-frame.ts, POST /api/freeze, the timeline's
 * Shift + F and clip menu): the still is a PNG of the ORIGINAL file at its own
 * size (not the proxy's), the asset and the clips are one project change, the
 * same frame again reuses the file and the asset, refusals in the app's
 * language; in the final render a frame inside the still is the right piece's
 * first frame; the preview matches the render over the still; and the editor's
 * menu item, shortcut and Ctrl+Z. The pure part is in test/edit.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { ffmpegPath } from "../src/core/ffmpeg.js";
import { probe } from "../src/core/probe.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { t } from "../src/i18n/index.js";
import { render } from "../src/render/render.js";
import type { Project } from "../src/schema/project.js";
import { sourceMarkOf } from "../src/server/freeze-frame.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { comparePreview } from "./compare.js";
import { boxOf, freshDir } from "./helpers.js";

let dir: string;
let file: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
const errors: string[] = [];

const project = async (): Promise<Project> => (await (await fetch(srv.url + "/api/project")).json()).project;
const freeze = (clipId: string, tt: number) => fetch(srv.url + "/api/freeze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clipId, t: tt }) });
const inPage = () => page.evaluate(() => window.chrisCut.store.project.clips.map((c) => `${c.id}@${c.start}`).join(" "));

/** Frame `n` of a video as RGB, made small (only what it shows matters, not its sharpness); by index, as a seek can land a frame late. */
function frameRgb(video: string, n: number, w = 160, h = 90): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", "-i", video, "-vf", `select=eq(n\\,${n}),scale=${w}:${h}:flags=area,format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg ${code}`))));
  });
}
const meanDiff = (a: Buffer, b: Buffer) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

beforeAll(async () => {
  dir = await freshDir("freeze-frame");
  const ff = (...args: string[]) => execFileSync(ffmpegPath(), ["-v", "error", "-y", ...args]);
  // 1280×720: bigger than its proxy (480 lines), so a still from the proxy would show.
  ff("-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-shortest", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", path.join(dir, "talk.mp4"));
  // Another talk.mp4 (another card's C0001.MP4): same name, other picture.
  await mkdir(path.join(dir, "b"), { recursive: true });
  ff("-f", "lavfi", "-i", "testsrc=s=640x360:r=30:d=3", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", path.join(dir, "b", "talk.mp4"));
  ff("-f", "lavfi", "-i", "sine=frequency=220:duration=8", path.join(dir, "tone.wav"));
  ff("-f", "lavfi", "-i", "color=c=0x3060c0:s=320x180", "-frames:v", "1", path.join(dir, "photo.png"));
  file = path.join(dir, "Freeze.chris");
  await saveProject(file, {
    format: { aspect: "16:9", fps: 30 },
    assets: [
      { id: "v", type: "video", path: "talk.mp4" },
      { id: "m", type: "audio", path: "tone.wav" },
      { id: "i", type: "image", path: "photo.png" },
      { id: "v2", type: "video", path: "b/talk.mp4" },
    ],
    tracks: [{ id: "t1" }, { id: "t2" }, { id: "t3" }, { id: "t4" }],
    clips: [
      { id: "v1", asset: "v", track: "t1", start: 0, in: 0, out: 4 },
      { id: "b", asset: "i", track: "t2", start: 3, duration: 1, transform: { fit: "none", x: 1700, y: 150 } },
      { id: "m1", asset: "m", track: "t3", start: 0, in: 0, out: 8 },
      { id: "o", asset: "v2", track: "t4", start: 5, in: 1.5, out: 2.5 },
    ],
    subtitles: { items: [{ start: 0.2, end: 0.8, text: "before" }, { start: 2.5, end: 3, text: "after" }] },
    render: { output: "out/freeze.mp4" },
  });
  srv = await startServer({ projectFile: file, port: 0, log: false });
  for (;;) {
    const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
    if (jobs.every((j) => j.status === "done")) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("POST /api/freeze", () => {
  it("makes the still from the original file at its own size and puts it at the cut, in one change", async () => {
    const r = await freeze("v1", 1.5);
    expect(r.status).toBe(200);
    const { assetId, clipId } = (await r.json()) as { assetId: string; clipId: string };
    const p = await project();
    const asset = p.assets.find((a) => a.id === assetId)!;
    expect(asset).toMatchObject({ type: "image", path: path.join("stills", "talk-00-00-01-15.png").split(path.sep).join("/") });
    const png = path.join(dir, "stills", "talk-00-00-01-15.png");
    expect(existsSync(png)).toBe(true);
    const info = await probe(png);
    expect([info.width, info.height]).toEqual([1280, 720]);
    expect(p.clips.find((c) => c.id === clipId)).toMatchObject({ asset: assetId, track: "t1", start: 1.5, duration: 3 });
    expect(p.clips.find((c) => c.id === "v1")).toMatchObject({ start: 0, in: 0, out: 1.5 });
    const right = p.clips.find((c) => c.asset === "v" && c.id !== "v1")!;
    expect(right).toMatchObject({ start: 4.5, in: 1.5, out: 4 });
    // Everything after the cut 3 s later, on every track; the music that spans it stays.
    expect(p.clips.find((c) => c.id === "b")!.start).toBe(6);
    expect(p.clips.find((c) => c.id === "m1")!.start).toBe(0);
    expect(p.subtitles.items.map((s) => s.start)).toEqual([0.2, 5.5]);
    // The page got it as one change.
    await expect.poll(inPage).toContain(`${clipId}@1.5`);
  });

  it("the same frame again reuses the file and the asset", async () => {
    const before = await project();
    const right = before.clips.find((c) => c.asset === "v" && c.id !== "v1")!;
    // The right piece's first frame is the same file frame (1.5 s): no split, the still goes in front of it.
    const r = await freeze(right.id, right.start);
    expect(r.status).toBe(200);
    const after = await project();
    expect(after.assets).toHaveLength(before.assets.length);
    const stills = after.clips.filter((c) => c.asset === after.assets.find((a) => a.path.endsWith("talk-00-00-01-15.png"))!.id);
    expect(stills).toHaveLength(2);
    expect(after.clips.find((c) => c.id === right.id)!.start).toBe(right.start + 3);
  });

  it("another video with the same name gets its own still, never the first one's", async () => {
    const o = (await project()).clips.find((c) => c.id === "o")!;
    const r = await freeze("o", o.start);
    expect(r.status).toBe(200);
    const { assetId } = (await r.json()) as { assetId: string };
    const p = await project();
    expect(p.assets.find((a) => a.id === assetId)!.path).toBe("stills/talk-00-00-01-15-2.png");
    const [first, second] = [path.join(dir, "stills", "talk-00-00-01-15.png"), path.join(dir, "stills", "talk-00-00-01-15-2.png")];
    expect(await sourceMarkOf(second)).not.toBe(await sourceMarkOf(first));
    expect(await sourceMarkOf(first)).toMatch(/^[0-9a-f]{32}$/);
    // The mark leaves a PNG every reader still opens, at the other video's size.
    const info = await probe(second);
    expect([info.width, info.height]).toEqual([640, 360]);
  });

  it("refuses an image clip, a time outside the clip and an unknown clip, in the app's language", async () => {
    const img = await freeze("b", 6.5);
    expect(img.status).toBe(400);
    expect(((await img.json()) as { error: string }).error).toBe(t("freeze.notVideo"));
    const out = await freeze("v1", 1.6);
    expect(out.status).toBe(400);
    expect(((await out.json()) as { error: string }).error).toBe(t("freeze.outside"));
    const none = await freeze("nope", 1);
    expect(((await none.json()) as { error: string }).error).toBe(t("freeze.noClip", { id: "nope" }));
  });
});

describe("the still in the render and the preview", () => {
  let out: string;

  beforeAll(async () => {
    out = (await render(await loadProject(file))).output;
  }, 240_000);

  it("a frame inside the still is the right piece's first frame", async () => {
    const p = await project();
    const right = p.clips.filter((c) => c.asset === "v" && c.id !== "v1").sort((a, b) => b.start - a.start)[0];
    // 2.5 s: inside the first still (1.5–4.5); the right piece's first frame is at its start.
    const still = await frameRgb(out, 75);
    const first = await frameRgb(out, Math.round(right.start * 30));
    const other = await frameRgb(out, 15);
    const d = meanDiff(still, first);
    console.log(`still vs right piece's first frame: ${d.toFixed(2)}; vs another frame: ${meanDiff(still, other).toFixed(2)}`);
    expect(d).toBeLessThan(4);
    // A different instant of testsrc2 differs a lot more: the comparison means something.
    expect(meanDiff(still, other)).toBeGreaterThan(d * 3);
  });

  it("the preview matches the render over the still as well as over the video", async () => {
    // testsrc2's fine detail scaled up keeps any preview a few levels off: the video's own frame is the yardstick.
    const video = await comparePreview(page, out, 0.5, path.join(dir, "preview-video.png"));
    const r = await comparePreview(page, out, 2.5, path.join(dir, "preview-still.png"));
    console.log(`freeze t=2.5: mean diff ${r.mean.toFixed(2)}, pixels off ${(r.bad * 100).toFixed(2)}% (video at 0.5: ${video.mean.toFixed(2)}, ${(video.bad * 100).toFixed(2)}%)`);
    expect(r.mean).toBeLessThan(Math.max(9, video.mean + 1.5));
    expect(r.bad).toBeLessThan(Math.max(0.08, video.bad + 0.02));
  });
});

describe("in the editor", () => {
  const menu = async (clipId: string) => {
    const b = await boxOf(page, `[data-clip="${clipId}"]`);
    await page.mouse.click(b.x + Math.min(30, b.width / 2), b.y + b.height / 2, { button: "right" });
    await page.locator(".ctx-menu").waitFor();
    return page.locator(".ctx-menu .ctx-item", { hasText: t("timeline.freeze") });
  };
  const count = () => page.evaluate(() => window.chrisCut.store.project.clips.length);
  const undo = async () => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Control+z");
  };

  it("one Ctrl+Z undoes a freeze made by the server", async () => {
    const n = await count();
    await undo();
    await expect.poll(count).toBe(n - 1);
  });

  it("the clip's menu: disabled on an image, then on the video under the playhead two more clips; Ctrl+Z", async () => {
    await page.evaluate(() => window.chrisCut.seek(0.5));
    // An image clip (the first still, at 1.5 s, in view: the photo was pushed past the right edge).
    const still = await page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.track === "t1" && c.start === 1.5)!.id);
    const item = await menu(still);
    expect(await item.isDisabled()).toBe(true);
    expect(await item.locator("kbd").textContent()).toBe("Shift+F");
    await page.keyboard.press("Escape");
    const n = await count();
    const v = await menu("v1");
    expect(await v.isDisabled()).toBe(false);
    await v.click();
    await expect.poll(count, { timeout: 30_000 }).toBe(n + 2);
    // The still is selected (as soon as its project has arrived).
    const selectedStart = () =>
      page.evaluate(() => {
        const sel = window.chrisCut.state().selection as { kind?: string; id?: string } | null;
        return sel?.kind === "clip" ? window.chrisCut.store.project.clips.find((c) => c.id === sel.id)?.start : undefined;
      });
    await expect.poll(selectedStart).toBe(0.5);
    await undo();
    await expect.poll(count).toBe(n);
  });

  it("Shift + F freezes the video under the playhead", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "v1" }));
    await page.evaluate(() => window.chrisCut.seek(1));
    const n = await count();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Shift+F");
    await expect.poll(count, { timeout: 30_000 }).toBe(n + 2);
    expect(existsSync(path.join(dir, "stills", "talk-00-00-01-00.png"))).toBe(true);
    await undo();
    await expect.poll(count).toBe(n);
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
