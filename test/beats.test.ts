/**
 * Beats of a music file: the pure tracker (src/core/beats.ts) on synthesized
 * rhythms of known tempo, and the assistant's `find_beats` tool
 * (src/server/beats.ts) on WAV files decoded by ffmpeg.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { BEAT_MIN_CONFIDENCE, beatsOnTimeline, findBeats } from "../src/core/beats.js";
import { probe, type MediaInfo } from "../src/core/probe.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { beatsExtension, MAX_BEATS } from "../src/server/beats.js";
import type { ToolResult } from "../src/server/chat-extensions.js";
import { t } from "../src/i18n/index.js";
import { freshDir } from "./helpers.js";

const SR = 16000;

/** A seeded generator: the same sound on every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

interface Rhythm {
  bpm: number;
  seconds: number;
  /** Time of the first beat (s). */
  offset: number;
  /** "click": a metronome. "kit": a kick on every beat, a hi-hat between beats, a bass note on the first beat of each bar. */
  kind: "click" | "kit";
  /** White noise under everything (amplitude). */
  noise: number;
  /** Each beat played up to this much early or late (s): a human drummer. */
  jitter?: number;
}

/** A rhythm of known tempo and the exact time of each beat. */
function rhythm(o: Rhythm): { pcm: Float32Array; times: number[] } {
  const r = rng(Math.round(o.bpm * 100) + o.kind.length);
  const pcm = new Float32Array(Math.round(o.seconds * SR));
  const period = 60 / o.bpm;
  const times: number[] = [];
  for (let k = 0; o.offset + k * period < o.seconds - 0.5; k++) {
    const at = o.offset + k * period + (o.jitter ? (r() * 2 - 1) * o.jitter : 0);
    times.push(at);
    const s0 = Math.round(at * SR);
    if (o.kind === "click") {
      for (let i = 0; i < 80; i++) pcm[s0 + i] += (r() * 2 - 1) * 0.8 * Math.exp(-i / 20);
      continue;
    }
    for (let i = 0; i < 0.15 * SR; i++) {
      const tt = i / SR;
      pcm[s0 + i] += 0.6 * Math.sin(2 * Math.PI * (50 + 100 * Math.exp(-tt * 30)) * tt) * Math.exp(-tt * 25);
    }
    if (k % 4 === 0)
      for (let i = 0; i < 0.4 * SR && s0 + i < pcm.length; i++) {
        const tt = i / SR;
        pcm[s0 + i] += 0.5 * Math.sin(2 * Math.PI * 55 * tt) * Math.exp(-tt * 6);
      }
    const hat = Math.round((at + period / 2) * SR);
    for (let i = 0; i < 0.03 * SR && hat + i < pcm.length; i++) pcm[hat + i] += (r() * 2 - 1) * 0.25 * Math.exp(-i / 120);
  }
  for (let i = 0; i < pcm.length; i++) pcm[i] += (r() * 2 - 1) * o.noise;
  return { pcm, times };
}

/** How many of the true beats have a found beat within `tol` seconds, and how many found beats are on none. */
function match(found: number[], truth: number[], tol = 0.04): { hit: number; stray: number } {
  const near = (x: number, list: number[]) => list.some((y) => Math.abs(x - y) <= tol);
  return { hit: truth.filter((x) => near(x, found)).length, stray: found.filter((x) => !near(x, truth)).length };
}

