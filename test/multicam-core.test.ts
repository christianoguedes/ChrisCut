/**
 * Automatic multicamera, the pure part (src/core/multicam.ts): lining files up
 * by their loudness envelopes (a camera that started later or earlier,
 * another gain, noise, a clock that drifts, a sound that repeats, another
 * conversation), who speaks when, which camera shows whom, the cutting rules,
 * and the edit on the timeline. Envelopes, talks and tracks are made by hand.
 */
import { describe, expect, it } from "vitest";
import { ENVELOPE_HOP, makeEnvelope, type AudioEnvelope } from "../src/core/audio-envelope.js";
import {
  applyMulticam,
  cameraActivity,
  coversOf,
  findOffset,
  INTERJECTION_S,
  LEAD_S,
  MIN_SHOT_S,
  multicamShots,
  offsetAt,
  peopleOf,
  sampleSpans,
  SAMPLE_TOTAL_S,
  setCamera,
  stackCameras,
  suggestCameras,
  syncFiles,
  SYNC_MIN_MARGIN,
  SYNC_MIN_SCORE,
  talksOf,
  UNKNOWN_PERSON,
  type CameraRole,
  type Talk,
} from "../src/core/multicam.js";
import { REFRAME_TRACK_VERSION, type ReframeFrame, type ReframeTrack } from "../src/core/reframe.js";
import { resolveTimeline, type SourceInfo } from "../src/core/timeline.js";
import type { TranscriptWord } from "../src/core/transcript.js";
import { parseProject, type Project } from "../src/schema/project.js";

// ------------------------------------------------------------------ synthesized sound

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Levels (dBFS, one per 5 ms) of `seconds` of talk: syllables of 80 to 400 ms at -28 to -14 dB, pauses of 40 to 700 ms at -62. */
function talkLevels(seconds: number, seed: number): Float64Array {
  const r = rng(seed);
  const n = Math.round(seconds / ENVELOPE_HOP);
  const out = new Float64Array(n).fill(-62);
  for (let i = 0; i < n; ) {
    const on = Math.round((0.08 + r() * 0.32) / ENVELOPE_HOP);
    const level = -28 + r() * 14;
    for (let k = 0; k < on && i + k < n; k++) out[i + k] = level + (r() - 0.5) * 3;
    i += on + Math.round((0.04 + r() * (r() < 0.2 ? 0.66 : 0.12)) / ENVELOPE_HOP);
  }
  return out;
}

/** The same sound as another recorder heard it: from `from` s for `len` s, `gain` dB louder, ±`noise` dB of jitter, a floor of its own; `rate` stretches its clock. */
function heard(master: Float64Array, from: number, len: number, o: { gain?: number; noise?: number; seed?: number; rate?: number; floor?: number } = {}): AudioEnvelope {
  const r = rng(o.seed ?? 7);
  const n = Math.round(len / ENVELOPE_HOP);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const at = Math.round(from / ENVELOPE_HOP + i * (o.rate ?? 1));
    const v = at >= 0 && at < master.length ? master[at]! : -62;
    out[i] = Math.max(o.floor ?? -58, v + (o.gain ?? 0)) + (r() - 0.5) * 2 * (o.noise ?? 0);
  }
  return makeEnvelope(out);
}

