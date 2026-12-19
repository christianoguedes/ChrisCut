/**
 * Reverse (`clips[].reverse`): the timing (sourceTimeAt and the edit operations), the render
 * (which source frame each output frame shows, at normal and other speeds, and the sound played
 * backwards), the preview against the render, and the editor (the inspector's switch, the
 * timeline's mark, undo).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import path from "node:path";
import { ffmpegPath, runFfmpeg } from "../src/core/ffmpeg.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { freezePoint, setClipReverse, splitClip, trimEnd, trimStart } from "../src/core/edit.js";
import { render } from "../src/render/render.js";
import { resolveTimeline, sourceTimeAt, timelineTimeOf, type SourceInfo } from "../src/core/timeline.js";
import { parseProject, type ProjectInput } from "../src/schema/project.js";
import { freshDir } from "./helpers.js";
import { chromium, type Browser, type Page } from "playwright";
import { startServer, type RunningServer } from "../src/server/server.js";
import { t } from "../src/i18n/index.js";
import { comparePreview } from "./compare.js";

/**
 * The source frame number each frame of a video shows: the sources here write frame N's luma as
 * 16 + 1.8 N straight into the Y plane, read back raw (no range conversion that would merge neighbours).
 */
function frameNumbers(file: string): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", "-i", file, "-vf", "extractplanes=y,crop=8:8:(iw-8)/2:(ih-8)/2", "-f", "rawvideo", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code}`));
      const all = Buffer.concat(chunks);
      const out: number[] = [];
      for (let i = 0; i + 64 <= all.length; i += 64) out.push(Math.round((all.subarray(i, i + 64).reduce((s, v) => s + v, 0) / 64 - 16) / 1.8));
      resolve(out);
    });
  });
}

/** Loudness (RMS) of a file's sound in windows of `win` seconds. */
function loudness(file: string, win: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", "8000", "-f", "f32le", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code}`));
      const all = Buffer.concat(chunks);
      const n = Math.floor(all.length / 4);
      const step = Math.round(8000 * win);
      const out: number[] = [];
      for (let a = 0; a + step <= n; a += step) {
        let s = 0;
        for (let i = a; i < a + step; i++) s += all.readFloatLE(i * 4) ** 2;
        out.push(Math.sqrt(s / step));
      }
      resolve(out);
    });
  });
}

const sources = new Map<string, SourceInfo>([["v", { kind: "video", duration: 10, width: 64, height: 64, hasAudio: true, fps: 30 }]]);
const project = (clips: ProjectInput["clips"]) =>
  parseProject({ format: { fps: 30 }, assets: [{ id: "v", type: "video", path: "v.mp4" }], tracks: [{ id: "t1" }], clips });

describe("reverse: timing", () => {
  it("a reversed clip runs its range from the top down, at its speed", () => {
    const tl = resolveTimeline(project([{ id: "r", asset: "v", track: "t1", start: 1, in: 2, out: 6, speed: 2, reverse: true }]), sources);
    const c = tl.clips[0];
    expect(c).toMatchObject({ start: 1, end: 3, srcIn: 2, speed: 2, reverse: true });
    expect(sourceTimeAt(c, 1)).toBeCloseTo(6);
    expect(sourceTimeAt(c, 2)).toBeCloseTo(4);
    expect(sourceTimeAt(c, 3)).toBeCloseTo(2);
    expect(timelineTimeOf(c, 5)).toBeCloseTo(1.5);
  });
});

