/**
 * A render made in pieces (src/render/pieces.ts, render.ts): where the pieces are cut, when
 * one more may start, the plans of a piece's picture and of the sound, and real renders that
 * must hold the same frames, at the same times, and the same sound as one made in one go.
 */
import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { ffmpegPath, runFfmpeg, runFfprobe } from "../src/core/ffmpeg.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { renderMemoryBudget } from "../src/core/performance.js";
import { resolveTimeline, type ResolvedClip, type SourceInfo } from "../src/core/timeline.js";
import { buildAss } from "../src/render/ass.js";
import { clipWeight, FREE_CORES, nextPieceEnd, piecesToStart, roomForAnother, weightBetween, type PieceClip } from "../src/render/pieces.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { render, type PiecesOptions } from "../src/render/render.js";
import { parseProject } from "../src/schema/project.js";
import { freshDir } from "./helpers.js";

const MB = 1024 * 1024;

describe("pieces (where they are cut)", () => {
  /** `n` cuts of `len` frames, one after the other, each weighing `weight`. */
  const cuts = (n: number, len: number, weight = 100): PieceClip[] => Array.from({ length: n }, (_, i) => ({ from: i * len, to: (i + 1) * len, weight }));
  const all = (clips: PieceClip[], total: number, o: { budget: number; min: number; max?: number }) => {
    const ends: number[] = [];
    for (let at = 0; at < total; ) ends.push((at = nextPieceEnd(clips, at, total, o)));
    return ends;
  };

  it("a timeline under the budget is one piece", () => {
    expect(nextPieceEnd(cuts(10, 30), 0, 300, { budget: 1000, min: 30 })).toBe(300);
    expect(nextPieceEnd([], 0, 300, { budget: 1000, min: 30 })).toBe(300);
  });

  it("many cuts are split where clips end, each piece under the budget", () => {
    const clips = cuts(20, 12);
    const ends = all(clips, 240, { budget: 500, min: 10 });
    expect(ends).toEqual([60, 120, 180, 240]);
    let from = 0;
    for (const e of ends) {
      expect(weightBetween(clips, from, e)).toBeLessThanOrEqual(500);
      from = e;
    }
  });

  it("a clip that only touches a piece's limit does not count in it", () => {
    const clips = cuts(4, 10);
    expect(weightBetween(clips, 10, 20)).toBe(100);
    expect(weightBetween(clips, 10, 20.0005)).toBe(100);
    expect(weightBetween(clips, 9, 21)).toBe(300);
  });

  it("no piece is shorter than the minimum, and the rest never is a short last piece", () => {
    // Cuts of 4 frames, 3 a piece by the budget, but a piece is at least 30 frames.
    const ends = all(cuts(25, 4), 100, { budget: 300, min: 30 });
    expect(ends).toEqual([32, 64, 100]);
    // The rest is not much longer than a piece: it goes whole.
    expect(nextPieceEnd(cuts(1, 400), 0, 400, { budget: 1e9, min: 30, max: 300 })).toBe(400);
    expect(nextPieceEnd(cuts(1, 460), 0, 460, { budget: 1e9, min: 30, max: 300 })).toBe(300);
  });

  it("a long clip is cut by length only when pieces can run side by side", () => {
    const one = cuts(1, 3000);
    expect(all(one, 3000, { budget: 1e9, min: 30 })).toEqual([3000]);
    expect(all(one, 3000, { budget: 1e9, min: 30, max: 300 })).toEqual([300, 600, 900, 1200, 1500, 1800, 2100, 2400, 2700, 3000]);
  });

  it("the cut by length goes to a clip's edge when one is near", () => {
    const clips: PieceClip[] = [
      { from: 0, to: 280, weight: 1 },
      { from: 280, to: 900, weight: 1 },
    ];
    expect(nextPieceEnd(clips, 0, 900, { budget: 1e9, min: 30, max: 300 })).toBe(280);
    // An edge too early is not worth a short piece.
    clips[0]!.to = clips[1]!.from = 100;
    expect(nextPieceEnd(clips, 0, 900, { budget: 1e9, min: 30, max: 300 })).toBe(300);
  });

  it("one moment with more layers than the budget still makes a piece (the shortest there is)", () => {
    const stack: PieceClip[] = Array.from({ length: 8 }, () => ({ from: 0, to: 600, weight: 100 }));
    expect(nextPieceEnd(stack, 0, 600, { budget: 300, min: 30 })).toBe(600);
    expect(nextPieceEnd([...stack, { from: 0, to: 90, weight: 100 }], 0, 600, { budget: 300, min: 30 })).toBe(90);
  });

  it("the weight of a clip follows its picture: none for sound, more for 4K, HDR, a backdrop and a mask", () => {
    const clip = (source: Partial<SourceInfo>, extra: Record<string, unknown> = {}, visible = true): ResolvedClip =>
      ({ clip: { ...extra }, source: { kind: "video", duration: 10, width: 1920, height: 1080, hasAudio: true, ...source }, visible, audible: true }) as unknown as ResolvedClip;
    const hd = clipWeight(clip({}));
    // The peaks measured: 75 to 95 MB a 1080p cut, 170 MB a 4K one, 760 MB a 4K HDR one.
    expect(hd / MB).toBeGreaterThan(75);
    expect(hd / MB).toBeLessThan(95);
    expect(clipWeight(clip({ width: 3840, height: 2160 })) / MB).toBeCloseTo(163, 0);
    expect(clipWeight(clip({ width: 3840, height: 2160, hdr: true })) / MB).toBeCloseTo(732, 0);
    expect(clipWeight(clip({ kind: "audio" }))).toBe(0);
    expect(clipWeight(clip({}, {}, false))).toBe(0);
    expect(clipWeight(clip({}, { backdrop: { blur: 40 } }))).toBe(hd * 2);
    expect(clipWeight(clip({}, {}), { cutout: true })).toBeGreaterThan(hd);
    // A draft reads the proxy: 720p, already SDR.
    const proxy = clipWeight(clip({ width: 3840, height: 2160, hdr: true }), { proxy: true });
    expect(proxy / MB).toBeCloseTo(60 + (1280 * 720 * 13) / MB, 0);
  });

  it("the memory of a render is half the computer's, at least 2 GB", () => {
    expect(renderMemoryBudget(16 * 1024 ** 3)).toBe(8 * 1024 ** 3);
    expect(renderMemoryBudget(2 * 1024 ** 3)).toBe(2 * 1024 ** 3);
  });
});