describe("lining up by the sound", () => {
  const master = talkLevels(120, 1);
  const ref = makeEnvelope(master);

  it("a camera that started 7.315 s later, quieter and noisier: found to 5 ms, and sure", () => {
    const cam = heard(master, 7.315, 100, { gain: -9, noise: 3 });
    const m = findOffset(ref, cam);
    expect(m.offset).toBeCloseTo(7.315, 2);
    expect(Math.abs(m.offset - 7.315)).toBeLessThanOrEqual(0.0051);
    expect(m.sure).toBe(true);
    expect(m.score).toBeGreaterThan(0.8);
    expect(m.margin).toBeGreaterThan(0.4);
    expect(m.overlap).toBeCloseTo(100, 0);
    expect(m.drift).toBeUndefined();
  });

  it("a camera that started 12.4 s before the sound file and stopped early: a negative offset", () => {
    const longer = talkLevels(150, 2);
    const sound = makeEnvelope(longer.slice(Math.round(12.4 / ENVELOPE_HOP), Math.round(100 / ENVELOPE_HOP)));
    const cam = heard(longer, 0, 60, { gain: 4, noise: 2 });
    const m = findOffset(sound, cam);
    expect(m.offset).toBeCloseTo(-12.4, 2);
    expect(m.sure).toBe(true);
    expect(m.overlap).toBeCloseTo(47.6, 0);
  });

  it("another conversation: not sure", () => {
    const m = findOffset(ref, makeEnvelope(talkLevels(90, 99)));
    expect(m.sure).toBe(false);
    expect(m.score < SYNC_MIN_SCORE || m.margin < SYNC_MIN_MARGIN).toBe(true);
    expect(m.score).toBeLessThan(0.3);
  });

  it("a sound that repeats every 5 s matches in many places: not sure", () => {
    const bar = talkLevels(5, 5);
    const loop = new Float64Array(bar.length * 16);
    for (let i = 0; i < loop.length; i++) loop[i] = bar[i % bar.length]!;
    const m = findOffset(makeEnvelope(loop), makeEnvelope(loop.slice(bar.length * 3, bar.length * 12)));
    expect(m.score).toBeGreaterThan(0.8);
    expect(m.margin).toBeLessThan(SYNC_MIN_MARGIN);
    expect(m.sure).toBe(false);
  });

  it("silence, or too little in common, is not a match", () => {
    const flat = makeEnvelope(new Float64Array(20000).fill(-60));
    expect(findOffset(ref, flat).sure).toBe(false);
    expect(findOffset(flat, flat).sure).toBe(false);
    // Two seconds in common with a two-minute file is under the shortest overlap.
    const tail = heard(master, 118, 60, { noise: 1 });
    expect(findOffset(ref, tail).sure).toBe(false);
  });

  it("a recorder whose clock gains 300 ppm: the drift is measured, and each instant gets its own offset", () => {
    const long = talkLevels(600, 3);
    const rate = 1.0003;
    const cam = heard(long, 4, 560, { noise: 2, rate });
    const m = findOffset(makeEnvelope(long), cam);
    expect(m.sure).toBe(true);
    expect(m.drift).toBeDefined();
    // source = (master − 4) / rate  ⇒  offset(master) = master − source = 4/rate + master·(1 − 1/rate)
    expect(m.drift!).toBeCloseTo(1 - 1 / rate, 5);
    for (const master of [30, 300, 540]) expect(offsetAt(m, master)).toBeCloseTo(4 / rate + master * (1 - 1 / rate), 1);
    expect(Math.abs(offsetAt(m, 540) - offsetAt(m, 30))).toBeGreaterThan(0.1);
    const [c0, c1] = coversOf(m, 560);
    expect(c0).toBeCloseTo(4, 1);
    expect(c1).toBeCloseTo(4 + 560 * rate, 0);
  });

  it("an hour against an hour is quick (the FFT), and still exact", () => {
    const hour = talkLevels(3600, 11);
    const cam = heard(hour, 93.02, 3400, { gain: -6, noise: 2 });
    const began = performance.now();
    const m = findOffset(makeEnvelope(hour), cam);
    expect(m.offset).toBeCloseTo(93.02, 2);
    expect(m.sure).toBe(true);
    expect(performance.now() - began).toBeLessThan(20_000);
  });

  it("syncFiles: every file against the sound file; one without an envelope is left out", () => {
    const got = syncFiles(
      [
        { id: "a", envelope: ref },
        { id: "b", envelope: heard(master, 3, 80, { noise: 2 }) },
        { id: "c", envelope: undefined },
      ],
      "a",
    );
    expect([...got.keys()]).toEqual(["a", "b"]);
    expect(got.get("a")).toMatchObject({ offset: 0, sure: true });
    expect(got.get("b")!.offset).toBeCloseTo(3, 2);
    expect(syncFiles([{ id: "b", envelope: ref }], "a").size).toBe(0);
  });
});

