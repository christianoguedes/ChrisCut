import { describe, expect, it } from "vitest";
import {
  addClip, addSubtitle, addTrack, deleteClip, moveClip, moveSubtitle, moveTrack, removeTrack,
  snapPoints, snapTo, splitClip, trimEnd, trimStart, updateClip,
  applyDissolve, defaultDissolveTarget, rippleDelete, rippleTrim, setAnimated, setPropAt, toggleKeyframe, setTransition,
  shownKeyframes, flipClip, insertGap, shiftFrom, freezeFrame, freezePoint, FREEZE_SECONDS,
} from "../src/core/edit.js";
import { cropOf, croppedPlacement, placeClip } from "../src/core/layout.js";
import { syncLinked } from "../src/core/edit.js";
import type { SourceInfo } from "../src/core/timeline.js";
import { frameSize, parseProject, type Project } from "../src/schema/project.js";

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
    // A photo larger than the frame is shown whole (at its own size only its middle would show).
    const photos = new Map(sources).set("img", { kind: "image", duration: 0, width: 4032, height: 3024, hasAudio: false });
    const big = addClip(base, photos, { assetId: "img", trackId: "v2", start: 0 });
    expect(big.project.clips.find((c) => c.id === big.clipId)!).toMatchObject({ duration: 5, transform: { fit: "contain" } });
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
    // The start of the timeline wins over a closer point (a caption that begins 0.03 s in), when both are in reach.
    expect(snapTo(0.04, [0, 0.03, 2], 0.1)).toEqual({ t: 0, snapped: 0 });
    expect(snapTo(0.04, [0, 0.03, 2], 0.02)).toEqual({ t: 0.03, snapped: 0.03 });
    expect(snapTo(0.04, [0.03, 2], 0.1)).toEqual({ t: 0.03, snapped: 0.03 });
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