describe("pieces (how many at once)", () => {
  it("one more starts while most of a core is idle; the busiest reading counts", () => {
    // 4 cores: one piece kept 2.9 busy, two kept 3.6 (measured).
    expect(roomForAnother({ busy: [2.9, 2.8, 2.9], running: 1, limit: 4 })).toBe(true);
    expect(roomForAnother({ busy: [3.6, 3.5, 3.6], running: 2, limit: 4 })).toBe(false);
    expect(roomForAnother({ busy: [1, 1, 4 - FREE_CORES + 0.01], running: 1, limit: 4 })).toBe(false);
    // Twelve cores, light pieces: up to where less than a core is left.
    expect(roomForAnother({ busy: [8, 8.2, 8.1], running: 4, limit: 12 })).toBe(true);
    expect(roomForAnother({ busy: [11.5, 11.4, 11.6], running: 6, limit: 12 })).toBe(false);
  });

  it("another program keeping the processor busy leaves no room", () => {
    expect(roomForAnother({ busy: [3.8, 3.9, 3.8], running: 1, limit: 4 })).toBe(false);
  });

  it("balanced: a piece like the ones running has to fit whole in half the cores", () => {
    // 8 cores, 4 for the render: a piece that keeps 3 busy leaves no room for another.
    expect(roomForAnother({ busy: [3, 3, 3], running: 1, limit: 4, strict: true })).toBe(false);
    expect(roomForAnother({ busy: [3, 3, 3], running: 1, limit: 4 })).toBe(true);
    // 12 cores, 6 for the render, light pieces of 1.5 cores: four fit.
    expect(roomForAnother({ busy: [4.5, 4.4, 4.5], running: 3, limit: 6, strict: true })).toBe(true);
    expect(roomForAnother({ busy: [6, 6, 6], running: 4, limit: 6, strict: true })).toBe(false);
  });

  it("nothing read, nothing started; the first pieces follow the cores", () => {
    expect(roomForAnother({ busy: [], running: 1, limit: 16 })).toBe(false);
    expect([2, 4, 8, 12, 16].map(piecesToStart)).toEqual([1, 1, 2, 3, 4]);
  });
});

