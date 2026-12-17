/** The cut refiner (src/core/cut-refine.ts): where a cut lands for the sound. Pure. */
import { describe, expect, it } from "vitest";
import { dbAt, decodeEnvelope, makeEnvelope, maxDb } from "../src/core/audio-envelope.js";
import { edgeLimits, LISTEN, nearestOnGrid, refineByWords, refineEdge, WORD_SLACK, type EdgeRequest } from "../src/core/cut-refine.js";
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