// ------------------------------------------------------------------ who speaks

const word = (id: number, start: number, end: number, speaker?: string, type: "word" | "event" = "word"): TranscriptWord => ({ id, text: `w${id}`, start, end, type, ...(speaker ? { speaker } : {}) });
/** Words of one person from `from` to `to`, 0.3 s each, 0.1 s apart. */
function said(speaker: string | undefined, from: number, to: number, firstId = 0): TranscriptWord[] {
  const out: TranscriptWord[] = [];
  for (let s = from; s + 0.3 <= to + 1e-9; s += 0.4) out.push(word(firstId + out.length, Math.round(s * 1000) / 1000, Math.round((s + 0.3) * 1000) / 1000, speaker));
  return out;
}

describe("who speaks when", () => {
  it("talksOf: one talk per person until a pause of 0.8 s; two ids with one name are one person; events are not speech", () => {
    const words = [...said("speaker_0", 0, 3), ...said("speaker_1", 3.2, 5), ...said("speaker_2", 5.3, 6.5), ...said("speaker_0", 8, 9), word(99, 9.1, 9.6, "speaker_0", "event"), ...said(undefined, 12, 13)];
    const talks = talksOf(words, (s) => (s === "speaker_2" ? "speaker_1" : s));
    expect(talks.map((x) => [x.person, x.start, x.end])).toEqual([
      ["speaker_0", 0, 2.7],
      ["speaker_1", 3.2, 6.4],
      ["speaker_0", 8, 8.7],
      [UNKNOWN_PERSON, 12, 12.7],
    ]);
    expect(peopleOf(talks).map((x) => x.person)).toEqual(["speaker_0", "speaker_1"]);
  });

  it("talksOf: a transcript of another file goes through that file's offset", () => {
    const talks = talksOf(said("speaker_0", 1, 2), undefined, { offset: 10 });
    expect(talks[0]).toMatchObject({ start: 11, end: 11.7 });
  });
});

// ------------------------------------------------------------------ which camera shows whom

const FPS = 12;
/** A track of `len` s from `start`: each person's box and whether their mouth moves at t. */
function trackOf(start: number, len: number, people: { box: number[]; moves: (t: number) => boolean }[]): ReframeTrack {
  const frames: ReframeFrame[] = [];
  for (let i = 0; i < Math.round(len * FPS); i++) {
    const t = Math.round((start + i / FPS) * 10000) / 10000;
    frames.push({ t, boxes: people.map((p) => [...p.box, 0.9, p.moves(t) ? (i % 2 ? 0.3 : 0.05) : 0.03]) });
  }
  return { version: REFRAME_TRACK_VERSION, source: { width: 1920, height: 1080 }, range: { start, end: start + len }, fps: FPS, frames, cuts: [], mouth: true };
}