describe("pieces (the plans)", () => {
  const sources = new Map<string, SourceInfo>([
    ["a", { kind: "video", duration: 20, width: 320, height: 180, hasAudio: true }],
    ["m", { kind: "audio", duration: 20, width: 0, height: 0, hasAudio: true }],
  ]);
  const p = parseProject({
    format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
    assets: [
      { id: "a", type: "video", path: "a.mp4" },
      { id: "m", type: "audio", path: "m.mp3" },
    ],
    tracks: [{ id: "v1" }, { id: "a1" }],
    clips: [
      { id: "A", asset: "a", track: "v1", start: 0, in: 0, out: 4 },
      { id: "B", asset: "a", track: "v1", start: 4, in: 8, out: 12 },
      { id: "M", asset: "m", track: "a1", start: 0, in: 0, out: 8 },
    ],
    subtitles: { items: [{ start: 1, end: 2, text: "one" }] },
  });
  const tl = resolveTimeline(p, sources);
  const plan = (o: Partial<Parameters<typeof buildRenderPlan>[2]>) => buildRenderPlan(p, tl, { inputFor: (id) => (id === "a" ? "a.mp4" : "m.mp3"), output: "out.mp4", ...o });
  const inputs = (args: string[]) => args.filter((a, i) => args[i - 1] === "-i");

  it("a piece's picture opens only what is seen in its range and writes its frames, no sound", () => {
    const piece = plan({ only: "picture", range: { start: 4, end: 6 }, frames: 60, output: "piece.mp4" });
    expect(inputs(piece.args)).toEqual(["a.mp4"]);
    expect(piece.filterGraph).not.toMatch(/amix|anullsrc|\[aout\]/);
    expect(piece.args).not.toContain("[aout]");
    expect(piece.args.slice(piece.args.indexOf("-frames:v"), piece.args.indexOf("-frames:v") + 2)).toEqual(["-frames:v", "60"]);
    // Cut by the number of frames alone (seconds are rounded when written).
    expect(piece.args.slice(piece.args.indexOf("-map"))).not.toContain("-t");
    expect(piece.args).not.toContain("+faststart");
    expect(piece.args.at(-1)).toBe("piece.mp4");
  });

  it("the sound's plan decodes no picture and has every clip's sound, as the whole render has", () => {
    const sound = plan({ only: "sound", output: "sound.m4a" });
    expect(inputs(sound.args)).toEqual(["a.mp4", "a.mp4", "m.mp3"]);
    // Every file is opened for its sound alone.
    expect(sound.args.filter((a) => a === "-vn")).toHaveLength(3);
    expect(sound.filterGraph).not.toMatch(/\[vout\]|\[base\]|overlay|ass=/);
    expect(sound.ass).toBeNull();
    expect(sound.args).toContain("[aout]");
    expect(sound.args).not.toContain("[vout]");
    // The same sound chains as the render in one go.
    const chains = (g: string) => g.split(";\n").filter((l) => /^\[\d+:a\]|amix|anullsrc/.test(l));
    expect(chains(sound.filterGraph)).toEqual(chains(plan({}).filterGraph));
  });

  it("one captions video serves every piece: opened just before the piece, its frames keep their times", () => {
    const first = plan({ only: "picture", range: { start: 0, end: 2 }, frames: 60, captionsVideo: "caps.webm", captionsLead: 0 });
    expect(first.filterGraph).toContain("setpts=PTS-STARTPTS,scale=320:180,format=rgba[caps]");
    const later = plan({ only: "picture", range: { start: 2, end: 4 }, frames: 60, captionsVideo: "caps.webm", captionsLead: 2 });
    // A frame and a half before the piece (1.95 s), in thousandths of a frame's unit: 1950 × 30 − 60 frames × 1000.
    const at = later.args.indexOf("caps.webm");
    expect(later.args.slice(at - 3, at)).toEqual(["-ss", "1.95", "-i"]);
    expect(later.filterGraph).toContain("settb=1/30000,setpts=PTS-1500,scale=320:180,format=rgba[caps]");
  });

  it("a phrase's limits are written in the middle of the frame before the first one it shows on", () => {
    const times = (fps?: number, start = 7.4, end = 7.58) => {
      const q = parseProject({ ...p, subtitles: { items: [{ start, end, text: "x" }] } });
      return /Dialogue: 0,([^,]+),([^,]+),/.exec(buildAss(q, 320, 180, 1, fps))!.slice(1);
    };
    expect(times()).toEqual(["0:00:07.40", "0:00:07.58"]);
    // 30 fps: 7.4 s is frame 222, shown from it (written between 221 and 222); 7.58 s ends before frame 228.
    expect(times(30)).toEqual(["0:00:07.38", "0:00:07.58"]);
    // In a piece that starts at frame 171 the same phrase falls on the same frames (51 to 56).
    expect(times(30, 7.4 - 171 / 30, 7.58 - 171 / 30)).toEqual(["0:00:01.68", "0:00:01.88"]);
    expect(times(30, 0, 0.5)).toEqual(["0:00:00.00", "0:00:00.48"]);
    // Too many frames a second for hundredths: written as it is.
    expect(times(120)).toEqual(["0:00:07.40", "0:00:07.58"]);
  });
});