/** A mono 16-bit WAV file. */
async function writeWav(file: string, pcm: Float32Array): Promise<void> {
  const data = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(SR, 24);
  head.writeUInt32LE(SR * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  await writeFile(file, Buffer.concat([head, data]));
}

describe("beats from the sound (pure)", () => {
  it.each([
    { bpm: 90, kind: "click", noise: 0.02 },
    { bpm: 120, kind: "click", noise: 0.05 },
    { bpm: 128, kind: "kit", noise: 0.03 },
    { bpm: 90, kind: "kit", noise: 0.05 },
    { bpm: 120, kind: "kit", noise: 0.02 },
    { bpm: 140, kind: "kit", noise: 0.02 },
  ] as const)("$bpm BPM ($kind, noise $noise): the tempo within 2 % and the beats within 40 ms", ({ bpm, kind, noise }) => {
    const { pcm, times } = rhythm({ bpm, seconds: 30, offset: 0.37, kind, noise });
    const r = findBeats(pcm, SR);
    expect(Math.abs(r.bpm - bpm) / bpm).toBeLessThan(0.02);
    expect(r.confidence).toBeGreaterThan(0.6);
    const m = match(r.beats, times);
    expect(m.hit).toBeGreaterThanOrEqual(Math.ceil(times.length * 0.95));
    expect(m.stray).toBeLessThanOrEqual(2);
    // On the beat, not between beats: the kick wins over the off-beat hi-hat.
    expect(r.beats.length).toBeGreaterThanOrEqual(times.length - 2);
    expect(r.beats.length).toBeLessThanOrEqual(times.length + 2);
  });

  it("follows a drummer: beats a little early or late, the tempo still right", () => {
    const { pcm, times } = rhythm({ bpm: 104, seconds: 40, offset: 0.2, kind: "kit", noise: 0.03, jitter: 0.012 });
    const r = findBeats(pcm, SR);
    expect(Math.abs(r.bpm - 104) / 104).toBeLessThan(0.02);
    expect(match(r.beats, times).hit).toBeGreaterThanOrEqual(Math.ceil(times.length * 0.9));
  });

  it("clicks buried in noise: still found, with less confidence", () => {
    const { pcm, times } = rhythm({ bpm: 100, seconds: 30, offset: 0.37, kind: "click", noise: 0.1 });
    const r = findBeats(pcm, SR);
    expect(Math.abs(r.bpm - 100) / 100).toBeLessThan(0.02);
    expect(r.confidence).toBeGreaterThan(BEAT_MIN_CONFIDENCE);
    expect(r.confidence).toBeLessThan(0.9);
    expect(match(r.beats, times).hit).toBeGreaterThanOrEqual(Math.ceil(times.length * 0.9));
  });

  it("guesses the bar's first beat from the bass, and does not guess for a metronome", () => {
    const kit = rhythm({ bpm: 120, seconds: 30, offset: 0.37, kind: "kit", noise: 0.02 });
    const r = findBeats(kit.pcm, SR);
    expect(r.downbeat).toBeDefined();
    // The bass note is on beats 0, 4, 8… of the rhythm.
    const first = r.beats[r.downbeat!];
    const index = kit.times.findIndex((x) => Math.abs(x - first) <= 0.04);
    expect(index % 4).toBe(0);
    expect(findBeats(rhythm({ bpm: 120, seconds: 30, offset: 0.37, kind: "click", noise: 0.05 }).pcm, SR).downbeat).toBeUndefined();
  });

  it("double time is read as the tempo nearest 120 BPM (a documented limit)", () => {
    const { pcm } = rhythm({ bpm: 174, seconds: 30, offset: 0.37, kind: "kit", noise: 0.02 });
    expect(findBeats(pcm, SR).bpm).toBeCloseTo(87, 0);
  });

  it("a sound without rhythm gives low confidence, not a tempo to trust", () => {
    const r = rng(7);
    const noise = new Float32Array(30 * SR);
    for (let i = 0; i < noise.length; i++) noise[i] = (r() * 2 - 1) * 0.3;
    expect(findBeats(noise, SR).confidence).toBeLessThan(BEAT_MIN_CONFIDENCE);

    // A held note with a slow tremolo.
    const tone = new Float32Array(30 * SR);
    for (let i = 0; i < tone.length; i++) tone[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / SR) * (1 + 0.3 * Math.sin((2 * Math.PI * 0.13 * i) / SR));
    expect(findBeats(tone, SR)).toEqual({ bpm: 0, confidence: 0, beats: [] });

    // Speech-like: bursts of random length at random moments.
    const speech = new Float32Array(30 * SR);
    for (let at = 0.2; at < 29; ) {
      const len = 0.08 + r() * 0.25;
      const s0 = Math.round(at * SR);
      const f = 120 + r() * 200;
      for (let i = 0; i < len * SR; i++) speech[s0 + i] += 0.4 * Math.sin((2 * Math.PI * f * i) / SR) * Math.sin((Math.PI * i) / (len * SR));
      at += len + 0.03 + r() * 0.5;
    }
    expect(findBeats(speech, SR).confidence).toBeLessThan(BEAT_MIN_CONFIDENCE);

    expect(findBeats(new Float32Array(30 * SR), SR)).toEqual({ bpm: 0, confidence: 0, beats: [] });
    // Too short to have a tempo.
    expect(findBeats(new Float32Array(SR), SR).beats).toEqual([]);
  });

  it("takes 16-bit samples, in pieces of any size, with the same result", () => {
    const { pcm } = rhythm({ bpm: 120, seconds: 20, offset: 0.37, kind: "kit", noise: 0.02 });
    const ints = Int16Array.from(pcm, (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767));
    const a = findBeats(pcm, SR);
    const b = findBeats(ints, SR);
    expect(b.bpm).toBeCloseTo(a.bpm, 0);
    expect(match(b.beats, a.beats, 0.011).hit).toBe(a.beats.length);
  });

  it("file beats become timeline times through the clips that play the file", () => {
    const beats = [0.5, 1, 1.5, 2, 2.5, 3];
    // A clip from 1 s to 2.5 s of the file, placed at 10 s; another at double speed from 2 s on, at 20 s.
    expect(beatsOnTimeline(beats, [{ start: 10, from: 1, to: 2.5, speed: 1 }])).toEqual([10, 10.5, 11]);
    expect(beatsOnTimeline(beats, [{ start: 10, from: 1, to: 2.5, speed: 1 }, { start: 20, from: 2, to: 4, speed: 2 }])).toEqual([10, 10.5, 11, 20, 20.25, 20.5]);
    expect(beatsOnTimeline(beats, [])).toEqual([]);
  });
});

describe("find_beats (the assistant's tool)", () => {
  let dir: string;
  let project: Project;
  const media = new Map<string, MediaInfo>();
  let truth: number[];
  const call = async (input: Record<string, unknown>): Promise<{ result: ToolResult; json: Record<string, unknown> }> => {
    const result = await beatsExtension({ dir: () => dir, project: () => project, media: () => media }).tools.find_beats.run(input);
    const text = (result.content[0] as { text: string }).text;
    return { result, json: result.isError ? {} : (JSON.parse(text) as Record<string, unknown>) };
  };

  beforeAll(async () => {
    dir = await freshDir("beats");
    const song = rhythm({ bpm: 128, seconds: 24, offset: 0.25, kind: "kit", noise: 0.02 });
    truth = song.times;
    await writeWav(path.join(dir, "song.wav"), song.pcm);
    const r = rng(3);
    const talk = new Float32Array(12 * SR);
    for (let i = 0; i < talk.length; i++) talk[i] = (r() * 2 - 1) * 0.2;
    await writeWav(path.join(dir, "ambience.wav"), talk);
    // Over three minutes of fast clicks: more beats than one answer carries.
    await writeWav(path.join(dir, "long.wav"), rhythm({ bpm: 150, seconds: 200, offset: 0.1, kind: "click", noise: 0.01 }).pcm);
    for (const id of ["song", "ambience", "long"]) media.set(id, await probe(path.join(dir, `${id}.wav`)));
    project = parseProject({
      assets: [
        { id: "song", type: "audio", path: "song.wav", name: "Song" },
        { id: "ambience", type: "audio", path: "ambience.wav" },
        { id: "long", type: "audio", path: "long.wav" },
        { id: "logo", type: "image", path: "logo.png" },
      ],
      tracks: [{ id: "a1" }],
      // The song from its 4th second, placed at 10 s on the timeline.
      clips: [{ id: "m1", asset: "song", track: "a1", start: 10, in: 4, out: 12 }],
    });
  });

  it("gives the tempo, the beats in file seconds and on the timeline, and caches the analysis", async () => {
    const { json } = await call({ asset: "song" });
    expect(Math.abs((json.bpm as number) - 128) / 128).toBeLessThan(0.02);
    expect(json.confidence as number).toBeGreaterThan(0.6);
    const beats = json.beats as number[];
    expect(json.count).toBe(beats.length);
    expect(match(beats, truth).hit).toBeGreaterThanOrEqual(Math.ceil(truth.length * 0.95));
    // Timeline: only the beats the clip plays (file 4–12 s), moved to where the clip is.
    const inClip = truth.filter((x) => x >= 4 && x < 12).map((x) => 10 + x - 4);
    const timeline = json.timeline as number[];
    expect(json.clips).toEqual(["m1"]);
    expect(timeline.length).toBe(inClip.length);
    expect(match(timeline, inClip).hit).toBe(inClip.length);
    expect(json.note).toBeUndefined();

    const cache = path.join(dir, ".chris-cache", "beats");
    const files = await readdir(cache);
    expect(files).toHaveLength(1);
    // The same question again: answered from the cache (the file there is not written again).
    const again = await call({ asset: "song" });
    expect(again.json.beats).toEqual(beats);
    expect(await readdir(cache)).toEqual(files);
  });

  it("a range analyses only that part, in file seconds, with its own cache entry", async () => {
    const { json } = await call({ asset: "song", from: 8, to: 20 });
    expect(json.range).toEqual({ from: 8, to: 20 });
    const beats = json.beats as number[];
    expect(Math.min(...beats)).toBeGreaterThanOrEqual(8);
    expect(Math.max(...beats)).toBeLessThanOrEqual(20);
    const inRange = truth.filter((x) => x >= 8.1 && x < 19.5);
    expect(match(beats, truth).stray).toBeLessThanOrEqual(1);
    expect(match(beats, inRange).hit).toBeGreaterThanOrEqual(Math.ceil(inRange.length * 0.9));
    expect(await readdir(path.join(dir, ".chris-cache", "beats"))).toHaveLength(2);
  });

  it("no rhythm: says so, with no beats to cut on", async () => {
    const { json } = await call({ asset: "ambience" });
    expect(json.bpm).toBeNull();
    expect(json.beats).toEqual([]);
    expect(json.confidence as number).toBeLessThan(BEAT_MIN_CONFIDENCE);
    expect(json.note).toMatch(/No steady beat/);
    expect(json.timeline).toBeUndefined();
  });

  it("a long file: the list is capped and the answer says so", async () => {
    const { json } = await call({ asset: "long" });
    expect(json.bpm as number).toBeCloseTo(150, 0);
    expect(json.count as number).toBeGreaterThan(MAX_BEATS);
    expect(json.beats as number[]).toHaveLength(MAX_BEATS);
    expect(json.note).toContain(`first ${MAX_BEATS} of ${json.count} beats`);
  });

  it("refuses what has no sound or does not exist, in words the assistant can act on", async () => {
    expect((await call({ asset: "nope" })).result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('no asset "nope"') }] });
    expect((await call({ asset: "logo" })).result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("not found on disk") }] });
    expect((await call({ asset: "song", from: 5, to: 2 })).result.isError).toBe(true);
  });

  it("the chat shows what it did, with the file's name", () => {
    const ext = beatsExtension({ dir: () => dir, project: () => project, media: () => media });
    expect(ext.label!("find_beats", { asset: "song" })).toBe(t("beats.toolFind", { name: "Song" }));
  });
});
