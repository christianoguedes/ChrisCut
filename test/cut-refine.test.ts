/** The cut refiner (src/core/cut-refine.ts): where a cut lands for the sound. Pure. */
import { describe, expect, it } from "vitest";
import { dbAt, decodeEnvelope, makeEnvelope, maxDb, silencesBetween, speechIslands } from "../src/core/audio-envelope.js";
import { AIR_IN, AIR_OUT, auditSeams, edgeLimits, GUARD, joinQualities, LISTEN, nearestOnGrid, placeEdge, placeSpan, refineByWords, refineEdge, widenToClean, WORD_SLACK, type EdgeRequest, type PlaceRequest, type SeamQuality } from "../src/core/cut-refine.js";
import { splitClip } from "../src/core/edit.js";
import { parseProject } from "../src/schema/project.js";
import { fakeEnvelope } from "./helpers.js";

const frames30 = { origin: 0, step: 1 / 30 };
const onGrid = (t: number, g: { origin: number; step: number }) => Math.abs((t - g.origin) / g.step - Math.round((t - g.origin) / g.step)) < 1e-6;

describe("the envelope", () => {
  it("keeps one byte per 5 ms and reads levels back", () => {
    const e = fakeEnvelope(2, [[0.5, 1]]);
    expect(decodeEnvelope(e)).toHaveLength(400);
    expect(dbAt(e, 0.7)).toBe(-20);
    expect(dbAt(e, 0.2)).toBe(-60);
    expect(maxDb(e, 0.4, 0.51)).toBe(-20);
    expect(maxDb(e, 0.4, 0.5)).toBe(-60);
    // Outside the file: the floor.
    expect(maxDb(e, 5, 6)).toBe(e.floor);
  });

  it("floor and speech are percentiles of what is heard; digital silence is left out", () => {
    const levels = [...Array(100).fill(-100), ...Array(90).fill(-55), ...Array(10).fill(-15)];
    const e = makeEnvelope(levels);
    expect(e.floor).toBe(-55);
    expect(e.speech).toBe(-15);
    expect(makeEnvelope([-100, -100]).floor).toBe(-100);
  });
});