describe("reverse: editing", () => {
  const clipOf = (p: ReturnType<typeof project>, id: string) => p.clips.find((c) => c.id === id)!;
  const rev = (extra: object = {}) => project([{ id: "r", asset: "v", track: "t1", start: 1, in: 2, out: 6, reverse: true, ...extra }]);

  it("split: the first piece plays the upper part of the range, the second the lower", () => {
    const { project: p, newId } = splitClip(rev({ speed: 2 }), sources, "r", 2);
    // 1 s of timeline at 2× = 2 s of the file: the first piece goes 6 → 4, the second 4 → 2.
    expect(clipOf(p, "r")).toMatchObject({ start: 1, in: 4, out: 6 });
    expect(clipOf(p, newId!)).toMatchObject({ start: 2, in: 2, out: 4, reverse: true, speed: 2 });
  });

  it("trims: the head is the top of the range, the tail its bottom", () => {
    // Head 0.5 s later: the top goes down from 6 to 5.5, `in` stays.
    expect(clipOf(trimStart(rev(), sources, "r", 1.5), "r")).toMatchObject({ start: 1.5, in: 2, out: 5.5 });
    // Head earlier: the top goes up, not past the file's end (10 s): at most 4 s earlier, here clamped at 0.
    expect(clipOf(trimStart(rev(), sources, "r", 0), "r")).toMatchObject({ start: 0, in: 2, out: 7 });
    // Tail 1 s earlier: the top stays, `in` goes up to 3.
    expect(clipOf(trimEnd(rev(), sources, "r", 4), "r")).toMatchObject({ start: 1, in: 3, out: 6 });
    // Tail later: `in` goes down, not below the file's start.
    expect(clipOf(trimEnd(rev(), sources, "r", 20), "r")).toMatchObject({ start: 1, in: 0, out: 6 });
  });

  it("freeze frame holds the frame shown at the playhead (the one under the source time, going down)", () => {
    const f = freezePoint(rev(), sources, "r", 2)!;
    expect(f.split).toBe(true);
    // 1 s into the clip the source is at 5: the frame playing just before it.
    expect(f.sourceTime).toBeLessThan(5);
    expect(f.sourceTime).toBeGreaterThan(5 - 1 / 30);
  });

  it("setClipReverse turns a video clip around in place; not a photo", () => {
    const p = setClipReverse(project([{ id: "f", asset: "v", track: "t1", start: 1, in: 2, out: 6 }]), sources, "f", true);
    expect(clipOf(p, "f")).toMatchObject({ start: 1, in: 2, out: 6, reverse: true });
    expect(clipOf(setClipReverse(p, sources, "f", false), "f").reverse).toBeUndefined();
    const photo = parseProject({ format: { fps: 30 }, assets: [{ id: "i", type: "image", path: "i.png" }], tracks: [{ id: "t1" }], clips: [{ id: "i1", asset: "i", track: "t1", start: 0, duration: 2 }] });
    expect(() => setClipReverse(photo, new Map(), "i1", true)).toThrow(t("edit.reverseVideoOnly"));
  });
});

