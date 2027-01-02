/**
 * Volume: "Standard volume" of the render (the finished mix at -14 LUFS, one
 * gain, peaks limited) and "Level volume" of a clip (one gain from a
 * measurement of its file). The rules are pure (src/core/loudness.ts); the
 * renders, the measurements and the assistant's tool are real (ffmpeg).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { dbToFactor, applyLevel, gainLabel, LEVEL_TARGET, levelGain, LOUDNESS_TARGET, masterGain, MAX_MASTER_BOOST, parseEbur128, PEAK_CEILING, removeLevel, type LoudnessMeasure } from "../src/core/loudness.js";
import { levelFactor } from "../src/core/animation.js";
import { loadProject } from "../src/core/project-io.js";
import { probe } from "../src/core/probe.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { render } from "../src/render/render.js";
import { ProjectSchema, type Project } from "../src/schema/project.js";
import { LOUDNESS_DIR, measureLoudness } from "../src/server/loudness.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";
import { toolCaller } from "./tool-caller.js";

let dir: string;

/** A 6 s video with a steady tone at `volume` (linear; the tone itself peaks at -18 dBFS). */
async function tone(name: string, volume: number, extra = ""): Promise<string> {
  const file = path.join(dir, name);
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x336699:s=160x90:r=30:d=6",
    "-f", "lavfi", "-i", "sine=f=440:d=6:sample_rate=48000",
    "-af", `volume=${volume}${extra}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-shortest",
    file,
  ]);
  return file;
}

async function projectFile(name: string, clips: unknown[], assets: unknown[]): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, JSON.stringify({ format: { aspect: "16:9", width: 160, height: 90, fps: 30 }, assets, tracks: [{ id: "v1" }, { id: "v2" }], clips }));
  return file;
}

beforeAll(async () => {
  dir = await freshDir("loudness");
  await tone("quiet.mp4", 0.25);
  await tone("soft.mp4", 0.7);
  await tone("loud.mp4", 4);
});

describe("the rules", () => {
  it("reads ffmpeg's summary, the last one of a log", () => {
    const log = "x\n  Integrated loudness:\n    I:         -30.0 LUFS\n  True peak:\n    Peak:       -9.0 dBFS\nmore\n[Parsed_ebur128_1 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         -23.4 LUFS\n    Threshold: -33.4 LUFS\n\n  Loudness range:\n    LRA:         2.0 LU\n\n  True peak:\n    Peak:       -5.1 dBFS\n";
    expect(parseEbur128(log)).toEqual({ lufs: -23.4, peak: -5.1 });
    expect(parseEbur128("nothing here")).toBeNull();
    // Silence: ebur128's floor, and a peak of -inf.
    expect(parseEbur128("Integrated loudness:\n    I:         -70.0 LUFS\n  True peak:\n    Peak:        -inf dBFS\n")).toEqual({ lufs: null, peak: null });
  });

  it("one gain for a finished mix, a limiter only when a peak would pass the ceiling", () => {
    expect(masterGain({ lufs: -24, peak: -12 })).toEqual({ gain: 10, limit: false });
    expect(masterGain({ lufs: -24, peak: -6 })).toEqual({ gain: 10, limit: true });
    expect(masterGain({ lufs: -9, peak: -0.2 })).toEqual({ gain: -5, limit: false });
    // Peak unknown: limited whenever the sound goes up.
    expect(masterGain({ lufs: -20, peak: null })).toEqual({ gain: 6, limit: true });
    // Silence and near-silence are left alone; the gain has a limit.
    expect(masterGain({ lufs: null, peak: null })).toEqual({ gain: 0, limit: false });
    expect(masterGain({ lufs: -62, peak: -40 })).toEqual({ gain: 0, limit: false });
    // A mix far too quiet goes up only so much (its noise would come up with it) and says it stopped short.
    expect(masterGain({ lufs: -45, peak: -30 })).toEqual({ gain: MAX_MASTER_BOOST, limit: false, capped: true });
    expect(masterGain({ lufs: LOUDNESS_TARGET - MAX_MASTER_BOOST, peak: -20 })).toEqual({ gain: MAX_MASTER_BOOST, limit: false });
    expect(masterGain({ lufs: 12, peak: 0 }).gain).toBe(-24);
    expect(masterGain({ lufs: -20, peak: -10 }, -16)).toEqual({ gain: 4, limit: false });
  });

  it("a clip's level never clips: the gain stops at the file's loudest peak", () => {
    expect(levelGain({ lufs: -26, peak: -14 })).toBe(10);
    expect(levelGain({ lufs: -26, peak: -6 })).toBe(5); // up to the ceiling only
    expect(levelGain({ lufs: -8, peak: -0.1 })).toBe(-8);
    expect(levelGain({ lufs: -26, peak: 0 })).toBe(0);
    expect(levelGain({ lufs: null, peak: null })).toBe(0);
    expect(PEAK_CEILING).toBe(-1);
    expect(LEVEL_TARGET).toBeLessThan(LOUDNESS_TARGET);
    expect(gainLabel(5.8)).toBe("+5.8 dB");
    expect(gainLabel(-3)).toBe("−3.0 dB");
    expect(dbToFactor(20)).toBeCloseTo(10, 6);
  });

  it("levels the clips asked for, each with its file's gain, and takes it away", () => {
    const p: Project = ProjectSchema.parse({
      format: { aspect: "16:9", width: 160, height: 90, fps: 30 },
      assets: [
        { id: "a", type: "video", path: "a.mp4" },
        { id: "b", type: "audio", path: "b.wav" },
        { id: "img", type: "image", path: "i.png" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "a", track: "v1", start: 0, in: 0, out: 2 },
        { id: "c2", asset: "a", track: "v1", start: 2, in: 3, out: 5 },
        { id: "c3", asset: "b", track: "v1", start: 4, in: 0, out: 2, audio: { muted: true } },
        { id: "c4", asset: "img", track: "v1", start: 6, duration: 2 },
        { id: "c5", asset: "b", track: "v1", start: 8, in: 0, out: 2 },
      ],
    });
    const measures: Record<string, LoudnessMeasure> = { a: { lufs: -26, peak: -14 }, b: { lufs: null, peak: null } };
    const r = applyLevel(p, ["c1", "c2", "c3", "c4", "c5"], measures);
    expect(r.levelled).toEqual([
      { clip: "c1", gain: 10, lufs: -26 },
      { clip: "c2", gain: 10, lufs: -26 },
    ]);
    // Muted, a picture, a silent file: left as they are.
    expect(r.skipped).toEqual(["c3", "c4", "c5"]);
    expect(r.project.clips.map((c) => c.audio.level?.gain)).toEqual([10, 10, undefined, undefined, undefined]);
    expect(ProjectSchema.parse(r.project).clips[0].audio.level).toEqual({ gain: 10, lufs: -26 });
    expect(levelFactor(r.project.clips[0])).toBeCloseTo(dbToFactor(10), 6);
    expect(levelFactor(p.clips[0])).toBe(1);
    // The same again changes nothing (no undo step for it).
    expect(applyLevel(r.project, ["c1", "c2"], measures).project).toBe(r.project);
    const off = removeLevel(r.project, ["c1"]);
    expect(off.clips.map((c) => c.audio.level?.gain)).toEqual([undefined, 10, undefined, undefined, undefined]);
    expect(removeLevel(off, ["c1", "c3"])).toBe(off);
  });
});

describe("the render", () => {
  const assets = [
    { id: "quiet", type: "video", path: "quiet.mp4" },
    { id: "loud", type: "video", path: "loud.mp4" },
  ];

  it("measures a file: loudness and peak", async () => {
    const quiet = await measureLoudness(path.join(dir, "quiet.mp4"));
    const loud = await measureLoudness(path.join(dir, "loud.mp4"));
    // The same tone, 24 dB apart (×16).
    expect(quiet.lufs).not.toBeNull();
    expect(loud.lufs! - quiet.lufs!).toBeGreaterThan(22);
    expect(loud.lufs! - quiet.lufs!).toBeLessThan(26);
    expect(quiet.peak!).toBeLessThan(-25);
  });

  it("measuring with progress reports how far it is, up to the end, and measures the same", async () => {
    const file = path.join(dir, "quiet.mp4");
    const seen: number[] = [];
    const m = await measureLoudness(file, undefined, (f) => seen.push(f), (await probe(file)).duration);
    expect(m).toEqual(await measureLoudness(file));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)).toBe(1);
    expect(seen.every((f, i) => f >= 0 && f <= 1 && (i === 0 || f >= seen[i - 1]))).toBe(true);
  });

  it("Standard volume: the finished video measures the target, in one run and in pieces alike", async () => {
    const lp = await loadProject(await projectFile("standard.chris", [{ id: "c1", asset: "soft", track: "v1", start: 0, in: 0, out: 6 }], [{ id: "soft", type: "video", path: "soft.mp4" }]));
    const plain = await render(lp, { output: path.join(dir, "plain.mp4"), encoder: "libx264", pieces: false });
    expect(plain.loudness).toBeUndefined();
    const before = await measureLoudness(plain.output);
    const results = [];
    for (const [name, pieces] of [["one", false], ["pieces", { atOnce: 2, maxSeconds: 2 }]] as const) {
      const r = await render(lp, { output: path.join(dir, `standard-${name}.mp4`), encoder: "libx264", pieces, loudness: LOUDNESS_TARGET });
      expect(r.loudness!.target).toBe(LOUDNESS_TARGET);
      expect(Math.abs(r.loudness!.measured! - before.lufs!)).toBeLessThan(1);
      expect(r.loudness!.gain).toBeCloseTo(LOUDNESS_TARGET - r.loudness!.measured!, 1);
      // What the render says the sound ended at is what the file measures.
      const after = await measureLoudness(r.output);
      expect(Math.abs(after.lufs! - LOUDNESS_TARGET)).toBeLessThan(0.7);
      expect(Math.abs(r.loudness!.final! - LOUDNESS_TARGET)).toBeLessThan(0.3);
      results.push(r.loudness);
    }
    expect(results[0]).toEqual(results[1]);
  }, 180_000);

  it("Standard volume raises a very quiet mix only so far, and the result says it stopped short", async () => {
    const lp = await loadProject(await projectFile("far.chris", [{ id: "c1", asset: "quiet", track: "v1", start: 0, in: 0, out: 6 }], assets));
    const before = await measureLoudness(path.join(dir, "quiet.mp4"));
    expect(LOUDNESS_TARGET - before.lufs!).toBeGreaterThan(MAX_MASTER_BOOST + 2);
    const r = await render(lp, { output: path.join(dir, "far-out.mp4"), encoder: "libx264", pieces: false, loudness: LOUDNESS_TARGET });
    expect(r.loudness).toMatchObject({ gain: MAX_MASTER_BOOST, capped: true });
    // The file is that much louder, still under the target, and the render says what it measures.
    const after = await measureLoudness(r.output);
    expect(Math.abs(after.lufs! - (before.lufs! + MAX_MASTER_BOOST))).toBeLessThan(0.7);
    expect(after.lufs!).toBeLessThan(LOUDNESS_TARGET - 2);
    expect(Math.abs(r.loudness!.final! - after.lufs!)).toBeLessThan(0.5);
  }, 120_000);

  it("Standard volume holds the peaks under the ceiling when the gain would clip them", async () => {
    // A quiet tone with a short burst 30 dB over it every second: little loudness, high peaks.
    await tone("peaks.mp4", 0.2, ",volume='if(lt(mod(t,1),0.01),30,1)':eval=frame");
    const m = await measureLoudness(path.join(dir, "peaks.mp4"));
    expect(masterGain(m).limit).toBe(true);
    const lp = await loadProject(await projectFile("peaks.chris", [{ id: "c1", asset: "peaks", track: "v1", start: 0, in: 0, out: 6 }], [{ id: "peaks", type: "video", path: "peaks.mp4" }]));
    const r = await render(lp, { output: path.join(dir, "peaks-out.mp4"), encoder: "libx264", pieces: false, loudness: LOUDNESS_TARGET });
    expect(r.loudness!.gain).toBeGreaterThan(3);
    const after = await measureLoudness(r.output);
    // Louder than it was, and no peak above full scale (the encoder moves a peak a little).
    expect(after.lufs!).toBeGreaterThan(m.lufs! + 0.5);
    expect(after.peak!).toBeLessThan(0.5);
    // Without the limiter the same gain would have put the bursts over full scale.
    expect(m.peak! + r.loudness!.gain).toBeGreaterThan(1);
    // The limiter took loudness away: the render says what the sound really ended at.
    expect(Math.abs(r.loudness!.final! - after.lufs!)).toBeLessThan(0.7);
  }, 180_000);

  it("Standard volume leaves silence alone, and stills never measure", async () => {
    await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x993366:s=160x90:r=30:d=2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(dir, "mute.mp4")]);
    const lp = await loadProject(await projectFile("mute.chris", [{ id: "c1", asset: "mute", track: "v1", start: 0, in: 0, out: 2 }], [{ id: "mute", type: "video", path: "mute.mp4" }]));
    const r = await render(lp, { output: path.join(dir, "mute-out.mp4"), encoder: "libx264", pieces: false, loudness: LOUDNESS_TARGET });
    expect(r.loudness).toEqual({ target: LOUDNESS_TARGET, measured: null, gain: 0, final: null });
    expect(existsSync(r.output)).toBe(true);
    const still = await render(lp, { output: path.join(dir, "mute.png"), still: true, range: { start: 0, end: 1 }, loudness: LOUDNESS_TARGET });
    expect(still.loudness).toBeUndefined();
  }, 120_000);

  it("Level volume: a levelled clip renders that many dB louder, on top of its volume", async () => {
    const clip = (level?: { gain: number }) => [{ id: "c1", asset: "quiet", track: "v1", start: 0, in: 0, out: 6, audio: { volume: 0.5, ...(level ? { level } : {}) } }];
    const a = await render(await loadProject(await projectFile("level-off.chris", clip(), assets)), { output: path.join(dir, "level-off.mp4"), encoder: "libx264", pieces: false });
    const b = await render(await loadProject(await projectFile("level-on.chris", clip({ gain: 9 }), assets)), { output: path.join(dir, "level-on.mp4"), encoder: "libx264", pieces: false });
    const la = await measureLoudness(a.output);
    const lb = await measureLoudness(b.output);
    expect(lb.lufs! - la.lufs!).toBeGreaterThan(8.5);
    expect(lb.lufs! - la.lufs!).toBeLessThan(9.5);
  }, 120_000);
});

describe("the server and the assistant", () => {
  let srv: RunningServer;
  const tools = toolCaller();
  let measured = 0;
  const api = async <T>(method: string, url: string, body?: unknown) => {
    const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as T };
  };
  const project = async () => (await api<{ project: Project }>("GET", "/api/project")).json.project;

  beforeAll(async () => {
    const file = await projectFile(
      "Server.chris",
      [
        { id: "q1", asset: "quiet", track: "v1", start: 0, in: 0, out: 2 },
        { id: "q2", asset: "quiet", track: "v1", start: 2, in: 3, out: 5 },
        { id: "l1", asset: "loud", track: "v1", start: 4, in: 0, out: 2 },
        { id: "music", asset: "loud", track: "v2", start: 0, in: 0, out: 6, audio: { duck: {} } },
      ],
      [
        { id: "quiet", type: "video", path: "quiet.mp4" },
        { id: "loud", type: "video", path: "loud.mp4" },
      ],
    );
    srv = await startServer({
      projectFile: file,
      port: 0,
      log: false,
      renderHyperframes: false,
      encoderProbe: async () => false,
      agentQuery: tools.query,
      loudnessOf: async (f, signal) => (measured++, measureLoudness(f, signal)),
    });
    await tools.start(srv.url);
  }, 120_000);

  afterAll(async () => {
    await srv?.close();
  });

  it("measures a file once and keeps it in the project's cache", async () => {
    const a = await api<LoudnessMeasure>("GET", "/api/loudness/quiet");
    expect(a.status).toBe(200);
    expect(a.json.lufs!).toBeLessThan(-25);
    expect(measured).toBe(1);
    const b = await api<LoudnessMeasure>("GET", "/api/loudness/quiet");
    expect(b.json).toEqual(a.json);
    expect(measured).toBe(1);
    expect(existsSync(path.join(dir, CACHE_DIR, LOUDNESS_DIR))).toBe(true);
    expect((await api("GET", "/api/loudness/nope")).status).toBe(404);
  });

  it("level_volume levels every voice clip in one undo step and leaves the ducked music alone", async () => {
    expect(await tools.tools()).toContain("level_volume");
    const r = await tools.json<{ levelled: { clip: string; gain: number; lufs: number }[]; skipped?: string[] }>("level_volume");
    expect(r.levelled.map((x) => x.clip)).toEqual(["q1", "q2", "l1"]);
    const p = await project();
    const gain = (id: string) => p.clips.find((c) => c.id === id)!.audio.level?.gain;
    // The quiet file goes up, the loud one down; both clips of a file get the same gain.
    expect(gain("q1")).toBeGreaterThan(5);
    expect(gain("q2")).toBe(gain("q1"));
    expect(gain("l1")).toBeLessThan(0);
    expect(gain("music")).toBeUndefined();
    // Each file was measured once in all (the quiet one came from the cache).
    expect(measured).toBe(2);
    // Off for one clip; an unknown clip is refused and changes nothing.
    await tools.json("level_volume", { clips: ["q2"], off: true });
    expect((await project()).clips.find((c) => c.id === "q2")!.audio.level).toBeUndefined();
    const bad = await tools.call("level_volume", { clips: ["nope"] });
    expect(bad.isError).toBe(true);
    expect(tools.prompt()).toContain("Even and standard volume");
  });

  it("a final render through the API uses the standard volume unless told not to; a draft never", async () => {
    const run = async (body: Record<string, unknown>) => {
      const job = (await api<{ id: string }>("POST", "/api/render", body)).json;
      for (;;) {
        const j = (await api<{ status: string; result?: { loudness?: { target: number } }; error?: string }>("GET", `/api/jobs/${job.id}`)).json;
        if (j.status === "done") return j.result!;
        if (j.status === "error" || j.status === "canceled") throw new Error(j.error ?? j.status);
        await new Promise((res) => setTimeout(res, 100));
      }
    };
    expect((await run({ output: path.join(dir, "api-final.mp4") })).loudness?.target).toBe(LOUDNESS_TARGET);
    expect((await run({ output: path.join(dir, "api-off.mp4"), loudness: false })).loudness).toBeUndefined();
    expect((await run({ draft: true, output: path.join(dir, "api-draft.mp4"), loudness: true })).loudness).toBeUndefined();
  }, 240_000);
});