describe("which camera shows whom", () => {
  const talks: Talk[] = [
    { start: 0, end: 10, person: "ana" },
    { start: 10.5, end: 14, person: "bia" },
    { start: 13, end: 20, person: "ana" }, // overlaps bia's last second
    { start: 21, end: 30, person: "bia" },
    { start: 30.2, end: 31, person: "ana" },
  ];

  it("sampleSpans: the longest stretches each person speaks alone, at most 4 s each from the middle, at most 12 s a person", () => {
    const spans = sampleSpans(talks);
    const ana = spans.filter((s) => s.person === "ana");
    const bia = spans.filter((s) => s.person === "bia");
    // Ana alone: 0–10 and 14.3–20 (bia's talks, 0.3 s wider, taken out); 30.2–31 is too short.
    expect(ana).toEqual([
      { person: "ana", start: 3, end: 7 },
      { person: "ana", start: 15.15, end: 19.15 },
    ]);
    // Bia alone: 21–29.9 and 10.5–12.7.
    expect(bia).toEqual([
      { person: "bia", start: 23.45, end: 27.45 },
      { person: "bia", start: 10.5, end: 12.7 },
    ]);
    for (const list of [ana, bia]) expect(list.reduce((n, s) => n + s.end - s.start, 0)).toBeLessThanOrEqual(SAMPLE_TOTAL_S);
    expect(sampleSpans(talks, [0, 9]).map((s) => s.person)).toEqual(["ana"]);
  });

  it("cameraActivity + suggestCameras: a close-up gets its person, the camera with both is the wide shot, a camera with a still face gets nothing", () => {
    const span = { start: 3, end: 7 };
    const left = [0.1, 0.2, 0.4, 0.95];
    const right = [0.6, 0.2, 0.9, 0.95];
    const moving = cameraActivity(trackOf(2.5, 5, [{ box: left, moves: () => true }]), span);
    const still = cameraActivity(trackOf(2.5, 5, [{ box: left, moves: () => false }]), span);
    const both = cameraActivity(trackOf(2.5, 5, [{ box: left, moves: () => true }, { box: right, moves: () => false }]), span);
    expect(moving.people).toBe(1);
    expect(both.people).toBe(2);
    expect(moving.activity!).toBeGreaterThan(0.1);
    expect(still.activity!).toBeLessThan(0.004);
    expect(both.activity).toBeCloseTo(moving.activity!, 5);
    expect(cameraActivity(trackOf(2.5, 5, []), span)).toEqual({ activity: null, people: 0 });

    const got = suggestCameras([
      { asset: "camA", people: 1, activity: { ana: moving.activity, bia: still.activity } },
      { asset: "camB", people: 1, activity: { ana: 0.001, bia: 0.2 } },
      { asset: "wide", people: 2, activity: { ana: 0.22, bia: 0.2 } },
      { asset: "ceiling", people: 1, activity: { ana: 0.001, bia: 0.002 } },
      { asset: "doubt", people: 1, activity: { ana: 0.1, bia: 0.09 } },
      { asset: "dark", people: 0, activity: { ana: null, bia: null } },
    ]);
    expect(got).toEqual({ camA: { person: "ana" }, camB: { person: "bia" }, wide: { wide: true }, ceiling: {}, doubt: {}, dark: {} });
  });
});

// ------------------------------------------------------------------ the cutting rules

const ALL: [number, number] = [-1e6, 1e6];
const camA: CameraRole = { asset: "A", person: "ana", covers: ALL };
const camB: CameraRole = { asset: "B", person: "bia", covers: ALL };
const camW: CameraRole = { asset: "W", wide: true, covers: ALL };
const line = (shots: ReturnType<typeof multicamShots>) => shots.map((s) => `${s.camera ?? "-"} ${s.start}-${s.end}`);