describe("reverse: render", () => {
  let dir: string;
  let out: string;

  beforeAll(async () => {
    dir = await freshDir("reverse-render");
    // Frame N has luma 16 + 1.8 N; the sound is a tone in the first second only.
    await runFfmpeg([
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=black:s=64x64:r=30:d=4,format=yuv420p,geq=lum='16+1.8*N':cb=128:cr=128",
      "-f", "lavfi", "-i", "aevalsrc='if(lt(t,1),0.5*sin(2*PI*440*t),0)':s=48000:d=4",
      "-c:v", "libx264", "-qp", "0", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(dir, "v.mp4"),
    ]);
    const file = path.join(dir, "Reverse.chris");
    await saveProject(file, {
      format: { aspect: "1:1", width: 64, height: 64, fps: 30 },
      assets: [{ id: "v", type: "video", path: "v.mp4" }],
      tracks: [{ id: "t1" }],
      clips: [
        // 0–2 s: frames 89 down to 30.
        { id: "r", asset: "v", track: "t1", start: 0, in: 1, out: 3, reverse: true, transform: { fit: "fill" } },
        // 2–3 s: at 2×, frames 59, 57, … 1.
        { id: "r2", asset: "v", track: "t1", start: 2, in: 0, out: 2, speed: 2, reverse: true, transform: { fit: "fill" } },
        // 3–4 s: forwards, frames 0 … 29.
        { id: "f", asset: "v", track: "t1", start: 3, in: 0, out: 1, transform: { fit: "fill" } },
      ],
      render: { output: "out/reverse.mp4", crf: 12 },
    });
    out = (await render(await loadProject(file))).output;
  }, 180_000);

  it("each output frame is the source frame playing just before the source time there", async () => {
    const frames = await frameNumbers(out);
    expect(frames).toHaveLength(120);
    const want = Array.from({ length: 120 }, (_, k) => (k < 60 ? 89 - k : k < 90 ? 59 - 2 * (k - 60) : k - 90));
    const off = frames.filter((v, k) => Math.abs(v - want[k]) > 0);
    if (off.length) console.log("got", frames.join(" "));
    expect(frames).toEqual(want);
  });

  it("the sound plays backwards: the tone of the file's first second is heard at the end of the reversed piece", async () => {
    const l = await loudness(out, 0.25);
    // r plays file seconds 3 → 1: silent (the tone is in 0–1 s). r2 plays 2 → 0 at 2×: the tone in its second half (2.5–3 s).
    // f plays 0 → 1: the tone.
    const at = (s: number) => l[Math.round(s / 0.25)];
    expect(at(0.5)).toBeLessThan(0.02);
    expect(at(1.5)).toBeLessThan(0.02);
    expect(at(2.0)).toBeLessThan(0.02);
    expect(at(2.5)).toBeGreaterThan(0.1);
    expect(at(2.75)).toBeGreaterThan(0.1);
    expect(at(3.25)).toBeGreaterThan(0.1);
  });

  it("a plan only printed (no copy made beforehand) reads a long, large clip in chunks (a bounded number of frames each)", () => {
    const big = new Map<string, SourceInfo>([["v", { kind: "video", duration: 60, width: 3840, height: 2160, hasAudio: true, fps: 30 }]]);
    const p = project([{ id: "r", asset: "v", track: "t1", start: 0, in: 0, out: 20, reverse: true }]);
    const plan = buildRenderPlan(p, resolveTimeline(p, big), { inputFor: () => "v.mp4", output: "o.mp4" });
    const chunks = plan.filterGraph.match(/,reverse\[/g)?.length ?? 0;
    // 600 frames of 4K at ~12 MB each: at most a few hundred MB per chunk.
    expect(chunks).toBeGreaterThanOrEqual(600 / 16);
    expect(plan.filterGraph).toContain(`concat=n=${chunks}:v=1:a=0`);
    expect(plan.filterGraph).toContain("areverse");
  });

  it("with the copy made beforehand: one input, from the grid frame under the top", () => {
    const big = new Map<string, SourceInfo>([["v", { kind: "video", duration: 60, width: 3840, height: 2160, hasAudio: true, fps: 30 }]]);
    const p = project([{ id: "r", asset: "v", track: "t1", start: 0, in: 1, out: 3, reverse: true }]);
    // The copy holds grid frames 29..90 (a frame wider than the clip's 30..89 on each side).
    const plan = buildRenderPlan(p, resolveTimeline(p, big), { inputFor: () => "v.mp4", output: "o.mp4", reversedInput: () => ({ file: "reversed-0.mkv", lo: 29, hi: 90 }) });
    expect(plan.filterGraph).not.toMatch(/,reverse\[/);
    expect(plan.args.filter((a) => a === "reversed-0.mkv")).toHaveLength(1);
    expect(plan.filterGraph).toContain("trim=start_frame=1:end_frame=62,");
  });
});

/** Frame numbers written as two digits base 16 (left half: N mod 16, right half: N div 16), 13 levels per step. */
function splitNumbers(file: string): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", "-i", file, "-vf", "extractplanes=y,scale=64:64", "-f", "rawvideo", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code}`));
      const all = Buffer.concat(chunks);
      const digit = (f: Buffer, x0: number) => {
        let s = 0;
        for (let y = 28; y < 36; y++) for (let x = x0; x < x0 + 8; x++) s += f[y * 64 + x];
        return Math.round((s / 64 - 16) / 13);
      };
      const out: number[] = [];
      for (let i = 0; i + 4096 <= all.length; i += 4096) {
        const f = all.subarray(i, i + 4096);
        out.push(digit(f, 12) + 16 * digit(f, 44));
      }
      resolve(out);
    });
  });
}

describe("reverse: render in chunks", () => {
  it("a clip reversed in two chunks joins them without losing or repeating a frame", async () => {
    const dir = await freshDir("reverse-chunks");
    // 1280×720: 145 frames per chunk (REVERSE_CHUNK_BYTES), so the 151 frames read take two. Frame N as two digits (splitNumbers).
    await runFfmpeg([
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=black:s=1280x720:r=30:d=6,format=yuv420p,geq=lum='if(lt(X,W/2),16+13*mod(N,16),16+13*floor(N/16))':cb=128:cr=128",
      "-c:v", "libx264", "-qp", "0", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      path.join(dir, "big.mp4"),
    ]);
    const file = path.join(dir, "Chunks.chris");
    await saveProject(file, {
      format: { aspect: "1:1", width: 64, height: 64, fps: 30 },
      assets: [{ id: "v", type: "video", path: "big.mp4" }],
      tracks: [{ id: "t1" }],
      clips: [{ id: "r", asset: "v", track: "t1", start: 0, in: 0.5, out: 5.5, reverse: true, transform: { fit: "fill" } }],
      render: { output: "out/chunks.mp4", crf: 12 },
    });
    const r = await render(await loadProject(file));
    const frames = await splitNumbers(r.output);
    expect(frames).toEqual(Array.from({ length: 150 }, (_, k) => 164 - k));
  }, 180_000);
});

/** Centre (0..1 of the width) of the bright bar on the middle row of a picture (decoded at 640×360). */
function barCentre(args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", ...args, "-frames:v", "1", "-vf", "scale=640:360:flags=area,format=gray", "-f", "rawvideo", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code}`));
      const f = Buffer.concat(chunks);
      let sum = 0;
      let wsum = 0;
      for (let x = 0; x < 640; x++) {
        const v = Math.max(0, f[180 * 640 + x] - 80);
        sum += v * x;
        wsum += v;
      }
      resolve(wsum ? sum / wsum / 640 : -1);
    });
  });
}