/** Runs a program and returns what it writes to stdout. */
function output(bin: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args);
    const chunks: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.stderr.on("data", (d: Buffer) => (err += d));
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`${path.basename(bin)} ${code}: ${err.slice(-400)}`))));
  });
}

/** What must be the same in two renders of one timeline: the streams as a player reads them, and each frame's time. */
async function shape(file: string): Promise<{ streams: unknown; times: number[] }> {
  const entries = "stream=codec_name,codec_tag_string,profile,pix_fmt,width,height,r_frame_rate,nb_frames,start_time,duration,color_space,color_transfer,color_primaries,color_range,sample_rate,channels";
  const streams = JSON.parse(await runFfprobe(["-show_entries", entries, "-of", "json", file])).streams;
  const times = (await runFfprobe(["-select_streams", "v", "-show_entries", "frame=pts_time", "-of", "csv=p=0", file])).trim().split(/\r?\n/).map((l) => parseFloat(l));
  expect(times.every(Number.isFinite)).toBe(true);
  return { streams, times };
}

/** PSNR of every frame of `b` against the same frame of `a` (dB; identical frames count 99). */
async function psnr(a: string, b: string): Promise<number[]> {
  const out = await output(ffmpegPath(), ["-v", "error", "-i", a, "-i", b, "-lavfi", "[0:v][1:v]psnr=stats_file=-", "-f", "null", "-"]);
  return out
    .toString()
    .trim()
    .split(/\r?\n/)
    .map((l) => /psnr_avg:(\S+)/.exec(l)![1]!)
    .map((v) => (v === "inf" ? 99 : Number(v)));
}

const pcm = (file: string) => output(ffmpegPath(), ["-v", "error", "-i", file, "-map", "0:a:0", "-f", "s16le", "-ac", "2", "-"]);