describe("the cutting rules", () => {
  it("a cut to each new speaker, 0.15 s before their first word; the edit opens on the first one; it covers the whole range", () => {
    const talks: Talk[] = [
      { start: 1, end: 6, person: "ana" },
      { start: 6.4, end: 12, person: "bia" },
      { start: 12.3, end: 20, person: "ana" },
    ];
    const shots = multicamShots(talks, [camA, camB, camW], { start: 0, end: 21 });
    expect(line(shots)).toEqual([`A 0-${6.4 - LEAD_S}`, `B ${6.4 - LEAD_S}-${12.3 - LEAD_S}`, `A ${12.3 - LEAD_S}-21`]);
    expect(shots.every((s) => s.why === "speaker")).toBe(true);
    expect(shots.some((s) => s.unsure)).toBe(false);
  });

  it("a lone interjection does not cut; a reply of 1.5 s followed by a pause does", () => {
    expect(INTERJECTION_S).toBeGreaterThan(0.8);
    const talks: Talk[] = [
      { start: 0, end: 10, person: "ana" },
      { start: 4, end: 4.6, person: "bia" }, // "uh-huh" on top
      { start: 10.5, end: 11.2, person: "bia" }, // "right."
      { start: 11.6, end: 20, person: "ana" },
      { start: 20.5, end: 22, person: "bia" },
      { start: 23.5, end: 30, person: "ana" },
    ];
    const shots = multicamShots(talks, [camA, camB, camW], { start: 0, end: 30 });
    expect(line(shots)).toEqual([`A 0-${20.5 - LEAD_S}`, `B ${20.5 - LEAD_S}-${23.5 - LEAD_S}`, `A ${23.5 - LEAD_S}-30`]);
  });

  it("a shot under 2 s is taken by the one before it", () => {
    const talks: Talk[] = [
      { start: 0, end: 10, person: "ana" },
      { start: 10.2, end: 11.6, person: "bia" }, // 1.4 s, and ana is back 0.2 s later: a 1.6 s shot
      { start: 11.8, end: 20, person: "ana" },
    ];
    const shots = multicamShots(talks, [camA, camB], { start: 0, end: 20 });
    expect(line(shots)).toEqual(["A 0-20"]);
    expect(shots.every((s) => s.end - s.start >= MIN_SHOT_S)).toBe(true);
    // The first shot too short: taken by the next.
    const opening = multicamShots([{ start: 0.2, end: 1.6, person: "bia" }, { start: 1.8, end: 9, person: "ana" }], [camA, camB], { start: 0, end: 9 });
    expect(line(opening)).toEqual(["A 0-9"]);
  });

  it("an overlap of a second or more, and a quick exchange, go to the wide shot; who goes on speaking gets the picture back", () => {
    const talks: Talk[] = [
      { start: 0, end: 10, person: "ana" },
      { start: 7, end: 16, person: "bia" }, // 3 s on top of ana
      // 16.5–20: four quick lines
      { start: 16.5, end: 17.2, person: "ana" },
      { start: 17.4, end: 18.1, person: "bia" },
      { start: 18.3, end: 19, person: "ana" },
      { start: 19.2, end: 20, person: "bia" },
      { start: 20.6, end: 30, person: "ana" },
    ];
    const shots = multicamShots(talks, [camA, camB, camW], { start: 0, end: 30 });
    expect(line(shots)).toEqual(["A 0-7", "W 7-10", "B 10-16.5", "W 16.5-20.45", "A 20.45-30"]);
    expect(shots.map((s) => s.why)).toEqual(["speaker", "wide", "speaker", "wide", "speaker"]);
    // Without a wide shot the picture stays where it was.
    expect(line(multicamShots(talks, [camA, camB], { start: 0, end: 30 }))).toEqual(["A 0-10", "B 10-20.45", "A 20.45-30"]);
  });

  it("nobody speaks for 4 s or more: the wide shot from a second after the last word; a shorter silence holds the speaker", () => {
    const talks: Talk[] = [
      { start: 0, end: 5, person: "ana" },
      { start: 8, end: 12, person: "ana" },
      { start: 20, end: 25, person: "bia" },
    ];
    const shots = multicamShots(talks, [camA, camB, camW], { start: 0, end: 33 });
    expect(line(shots)).toEqual(["A 0-13", `W 13-${20 - LEAD_S}`, `B ${20 - LEAD_S}-26`, "W 26-33"]);
  });

  it("not sure (no speaker on the words, a person with no camera): the wide shot, counted as unsure; with no wide shot the picture stays", () => {
    const talks: Talk[] = [
      { start: 0, end: 6, person: "ana" },
      { start: 6.3, end: 12, person: UNKNOWN_PERSON },
      { start: 12.3, end: 18, person: "carla" },
      { start: 18.3, end: 24, person: "ana" },
    ];
    const shots = multicamShots(talks, [camA, camW], { start: 0, end: 24 });
    expect(line(shots)).toEqual(["A 0-6.15", "W 6.15-18.15", "A 18.15-24"]);
    expect(shots[1]).toMatchObject({ why: "wide", unsure: 12 });
    const held = multicamShots(talks, [camA], { start: 0, end: 24 });
    expect(line(held)).toEqual(["A 0-24"]);
    expect(held[0]!.unsure).toBeCloseTo(12, 5);
  });

  it("a camera is only used where it has picture: before it started the wide shot, after every camera stopped nothing", () => {
    const talks: Talk[] = [
      { start: 0, end: 10, person: "bia" },
      { start: 10.3, end: 20, person: "ana" },
      { start: 20.3, end: 40, person: "bia" },
    ];
    const lateB: CameraRole = { ...camB, covers: [5, 30] };
    const shortW: CameraRole = { ...camW, covers: [0, 34] };
    const shortA: CameraRole = { ...camA, covers: [0, 34] };
    const shots = multicamShots(talks, [shortA, lateB, shortW], { start: 0, end: 40 });
    expect(line(shots)).toEqual(["W 0-5", "B 5-10.15", "A 10.15-20.15", "B 20.15-30", "W 30-34", "- 34-40"]);
    expect(shots[5]).toMatchObject({ camera: null, why: "none" });
  });

  it("a range inside the talk (a base clip cut by text) gets its own shots", () => {
    const talks: Talk[] = [
      { start: 0, end: 10, person: "ana" },
      { start: 10.3, end: 20, person: "bia" },
    ];
    expect(line(multicamShots(talks, [camA, camB], { start: 4, end: 9 }))).toEqual(["A 4-9"]);
    expect(line(multicamShots(talks, [camA, camB], { start: 8, end: 15 }))).toEqual(["A 8-10.15", "B 10.15-15"]);
    expect(multicamShots(talks, [camA, camB], { start: 5, end: 5 })).toEqual([]);
    expect(line(multicamShots([], [camA, camB], { start: 0, end: 5 }))).toEqual(["A 0-5"]);
    expect(line(multicamShots(talks, [], { start: 0, end: 5 }))).toEqual(["- 0-5"]);
  });
});

