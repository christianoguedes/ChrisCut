/**
 * Keyframes and transitions: pure evaluation, timeline resolution, and the
 * preview matching the render at animated instants.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { keyframeExpr, valueAt } from "../src/core/animation.js";
import { loadProject } from "../src/core/project-io.js";
import { resolveTimeline, type SourceInfo } from "../src/core/timeline.js";
import { render } from "../src/render/render.js";
import { parseProject } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { comparePreview } from "./compare.js";
import { spawn } from "node:child_process";
import { freshDir, pixelAt } from "./helpers.js";
import { ffmpegPath } from "../src/core/ffmpeg.js";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("keyframes", () => {
  const kf = [
    { t: 0, v: 0, ease: "linear" as const },
    { t: 1, v: 10, ease: "ease" as const },
    { t: 2, v: 20, ease: "hold" as const },
    { t: 3, v: 0, ease: "linear" as const },
  ];
  it("interpolates and holds", () => {
    expect(valueAt(kf, -1)).toBe(0);
    expect(valueAt(kf, 0.5)).toBe(5);
    expect(valueAt(kf, 1.5)).toBe(15); // smoothstep(0.5) = 0.5
    expect(valueAt(kf, 1.25)).toBeCloseTo(10 + 10 * 0.15625);
    expect(valueAt(kf, 2.9)).toBe(20); // hold until the next keyframe
    expect(valueAt(kf, 3)).toBe(0);
    expect(valueAt(kf, 9)).toBe(0);
  });

  it("ffmpeg expression gives the same values", async () => {
    // Evaluate the expression with ffmpeg's own parser (geq writes it as a gray level).
    for (const t of [0.25, 1.25, 2.5, 3.5]) {
      const expr = keyframeExpr(kf, String(t));
      const gray = await new Promise<number>((resolve, reject) => {
        const p = spawn(ffmpegPath(), [
          "-v", "error", "-f", "lavfi", "-i", "color=s=2x2:d=0.04",
          "-vf", `format=gray,geq=lum='(${expr})*10'`, "-frames:v", "1", "-f", "rawvideo", "-",
        ]);
        const chunks: Buffer[] = [];
        p.stdout.on("data", (d: Buffer) => chunks.push(d));
        p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)[0]) : reject(new Error(`ffmpeg ${code}`))));
      });
      expect(Math.abs(gray - valueAt(kf, t) * 10)).toBeLessThanOrEqual(1);
    }
  });

  it("ffmpeg accepts hundreds of keyframes (auto reframe writes that many)", async () => {
    // A chain of ifs stops at ~96 keys (ffmpeg's parser refuses deeper nesting); the tree does not.
    const eases = ["linear", "ease", "hold", "easeIn", "easeOut"] as const;
    const many = Array.from({ length: 600 }, (_, i) => ({ t: i * 0.01 + 0.005, v: (i * 37) % 200, ease: eases[i % eases.length] }));
    const expr = keyframeExpr(many, "t");
    // aevalsrc evaluates it at every sample (t = i/100): one value per sample, as doubles.
    const out = await new Promise<Buffer>((resolve, reject) => {
      const p = spawn(ffmpegPath(), ["-v", "error", "-f", "lavfi", "-i", `aevalsrc='${expr}':s=100:d=6.1`, "-f", "f64le", "-"]);
      const chunks: Buffer[] = [];
      let err = "";
      p.stdout.on("data", (d: Buffer) => chunks.push(d));
      p.stderr.on("data", (d: Buffer) => (err += d));
      p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg ${code}: ${err.slice(0, 300)}`))));
    });
    const values = new Float64Array(out.buffer, out.byteOffset, out.length / 8);
    expect(values.length).toBe(610);
    for (let i = 0; i < values.length; i++) expect(values[i]).toBeCloseTo(valueAt(many, i / 100), 6);
  });
});

describe("transitions on the timeline", () => {
  const src = (duration: number): SourceInfo => ({ kind: "video", duration, width: 100, height: 100, hasAudio: true });
  const base = {
    assets: [{ id: "a", type: "video", path: "a.mp4" }],
    tracks: [{ id: "v1" }],
  };
  it("cross dissolve centered on the cut uses footage around it", () => {
    const p = parseProject({
      ...base,
      clips: [
        { id: "A", asset: "a", track: "v1", start: 0, in: 0, out: 4 },
        { id: "B", asset: "a", track: "v1", start: 4, in: 5, out: 9, transitionIn: { duration: 1 } },
      ],
    });
    const tl = resolveTimeline(p, new Map([["a", src(10)]]));
    const [A, B] = tl.clips;
    expect(A.end).toBe(4.5);
    expect(B.start).toBe(3.5);
    expect(B.srcIn).toBe(4.5);
    expect(B.fadeIn).toEqual({ start: 3.5, duration: 1 });
    expect(A.fadeOut).toBeUndefined();
    expect(tl.dissolves).toEqual([{ cut: 4, before: 0.5, after: 0.5, from: "A", to: "B" }]);
  });

  it("shifts the dissolve when a side has no extra footage", () => {
    const p = parseProject({
      ...base,
      clips: [
        { id: "A", asset: "a", track: "v1", start: 0, in: 0, out: 10 }, // nothing after
        { id: "B", asset: "a", track: "v1", start: 10, in: 2, out: 6, transitionIn: { duration: 1 } },
      ],
    });
    const tl = resolveTimeline(p, new Map([["a", src(10)]]));
    expect(tl.dissolves[0]).toMatchObject({ before: 1, after: 0 });
  });

  it("fades from/to transparent without a neighbor", () => {
    const p = parseProject({
      ...base,
      clips: [{ id: "A", asset: "a", track: "v1", start: 2, in: 0, out: 4, transitionIn: { duration: 0.5 }, transitionOut: { duration: 1 } }],
    });
    const [A] = resolveTimeline(p, new Map([["a", src(10)]])).clips;
    expect(A.fadeIn).toEqual({ start: 2, duration: 0.5 });
    expect(A.fadeOut).toEqual({ start: 5, duration: 1 });
  });
});

describe("animated render and preview", () => {
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  let dir: string;
  let file: string;
  let renderFile: string;
  const errors: string[] = [];

  beforeAll(async () => {
    if (!existsSync(path.join(ROOT, "dist", "web", "index.html"))) {
    }
    dir = await freshDir("animation");
    file = await makeSample(dir, { long: false, animated: true });
    renderFile = (await render(await loadProject(file))).output;
    srv = await startServer({ projectFile: file, port: 0, log: false });
    for (;;) {
      const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as { status: string }[];
      if (jobs.every((j) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  });

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  it("render: dissolve mixes both clips, logo fades", async () => {
    // Logo at 0.1 s is mostly transparent (fade in over 0.5 s); at 1 s it is solid.
    // Logo edge (blue border, top right): at 0.1 s the fade-in has barely started.
    const early = await pixelAt(renderFile, 0.1, 840, 160);
    const late = await pixelAt(renderFile, 1.0, 840, 160);
    expect(late).toEqual(expect.arrayContaining([expect.any(Number)]));
    expect(Math.abs(late[1] - early[1]) + Math.abs(late[2] - early[2])).toBeGreaterThan(60);
    // Middle of the dissolve (2.0 s): neither the plain first clip nor the plain second one.
    const mid = await pixelAt(renderFile, 2.0, 100, 1700);
    const before = await pixelAt(renderFile, 1.45, 100, 1700);
    const after = await pixelAt(renderFile, 2.55, 100, 1700);
    expect(mid).not.toEqual(before);
    expect(mid).not.toEqual(after);
  });

  // 1.2 s: b-roll small, turned, half transparent | 1.9 s: b-roll bigger + transition
  // 2.0 s: middle of the cross dissolve | 3.5 s: logo fading out
  for (const t of [0.2, 1.2, 1.9, 2.0, 3.5]) {
    it(`preview matches the render at ${t}s`, async () => {
      const r = await comparePreview(page, renderFile, t, path.join(dir, `anim-${t}.png`));
      console.log(`anim t=${t}: mean diff ${r.mean.toFixed(2)}, off ${(r.bad * 100).toFixed(2)}%`);
      expect(r.mean).toBeLessThan(9);
      expect(r.bad).toBeLessThan(0.08);
    });
  }

  it("snapshot renders a single frame equal to the video", async () => {
    const { render: r } = await import("../src/render/render.js");
    const lp = await loadProject(file);
    const out = path.join(dir, "snap.png");
    await r(lp, { still: true, range: { start: 1.2, end: 2 }, output: out });
    const a = await pixelAt(out, 0, 540, 500);
    const b = await pixelAt(renderFile, 1.2, 540, 500);
    expect(a.every((v, i) => Math.abs(v - b[i]) < 30)).toBe(true);
  });

  it("no page errors", () => {
    expect(errors).toEqual([]);
  });
});
