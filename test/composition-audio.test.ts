/**
 * Sound of HyperFrames animations: the <audio>/<video> inside a composition
 * are read from its HTML and played by the editor's mixer as sources of the
 * animation's clip (preview), mixed by ffmpeg in the export, and drawn in the
 * clip's waveform. One real export (HyperFrames render + ffmpeg) checks that
 * the beep is heard at the right time and nothing before it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import {
  clipSoundGainAt,
  clipSounds,
  compositionTimeAt,
  compositionAudio,
  joinSoundPath,
  resolveSounds,
  soundGainAt,
  soundSourceTime,
  type CompositionSound,
} from "../src/core/composition-audio.js";
import { ffmpegPath, run } from "../src/core/ffmpeg.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { ProbeCache } from "../src/core/probe.js";
import { resolveTimeline, type SourceInfo } from "../src/core/timeline.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { render } from "../src/render/render.js";
import { parseProject } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ProjectSnapshot } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

const require = createRequire(import.meta.url);
// HyperFrames renders one at a time per user account (and the editor asks it not to wait):
// another test file rendering at the same moment must not fail this one.
process.env.HYPERFRAMES_RENDER_LOCK = "off";

const sound = (o: Partial<CompositionSound> = {}): CompositionSound => ({
  src: "beep.wav",
  kind: "audio",
  start: 1,
  duration: 2,
  mediaStart: 0,
  rate: 1,
  loop: false,
  length: 5,
  volume: 1,
  fadeIn: 0,
  fadeOut: 0,
  ...o,
});

describe("reading the sounds of a composition", () => {
  it("reads <audio> with the HyperFrames attributes", () => {
    const refs = compositionAudio(`<div data-composition-id="main" data-start="0" data-duration="5">
      <audio id="a" src="sons/bip.mp3" data-start="1.5" data-duration="2" data-media-start="0.25" data-volume="0.5" data-fade-in="0.2" data-fade-out="0.4"></audio>
    </div>`);
    expect(refs).toEqual([
      { src: "sons/bip.mp3", kind: "audio", start: 1.5, duration: 2, mediaStart: 0.25, rate: 1, loop: false, volume: 0.5, fadeIn: 0.2, fadeOut: 0.4 },
    ]);
  });

  it("follows HyperFrames' defaults and precedences", () => {
    const [a, b, c] = compositionAudio(`<div data-composition-id="m">
      <audio src="./a.wav"></audio>
      <audio src="b.wav" data-start="2" data-end="3.5" data-playback-start="1" data-media-start="9" data-volume="20" loop data-playback-rate="2x"></audio>
      <video data-start="0"><source src="https://x/y.mp4"><source src="clip.mp4"></video>
    </div>`);
    expect(a).toMatchObject({ src: "a.wav", start: 0, duration: null, volume: 1, mediaStart: 0 });
    // data-playback-start wins over data-media-start; gain capped at +12 dB; data-end gives the length.
    expect(b).toMatchObject({ start: 2, duration: 1.5, mediaStart: 1, loop: true, rate: 2 });
    expect(b!.volume).toBeCloseTo(3.981, 3);
    expect(c).toMatchObject({ src: "clip.mp4", kind: "video" });
  });

  it("skips muted videos, remote and outside files, inactive windows, scripts and comments", () => {
    const refs = compositionAudio(`<div data-composition-id="m">
      <video src="v.mp4" muted data-start="0"></video>
      <video src="v.mp4" data-has-audio="false"></video>
      <audio src="https://example.com/x.mp3"></audio>
      <audio src="../fora.mp3"></audio>
      <audio src="/abs.mp3"></audio>
      <audio src="z.mp3" data-duration="0"></audio>
      <!-- <audio src="comentario.mp3"></audio> -->
      <script>const s = '<audio src="script.mp3"></audio>';</script>
      <audio src="ok.mp3"></audio>
    </div>`);
    expect(refs.map((r) => r.src)).toEqual(["ok.mp3"]);
    expect(joinSoundPath("sub", "../a.mp3")).toBe("a.mp3");
    expect(joinSoundPath("", "a%20b.mp3")).toBe("a b.mp3");
    expect(joinSoundPath("", "../a.mp3")).toBeNull();
  });

  it("resolves starts that reference another element", () => {
    const [r] = compositionAudio(`<div data-composition-id="m">
      <div id="title" data-start="1" data-duration="2"></div>
      <audio src="s.mp3" data-start="title + 0.5"></audio>
    </div>`);
    expect(r!.start).toBe(3.5);
  });

  it("nested compositions shift and cut their sounds (inline and data-composition-src)", () => {
    const html = `<div data-composition-id="main" data-start="0" data-duration="10">
      <div data-composition-id="inner" data-start="2" data-duration="3" data-media-start="1">
        <audio src="a.mp3" data-start="1.5"></audio>
        <audio src="g.mp3" data-start="4" data-hf-media-start-basis="global"></audio>
      </div>
      <div data-composition-src="partes/intro.html" data-start="6" data-duration="2"></div>
    </div>`;
    const sub = `<template><div data-composition-id="intro" data-start="0" data-duration="4"><audio src="sons/x.wav" data-start="0.5"></audio></div></template>`;
    const refs = compositionAudio(html, { loadSub: (s) => (s === "partes/intro.html" ? sub : undefined) });
    expect(refs.map((r) => [r.src, r.start])).toEqual([
      ["a.mp3", 2.5],
      ["g.mp3", 4],
      ["partes/sons/x.wav", 6.5],
    ]);
    expect(refs[0]!.hosts).toEqual([{ start: 2, end: 5 }]);
    expect(refs[2]!.hosts).toEqual([{ start: 6, end: 8 }]);
    // The host cuts the sound to its window: the 10 s file sounds 2.5 → 5 only.
    const [a] = resolveSounds([refs[0]!], 10, () => 10);
    expect(a).toMatchObject({ start: 2.5, duration: 2.5, mediaStart: 0 });
  });

  it("windows: audio stops with its file, video and loops fill their slot, the composition ends everything", () => {
    const refs = compositionAudio(`<div data-composition-id="m">
      <audio src="a.wav" data-start="1"></audio>
      <audio src="a.wav" data-start="1" data-duration="9"></audio>
      <audio src="a.wav" data-start="1" data-duration="9" loop></audio>
      <audio src="a.wav" data-start="4" data-media-start="1"></audio>
      <audio src="mudo.wav" data-start="0"></audio>
    </div>`);
    const s = resolveSounds(refs, 6, (src) => (src === "a.wav" ? 2 : null));
    expect(s.map((x) => [x.start, x.duration])).toEqual([
      [1, 2],
      [1, 2],
      [1, 5],
      [4, 1],
    ]);
  });

  it("gain: data-volume × linear fades that meet inside short windows; looped media wraps", () => {
    const s = sound({ volume: 0.5, fadeIn: 1, fadeOut: 1, duration: 4 });
    expect(soundGainAt(s, 1.5)).toBeCloseTo(0.25);
    expect(soundGainAt(s, 3)).toBeCloseTo(0.5);
    expect(soundGainAt(s, 4.5)).toBeCloseTo(0.25);
    expect(soundGainAt(s, 0.5)).toBe(0);
    // 2 s of fades in a 1 s window: scaled to 0.5 + 0.5.
    expect(soundGainAt(sound({ duration: 1, fadeIn: 1, fadeOut: 1 }), 1.5)).toBeCloseTo(1);
    expect(soundSourceTime(sound({ loop: true, length: 2, mediaStart: 0.5, duration: 10 }), 1 + 2)).toBeCloseTo(0.5 + (2 % 1.5));
  });
});

describe("animation clip: trimming, moving and the clip's own sound settings", () => {
  const src: SourceInfo = { kind: "video", duration: 5, width: 100, height: 100, hasAudio: true, alpha: true, sounds: [sound({ start: 1, duration: 2 })] };
  const sources = new Map([["anim", src]]);
  const project = (clip: Record<string, unknown>) =>
    parseProject({
      format: { aspect: "16:9", width: 320, height: 240 },
      assets: [{ id: "anim", type: "hyperframes", path: "anim/index.html" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "A", asset: "anim", track: "v1", start: 10, ...clip }],
    });

  it("sounds keep their place in the animation when the clip moves or is trimmed", () => {
    let c = resolveTimeline(project({}), sources).clips[0]!;
    expect(clipSounds(c).map((x) => [x.start, x.end])).toEqual([[11, 13]]);
    // Trim the head by 1.5 s: the sound starts already playing, at 0.5 s into the file.
    c = resolveTimeline(project({ in: 1.5 }), sources).clips[0]!;
    expect(clipSounds(c).map((x) => [x.start, x.end])).toEqual([[10, 11.5]]);
    expect(soundSourceTime(clipSounds(c)[0]!.sound, 1.5)).toBeCloseTo(0.5);
    // Trim the tail before the sound: nothing left.
    c = resolveTimeline(project({ out: 0.8 }), sources).clips[0]!;
    expect(clipSounds(c)).toEqual([]);
  });

  it("the clip's volume, keyframes, fades and mute apply on top", () => {
    let c = resolveTimeline(project({ audio: { volume: 0.5, fadeIn: 2 } }), sources).clips[0]!;
    expect(clipSoundGainAt(c, src.sounds![0]!, 11.5)).toBeCloseTo(0.5 * 0.75);
    expect(c.audible).toBe(true);
    c = resolveTimeline(project({ audio: { muted: true } }), sources).clips[0]!;
    expect(c.audible).toBe(false);
  });

  it("the render plan mixes each sound with its delay, cut and gains", () => {
    const p = project({ in: 0.5, audio: { volume: 0.5 } });
    const tl = resolveTimeline(p, new Map([["anim", { ...src, sounds: [sound({ start: 1, duration: 2, volume: 0.8, fadeIn: 0.5 }), sound({ start: 2, duration: 1, rate: 2, mediaStart: 1 })] }]]));
    const plan = buildRenderPlan(p, tl, { inputFor: () => "anim.webm", output: "out.mp4", soundInput: (_id, i) => `/abs/s${i}.wav` });
    // Sound 0 plays 10.5 → 12.5 on the timeline from the file's start; sound 1 from 11.5 at double speed.
    expect(plan.args.join(" ")).toContain("-ss 0 -t 2 -i /abs/s0.wav");
    expect(plan.args.join(" ")).toContain("-ss 1 -t 2 -i /abs/s1.wav");
    expect(plan.filterGraph).toMatch(/\[1:a\][^\n]*volume='0\.5\*0\.8\*clip\(\(\(t\+10\.5\)-10\.5\)\/0\.5,0,1\)':eval=frame,adelay=delays=10500:all=1\[a0\]/);
    expect(plan.filterGraph).toMatch(/\[2:a\][^\n]*atempo=2,volume=0\.5,adelay=delays=11500:all=1\[a1\]/);
    expect(plan.filterGraph).not.toContain("[0:a]");
    expect(plan.filterGraph).toContain("amix=inputs=3");
    // A range render only takes what falls inside it.
    const part = buildRenderPlan(p, tl, { inputFor: () => "anim.webm", output: "out.mp4", soundInput: (_id, i) => `/abs/s${i}.wav`, range: { start: 11, end: 12 } });
    expect(part.args.join(" ")).toContain("-ss 0.5 -t 1 -i /abs/s0.wav");
    expect(part.args.join(" ")).toContain("-ss 1 -t 1 -i /abs/s1.wav");
    expect(part.filterGraph).toContain("adelay=delays=500:all=1[a1]");
    // A missing file is left out with a warning.
    const miss = buildRenderPlan(p, tl, { inputFor: () => "anim.webm", output: "out.mp4" });
    expect(miss.warnings.join("\n")).toMatch(/sound "beep.wav" of the animation not found/);
  });

  it("the clip's speed retimes the animation's sounds: place, length, tempo and fades", () => {
    const p = project({ speed: 2, audio: {} });
    const tl = resolveTimeline(p, new Map([["anim", { ...src, sounds: [sound({ start: 1, duration: 2, fadeIn: 0.5 })] }]]));
    const c = tl.clips[0]!;
    // 5 s of animation in 2.5 s; the sound (1–3 s of the animation) sounds at 10.5–11.5.
    expect(c.duration).toBeCloseTo(2.5);
    expect(clipSounds(c).map((x) => [x.start, x.end])).toEqual([[10.5, 11.5]]);
    expect(compositionTimeAt(c, 11)).toBeCloseTo(2);
    const plan = buildRenderPlan(p, tl, { inputFor: () => "anim.webm", output: "out.mp4", soundInput: (_id, i) => `/abs/s${i}.wav` });
    expect(plan.args.join(" ")).toContain("-ss 0 -t 2 -i /abs/s0.wav");
    // atempo 2 and the 0.5 s fade in lasting 0.25 s on the timeline.
    expect(plan.filterGraph).toMatch(/\[1:a\][^\n]*atempo=2,volume='1\*clip\(\(\(t\+10\.5\)-10\.5\)\/0\.25,0,1\)'/);
    // The picture is retimed like a video.
    expect(plan.filterGraph).toContain("setpts=(PTS-0.0001/TB)/2,fps=30:start_time=0:round=up");
  });
});

/** RMS level (dB) of each 0.1 s of a file's audio. */
async function levels(file: string): Promise<number[]> {
  const out: number[] = [];
  await new Promise<void>((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", "-i", file, "-af", "aresample=48000,asetnsamples=4800,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-", "-f", "null", "-"]);
    let txt = "";
    p.stdout.on("data", (d: Buffer) => (txt += d.toString()));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code}`));
      for (const m of txt.matchAll(/RMS_level=(-?[\d.]+|-inf)/g)) out.push(m[1] === "-inf" ? -200 : Number(m[1]));
      resolve();
    });
  });
  return out;
}

describe("animation with sound (real render, server and preview)", () => {
  let dir: string;
  let file: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];
  const snap = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;

  beforeAll(async () => {
    dir = await freshDir("composition-audio");
    const anim = path.join(dir, "animacoes", "bip");
    await mkdir(path.join(anim, "sons"), { recursive: true });
    await copyFile(require.resolve("gsap/dist/gsap.min.js"), path.join(anim, "gsap.min.js"));
    await run(ffmpegPath(), ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-ac", "2", path.join(anim, "sons", "bip.wav")]);
    await writeFile(
      path.join(anim, "index.html"),
      `<!doctype html><html><head><meta charset="UTF-8"/><script src="gsap.min.js"></script>
<style>html,body{margin:0;width:320px;height:240px;overflow:hidden;background:transparent}#box{position:absolute;left:10px;top:10px;width:100px;height:100px;background:#ff0000}</style></head>
<body><div id="root" data-composition-id="main" data-start="0" data-duration="3" data-width="320" data-height="240">
<div id="box"></div>
<audio id="bip" src="sons/bip.wav" data-start="1" data-volume="1"></audio>
<script>window.__timelines=window.__timelines||{};var tl=gsap.timeline({paused:true});tl.from("#box",{x:-100,duration:0.5});tl.set({},{},3);window.__timelines["main"]=tl;</script>
</div></body></html>`,
    );
    file = path.join(dir, "Som.chris");
    // The animation starts at 1 s with its first 0.5 s trimmed: the beep (1 s into it) plays 1.5 → 2.5.
    await saveProject(file, {
      format: { aspect: "16:9", width: 320, height: 240 },
      assets: [{ id: "bip", type: "hyperframes", path: path.join("animacoes", "bip", "index.html") }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "A", asset: "bip", track: "v1", start: 1, in: 0.5 }],
      duration: 4,
    });
  });

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  it("the export has the beep at the right time and silence before it", async () => {
    const lp = await loadProject(file);
    const out = path.join(dir, "out", "som.mp4");
    const r = await render(lp, { output: out, probeCache: new ProbeCache() });
    expect(r.warnings.filter((w) => /sound/.test(w))).toEqual([]);
    const db = await levels(out);
    const at = (t: number) => db[Math.round(t * 10)]!;
    for (const t of [0.2, 0.6, 1.0, 1.3]) expect(at(t), `silence at ${t}s`).toBeLessThan(-60);
    for (const t of [1.6, 2.0, 2.3]) expect(at(t), `beep at ${t}s`).toBeGreaterThan(-40);
    for (const t of [2.7, 3.2]) expect(at(t), `silence at ${t}s`).toBeLessThan(-60);
  });

  it("the server describes the sounds, serves their files and draws them in the waveform", async () => {
    srv = await startServer({ projectFile: file, port: 0, log: false });
    const s = await snap();
    const m = s.media.bip!;
    expect(m.hasAudio).toBe(true);
    expect(m.sounds).toHaveLength(1);
    expect(m.sounds![0]).toMatchObject({ src: "sons/bip.wav", start: 1, mediaStart: 0, volume: 1 });
    expect(m.sounds![0]!.duration).toBeCloseTo(1, 2);
    expect(JSON.stringify(m.sounds)).not.toContain(dir);
    const res = await fetch(srv.url + m.sounds![0]!.url!);
    expect(res.status).toBe(200);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    expect((await fetch(srv.url + "/media/bip/sound/7")).status).toBe(404);
    // Waveform in composition time: silent before 1 s, loud during the beep.
    const w = (await (await fetch(srv.url + "/api/waveform/bip")).json()) as { rate: number; peaks: string };
    const peaks = Buffer.from(w.peaks, "base64");
    expect(peaks[Math.round(0.5 * w.rate)]).toBeLessThan(10);
    expect(peaks[Math.round(1.5 * w.rate)]).toBeGreaterThan(50);
  });

  it("the preview plays the sound as a source of the clip, in step with the clock", async () => {
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
    page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
    const audio = page.locator('#media audio[data-sound="A#0"]');
    // After the beep: nothing loaded. Shortly before it: loaded and waiting at its start.
    await page.evaluate(() => window.chrisCut.engine.seek(3.5));
    await page.waitForTimeout(200);
    expect(await audio.count()).toBe(0);
    await page.evaluate(() => window.chrisCut.engine.seek(0.5));
    await expect.poll(() => audio.count()).toBe(1);
    expect(await audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeCloseTo(0, 2);
    // Paused at 2 s: the element is there, half a second into the beep.
    await page.evaluate(() => window.chrisCut.engine.seek(2));
    await expect.poll(() => audio.count()).toBe(1);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime), { timeout: 5000 }).toBeCloseTo(0.5, 1);
    expect(await audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
    // Muting the clip silences it (the clip is no longer audible: the source goes away).
    await page.evaluate(() => {
      const p = structuredClone(window.chrisCut.store.project);
      p.clips[0].audio.muted = true;
      window.chrisCut.store.apply(p);
    });
    await expect.poll(() => audio.count()).toBe(0);
    await page.evaluate(() => {
      const p = structuredClone(window.chrisCut.store.project);
      p.clips[0].audio.muted = false;
      p.clips[0].audio.volume = 0.5;
      window.chrisCut.store.apply(p);
    });
    // Playing: it plays, at the clip's volume.
    await page.evaluate(() => {
      window.chrisCut.engine.seek(1.4);
      window.chrisCut.engine.play();
    });
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused && el.currentTime > 0.1), { timeout: 5000 }).toBe(true);
    expect(await audio.evaluate((el: HTMLAudioElement) => el.volume)).toBeCloseTo(0.5, 2);
    expect(errors).toEqual([]);
  });

  it("at 2× the export and the preview play the beep twice as fast, at its new place", async () => {
    // Speed 2: the beep (1–2 s into the animation, 0.5 s trimmed) now sounds at 1.25 → 1.75.
    const lp = await loadProject(file);
    lp.project.clips[0]!.speed = 2;
    lp.project.clips[0]!.audio.volume = 1;
    lp.project.clips[0]!.audio.muted = false;
    const fast = path.join(dir, "Som2x.chris");
    await saveProject(fast, lp.project);
    const out = path.join(dir, "out", "som-2x.mp4");
    await render(await loadProject(fast), { output: out, probeCache: new ProbeCache() });
    const db = await levels(out);
    const at = (t: number) => db[Math.round(t * 10)]!;
    for (const t of [0.6, 1.1]) expect(at(t), `silence at ${t}s`).toBeLessThan(-60);
    for (const t of [1.4, 1.6]) expect(at(t), `beep at ${t}s`).toBeGreaterThan(-40);
    for (const t of [1.9, 2.3]) expect(at(t), `silence at ${t}s`).toBeLessThan(-60);

    // Preview: the same source, sought through the speed and played at 2×.
    await page.evaluate(() => {
      window.chrisCut.engine.pause();
      const p = structuredClone(window.chrisCut.store.project);
      p.clips[0].speed = 2;
      window.chrisCut.store.apply(p);
      window.chrisCut.engine.seek(1.5);
    });
    const audio = page.locator('#media audio[data-sound="A#0"]');
    await expect.poll(() => audio.count()).toBe(1);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime), { timeout: 5000 }).toBeCloseTo(0.5, 1);
    await page.evaluate(() => {
      window.chrisCut.engine.seek(1.2);
      window.chrisCut.engine.play();
    });
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused && el.currentTime > 0.05), { timeout: 5000 }).toBe(true);
    expect(await audio.evaluate((el: HTMLAudioElement) => el.playbackRate)).toBeGreaterThan(1.8);
    await page.evaluate(() => window.chrisCut.engine.pause());
    expect(errors).toEqual([]);
  });
});