// ------------------------------------------------------------------ on the timeline

const video = (duration: number): SourceInfo => ({ kind: "video", duration, width: 1920, height: 1080, hasAudio: true, fps: 30 });
const sources: Record<string, SourceInfo> = { A: video(60), B: video(50), W: video(58), mic: { kind: "audio", duration: 60, width: 0, height: 0, hasAudio: true } };
const project = (extra: Partial<Project> = {}): Project =>
  parseProject({
    format: { aspect: "16:9", fps: 30 },
    assets: [
      { id: "A", type: "video", path: "a.mp4" },
      { id: "B", type: "video", path: "b.mp4" },
      { id: "W", type: "video", path: "w.mp4" },
      { id: "mic", type: "audio", path: "mic.wav" },
    ],
    tracks: [{ id: "v1" }],
    ...extra,
  });
/** ana 0–10, bia 10.3–20, ana 20.3–30 (then silence to the end). */
const TALKS: Talk[] = [
  { start: 0, end: 10, person: "ana" },
  { start: 10.3, end: 20, person: "bia" },
  { start: 20.3, end: 30, person: "ana" },
];
const cams = [
  { asset: "A", offset: 0, shows: "ana" },
  { asset: "B", offset: 4, shows: "bia" },
  { asset: "W", offset: -2, wide: true },
];
const shotsOf = (p: Project) => p.clips.filter((c) => c.multicam).sort((a, b) => a.start - b.start);