describe("refineEdge", () => {
  // Two words: 1.0–1.4 and 1.6–2.0, a 200 ms gap.
  const env = fakeEnvelope(4, [[1, 1.4], [1.6, 2]]);

  it("a cut wanted inside the first word's tail moves into the gap and is clean", () => {
    const req: EdgeRequest = { side: "out", wanted: 1.38, ...edgeLimits("out", 1.38, { start: 1, end: 1.4 }, { start: 1.6, end: 2 }), grid: frames30 };
    const r = refineEdge(env, req);
    expect(r.time).toBeGreaterThanOrEqual(1.4 + LISTEN - 1e-9);
    expect(r.time).toBeLessThan(1.6);
    expect(r.time).toBeGreaterThanOrEqual(req.lo);
    expect(r.time).toBeLessThanOrEqual(req.hi);
    expect(r.quality).toBe("clean");
    expect(onGrid(r.time, frames30)).toBe(true);
  });

  it("an in edge lands before the next word's attack", () => {
    const req: EdgeRequest = { side: "in", wanted: 1.62, ...edgeLimits("in", 1.62, { start: 1.6, end: 2 }, { start: 1, end: 1.4 }), grid: frames30 };
    const r = refineEdge(env, req);
    expect(r.time).toBeLessThanOrEqual(1.6 + 1e-9);
    expect(r.time).toBeGreaterThan(1.4);
    expect(r.quality).toBe("clean");
  });

  it("words that touch, loud across: the grid time nearest to wanted, hard", () => {
    const loud = fakeEnvelope(4, [[1, 2]]);
    const req: EdgeRequest = { side: "out", wanted: 1.5, ...edgeLimits("out", 1.5, { start: 1, end: 1.5 }, { start: 1.5, end: 2 }), grid: frames30 };
    const r = refineEdge(loud, req);
    expect(r.time).toBeCloseTo(nearestOnGrid(1.5, frames30), 9);
    expect(r.quality).toBe("hard");
  });

  it("a window narrower than a frame: the nearest grid time", () => {
    const r = refineEdge(env, { side: "out", wanted: 1.41, lo: 1.405, hi: 1.415, grid: frames30 });
    expect(r.time).toBeCloseTo(nearestOnGrid(1.41, frames30), 9);
    expect(Math.abs(r.time - 1.41)).toBeLessThanOrEqual(frames30.step / 2 + 1e-9);
  });

  it("no envelope, or one that cannot tell speech from the room: exactly today's snap, unknown", () => {
    const req: EdgeRequest = { side: "out", wanted: 1.38, lo: 1.2, hi: 1.6, grid: frames30 };
    expect(refineEdge(undefined, req)).toEqual({ time: nearestOnGrid(1.38, frames30), quality: "unknown", level: 0, moved: nearestOnGrid(1.38, frames30) - 1.38 });
    const flat = fakeEnvelope(4, [[1, 1.4]], -30, -35);
    expect(refineEdge(flat, req).quality).toBe("unknown");
  });

  it("is deterministic, and on a tie takes the nearest to wanted, then the earlier", () => {
    const quiet = fakeEnvelope(4, []);
    const req: EdgeRequest = { side: "out", wanted: 1.5, lo: 1.3, hi: 1.7, grid: { origin: 0, step: 0.1 } };
    expect(refineEdge(quiet, req)).toEqual(refineEdge(quiet, req));
    expect(refineEdge(quiet, req).time).toBeCloseTo(1.5, 9);
    // Equal distance on both sides: the earlier one.
    expect(refineEdge(quiet, { ...req, wanted: 1.55 }).time).toBeCloseTo(1.5, 9);
  });

  it("the limits keep the words whole: in never later than the kept word's start + slack/2, out never earlier than its end − slack", () => {
    const N = { start: 1.6, end: 2 };
    const L = { start: 1, end: 1.4 };
    for (const wanted of [1.45, 1.5, 1.55, 1.6, 1.62]) {
      expect(edgeLimits("in", wanted, N, L).hi).toBeLessThanOrEqual(N.start + WORD_SLACK / 2 + 1e-9);
      expect(edgeLimits("out", wanted, L, N).lo).toBeGreaterThanOrEqual(Math.min(wanted, L.end - WORD_SLACK) - 1e-9);
    }
    // Bad timestamps: both limits at wanted.
    expect(edgeLimits("out", 1, { start: 1.2, end: 1.3 }, { start: 0.5, end: 0.6 })).toEqual({ lo: 1, hi: 1 });
  });

  it("random cases: the answer is always on the grid and inside [lo, hi] (or the nearest-grid fallback)", () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let n = 0; n < 400; n++) {
      const spans: [number, number][] = [];
      let at = rnd() * 0.3;
      while (at < 5) {
        const len = 0.05 + rnd() * 0.5;
        spans.push([at, at + len]);
        at += len + rnd() * 0.3;
      }
      const e = fakeEnvelope(6, spans);
      const fps = [24, 25, 30, 60][n % 4]!;
      const speed = n % 3 === 0 ? 1.5 : 1;
      const grid = { origin: rnd() * 2, step: speed / fps };
      const wanted = 0.5 + rnd() * 4;
      const lo = wanted - rnd() * 0.3;
      const hi = wanted + rnd() * 0.3;
      const side = n % 2 ? "in" : "out";
      const r = refineEdge(e, { side, wanted, lo, hi, grid });
      expect(onGrid(r.time, grid)).toBe(true);
      const inside = r.time >= lo - 1e-6 && r.time <= hi + 1e-6;
      expect(inside || Math.abs(r.time - nearestOnGrid(wanted, grid)) < 1e-9).toBe(true);
      expect(r.moved).toBeCloseTo(r.time - wanted, 9);
    }
  });
});

describe("refineByWords", () => {
  it("moves both edges of a removed range to the silences next to it", () => {
    // Words 1.0–1.4 (kept), 1.6–2.0 (removed), 2.2–2.6 (kept).
    const env = fakeEnvelope(4, [[1, 1.4], [1.6, 2], [2.2, 2.6]]);
    const words = [{ start: 1, end: 1.4 }, { start: 1.6, end: 2 }, { start: 2.2, end: 2.6 }];
    const r = refineByWords(env, frames30, words, 1.42, 2.15, { lo: 0, hi: 4 });
    expect(r.from).toBeGreaterThan(1.4);
    expect(r.from).toBeLessThan(1.6);
    expect(r.to).toBeGreaterThan(2);
    expect(r.to).toBeLessThanOrEqual(2.2);
    expect(r.seamOut!.quality).toBe("clean");
    expect(r.seamIn!.quality).toBe("clean");
    // The clip's own edge does not move.
    expect(refineByWords(env, frames30, words, 0, 2.15, { lo: 0, hi: 4 }, { fixedFrom: true }).from).toBe(0);
  });
});