/** Renders `file` in one go and in pieces and checks that the two hold the same film. Returns how the pieces went. */
async function sameAsWhole(file: string, name: string, pieces: PiecesOptions, extra: Parameters<typeof render>[1] = {}) {
  const lp = await loadProject(file);
  const ext = extra.advanced?.format === "webm" ? "webm" : extra.advanced?.format === "prores" ? "mov" : "mp4";
  const whole = path.join(lp.dir, "out", `${name}-whole.${ext}`);
  const pieced = path.join(lp.dir, "out", `${name}-pieces.${ext}`);
  await render(lp, { ...extra, acceleration: "cpu", output: whole, pieces: false });
  let how = { pieces: 0, peak: 0 };
  const stages: number[] = [];
  await render(lp, { ...extra, acceleration: "cpu", output: pieced, pieces: { ...pieces, onDone: (r) => (how = r) }, onProgress: (f, stage) => stage === "render" && stages.push(f) });
  const a = await shape(whole);
  const b = await shape(pieced);
  expect(b.streams).toEqual(a.streams);
  expect(b.times).toEqual(a.times);
  // Two encodes of the same pictures differ a little (each piece starts its own group of pictures); a wrong frame differs a lot.
  const each = await psnr(whole, pieced);
  expect(each).toHaveLength(a.times.length);
  expect(each.map((v, i) => [i, Math.round(v)]).filter(([, v]) => v! < 32)).toEqual([]);
  // The sound is made in one run either way: the same samples.
  const sa = await pcm(whole);
  const sb = await pcm(pieced);
  expect(sb.length).toBe(sa.length);
  let off = 0;
  for (let i = 0; i + 1 < sa.length; i += 2) off = Math.max(off, Math.abs(sa.readInt16LE(i) - sb.readInt16LE(i)));
  expect(off).toBeLessThanOrEqual(8);
  // Progress only goes forward and ends at 1.
  expect(stages.at(-1)).toBe(1);
  expect(stages.every((v, i) => i === 0 || v >= stages[i - 1]! - 1e-9)).toBe(true);
  // Nothing of the render stays in the cache.
  expect(readdirSync(path.join(lp.dir, CACHE_DIR)).filter((n) => n.startsWith("render-"))).toEqual([]);
  return { ...how, frames: a.times.length };
}