describe("a linked caption dragged past the start of the timeline", () => {
  const base = (): Project =>
    parseProject({
      format: { fps: 30 },
      assets: [{ id: "v", type: "video", path: "v.mp4" }],
      tracks: [{ id: "v1", name: "v1" }],
      clips: [{ id: "c1", asset: "v", track: "v1", start: 2, in: 0, out: 10 }],
      subtitles: {
        items: [
          { id: "s1", clip: "c1", start: 2.5, end: 3.5, text: "um", words: [{ text: "um", start: 2.5, end: 3.5 }] },
          { id: "s2", clip: "c1", start: 8, end: 9, text: "dois", words: [{ text: "dois", start: 8, end: 9 }] },
        ],
      },
    });

  it("the clip stops at 0 and every caption of it moves as far as the clip did: none before 0, the same words under the same picture", () => {
    const p = base();
    // The last caption dragged 5 s to the left; the clip can only go 2 s.
    const q = syncLinked(p, moveSubtitle(p, 1, 3));
    expect(q.clips[0].start).toBe(0);
    expect(q.subtitles.items.map((s) => [s.id, s.start, s.end, s.words![0].start, s.words![0].end])).toEqual([
      ["s1", 0.5, 1.5, 0.5, 1.5],
      ["s2", 6, 7, 6, 7],
    ]);
    expect(() => parseProject(q)).not.toThrow();
    // A second pass, as the store runs, changes nothing.
    expect(syncLinked(p, q)).toEqual(q);
  });

  it("a drag the clip can follow whole is as before", () => {
    const p = base();
    const q = syncLinked(p, moveSubtitle(p, 1, 7));
    expect(q.clips[0].start).toBe(1);
    expect(q.subtitles.items.map((s) => [s.start, s.end])).toEqual([[1.5, 2.5], [7, 8]]);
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

  it("a word that reaches past its clip's edge never gets a time before 0 (the edit was refused as an invalid project)", () => {
    // The last word ends after the clip does (it is kept by its middle), as captions made from the text can.
    const item = { id: "s1", clip: "c1", start: 3, end: 4, text: "muito natalina", words: [{ text: "muito", start: 3, end: 3.6 }, { text: "natalina", start: 3.6, end: 4.08 }] };
    const p = project([{ id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: 4 }], [item]);
    // Reversed: the clip's last word is its first now.
    const reversed = structuredClone(p);
    reversed.clips[0].reverse = true;
    const r = twice(p, reversed);
    expect(() => parseProject(r)).not.toThrow();
    expect(r.subtitles.items[0]).toMatchObject({ start: 0, end: 1, words: [{ text: "natalina", start: 0, end: 0.4 }, { text: "muito", start: 0.4, end: 1 }] });
    // A head cut that leaves the first word half out.
    const early = { id: "s1", clip: "c1", start: 0.3, end: 1, text: "um dois", words: [{ text: "um", start: 0.3, end: 0.7 }, { text: "dois", start: 0.7, end: 1 }] };
    const q = project([{ id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: 4 }], [early]);
    const cut = structuredClone(q);
    cut.clips[0].in = 0.45;
    const h = twice(q, cut);
    expect(() => parseProject(h)).not.toThrow();
    expect(h.subtitles.items[0].words![0]).toMatchObject({ text: "um", start: 0 });
  });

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

describe("flipClip", () => {
  const cropped = (p: ReturnType<typeof parseProject>, id = "c1") => {
    const c = p.clips.find((x) => x.id === id)!;
    const s = sources.get(c.asset)!;
    return croppedPlacement(placeClip({ width: s.width, height: s.height }, frameSize(p), c.transform), cropOf(c.crop));
  };

  it("toggles the field and deletes it when turned off; twice gives back the same project", () => {
    const once = flipClip(base, "c1", "h", sources);
    expect(once.clips[0].transform.flipH).toBe(true);
    expect(once.clips[0].transform.flipV).toBeUndefined();
    const twice = flipClip(once, "c1", "h", sources);
    expect("flipH" in twice.clips[0].transform).toBe(false);
    expect(JSON.stringify(twice)).toBe(JSON.stringify(base));
    expect(flipClip(base, "c1", "v").clips[0].transform.flipV).toBe(true);
    expect(() => parseProject(once)).not.toThrow();
  });

  it("swaps the crop edges of its axis, static and keyed", () => {
    const p = updateClip(base, "c1", {
      crop: { left: 0.1, right: 0.3, top: 0.05, bottom: 0.2, feather: 4 },
      keyframes: { cropLeft: [{ t: 0, v: 0.1, ease: "linear" }, { t: 1, v: 0.2, ease: "linear" }] },
    });
    const h = flipClip(p, "c1", "h", sources).clips[0];
    expect(h.crop).toMatchObject({ left: 0.3, right: 0.1, top: 0.05, bottom: 0.2, feather: 4 });
    expect(h.keyframes?.cropLeft).toBeUndefined();
    expect(h.keyframes?.cropRight?.map((k) => k.v)).toEqual([0.1, 0.2]);
    const v = flipClip(p, "c1", "v", sources).clips[0];
    expect(v.crop).toMatchObject({ left: 0.1, right: 0.3, top: 0.2, bottom: 0.05 });
    expect(JSON.stringify(flipClip(flipClip(p, "c1", "v", sources), "c1", "v", sources))).toBe(JSON.stringify(p));
  });

  it("an uneven static crop keeps the visible part in place (also rotated)", () => {
    for (const rotation of [0, 30]) {
      const p = updateClip(base, "c1", { transform: { fit: "contain", scale: 0.5, x: 400, y: 700, rotation, opacity: 1 }, crop: { left: 0.4, right: 0.1, top: 0.25, bottom: 0, feather: 0 } });
      for (const axis of ["h", "v"] as const) {
        const before = cropped(p);
        const after = cropped(flipClip(p, "c1", axis, sources));
        expect(after.cx).toBeCloseTo(before.cx, 4);
        expect(after.cy).toBeCloseTo(before.cy, 4);
        expect(after.width).toBeCloseTo(before.width, 4);
        expect(after.height).toBeCloseTo(before.height, 4);
      }
    }
  });

  it("a keyed position or crop is left where it is (documented limit)", () => {
    const p = updateClip(base, "c1", { crop: { left: 0.4, right: 0, top: 0, bottom: 0, feather: 0 }, keyframes: { x: [{ t: 0, v: 300, ease: "linear" }, { t: 1, v: 500, ease: "linear" }] } });
    const c = flipClip(p, "c1", "h", sources).clips[0];
    expect(c.keyframes?.x?.map((k) => k.v)).toEqual([300, 500]);
    expect(c.transform.x).toBeUndefined();
  });

  it("a reframed clip: the camera is mirrored about the frame's centre", () => {
    const p = updateClip(base, "c1", {
      transform: { fit: "cover", scale: 1.3, x: 300, rotation: 0, opacity: 1 },
      keyframes: { x: [{ t: 0, v: 300, ease: "linear" }, { t: 2, v: 700, ease: "linear" }] },
      reframe: { smoothness: 0.5, framing: "medium" },
    });
    const c = flipClip(p, "c1", "h", sources).clips[0];
    expect(c.transform.x).toBe(1080 - 300);
    expect(c.keyframes?.x?.map((k) => k.v)).toEqual([780, 380]);
  });
});

describe("a gap and a shift take the captions and their words along", () => {
  const word = (text: string, start: number) => ({ text, start, end: start + 0.4 });
  const sp = parseProject({
    format: { fps: 30 },
    duration: 9,
    assets: [{ id: "v", type: "video", path: "v.mp4" }, { id: "still", type: "image", path: "s.png" }],
    tracks: [{ id: "v1" }, { id: "v2" }],
    clips: [
      { id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: 4 },
      { id: "c2", asset: "v", track: "v1", start: 5, in: 5, out: 8 },
      { id: "o1", asset: "v", track: "v2", start: 6, in: 0, out: 2 },
    ],
    subtitles: {
      items: [
        { id: "s1", clip: "c1", start: 0.5, end: 1.5, text: "um dois", words: [word("um", 0.5), word("dois", 1)] },
        { id: "s2", clip: "c1", start: 2.5, end: 3.5, text: "tres quatro", words: [word("tres", 2.5), word("quatro", 3)] },
        { id: "s3", clip: "c2", start: 5.5, end: 6.5, text: "cinco seis", words: [word("cinco", 5.5), word("seis", 6)] },
        { id: "s4", start: 7, end: 8, text: "solta", words: [word("solta", 7)] },
      ],
    },
  });
  const srcs = new Map<string, SourceInfo>([
    ["v", { kind: "video", duration: 20, width: 1920, height: 1080, hasAudio: true }],
    ["still", { kind: "image", duration: 0, width: 1080, height: 1920, hasAudio: false }],
  ]);
  const caps = (p: Project) => p.subtitles.items.map((s) => [s.id, s.clip, s.start, s.words!.map((w) => w.start)]);
  const starts = (p: Project) => Object.fromEntries(p.clips.map((c) => [c.id, c.start]));

  it("insertGap at 0: every word 5.2 s later, still linked", () => {
    const p = insertGap(sp, 0, 5.2);
    expect(caps(p)).toEqual([
      ["s1", "c1", 5.7, [5.7, 6.2]],
      ["s2", "c1", 7.7, [7.7, 8.2]],
      ["s3", "c2", 10.7, [10.7, 11.2]],
      ["s4", undefined, 12.2, [12.2]],
    ]);
    // Nothing is left for a later edit to cut away.
    expect(syncLinked(sp, p).subtitles.items).toEqual(p.subtitles.items);
  });

  it("freeze frame in the middle of a clip: what is said after it belongs to the new piece, and stays there after another edit", () => {
    const p = freezeFrame(sp, srcs, "c1", 2, "still", 3)!.project;
    const right = p.clips.find((c) => c.asset === "v" && c.in === 2)!;
    expect(right.start).toBe(5);
    expect(caps(p)).toEqual([
      ["s1", "c1", 0.5, [0.5, 1]],
      ["s2", right.id, 5.5, [5.5, 6]],
      ["s3", "c2", 8.5, [8.5, 9]],
      ["s4", undefined, 10, [10]],
    ]);
    const q = syncLinked(p, moveClip(p, "c1", 0.1));
    expect(q.subtitles.items.map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4"]);
  });

  it("shiftFrom: every track from a point on; a clip that spans it stays with its captions", () => {
    const r = shiftFrom(sp, srcs, { from: 2, by: 1 });
    if ("blocked" in r) throw new Error("blocked");
    expect(starts(r.project)).toEqual({ c1: 0, c2: 6, o1: 7 });
    expect(r).toMatchObject({ by: 1, clips: ["c2", "o1"], captions: 2, spanning: ["c1"], unlinked: 0 });
    expect(caps(r.project).map((c) => c[2])).toEqual([0.5, 2.5, 6.5, 8]);
    expect(r.project.subtitles.items[2].words!.map((w) => w.start)).toEqual([6.5, 7]);
    expect(r.project.duration).toBe(10);
  });

  it("shiftFrom on one layer: only its clips and their captions", () => {
    const r = shiftFrom(sp, srcs, { from: 5, by: 0.5, tracks: ["v1"] });
    if ("blocked" in r) throw new Error("blocked");
    expect(starts(r.project)).toEqual({ c1: 0, c2: 5.5, o1: 6 });
    expect(caps(r.project).map((c) => c[2])).toEqual([0.5, 2.5, 6, 7]);
    expect(r.project.duration).toBe(9);
  });

  it("shiftFrom on the captions alone: their clips stay, and the next edit does not drag them", () => {
    const r = shiftFrom(sp, srcs, { from: 2, by: 0.2, tracks: [], captions: true });
    if ("blocked" in r) throw new Error("blocked");
    expect(starts(r.project)).toEqual({ c1: 0, c2: 5, o1: 6 });
    expect(caps(r.project)).toEqual([
      ["s1", "c1", 0.5, [0.5, 1]],
      ["s2", undefined, 2.7, [2.7, 3.2]],
      ["s3", undefined, 5.7, [5.7, 6.2]],
      ["s4", undefined, 7.2, [7.2]],
    ]);
    expect(r).toMatchObject({ captions: 3, unlinked: 2 });
  });

  it("earlier: only as far as there is room", () => {
    expect(shiftFrom(sp, srcs, { from: 5, by: -2 })).toEqual({ blocked: "c1", room: 1 });
    expect(shiftFrom(sp, srcs, { from: 0, by: -1 })).toMatchObject({ room: 0 });
    const r = shiftFrom(sp, srcs, { from: 5, by: -1 });
    if ("blocked" in r) throw new Error("blocked");
    expect(starts(r.project)).toEqual({ c1: 0, c2: 4, o1: 5 });
    expect(caps(r.project).map((c) => c[2])).toEqual([0.5, 2.5, 4.5, 6]);
  });
});

describe("freeze frame (pure)", () => {
  const fz = parseProject({
    format: { fps: 30 },
    assets: [
      { id: "v", type: "video", path: "v.mp4" },
      { id: "img", type: "image", path: "logo.png" },
      { id: "still", type: "image", path: "stills/v-00-00-04-15.png" },
      { id: "m", type: "audio", path: "m.mp3" },
      { id: "anim", type: "hyperframes", path: "anim/index.html" },
    ],
    tracks: [{ id: "v1" }, { id: "v2" }, { id: "a1" }, { id: "lk", locked: true }],
    clips: [
      { id: "c1", asset: "v", track: "v1", start: 1, in: 2, out: 6 },
      { id: "c2", asset: "v", track: "v1", start: 5, in: 6, out: 8 },
      { id: "b1", asset: "img", track: "v2", start: 4, duration: 2 },
      { id: "m1", asset: "m", track: "a1", start: 0, in: 0, out: 10 },
      { id: "lc", asset: "v", track: "lk", start: 0, in: 0, out: 4 },
      { id: "an", asset: "anim", track: "v2", start: 0, duration: 2 },
    ],
    subtitles: { items: [{ start: 2, end: 3.5, text: "spans" }, { start: 3.5, end: 4, text: "after" }, { start: 0, end: 1, text: "before" }] },
  });
  const srcs = new Map<string, SourceInfo>([
    ...sources,
    ["still", { kind: "image", duration: 0, width: 1080, height: 1920, hasAudio: false }],
    ["m", { kind: "audio", duration: 10, width: 0, height: 0, hasAudio: true }],
    ["anim", { kind: "video", duration: 2, width: 1080, height: 1920, hasAudio: false }],
  ]);

  it("the still takes the colour of that instant, with no keyframes of its own", () => {
    const moving = parseProject({
      ...fz,
      clips: fz.clips.map((c) => (c.id === "c1" ? { ...c, color: { look: "warm" }, keyframes: { ...c.keyframes, exposure: [{ t: 2, v: 0 }, { t: 3, v: 0.8 }] } } : c)),
    });
    const r = freezeFrame(moving, srcs, "c1", 3.5, "still")!;
    const still = r.project.clips.find((c) => c.id === r.stillId)!;
    expect(still.color).toEqual({ look: "warm", exposure: 0.4 });
    expect(still.keyframes).toBeUndefined();
    expect(() => parseProject(r.project)).not.toThrow();
  });

  it("splits in the middle, opens 3 s on every track and puts the still there", () => {
    const fp = freezePoint(fz, srcs, "c1", 3.5);
    expect(fp).toEqual({ at: 3.5, sourceTime: 4.5, split: true });
    const r = freezeFrame(fz, srcs, "c1", 3.5, "still")!;
    const p = r.project;
    expect(() => parseProject(p)).not.toThrow();
    const left = p.clips.find((c) => c.id === "c1")!;
    const still = p.clips.find((c) => c.id === r.stillId)!;
    const right = p.clips.find((c) => c.track === "v1" && c.asset === "v" && c.in === 4.5)!;
    expect(left).toMatchObject({ start: 1, in: 2, out: 4.5 });
    expect(still).toMatchObject({ asset: "still", track: "v1", start: 3.5, duration: FREEZE_SECONDS, in: 0 });
    expect(right).toMatchObject({ start: 6.5, out: 6 });
    // Right after the left piece in the list.
    expect(p.clips.indexOf(still)).toBe(p.clips.indexOf(left) + 1);
    // Later clips on every track move; one that spans the cut does not.
    expect(p.clips.find((c) => c.id === "c2")!.start).toBe(8);
    expect(p.clips.find((c) => c.id === "b1")!.start).toBe(7);
    expect(p.clips.find((c) => c.id === "m1")!.start).toBe(0);
    expect(p.subtitles.items.map((s) => [s.text, s.start, s.end])).toEqual([
      ["spans", 2, 3.5],
      ["after", 6.5, 7],
      ["before", 0, 1],
    ]);
  });

  it("the first frame: no split, the still goes in front", () => {
    expect(freezePoint(fz, srcs, "c1", 1)).toEqual({ at: 1, sourceTime: 2, split: false });
    const r = freezeFrame(fz, srcs, "c1", 1.01, "still")!;
    const p = r.project;
    expect(p.clips.filter((c) => c.asset === "v" && c.track === "v1")).toHaveLength(2);
    expect(p.clips.find((c) => c.id === "c1")).toMatchObject({ start: 4, in: 2, out: 6 });
    expect(p.clips.find((c) => c.id === r.stillId)).toMatchObject({ start: 1, duration: 3 });
    expect(p.clips.indexOf(p.clips.find((c) => c.id === r.stillId)!)).toBe(p.clips.findIndex((c) => c.id === "c1") - 1);
  });

  it("nothing outside the clip, on images, audio, animations or a locked track", () => {
    expect(freezePoint(fz, srcs, "c1", 0.5)).toBeNull();
    expect(freezePoint(fz, srcs, "c1", 5)).toBeNull(); // the clip ends at 5
    expect(freezePoint(fz, srcs, "b1", 4.5)).toBeNull();
    expect(freezePoint(fz, srcs, "m1", 4.5)).toBeNull();
    expect(freezePoint(fz, srcs, "an", 1)).toBeNull();
    expect(freezePoint(fz, srcs, "lc", 1)).toBeNull();
    expect(freezePoint(fz, srcs, "nope", 1)).toBeNull();
    expect(freezeFrame(fz, srcs, "c1", 0.5, "still")).toBeNull();
    expect(freezeFrame(fz, srcs, "c1", 3, "missing-asset")).toBeNull();
  });

  it("speed: the still is the right piece's first frame", () => {
    const p = updateClip(fz, "c1", { speed: 2, out: 10 });
    const fp = freezePoint(p, srcs, "c1", 2)!;
    expect(fp.sourceTime).toBe(4); // 1 s on the timeline at 2× = 2 s of the file after in 2
    const r = freezeFrame(p, srcs, "c1", 2, "still")!;
    expect(r.project.clips.find((c) => c.track === "v1" && c.in === fp.sourceTime && c.asset === "v")).toBeTruthy();
    expect(splitClip(p, srcs, "c1", 2).project.clips.find((c) => c.id !== "c1" && c.track === "v1" && c.asset === "v" && c.in !== 6)!.in).toBe(fp.sourceTime);
  });

  it("keyed zoom, position, crop and opacity become the values of that instant; the rest is not copied", () => {
    const p = updateClip(fz, "c1", {
      transform: { fit: "cover", scale: 1, rotation: 10, opacity: 1, flipH: true },
      keyframes: {
        scale: [{ t: 0, v: 1, ease: "linear" }, { t: 4, v: 2, ease: "linear" }],
        x: [{ t: 0, v: 100, ease: "linear" }, { t: 4, v: 500, ease: "linear" }],
        opacity: [{ t: 0, v: 1, ease: "linear" }, { t: 4, v: 0.5, ease: "linear" }],
        cropLeft: [{ t: 0, v: 0, ease: "linear" }, { t: 4, v: 0.4, ease: "linear" }],
        volume: [{ t: 0, v: 1, ease: "linear" }],
      },
      crop: { left: 0, top: 0.1, right: 0, bottom: 0, feather: 6 },
      chromaKey: { enabled: true, color: "green", similarity: 0.2, blend: 0.1 },
      backdrop: { blur: 0.3 },
      transitionIn: { type: "dissolve", duration: 1 },
      reframe: { smoothness: 0.5, framing: "medium" },
      audio: { volume: 2, muted: false, voice: { engine: "local" } },
      transcript: "tr1",
      role: "tarja",
    });
    const r = freezeFrame(p, srcs, "c1", 3, "still")!;
    const s = r.project.clips.find((c) => c.id === r.stillId)!;
    expect(s.transform).toEqual({ fit: "cover", scale: 1.5, rotation: 10, opacity: 0.75, x: 300, flipH: true });
    expect(s.crop).toEqual({ left: 0.2, top: 0.1, right: 0, bottom: 0, feather: 6 });
    expect(s.chromaKey).toMatchObject({ color: "green", similarity: 0.2 });
    expect(s.backdrop).toEqual({ blur: 0.3 });
    for (const k of ["keyframes", "transitionIn", "transitionOut", "reframe", "transcript", "role", "speed", "variables"]) expect(k in s).toBe(false);
    expect(s.audio).toEqual({ volume: 1, muted: false });
  });
});