describe("the edit on the timeline", () => {
  it("the sound file placed whole, the other cameras' shots muted on one track right above it, each playing the same instant", () => {
    const r = applyMulticam(project(), sources, { sound: "A", cameras: cams, talks: TALKS });
    const p = parseProject(r.project);
    expect(r.placed).toBe(true);
    const base = p.clips.filter((c) => !c.multicam);
    expect(base).toHaveLength(1);
    expect(base[0]).toMatchObject({ asset: "A", start: 0, in: 0, out: 60, track: "v1" });
    expect(base[0]!.audio.muted).toBe(false);
    const shots = shotsOf(p);
    // bia 10.15–20.15 on B; the silence after 31 s on the wide shot until it stops (its 58 s end at 56 on A's clock).
    expect(shots.map((c) => [c.asset, c.start, c.in, c.out])).toEqual([
      ["B", 10.166667, 6.166667, 16.166667],
      ["W", 31, 33, 58],
    ]);
    for (const c of shots) {
      expect(c.audio.muted).toBe(true);
      expect(c.multicam).toBe(r.set);
      expect(c.track).toBe(shots[0]!.track);
      // On whole frames.
      expect(Math.abs(c.start * 30 - Math.round(c.start * 30))).toBeLessThan(1e-4);
    }
    expect(p.tracks.map((tr) => tr.id).indexOf(shots[0]!.track)).toBe(1);
    expect(p.tracks[1]!.name).toBe("Multicam");
    expect(p.multicam).toEqual([{ id: "m1", sound: "A", track: shots[0]!.track, cameras: cams }]);
    expect(r.cuts).toBe(4);
    expect(r.seconds.B).toBeCloseTo(10, 1);
    expect(r.seconds.W).toBeCloseTo(25, 1);
    expect(r.seconds.A).toBeCloseTo(25, 1);
    expect(r.unsure).toBe(0);
    // The sound is one clip: nothing of the shots is heard.
    const tl = resolveTimeline(p, new Map(Object.entries(sources)));
    expect(tl.clips.filter((c) => c.audible).map((c) => c.clip.asset)).toEqual(["A"]);
  });

  it("a base already cut by text: shots for what is left, at the base clips' own times; running again replaces them", () => {
    const cut = project({
      tracks: [{ id: "v1" }, { id: "titles" }],
      clips: [
        { id: "c1", asset: "A", track: "v1", start: 0, in: 5, out: 12 },
        { id: "c2", asset: "A", track: "v1", start: 7, in: 18, out: 26 },
        { id: "fast", asset: "A", track: "v1", start: 15, in: 40, out: 44, speed: 2 },
        { id: "title", asset: "W", track: "titles", start: 0, in: 0, out: 3 },
      ],
    } as Partial<Project>);
    const r = applyMulticam(cut, sources, { sound: "A", cameras: cams, talks: TALKS });
    const p = parseProject(r.project);
    expect(r.placed).toBe(false);
    expect(r.skipped).toEqual(["fast"]);
    // c1 plays 5–12: bia from 10.15 (1.85 s, under 2 s: taken by ana's shot). c2 plays 18–26: bia until 20.15, then ana.
    const shots = shotsOf(p);
    expect(shots.map((c) => [c.asset, c.start, c.in, c.out])).toEqual([["B", 7, 14, 16.133333]]);
    // Right above the base, under what was already above it.
    expect(p.tracks.map((tr) => tr.id)).toEqual(["v1", shots[0]!.track, "titles"]);
    expect(p.clips.find((c) => c.id === "title")!.multicam).toBeUndefined();

    const again = applyMulticam(p, sources, { sound: "A", cameras: [cams[0]!, { ...cams[1]!, offset: 5 }], talks: TALKS });
    const q = parseProject(again.project);
    expect(again.set).toBe(r.set);
    expect(shotsOf(q).map((c) => [c.asset, c.start, c.in, c.out])).toEqual([["B", 7, 13, 15.133333]]);
    expect(q.multicam).toHaveLength(1);
    expect(q.tracks).toHaveLength(3);
    expect(q.clips).toHaveLength(5);
  });

  it("a sound file that is only sound: a shot over every instant a camera has picture for", () => {
    const r = applyMulticam(project(), sources, { sound: "mic", cameras: cams, talks: TALKS, at: 2 });
    const p = parseProject(r.project);
    expect(p.clips.find((c) => c.asset === "mic")).toMatchObject({ start: 2, in: 0, out: 60 });
    const shots = shotsOf(p);
    // After the wide shot stops (56 on the microphone's clock) camera A still has picture.
    expect(shots.map((c) => c.asset)).toEqual(["A", "B", "A", "W", "A"]);
    // They touch, and start where the sound does.
    expect(shots[0]!.start).toBe(2);
    for (let i = 1; i < shots.length; i++) expect(shots[i]!.start).toBeCloseTo(shots[i - 1]!.start + (shots[i - 1]!.out! - shots[i - 1]!.in), 5);
    expect(r.empty).toBe(0);
    expect(resolveTimeline(p, new Map(Object.entries(sources))).clips.filter((c) => c.audible).map((c) => c.clip.asset)).toEqual(["mic"]);
    // Without camera A: B has picture for 4–54 and the wide shot until 56; the last 4 s have none.
    const two = applyMulticam(project(), sources, { sound: "mic", cameras: cams.slice(1), talks: TALKS });
    expect(two.empty).toBeCloseTo(4, 1);
    expect(shotsOf(parseProject(two.project)).at(-1)).toMatchObject({ asset: "W", out: 58 });
  });

  it("a clock that drifts: each shot starts at the offset of its own instant", () => {
    const r = applyMulticam(project(), sources, { sound: "A", cameras: [cams[0]!, { asset: "B", offset: 4, drift: 0.001, shows: "bia" }], talks: TALKS });
    const shot = shotsOf(parseProject(r.project))[0]!;
    expect(shot.in).toBeCloseTo(shot.start - (4 + 0.001 * shot.start), 5);
  });

  it("stackCameras: nothing says who speaks, so every camera goes whole on a track of its own, muted and lined up", () => {
    const r = stackCameras(project(), sources, { sound: "A", cameras: cams });
    const p = parseProject(r.project);
    const shots = shotsOf(p);
    expect(shots.map((c) => [c.asset, c.start, c.in, c.out])).toEqual([
      ["W", 0, 2, 58],
      ["B", 4, 0, 50],
    ]);
    expect(new Set(shots.map((c) => c.track)).size).toBe(2);
    expect(shots.every((c) => c.audio.muted)).toBe(true);
    expect(p.multicam![0]!.track).toBeUndefined();
    // Then the cuts: the same set, the stacks replaced.
    const cutNow = applyMulticam(p, sources, { sound: "A", cameras: cams, talks: TALKS });
    const q = parseProject(cutNow.project);
    expect(q.tracks).toHaveLength(2);
    expect(shotsOf(q).map((c) => c.asset)).toEqual(["B", "W"]);
  });

  it("setCamera: another camera over a stretch, the sound file's own picture by removing what is above; a shot across the stretch is split", () => {
    const r = applyMulticam(project(), sources, { sound: "A", cameras: cams, talks: TALKS });
    const p = parseProject(r.project);
    // 12–14 back to A (the base's own picture): B's shot is split around it.
    const a = parseProject(setCamera(p, sources, r.set, 12, 14, "A"));
    expect(shotsOf(a).map((c) => [c.asset, c.start, c.in, c.out])).toEqual([
      ["B", 10.166667, 6.166667, 8],
      ["B", 14, 10, 16.166667],
      ["W", 31, 33, 58],
    ]);
    // 2–5 on the wide shot; it plays the same instant (W started 2 s before A).
    const b = parseProject(setCamera(a, sources, r.set, 2, 5, "W"));
    expect(shotsOf(b)[0]).toMatchObject({ asset: "W", start: 2, in: 4, out: 7, multicam: r.set });
    expect(shotsOf(b)[0]!.audio.muted).toBe(true);
    expect(shotsOf(b)[0]!.track).toBe(shotsOf(a)[0]!.track);
    // A whole shot replaced by another camera.
    const c = parseProject(setCamera(b, sources, r.set, 31, 58, "B"));
    expect(shotsOf(c).filter((x) => x.start >= 31).map((x) => [x.asset, x.start, x.in, x.out])).toEqual([["B", 31, 27, 50]]);
    expect(() => setCamera(p, sources, r.set, 0, 5, "mic")).toThrow();
    expect(() => setCamera(p, sources, "nope", 0, 5, "A")).toThrow();
    expect(setCamera(p, sources, r.set, 100, 120, "B")).toBe(p);
  });
});