describe("reverse: preview and editor", () => {
  let dir: string;
  let file: string;
  let out: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    dir = await freshDir("reverse-preview");
    // 640×360, 30 fps, 4 s: a white bar 20 px wide whose left edge is at 5 N px in frame N.
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=c=black:s=640x360:r=30:d=4,format=yuv420p,geq=lum='if(between(X-5*N,0,19),235,16)':cb=128:cr=128",
      "-f", "lavfi", "-i", "sine=frequency=440:d=4",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "10", "-g", "15", "-c:a", "aac", "-shortest",
      path.join(dir, "bar.mp4"),
    ]);
    file = path.join(dir, "Reverse.chris");
    await saveProject(file, {
      format: { aspect: "16:9", fps: 30 },
      assets: [{ id: "b", type: "video", path: "bar.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "r", asset: "b", track: "v1", start: 0, in: 0.5, out: 3.5, reverse: true },
        { id: "r2", asset: "b", track: "v1", start: 3, in: 0, out: 3, speed: 2, reverse: true },
        { id: "f", asset: "b", track: "v1", start: 4.5, in: 1, out: 2 },
      ],
      render: { output: "out/reverse.mp4" },
    } as ProjectInput);
    out = (await render(await loadProject(file))).output;
    srv = await startServer({ projectFile: file, port: 0, log: false });
    // The proxy, then the reversed copy (the second job waits for the first).
    for (;;) {
      const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { type: string; status: string }[];
      if (jobs.some((j) => j.type === "reverse") && jobs.every((j) => j.status === "done")) break;
      if (jobs.some((j) => j.status === "error")) throw new Error(JSON.stringify(jobs));
      await new Promise((r) => setTimeout(r, 200));
    }
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  }, 240_000);

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  it("the snapshot carries the file's reversed copy, ready, as long as its frames", async () => {
    const snap = (await (await fetch(srv.url + "/api/project")).json()) as { reversed?: Record<string, { state: string; url: string; duration: number }> };
    expect(snap.reversed?.b).toMatchObject({ state: "ready", duration: 4 });
    const res = await fetch(srv.url + snap.reversed!.b.url);
    expect(res.status).toBe(200);
    await res.arrayBuffer();
  });

  // The clip at 1×, at 2× and the forward clip after them.
  for (const tt of [0.25, 1.4, 2.9, 3.3, 4.1, 4.9]) {
    it(`the preview shows the render's frame at ${tt} s`, async () => {
      // Output frame k shows the source at k/30 (at 2× the source passes two frames during it): the preview just after
      // k/30, the render's frame k (an input seek keeps the frames from its time on).
      const k = Math.floor(tt * 30);
      const shot = path.join(dir, `preview-${tt}.png`);
      const r = await comparePreview(page, out, k / 30 + 0.004, shot);
      const rendered = await barCentre(["-ss", String(k / 30 - 1 / 120), "-i", out]);
      const shown = await barCentre(["-i", shot]);
      console.log(`reverse t=${tt}: render ${(rendered * 640).toFixed(1)}, preview ${(shown * 640).toFixed(1)} (of 640), mean diff ${r.mean.toFixed(2)}`);
      expect(rendered).toBeGreaterThan(0);
      // One frame moves the bar 5 px of 640: the two must show the same frame.
      expect(Math.abs(shown - rendered) * 640).toBeLessThan(2);
    });
  }

  it("the inspector's button turns the clip around (one undo step); the timeline marks it", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "f" }));
    const btn = page.locator('[data-act="reverse"]');
    await expect.poll(() => btn.count()).toBe(1);
    expect(await btn.getAttribute("data-tip")).toBe(t("inspector.reverse"));
    expect(await btn.getAttribute("aria-pressed")).toBe("false");
    expect(await page.locator('.tl-clip[data-clip="r"] .tl-reverse').count()).toBe(1);
    expect(await page.locator('.tl-clip[data-clip="f"] .tl-reverse').count()).toBe(0);
    await btn.click();
    const rev = () => page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "f")!.reverse);
    await expect.poll(rev).toBe(true);
    await expect.poll(() => page.locator('[data-act="reverse"]').getAttribute("aria-pressed")).toBe("true");
    await expect.poll(() => page.locator('.tl-clip[data-clip="f"] .tl-reverse').count()).toBe(1);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Control+z");
    await expect.poll(rev).toBeUndefined();
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