describe("what the assistant is told", () => {
  // Words 0.5–0.9, 1.0–1.4, 1.5–1.9, 2.0–2.4; the 2nd and 3rd said in one breath.
  const words = [{ start: 0.5, end: 0.9 }, { start: 1, end: 1.4 }, { start: 1.5, end: 1.9 }, { start: 2, end: 2.4 }];
  const env = fakeEnvelope(4, [[0.5, 0.9], [1, 1.9], [2, 2.4]]);

  it("joinQualities: the join where the sound runs on is hard, the others clean; no envelope: unknown", () => {
    expect(joinQualities(words, env)).toEqual(["clean", "hard", "clean"]);
    expect(joinQualities(words, undefined)).toEqual(["unknown", "unknown", "unknown"]);
    // Cached per words and envelope.
    expect(joinQualities(words, env)).toBe(joinQualities(words, env));
  });

  it("widenToClean: the nearest range whose two ends are good, at most 4 items out", () => {
    const q: SeamQuality[] = ["clean", "hard", "clean", "hard", "hard", "hard", "hard", "hard", "clean"];
    const join = (i: number) => q[i] ?? "clean";
    // Cutting item 2 alone: the join before it (1|2) is hard → widen left to 1; after it (2|3) clean.
    expect(widenToClean(10, 2, 2, join)).toEqual({ from: 1, to: 2 });
    // Already good on both sides: nothing to suggest.
    expect(widenToClean(10, 1, 2, join)).toBeUndefined();
    // Item 4: the first good join on the right is 4 items out (8|9).
    expect(widenToClean(10, 4, 4, join)).toEqual({ from: 3, to: 8 });
    // With hard joins further than 4 items: none near enough.
    const far = (i: number): SeamQuality => (i >= 3 && i <= 12 ? "hard" : "clean");
    expect(widenToClean(20, 4, 4, far)).toBeUndefined();
    expect(widenToClean(20, 4, 4, far, 9)).toEqual({ from: 3, to: 13 });
  });

  it("auditSeams: a new edge in the middle of speech is hard; a split or renamed clips are nothing new", () => {
    const sources = new Map([["a", { kind: "video" as const, duration: 4, width: 10, height: 10, hasAudio: true }]]);
    const envs = new Map([["a", env]]);
    const p0 = parseProject({ format: { fps: 30 }, assets: [{ id: "a", type: "video", path: "a.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "a", track: "v1", start: 0, in: 0, out: 4 }] });
    // A split with nothing removed: the two new edges are a continuous join.
    const split = splitClip(p0, sources, "c1", 1.7).project;
    expect(auditSeams(p0, split, sources, envs)).toEqual([]);
    // The clip now ends in the middle of the breath at 1.7.
    const short = structuredClone(p0);
    short.clips[0]!.out = 1.7;
    expect(auditSeams(p0, short, sources, envs)).toEqual([{ clip: "c1", side: "out", at: 1.7, quality: "hard" }]);
    // Ending in a silence is clean.
    short.clips[0]!.out = 1.96;
    expect(auditSeams(p0, short, sources, envs)[0]!.quality).toBe("clean");
    // The same edges under other clip ids: nothing new.
    const renamed = structuredClone(split);
    for (const c of renamed.clips) c.id = `x${c.id}`;
    expect(auditSeams(split, renamed, sources, envs)).toEqual([]);
  });
});

describe("speech islands (round 2, W2)", () => {
  it("joins silences under 40 ms, drops runs under 30 ms, and reaches the two ends of the file", () => {
    // 35 ms gap (joined), 45 ms gap (not), a 25 ms blip alone, sound to the file's last value.
    const e = fakeEnvelope(3, [[0, 0.4], [0.435, 0.8], [0.845, 1.2], [1.6, 1.625], [2.5, 3]], -20, -60, { voice: true });
    expect(speechIslands(e)).toEqual([[0, 0.8], [0.845, 1.2], [2.5, 3]]);
    // Cached per envelope.
    expect(speechIslands(e)).toBe(speechIslands(e));
    // The silences between them, clipped to the range asked.
    expect(silencesBetween(e, 0.5, 2.7).map(([a, b]) => [+a.toFixed(3), +b.toFixed(3)])).toEqual([[0.8, 0.845], [1.2, 2.5]]);
    expect(silencesBetween(e, 0.1, 0.3)).toEqual([]);
    expect(silencesBetween(e, 1.3, 1.4)).toEqual([[1.3, 1.4]]);
  });

  it("the threshold: 12 dB over the floor, never more than 30 dB under the speech level", () => {
    // Floor −60, speech −20: −48. A breath at −50 is not speech, a soft syllable at −45 is.
    const levels = new Float64Array(400).fill(-60);
    for (let i = 100; i < 120; i++) levels[i] = -50;
    for (let i = 200; i < 220; i++) levels[i] = -45;
    const e = { ...makeEnvelope(levels), floor: -60, speech: -20 };
    expect(speechIslands(e)).toEqual([[1, 1.1]]);
  });
});

describe("placeEdge (round 2, W4)", () => {
  const voice = (spans: [number, number][]) => fakeEnvelope(4, spans, -20, -60, { voice: true });
  const place = (env: ReturnType<typeof voice> | undefined, r: Partial<PlaceRequest> & Pick<PlaceRequest, "side" | "wanted">) =>
    placeEdge(env, { grid: frames30, bounds: { lo: 0, hi: 4 }, ...r });
  // Kept sound 1.0–1.5, a 200 ms silence, removed sound 1.7–2.2.
  const env = voice([[1, 1.5], [1.7, 2.2]]);
  const air = Math.min(1.5 + AIR_OUT, 1.7 - GUARD);

  it("out, the reported join 150 ms late (inside the removed word): still in the silence, AIR_OUT after the kept sound", () => {
    const r = place(env, { side: "out", wanted: 1.85, kept: { start: 1, end: 1.85 }, removed: { start: 1.85, end: 2.2 } });
    expect(Math.abs(r.time - air)).toBeLessThanOrEqual(1 / 60 + 1e-9);
    expect(r.time).toBeGreaterThanOrEqual(1.5);
    expect(r.time).toBeLessThanOrEqual(1.7);
    expect(r.quality).toBe("clean");
    expect(onGrid(r.time, frames30)).toBe(true);
  });

  it("out, the reported join 150 ms early: the same place", () => {
    const r = place(env, { side: "out", wanted: 1.35, kept: { start: 1, end: 1.35 }, removed: { start: 1.35, end: 2.2 } });
    expect(Math.abs(r.time - air)).toBeLessThanOrEqual(1 / 60 + 1e-9);
    expect(r.quality).toBe("clean");
  });

  it("in: AIR_IN before the kept sound", () => {
    // Removed 1.0–1.5, kept from 1.7.
    const r = place(env, { side: "in", wanted: 1.6, kept: { start: 1.7, end: 2.2 }, removed: { start: 1, end: 1.5 } });
    expect(Math.abs(r.time - (1.7 - AIR_IN))).toBeLessThanOrEqual(1 / 60 + 1e-9);
    expect(r.time).toBeLessThanOrEqual(1.7);
    expect(r.quality).toBe("clean");
  });

  it("no kept word next to it (a kept pause): the wanted time, when it is inside the silence", () => {
    const r = place(env, { side: "out", wanted: 1.6, removed: { start: 1.7, end: 2.2 } });
    expect(r.time).toBeCloseTo(1.6, 9);
  });

  it("a silence with no frame inside: the frame nearest its middle", () => {
    // 40 ms of silence, 1.025–1.065; frames of 24 fps from 0.024: 1.024 and 1.0657.
    const e = voice([[0.5, 1.025], [1.065, 1.5]]);
    const grid = { origin: 0.024, step: 1 / 24 };
    const r = placeEdge(e, { side: "out", wanted: 1.04, kept: { start: 0.5, end: 1.03 }, removed: { start: 1.06, end: 1.5 }, grid, bounds: { lo: 0, hi: 4 } });
    expect(r.time).toBeCloseTo(1.0657, 3);
  });

  it("no silence (one breath): the deepest valley, never past either word's middle", () => {
    // Loud 1.0–2.0 with a dip at 1.6–1.65; the words 1.0–1.5 and 1.5–2.0.
    const levels = new Float64Array(800).fill(-60);
    for (let i = 200; i < 400; i++) levels[i] = -20;
    for (let i = 320; i < 330; i++) levels[i] = -42;
    const e = { ...makeEnvelope(levels), floor: -60, speech: -20, voice: true as const };
    const r = place(e, { side: "out", wanted: 1.5, kept: { start: 1, end: 1.5 }, removed: { start: 1.5, end: 2 } });
    expect(r.time).toBeCloseTo(1.6333, 3);
    expect(r.time).toBeGreaterThanOrEqual(1.25);
    expect(r.time).toBeLessThanOrEqual(1.75);
    expect(r.quality).not.toBe("clean");
    // A dip past the removed word's middle is not reached.
    const far = new Float64Array(levels);
    far.fill(-20, 320, 330);
    for (let i = 360; i < 370; i++) far[i] = -42;
    const r2 = place({ ...makeEnvelope(far), floor: -60, speech: -20, voice: true as const }, { side: "out", wanted: 1.5, kept: { start: 1, end: 1.5 }, removed: { start: 1.5, end: 1.7 } });
    expect(r2.time).toBeLessThanOrEqual(1.6 + 1e-9);
  });

  it("two silences in the span: the longer one near the kept word's edge wins over a short one", () => {
    // Kept 1.0–1.3, a 50 ms gap (a stop inside the word), 1.35–1.5, then 200 ms of silence.
    const e = voice([[1, 1.3], [1.35, 1.5], [1.7, 2.2]]);
    const r = place(e, { side: "out", wanted: 1.5, kept: { start: 1, end: 1.5 }, removed: { start: 1.7, end: 2.2 } });
    expect(r.time).toBeGreaterThan(1.5);
    expect(r.time).toBeLessThan(1.7);
  });

  it("a mix envelope too flat to show pauses (15 dB): round 1's narrow search", () => {
    const flat = fakeEnvelope(4, [[1, 1.5], [1.7, 2.2]], -45, -60);
    const req = { side: "out" as const, wanted: 1.52, kept: { start: 1, end: 1.5 }, removed: { start: 1.6, end: 2.2 } };
    const l = edgeLimits("out", req.wanted, req.kept, req.removed);
    expect(place(flat, req)).toEqual(refineEdge(flat, { side: "out", wanted: req.wanted, lo: l.lo, hi: l.hi, grid: frames30 }));
    // No envelope: the frame nearest to wanted.
    const none = place(undefined, req);
    expect(none.time).toBeCloseTo(46 / 30, 9);
    expect(none.quality).toBe("unknown");
  });

  it("a loose word: the search goes MAX_REACH from wanted on its side, not to its middle", () => {
    const span = placeSpan({ side: "out", wanted: 1.5, kept: { start: 1, end: 1.5 }, removed: { start: 1.5, end: 3, loose: true }, bounds: { lo: 0, hi: 4 } });
    expect(span).toEqual({ lo: 1.25, hi: 1.8 });
  });

  it("seeded random cases: on the grid, inside the span, the same answer twice", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let n = 0; n < 200; n++) {
      const spans: [number, number][] = [];
      for (let t = 0.2; t < 3.8; ) {
        const len = 0.05 + rnd() * 0.4;
        spans.push([t, Math.min(3.9, t + len)]);
        t += len + rnd() * 0.15;
      }
      const e = voice(spans);
      const a = 0.5 + rnd() * 2.5;
      const kept = { start: a - 0.3, end: a };
      const removed = { start: a + rnd() * 0.1, end: a + 0.4 };
      const side = rnd() < 0.5 ? "out" : "in";
      const grid = { origin: rnd() * 0.03, step: 1 / [24, 25, 30, 60][Math.floor(rnd() * 4)]! };
      const req: PlaceRequest = side === "out" ? { side, wanted: a, kept, removed, grid, bounds: { lo: 0, hi: 4 } } : { side, wanted: a, kept: removed, removed: kept, grid, bounds: { lo: 0, hi: 4 } };
      const r = placeEdge(e, req);
      expect(onGrid(r.time, grid)).toBe(true);
      const sp = placeSpan(req);
      expect(r.time).toBeGreaterThanOrEqual(sp.lo - grid.step);
      expect(r.time).toBeLessThanOrEqual(sp.hi + grid.step);
      expect(placeEdge(e, req)).toEqual(r);
    }
  });
});
