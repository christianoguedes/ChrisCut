/**
 * The clips around a time (web/src/engine/clip-window.ts): what the preview
 * looks at on every frame instead of the whole timeline.
 */
import { describe, expect, it } from "vitest";
import type { ResolvedClip } from "../src/core/timeline.js";
import { ClipWindow } from "../web/src/engine/clip-window.js";

const clip = (id: number, start: number, end: number) => ({ clip: { id: `c${id}` }, start, end }) as unknown as ResolvedClip;

/** Small deterministic generator, so a failure can be reproduced. */
function rng(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

describe("ClipWindow", () => {
  it("holds every clip that plays in the span asked, in the timeline's order", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = rng(seed);
      const total = [3, 60, 900, 3600, 20000][seed - 1]!;
      const clips: ResolvedClip[] = [];
      for (let i = 0; i < 400; i++) {
        const start = r() * total;
        // Mostly short clips, a few that span most of the project (music, a logo).
        const length = r() < 0.03 ? r() * total : 0.2 + r() * 8;
        clips.push(clip(i, start, start + length));
      }
      const w = new ClipWindow(clips);
      for (let n = 0; n < 300; n++) {
        const t = r() * total * 1.1 - total * 0.05;
        const got = w.around(t, t + 2);
        const playing = clips.filter((c) => c.end > t && c.start <= t + 2);
        for (const c of playing) expect(got).toContain(c);
        // The timeline's own order (layers are drawn bottom to top).
        const order = got.map((c) => clips.indexOf(c));
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(new Set(got).size).toBe(got.length);
      }
    }
  });

  it("looks at a few clips of a long project, not at all of them", () => {
    const clips: ResolvedClip[] = [];
    for (let i = 0; i < 900; i++) clips.push(clip(i, i * 4, i * 4 + 4));
    clips.push(clip(900, 0, 3600));
    const w = new ClipWindow(clips);
    expect(w.around(1800, 1802).length).toBeLessThan(12);
    expect(w.around(1800, 1802)).toContain(clips[900]);
  });

  it("gives the same list while the playhead stays in the same slices, and copes with an empty timeline and odd times", () => {
    const w = new ClipWindow([clip(1, 0, 10), clip(2, 10, 20)]);
    expect(w.around(1, 3)).toBe(w.around(1.2, 3.2));
    expect(w.around(-5, -3).map((c) => c.clip.id)).toEqual(["c1"]);
    expect(w.around(1e9, 1e9 + 2).length).toBeLessThanOrEqual(1);
    expect(w.around(Number.NaN, Number.NaN)).toEqual([]);
    expect(new ClipWindow([]).around(0, 2)).toEqual([]);
    expect(new ClipWindow([clip(1, 0, Number.POSITIVE_INFINITY)]).around(5, 7).length).toBe(1);
  });
});