describe("pieces (real renders)", () => {
  /** A film with a frame counter and moving shapes (every frame differs), a click every 0.37 s, and a photo. */
  async function media(dir: string) {
    await runFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=14", "-f", "lavfi", "-i", "aevalsrc='0.6*sin(2*PI*660*t)*lt(mod(t,0.37),0.04)':s=48000:d=14", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-g", "45", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "a.mp4")]);
    // Another frame rate than the timeline's, and a time base of its own.
    await runFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=25:d=8", "-vf", "hue=h=90", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-an", path.join(dir, "b.mkv")]);
    await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=14", "-c:a", "pcm_s16le", path.join(dir, "m.wav")]);
    await runFfmpeg(["-f", "lavfi", "-i", "color=c=orange:s=200x200", "-frames:v", "1", path.join(dir, "logo.png")]);
  }
  const project = (fps: number) =>
    parseProject({
      format: { aspect: "16:9", width: 320, height: 180, fps },
      render: { preset: "veryfast", crf: 18 },
      assets: [
        { id: "a", type: "video", path: "a.mp4" },
        { id: "b", type: "video", path: "b.mkv" },
        { id: "m", type: "audio", path: "m.wav" },
        { id: "logo", type: "image", path: "logo.png" },
      ],
      tracks: [{ id: "v1" }, { id: "v2" }, { id: "a1" }],
      clips: [
        // Cuts that start in the middle of a frame, at another speed, with a dissolve, a fade and keyframes.
        { id: "A", asset: "a", track: "v1", start: 0, in: 1.013, out: 2.9 },
        { id: "B", asset: "a", track: "v1", start: 1.887, in: 5.02, out: 6.46 },
        { id: "C", asset: "a", track: "v1", start: 3.327, in: 8, out: 10.4, speed: 2 },
        { id: "D", asset: "b", track: "v1", start: 4.527, in: 0.5, out: 2.7, transitionIn: { duration: 0.6 } },
        // Its colour changes too (keyframes on the controls: a straight stretch, a jump, a curve), across pieces.
        {
          id: "E", asset: "a", track: "v1", start: 6.727, in: 3, out: 5.6, transitionOut: { duration: 0.5 },
          color: { look: "warm" },
          keyframes: {
            scale: [{ t: 0, v: 1 }, { t: 2.6, v: 1.6 }],
            x: [{ t: 0, v: 160 }, { t: 2.6, v: 60 }],
            exposure: [{ t: 0, v: -0.5 }, { t: 1.3, v: 0.5, ease: "hold" }, { t: 2, v: 0 }],
            saturation: [{ t: 0.4, v: 0, ease: "ease" }, { t: 2.2, v: -1 }],
          },
        },
        // A photo and a second film over them, across many pieces.
        { id: "L", asset: "logo", track: "v2", start: 0.4, duration: 5.3, transform: { scale: 0.3, x: 260, y: 40 }, keyframes: { opacity: [{ t: 0, v: 0.2 }, { t: 5.3, v: 1 }] } },
        { id: "P", asset: "b", track: "v2", start: 6.1, in: 4, out: 7, transform: { scale: 0.4, x: 80, y: 130, rotation: 8 } },
        { id: "M", asset: "m", track: "a1", start: 0.2, in: 0, out: 9, audio: { volume: 0.3, fadeIn: 1, fadeOut: 1 } },
      ],
      subtitles: {
        // On a frame's time, in the middle of one, across a piece's limit, shorter than a frame.
        items: [
          { start: 0.5, end: 1.3, text: "one" },
          { start: 1.3, end: 2.6, text: "two" },
          { start: 2.6001, end: 3.9, text: "three" },
          { start: 4.0167, end: 4.02, text: "blink" },
          { start: 5.2, end: 7.8, text: "four" },
        ],
      },
    });

  it("the same frames at the same times and the same sound as a render in one go, at 30 and 29.97 frames a second", async () => {
    const dir = await freshDir("render-pieces");
    await media(dir);
    await saveProject(path.join(dir, "p30.chris"), project(30));
    const r = await sameAsWhole(path.join(dir, "p30.chris"), "p30", { maxSeconds: 1.3, minSeconds: 0.4, atOnce: 2 });
    expect(r.frames).toBe(280);
    expect(r.pieces).toBeGreaterThanOrEqual(7);
    expect(r.peak).toBe(2);
    await saveProject(path.join(dir, "p2997.chris"), project(29.97));
    const s = await sameAsWhole(path.join(dir, "p2997.chris"), "p2997", { maxSeconds: 0.9, minSeconds: 0.3, atOnce: 3 });
    expect(s.pieces).toBeGreaterThanOrEqual(10);
    expect(s.peak).toBe(3);
  }, 240_000);

  it("a part of the timeline, a draft, ProRes and WebM go in pieces too", async () => {
    const dir = await freshDir("render-pieces-formats");
    await media(dir);
    const file = path.join(dir, "p.chris");
    await saveProject(file, project(30));
    const how = { maxSeconds: 1.1, minSeconds: 0.4, atOnce: 2 };
    expect((await sameAsWhole(file, "range", how, { range: { start: 1.75, end: 7.21 } })).frames).toBe(164);
    // An end between two frames: the last frame is in the film when half of it or more is, either way.
    expect((await sameAsWhole(file, "range-odd", how, { range: { start: 1.75, end: 7.19 } })).frames).toBe(163);
    expect((await sameAsWhole(file, "draft", how, { draft: true })).pieces).toBeGreaterThanOrEqual(8);
    expect((await sameAsWhole(file, "prores", how, { advanced: { format: "prores" }, range: { start: 3, end: 6 } })).pieces).toBeGreaterThanOrEqual(3);
    expect((await sameAsWhole(file, "webm", how, { advanced: { format: "webm" }, range: { start: 3, end: 6 } })).pieces).toBeGreaterThanOrEqual(3);
    expect((await sameAsWhole(file, "fps", how, { advanced: { fps: 24 }, range: { start: 0, end: 5 } })).frames).toBe(120);
  }, 360_000);

  it("memory decides the pieces and how many run together; a short timeline stays one run", async () => {
    const dir = await freshDir("render-pieces-memory");
    await media(dir);
    const file = path.join(dir, "p.chris");
    await saveProject(file, project(30));
    const lp = await loadProject(file);
    const run = async (pieces: PiecesOptions) => {
      let how: { pieces: number; peak: number } | undefined;
      const r = await render(lp, { acceleration: "cpu", output: "out/m.mp4", pieces: { ...pieces, onDone: (d) => (how = d) } });
      return { how, commands: r.command.split("\n").length };
    };
    // As the app decides: nothing here asks for pieces (9 s, a few small clips).
    expect(await run({})).toEqual({ how: undefined, commands: 1 });
    // Room for two small films a piece: cut where clips end, never two pieces at once (one already fills the memory).
    const tight = await run({ pieceMemory: 140 * MB, memory: 150 * MB, atOnce: 3, minSeconds: 0.3 });
    expect(tight.how!.pieces).toBeGreaterThanOrEqual(4);
    expect(tight.how!.peak).toBe(1);
    // The pieces, the sound and the join: every command is in the result.
    expect(tight.commands).toBe(tight.how!.pieces + 2);
    // The same pieces with memory for all: side by side.
    expect((await run({ pieceMemory: 140 * MB, memory: 4096 * MB, atOnce: 3, minSeconds: 0.3 })).how!.peak).toBe(3);
  }, 240_000);

  it("the processor decides how many run at once: one more while it has room, one at a time when a piece fills it", async () => {
    const dir = await freshDir("render-pieces-cpu");
    await media(dir);
    const file = path.join(dir, "p.chris");
    await saveProject(file, project(30));
    const lp = await loadProject(file);
    const run = async (busy: number) => {
      let how = { pieces: 0, peak: 0 };
      await render(lp, { acceleration: "cpu", output: "out/c.mp4", pieces: { cores: 4, maxSeconds: 0.5, minSeconds: 0.3, cpu: { read: () => busy, everyMs: 5, settleMs: 10 }, onDone: (d) => (how = d) } });
      return how;
    };
    // Four cores start with one piece; an idle processor lets more in, up to where the readings stop it (never here).
    const idle = await run(1);
    expect(idle.peak).toBeGreaterThanOrEqual(2);
    expect(idle.pieces).toBeGreaterThanOrEqual(10);
    // A busy processor: one piece at a time, and after the first no shorter than memory asks (the rest in one).
    const full = await run(3.9);
    expect(full.peak).toBe(1);
    expect(full.pieces).toBeLessThan(idle.pieces);
  }, 240_000);

  it("stopping the render stops every piece, and pieces a graphics card refuses are made by the processor; nothing is left behind", async () => {
    const dir = await freshDir("render-pieces-fail");
    await media(dir);
    const file = path.join(dir, "p.chris");
    await saveProject(file, project(30));
    const lp = await loadProject(file);
    const left = () => (existsSync(path.join(dir, CACHE_DIR)) ? readdirSync(path.join(dir, CACHE_DIR)).filter((n) => n.startsWith("render-")) : []);
    const stop = new AbortController();
    const stopped = render(lp, { acceleration: "cpu", output: "out/s.mp4", signal: stop.signal, pieces: { maxSeconds: 0.5, minSeconds: 0.3, atOnce: 2 }, onProgress: (f, stage) => stage === "render" && f > 0.2 && stop.abort() });
    await expect(stopped).rejects.toThrow();
    expect(left()).toEqual([]);
    // An encoder this computer does not have: every piece fails, one at a time too, and the processor makes them.
    const r = await render(lp, { acceleration: "cpu", encoder: "h264_amf", output: "out/f.mp4", pieces: { maxSeconds: 0.5, minSeconds: 0.3, atOnce: 2 } });
    if (r.encoder === "libx264") expect(r.warnings.join(" ")).toMatch(/AMD/);
    expect((await shape(r.output)).times).toHaveLength(280);
    expect(left()).toEqual([]);
  }, 240_000);
});
