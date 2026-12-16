import { describe, expect, it } from "vitest";
import {
  addClip, addSubtitle, addTrack, deleteClip, moveClip, moveSubtitle, moveTrack, removeTrack,
  snapPoints, snapTo, splitClip, trimEnd, trimStart, updateClip,
  applyDissolve, defaultDissolveTarget, rippleDelete, rippleTrim, setAnimated, setPropAt, toggleKeyframe, setTransition,
  shownKeyframes,
} from "../src/core/edit.js";
import { syncLinked } from "../src/core/edit.js";
import type { SourceInfo } from "../src/core/timeline.js";
import { parseProject } from "../src/schema/project.js";

const sources = new Map<string, SourceInfo>([
  ["v", { kind: "video", duration: 10, width: 1080, height: 1920, hasAudio: true }],
  ["img", { kind: "image", duration: 0, width: 400, height: 160, hasAudio: false }],
]);

const base = parseProject({
  format: { fps: 30 },
  assets: [
    { id: "v", type: "video", path: "v.mp4" },
    { id: "img", type: "image", path: "logo.png" },
  ],
  tracks: [{ id: "v1" }, { id: "v2" }],
  clips: [{ id: "c1", asset: "v", track: "v1", start: 1, in: 2, out: 6 }],
  subtitles: { items: [{ start: 0, end: 1, text: "a" }, { start: 2, end: 3, text: "b" }] },
});

describe("edit operations", () => {
  it("never mutates the input and stays valid", () => {
    const before = JSON.stringify(base);
    const p = trimStart(splitClip(base, sources, "c1", 3).project, sources, "c1", 1.5);
    expect(JSON.stringify(base)).toBe(before);
    expect(() => parseProject(p)).not.toThrow();
  });

  it("adds clips: videos full length, images with default duration and native size", () => {
    const { project, clipId } = addClip(base, sources, { assetId: "v", trackId: "v2", start: 0.51 });
    const c = project.clips.find((c) => c.id === clipId)!;
    expect(c).toMatchObject({ start: 0.5, in: 0, out: 10 }); // snapped to frame 15 @30fps
    const img = addClip(base, sources, { assetId: "img", trackId: "v2", start: 0 });
    const ci = img.project.clips.find((c) => c.id === img.clipId)!;
    expect(ci).toMatchObject({ duration: 5, transform: { fit: "none" } });
  });

  it("moves in time and between tracks", () => {
    const p = moveClip(base, "c1", 4.02, "v2");
    expect(p.clips[0].track).toBe("v2");
    expect(p.clips[0].start).toBeCloseTo(121 / 30, 6);
    expect(moveClip(base, "c1", -5).clips[0].start).toBe(0);
  });

  it("trims the left edge keeping the right edge content in place", () => {
    const p = trimStart(base, sources, "c1", 2); // start 1→2, in 2→3, end stays 5
    expect(p.clips[0]).toMatchObject({ start: 2, in: 3, out: 6 });
    // cannot go before the start of the file: in would be < 0
    const q = trimStart(base, sources, "c1", -10);
    expect(q.clips[0]).toMatchObject({ start: 0, in: 1, out: 6 });
  });

  it("trims the right edge within the file length", () => {
    expect(trimEnd(base, sources, "c1", 3).clips[0]).toMatchObject({ out: 4 });
    expect(trimEnd(base, sources, "c1", 99).clips[0]).toMatchObject({ out: 10 });
    expect(trimEnd(base, sources, "c1", 0).clips[0].out).toBeCloseTo(2 + 1 / 30, 5); // min 1 frame
  });

  it("splits at the playhead", () => {
    const { project, newId } = splitClip(base, sources, "c1", 3);
    const [a, b] = project.clips;
    expect(a).toMatchObject({ id: "c1", start: 1, in: 2, out: 4 });
    expect(b).toMatchObject({ id: newId, start: 3, in: 4, out: 6 });
    expect(splitClip(base, sources, "c1", 0.5).newId).toBeNull(); // outside the clip
  });

  it("deletes and updates", () => {
    expect(deleteClip(base, "c1").clips).toHaveLength(0);
    const p = updateClip(base, "c1", { transform: { scale: 2 } as never, chromaKey: { color: "blue" } as never });
    expect(p.clips[0].transform).toMatchObject({ scale: 2, fit: "contain" });
    expect(updateClip(p, "c1", { chromaKey: undefined }).clips[0].chromaKey).toBeUndefined();
  });

  it("manages tracks", () => {
    const { project, trackId } = addTrack(base);
    expect(trackId).toBe("v3");
    expect(moveTrack(project, "v3", -1).tracks.map((t) => t.id)).toEqual(["v1", "v3", "v2"]);
    expect(removeTrack(base, "v1").clips).toHaveLength(0);
  });

  it("edits subtitles", () => {
    const moved = moveSubtitle(base, 1, 5);
    expect(moved.subtitles.items[1]).toMatchObject({ start: 5, end: 6 });
    const { project, index } = addSubtitle(base, 1.2, "nova");
    expect(project.subtitles.items[index]).toMatchObject({ start: 1.2, text: "nova" });
    expect(project.subtitles.items.map((i) => i.text)).toEqual(["a", "nova", "b"]);
  });

  it("snaps to edges and playhead", () => {
    const pts = snapPoints(base, sources, { playhead: 7.5 });
    expect(pts).toEqual([0, 1, 2, 3, 5, 7.5]);
    expect(snapTo(4.95, pts, 0.1)).toEqual({ t: 5, snapped: 5 });
    expect(snapTo(4.5, pts, 0.1).snapped).toBeNull();
  });
});


describe("phase 4 edit operations", () => {
  const p0 = () =>
    parseProject({
      format: { fps: 10 },
      assets: [{ id: "a", type: "video", path: "a.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "A", asset: "a", track: "v1", start: 0, in: 0, out: 2 },
        { id: "B", asset: "a", track: "v1", start: 2, in: 3, out: 5 },
        { id: "C", asset: "a", track: "v1", start: 6, in: 0, out: 1 },
      ],
    });
  const srcs = new Map([["a", { kind: "video" as const, duration: 10, width: 100, height: 100, hasAudio: true }]]);
  const frame = { width: 1080, height: 1920 };

  it("dissolve on the end of A becomes B's transitionIn (cross dissolve)", () => {
    const r = applyDissolve(p0(), srcs, "A", "out", 1);
    expect(r).toMatchObject({ clipId: "B", side: "in" });
    expect(r.project.clips[1].transitionIn).toEqual({ type: "dissolve", duration: 1, cross: true });
    expect(r.project.clips[0].transitionOut).toBeUndefined();
    // B's end touches nothing: fade out.
    const f = applyDissolve(r.project, srcs, "B", "out", 0.5);
    expect(f.project.clips[1].transitionOut).toEqual({ type: "dissolve", duration: 0.5, cross: false });
    expect(setTransition(f.project, "B", "in", undefined).clips[1].transitionIn).toBeUndefined();
  });

  it("ripple delete and ripple trim close the gap", () => {
    const d = rippleDelete(p0(), srcs, "A");
    expect(d.clips.map((c) => [c.id, c.start])).toEqual([["B", 0], ["C", 4]]);
    const q = rippleTrim(p0(), srcs, "B", 2.5, "start"); // Q: cut the first 0.5 s of B
    expect(q.clips.find((c) => c.id === "B")).toMatchObject({ start: 2, in: 3.5, out: 5 });
    expect(q.clips.find((c) => c.id === "C")!.start).toBe(5.5);
    const w = rippleTrim(p0(), srcs, "B", 3, "end"); // W: cut B after 3 s
    expect(w.clips.find((c) => c.id === "B")).toMatchObject({ start: 2, out: 4 });
    expect(w.clips.find((c) => c.id === "C")!.start).toBe(5);
  });

  it("keyframes: stopwatch, set at time, toggle", () => {
    let p = setAnimated(p0(), "A", "scale", 0, true, frame);
    expect(p.clips[0].keyframes!.scale).toEqual([{ t: 0, v: 1, ease: "linear" }]);
    p = setPropAt(p, "A", "scale", 1, 2);
    expect(p.clips[0].keyframes!.scale!.map((k) => [k.t, k.v])).toEqual([[0, 1], [1, 2]]);
    p = setPropAt(p, "A", "scale", 1, 3); // same time: updates
    expect(p.clips[0].keyframes!.scale!.length).toBe(2);
    p = toggleKeyframe(p, "A", "scale", 0.5, frame); // adds at 0.5 with the interpolated value
    expect(p.clips[0].keyframes!.scale![1]).toMatchObject({ t: 0.5, v: 2 });
    p = toggleKeyframe(p, "A", "scale", 0.5, frame); // removes it
    expect(p.clips[0].keyframes!.scale!.length).toBe(2);
    p = setAnimated(p, "A", "scale", 1, false, frame); // stopwatch off keeps the value at t
    expect(p.clips[0].keyframes).toBeUndefined();
    expect(p.clips[0].transform.scale).toBe(3);
  });
});

describe("Ctrl+D target with no clip selected (defaultDissolveTarget)", () => {
  const srcs = new Map<string, SourceInfo>([...sources, ["a", { kind: "audio", duration: 20, width: 0, height: 0, hasAudio: true }]]);
  // a1: music M 0–3 · v1: A 0–2 | B 2–4 (a cut at 2) · v2 (top): image L 2–7
  const p = (lockV1 = false) =>
    parseProject({
      format: { fps: 30 },
      assets: [
        { id: "v", type: "video", path: "v.mp4" },
        { id: "img", type: "image", path: "logo.png" },
        { id: "a", type: "audio", path: "m.mp3" },
      ],
      tracks: [{ id: "a1" }, { id: "v1", locked: lockV1 }, { id: "v2" }],
      clips: [
        { id: "M", asset: "a", track: "a1", start: 0, in: 0, out: 3 },
        { id: "A", asset: "v", track: "v1", start: 0, in: 0, out: 2 },
        { id: "B", asset: "v", track: "v1", start: 2, in: 2, out: 4 },
        { id: "L", asset: "img", track: "v2", start: 2, duration: 5 },
      ],
    });
  const at = (tt: number, preferTrack?: string, q = p()) => defaultDissolveTarget(q, srcs, tt, { tolerance: 0.25, preferTrack });

  it("an edit point under the playhead: the active track's (a cut: its incoming clip), else the top track's", () => {
    expect(at(2, "v1")).toEqual({ clipId: "B", side: "in" });
    expect(at(2.1, "v1")).toEqual({ clipId: "B", side: "in" });
    expect(at(2)).toEqual({ clipId: "L", side: "in" });
    // Close beats far, even on an audio track.
    expect(at(3)).toEqual({ clipId: "M", side: "out" });
  });

  it("far from every edge: the nearest edit point of a picture clip instead of nothing", () => {
    expect(at(3.3)).toEqual({ clipId: "B", side: "out" }); // 0.7 away; M's end (audio) is nearer but only counts when close
    expect(at(2.7, "v1")).toEqual({ clipId: "B", side: "in" });
    expect(at(6)).toEqual({ clipId: "L", side: "out" });
  });

  it("skips locked tracks; no clip at all: undefined", () => {
    expect(at(2, "v1", p(true))).toEqual({ clipId: "L", side: "in" });
    expect(at(2, undefined, parseProject({ ...p(), clips: [] }))).toBeUndefined();
  });
});

describe("syncLinked is idempotent after a cut (a second pass, as the store runs, changes nothing)", () => {
  // Linked captions of 1 s, each with two words, over the clips of file "v".
  const caps = (clip: string, from: number, n: number, first = 1) =>
    Array.from({ length: n }, (_, i) => {
      const s = from + i;
      return {
        id: `s${first + i}`,
        clip,
        start: s,
        end: s + 1,
        text: `w${2 * i} w${2 * i + 1}`,
        words: [
          { text: `w${2 * i}`, start: s, end: s + 0.5 },
          { text: `w${2 * i + 1}`, start: s + 0.5, end: s + 1 },
        ],
      };
    });
  const project = (clips: unknown[], items: unknown[]) =>
    parseProject({ format: { fps: 30 }, assets: [{ id: "v", type: "video", path: "v.mp4" }], tracks: [{ id: "v1" }], clips, subtitles: { items } });
  const twice = (p: ReturnType<typeof project>, x: ReturnType<typeof project>) => {
    const once = syncLinked(p, x);
    expect(syncLinked(p, once)).toEqual(once);
    return once;
  };

  it("a head cut of a clip at 0: the clip stays at 0, its captions move earlier", () => {
    const p = project([{ id: "A", asset: "v", track: "v1", start: 0, in: 0, out: 6 }], caps("A", 0, 6));
    // The first second is cut out (ripple): the clip keeps its id and start, plays from 1 s.
    const x = project([{ id: "A", asset: "v", track: "v1", start: 0, in: 1, out: 6 }], caps("A", 0, 6));
    const once = twice(p, x);
    expect(once.clips[0].start).toBe(0);
    expect(once.subtitles.items.map((it) => it.start)).toEqual([0, 1, 2, 3, 4]);
    expect(once.subtitles.items.every((it) => it.clip === "A")).toBe(true);
  });

  it("a head cut of a clip at 5 with a clip before it: the clip does not move over the previous one", () => {
    const clips = (inB: number) => [
      { id: "A", asset: "v", track: "v1", start: 0, in: 0, out: 5 },
      { id: "B", asset: "v", track: "v1", start: 5, in: inB, out: 10 },
    ];
    const items = [...caps("A", 0, 5), ...caps("B", 5, 5, 6)];
    const p = project(clips(5), items);
    const once = twice(p, project(clips(6), items));
    expect(once.clips.find((c) => c.id === "B")!.start).toBe(5);
    expect(once.subtitles.items.filter((it) => it.clip === "B").map((it) => it.start)).toEqual([5, 6, 7, 8]);
  });

  it("a middle cut (the clip split, the gap closed)", () => {
    const p = project([{ id: "A", asset: "v", track: "v1", start: 0, in: 0, out: 6 }], caps("A", 0, 6));
    const x = project(
      [
        { id: "A", asset: "v", track: "v1", start: 0, in: 0, out: 2 },
        { id: "A2", asset: "v", track: "v1", start: 2, in: 3, out: 6 },
      ],
      caps("A", 0, 6),
    );
    const once = twice(p, x);
    expect(once.subtitles.items.map((it) => [it.clip, it.start])).toEqual([["A", 0], ["A", 1], ["A2", 2], ["A2", 3], ["A2", 4]]);
  });

  it("a tail cut", () => {
    const p = project([{ id: "A", asset: "v", track: "v1", start: 0, in: 0, out: 6 }], caps("A", 0, 6));
    const once = twice(p, project([{ id: "A", asset: "v", track: "v1", start: 0, in: 0, out: 5 }], caps("A", 0, 6)));
    expect(once.subtitles.items.map((it) => it.start)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("keyframe diamonds on the timeline: level of detail (shownKeyframes)", () => {
  // An auto reframe: a key every 1/30 s over 20 s (600 keys), plus a few irregular ones.
  const times = [...new Set([...Array.from({ length: 600 }, (_, i) => Math.round((i / 30) * 10000) / 10000), 3.05, 7.75, 12.35])].sort((a, b) => a - b);
  const MIN = 12;
  const gaps = (shown: { t: number }[], pps: number) => shown.slice(1).map((k, i) => (k.t - shown[i].t) * pps);

  it("zoomed out: a few diamonds, never closer than the minimum, each standing for the hidden ones", () => {
    for (const pps of [2, 10, 40, 100]) {
      const shown = shownKeyframes(times, pps, MIN);
      expect(shown.length).toBeLessThan(times.length);
      expect(shown.length).toBeGreaterThan(0);
      expect(Math.min(...gaps(shown, pps))).toBeGreaterThanOrEqual(MIN - 1e-6);
      // Sorted, real keyframes, and every key is either shown or counted once.
      expect(shown.map((k) => k.t)).toEqual([...shown.map((k) => k.t)].sort((a, b) => a - b));
      for (const k of shown) expect(times).toContain(k.t);
      expect(shown.reduce((n, k) => n + 1 + k.hidden, 0)).toBe(times.length);
      // The clip's width holds about as many as fit.
      expect(shown.length).toBeGreaterThanOrEqual(Math.floor((20 * pps) / (2 * MIN)));
    }
  });

  it("all of them once there is room (the maximum zoom)", () => {
    const shown = shownKeyframes(times, 2000, MIN);
    expect(shown.map((k) => k.t)).toEqual(times);
    expect(shown.every((k) => k.hidden === 0)).toBe(true);
    // Few keys far apart: all, at any zoom.
    expect(shownKeyframes([0, 5, 10], 5, MIN).map((k) => k.t)).toEqual([0, 5, 10]);
  });

  it("stable: the diamonds shown zoomed out stay as the zoom grows (more appear between them)", () => {
    let prev = shownKeyframes(times, 4, MIN).map((k) => k.t);
    let kept = 0;
    let total = 0;
    for (let pps = 6; pps <= 2000; pps *= 1.5) {
      const now = new Set(shownKeyframes(times, pps, MIN).map((k) => k.t));
      expect(now.size).toBeGreaterThanOrEqual(prev.length);
      kept += prev.filter((tt) => now.has(tt)).length;
      total += prev.length;
      prev = [...now];
    }
    expect(kept / total).toBeGreaterThan(0.9);
    // The same answer every time (no flicker on a re-render).
    expect(shownKeyframes(times, 37, MIN)).toEqual(shownKeyframes([...times].reverse(), 37, MIN));
  });

  it("pinned keys (the one dragged, the one at the playhead) always show", () => {
    const shown = shownKeyframes(times, 10, MIN).map((k) => k.t);
    const hidden = times.find((tt) => !shown.includes(tt))!;
    const pinned = shownKeyframes(times, 10, MIN, [hidden]);
    expect(pinned.map((k) => k.t)).toContain(hidden);
    // The others keep their distance from it.
    const others = pinned.filter((k) => k.t !== hidden);
    expect(Math.min(...others.map((k) => Math.abs(k.t - hidden) * 10))).toBeGreaterThanOrEqual(MIN - 1e-6);
    expect(shownKeyframes([], 10, MIN)).toEqual([]);
  });
});
