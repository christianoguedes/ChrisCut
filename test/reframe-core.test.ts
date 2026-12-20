import { describe, expect, it } from "vitest";
import { transformAt, valueAt } from "../src/core/animation.js";
import { cropOf, croppedPlacement, placeClip } from "../src/core/layout.js";
import {
  aimPoint,
  cropFor,
  applyReframe,
  findCuts,
  followSubject,
  frameHistogram,
  gaussianSmooth,
  hungarian,
  offsetFor,
  reframeGeometry,
  reframeRange,
  reframeWho,
  rdp,
  reviewTrack,
  REFRAME_TRACK_VERSION,
  sigmaSeconds,
  trackPeople,
  trackSubject,
  type ReframeFrame,
  type ReframeSettings,
  type ReframeTarget,
  type ReframeTrack,
} from "../src/core/reframe.js";
import { parseProject, type Project } from "../src/schema/project.js";

const SOURCE = { width: 1920, height: 1080 };
const FRAME = { width: 1080, height: 1920 };
const FPS = 10;

/** A person box centred at (cx, top) with a width and height (fractions of the source). */
const person = (cx: number, w = 0.08, h = 0.6, top = 0.3, score = 0.9): number[] => [cx - w / 2, top, cx + w / 2, top + h, score];

/** Analysed frames from `from` to `to` (source s) at 10 fps. */
function frames(from: number, to: number, people: (t: number) => number[][]): ReframeFrame[] {
  const out: ReframeFrame[] = [];
  for (let i = Math.round(from * FPS); i < Math.round(to * FPS); i++) {
    const t = i / FPS;
    out.push({ t, boxes: people(t) });
  }
  return out;
}

/** A track (v2: every frame's people) and, for the tests that read who is followed, the target asked for. */
type TestTrack = ReframeTrack & { target?: ReframeTarget };
function trackOf(fr: ReframeFrame[], cuts: number[] = [], target?: ReframeTarget): TestTrack {
  return {
    version: REFRAME_TRACK_VERSION,
    source: SOURCE,
    range: { start: fr[0].t, end: fr[fr.length - 1].t + 1 / FPS },
    fps: FPS,
    frames: fr,
    cuts,
    target,
  };
}

function project(clip: Record<string, unknown> = {}): Project {
  return parseProject({
    format: { aspect: "9:16" },
    assets: [{ id: "a", type: "video", path: "a.mp4" }],
    tracks: [{ id: "v1" }],
    clips: [{ id: "c", asset: "a", track: "v1", start: 0, in: 0, out: 6, ...clip }],
  });
}

/** Where a point of the source (fractions u, v) lands in the output at timeline time τ: the render's math. */
function landing(p: Project, tau: number, u: number, v = 0.5): { x: number; y: number } {
  const clip = p.clips[0];
  const pl = placeClip(SOURCE, FRAME, transformAt(clip, tau - clip.start));
  return { x: pl.cx - pl.width / 2 + u * pl.width, y: pl.cy - pl.height / 2 + v * pl.height };
}

/** The frame never shows past the source or its crop. */
function expectCovered(p: Project, until: number) {
  const clip = p.clips[0];
  for (let tau = 0; tau <= until; tau += 1 / 30) {
    const pl = croppedPlacement(placeClip(SOURCE, FRAME, transformAt(clip, tau)), cropOf(clip.crop));
    expect(pl.cx - pl.width / 2).toBeLessThanOrEqual(0.01);
    expect(pl.cx + pl.width / 2).toBeGreaterThanOrEqual(FRAME.width - 0.01);
    expect(pl.cy - pl.height / 2).toBeLessThanOrEqual(0.01);
    expect(pl.cy + pl.height / 2).toBeGreaterThanOrEqual(FRAME.height - 0.01);
  }
}

const settings = (s: Partial<ReframeSettings> = {}): ReframeSettings => ({ smoothness: 0.5, framing: "medium", ...s });

/** Followed box centre per sample (null: nobody). */
const centres = (tr: TestTrack) => followSubject(tr.frames, tr.cuts, tr.target).samples.map((s) => (s.box ? (s.box[0] + s.box[2]) / 2 : null));

describe("reframe math", () => {
  it("Hungarian assignment is optimal (vs brute force), also rectangular", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const perms = (n: number, k: number): number[][] => {
      if (k === 0) return [[]];
      const out: number[][] = [];
      for (const p of perms(n, k - 1)) for (let j = 0; j < n; j++) if (!p.includes(j)) out.push([...p, j]);
      return out;
    };
    for (const [r, c] of [[3, 3], [2, 4], [4, 2], [5, 5], [1, 3]]) {
      for (let rep = 0; rep < 20; rep++) {
        const m = Array.from({ length: r }, () => Array.from({ length: c }, () => Math.round(rnd() * 100)));
        const a = hungarian(m);
        const cost = (as: number[]) => as.reduce((s, col, row) => s + (col >= 0 ? m[row][col] : 0), 0);
        const used = a.filter((x) => x >= 0);
        expect(new Set(used).size).toBe(used.length);
        expect(used.length).toBe(Math.min(r, c));
        let best = Infinity;
        if (r <= c) for (const p of perms(c, r)) best = Math.min(best, cost(p));
        else {
          const tr = Array.from({ length: c }, (_, j) => Array.from({ length: r }, (_, i) => m[i][j]));
          for (const p of perms(r, c)) best = Math.min(best, p.reduce((s, row, col) => s + tr[col][row], 0));
        }
        expect(cost(a)).toBe(best);
      }
    }
  });

  it("gaussian keeps a straight line, flattens a step; RDP keeps a line's ends only", () => {
    const line = Array.from({ length: 50 }, (_, i) => 2 * i + 1);
    const g = gaussianSmooth(line, 3);
    for (let i = 15; i < 35; i++) expect(g[i]).toBeCloseTo(line[i], 6);
    const step = Array.from({ length: 40 }, (_, i) => (i < 20 ? 0 : 10));
    const gs = gaussianSmooth(step, 3);
    expect(gs[19]).toBeGreaterThan(0);
    expect(gs[20]).toBeLessThan(10);
    expect(gs[0]).toBeCloseTo(0, 6);
    const ts = line.map((_, i) => i / 10);
    expect(rdp(ts, line, 0.5)).toEqual([0, 49]);
    const vee = ts.map((t) => Math.abs(t - 2.5) * 100);
    expect(rdp(ts, vee, 0.5)).toEqual([0, 25, 49]);
  });

  it("sigma from smoothness: 0 → 0.15 s, 0.5 → 0.7 s, 1 → 2 s, growing", () => {
    expect(sigmaSeconds(0)).toBeCloseTo(0.15, 6);
    expect(sigmaSeconds(0.5)).toBeCloseTo(0.7, 6);
    expect(sigmaSeconds(1)).toBeCloseTo(2, 6);
    expect(sigmaSeconds(0.25)).toBeGreaterThan(0.15);
    expect(sigmaSeconds(0.25)).toBeLessThan(0.7);
    expect(sigmaSeconds(0.75)).toBeLessThan(2);
  });

  it("colour histograms find a hard cut, not a still picture", () => {
    const fill = (r: number, g: number, b: number) => {
      const px = new Uint8Array(64 * 36 * 3);
      for (let i = 0; i < px.length; i += 3) [px[i], px[i + 1], px[i + 2]] = [r, g, b];
      return frameHistogram(px, 64, 36);
    };
    const red = fill(200, 30, 30);
    const blue = fill(20, 40, 210);
    const sum = red.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 6);
    expect(findCuts([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6], [red, red, red, red, blue, blue, blue])).toEqual([0.4]);
    // No cut within MIN_SHOT_S of the start or of the last cut (a flash makes one cut, not two).
    expect(findCuts([0, 0.1, 0.2, 0.3], [red, blue, blue, blue])).toEqual([]);
    expect(findCuts([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6], [red, red, red, red, blue, red, red])).toEqual([0.4]);
  });
});

describe("tracking the subject", () => {
  it("follows the chosen person; without a target, the most prominent one", () => {
    // A small walker and a big person standing still.
    const fr = frames(0, 4, (t) => [person(0.2 + 0.05 * t, 0.06, 0.4), person(0.8, 0.14, 0.8, 0.1)]);
    const tgt = { t: 1, box: [0.22, 0.3, 0.28, 0.7] as [number, number, number, number] };
    const chosen = followSubject(fr, [], tgt);
    expect(chosen.targetFound).toBe(true);
    chosen.samples.forEach((s, i) => expect((s.box![0] + s.box![2]) / 2).toBeCloseTo(0.2 + 0.05 * fr[i].t, 3));
    const auto = trackSubject(fr, []);
    auto.forEach((s) => expect((s.box![0] + s.box![2]) / 2).toBeCloseTo(0.8, 3));
    // A box where nobody is: not found, the most prominent person.
    const miss = followSubject(fr, [], { t: 1, box: [0.45, 0.0, 0.5, 0.1] });
    expect(miss.targetFound).toBe(false);
    expect((miss.samples[5].box![0] + miss.samples[5].box![2]) / 2).toBeCloseTo(0.8, 3);
  });

  it("re-acquires the target after an occlusion instead of jumping to someone else", () => {
    // Walker 0.2 → 0.4 over 0–2 s, hidden 2.0–2.8 s, comes out further than predicted (a new track).
    const walker = (t: number) => (t < 2 ? person(0.2 + 0.1 * t, 0.06, 0.5) : t >= 2.8 ? person(0.53 + 0.1 * (t - 2.8), 0.06, 0.5) : null);
    const fr = frames(0, 5, (t) => [walker(t), person(0.85, 0.14, 0.8, 0.1)].filter((b): b is number[] => !!b));
    const tr = trackOf(fr, [], { t: 0.5, box: [0.22, 0.3, 0.28, 0.8] });
    const cx = centres(tr);
    fr.forEach((f, i) => {
      if (f.t < 2) expect(cx[i]).toBeCloseTo(0.2 + 0.1 * f.t, 3);
      else if (f.t < 2.75) expect(cx[i]).toBeNull();
      else expect(cx[i]).toBeCloseTo(0.53 + 0.1 * (f.t - 2.8), 3);
    });
  });

  it("falls back to the most prominent person when the target leaves, and after a cut", () => {
    // Shot 1 (0–3 s): the target until 1.5 s, then gone; a second person stays. Shot 2 (3–6 s): new people.
    const fr = frames(0, 6, (t) =>
      t < 3
        ? [...(t < 1.5 ? [person(0.3, 0.06, 0.5)] : []), person(0.7, 0.1, 0.6)]
        : [person(0.2, 0.05, 0.3), person(0.6, 0.15, 0.85, 0.1)],
    );
    const tr = trackOf(fr, [3], { t: 0.5, box: [0.27, 0.3, 0.33, 0.8] });
    const cx = centres(tr);
    fr.forEach((f, i) => {
      if (f.t < 1.5) expect(cx[i]).toBeCloseTo(0.3, 3);
      else if (f.t < 3) expect(cx[i]).toBeCloseTo(0.7, 3);
      else expect(cx[i]).toBeCloseTo(0.6, 3);
    });
  });

  it("without a target, a more prominent person walking in mid-shot does not take the camera from the one in view", () => {
    // A is there from the start (0.3) until 3.5 s; B, much bigger, walks in at 1.5 s and stays. One shot.
    const fr = frames(0, 5, (t) => [...(t < 3.5 ? [person(0.3, 0.06, 0.5)] : []), ...(t >= 1.5 ? [person(0.75, 0.16, 0.85, 0.1)] : [])]);
    const cx = centres(trackOf(fr));
    fr.forEach((f, i) => expect(cx[i]).toBeCloseTo(f.t < 3.5 ? 0.3 : 0.75, 3));
    // The same with a cut before B: the new shot opens on B (only A's shot keeps A).
    const cut = centres(trackOf(fr, [1.5]));
    fr.forEach((f, i) => expect(cut[i]).toBeCloseTo(f.t < 1.5 ? 0.3 : 0.75, 3));
  });

  it("every track ends at a cut (a person at the same place is a new track)", () => {
    // Same box on both sides of the cut: before it the small target, after it the most prominent person.
    const fr = frames(0, 4, (t) => (t < 2 ? [person(0.3, 0.06, 0.5), person(0.7, 0.12, 0.7)] : [person(0.3, 0.06, 0.5), person(0.7, 0.12, 0.7)]));
    const tr = trackOf(fr, [2], { t: 0.5, box: [0.27, 0.3, 0.33, 0.8] });
    const cx = centres(tr);
    fr.forEach((f, i) => expect(cx[i]).toBeCloseTo(f.t < 2 ? 0.3 : 0.7, 3));
  });
});

describe("camera path and keyframes", () => {
  it("a walker across the frame stays in the crop's centre, with few keyframes", () => {
    const fr = frames(0, 6, (t) => [person(0.25 + 0.08 * t)]);
    const tr = trackOf(fr);
    const p = applyReframe(project(), "c", tr, settings());
    const clip = p.clips[0];
    expect(clip.transform.fit).toBe("cover");
    expect(clip.transform.scale).toBeCloseTo(1.3, 4);
    expect(clip.reframe).toEqual({ smoothness: 0.5, framing: "medium" });
    expect(clip.keyframes?.x?.length).toBeGreaterThan(1);
    expect(clip.keyframes!.x!.length).toBeLessThan(20); // 60 analysed frames; straight in the middle, eased at the ends
    expect(clip.keyframes?.y).toBeUndefined(); // the head line does not move
    expect(clip.transform.x).toBe(clip.keyframes!.x![0].v);
    for (let tau = 1.5; tau <= 4.5; tau += 0.1) {
      const { x } = landing(p, tau, 0.25 + 0.08 * tau);
      expect(Math.abs(x - FRAME.width / 2)).toBeLessThan(0.02 * FRAME.width);
    }
    for (let tau = 0; tau <= 6; tau += 0.1) {
      const { x } = landing(p, tau, 0.25 + 0.08 * tau);
      expect(Math.abs(x - FRAME.width / 2)).toBeLessThan(0.25 * FRAME.width); // always well inside
    }
    expectCovered(p, 6);
  });

  it("replaces earlier x, y and scale keyframes and keeps the others", () => {
    const fr = frames(0, 6, (t) => [person(0.25 + 0.08 * t)]);
    const before = project({
      keyframes: { scale: [{ t: 0, v: 1 }, { t: 2, v: 2 }], y: [{ t: 0, v: 100 }], opacity: [{ t: 0, v: 0 }, { t: 1, v: 1 }] },
    });
    const p = applyReframe(before, "c", trackOf(fr), settings({ framing: "wide" }));
    const k = p.clips[0].keyframes!;
    expect(k.scale).toBeUndefined();
    expect(k.y).toBeUndefined();
    expect(k.opacity).toHaveLength(2);
    expect(k.x!.length).toBeGreaterThan(1);
    expect(p.clips[0].transform.scale).toBe(1);
    // The result is a valid project.
    expect(() => parseProject(p)).not.toThrow();
  });

  it("a cut makes a hold key and a jump exactly at the cut", () => {
    const fr = frames(0, 6, (t) => [t < 3 ? person(0.3) : person(0.7)]);
    const tr = trackOf(fr, [3]);
    const p = applyReframe(project(), "c", tr, settings());
    const kx = p.clips[0].keyframes!.x!;
    const hold = kx.findIndex((k) => k.ease === "hold");
    expect(hold).toBeGreaterThanOrEqual(0);
    expect(kx[hold].t).toBeCloseTo(2.9, 4);
    expect(kx[hold + 1].t).toBeCloseTo(3, 4);
    expect(kx.filter((k) => k.ease === "hold")).toHaveLength(1);
    // Before the cut person A is centred; from the cut on, person B — no blend across it.
    expect(landing(p, 2.99, 0.3).x).toBeCloseTo(FRAME.width / 2, 0);
    expect(landing(p, 3, 0.7).x).toBeCloseTo(FRAME.width / 2, 0);
    expect(landing(p, 3.5, 0.7).x).toBeCloseTo(FRAME.width / 2, 0);
    expect(valueAt(kx, 2.95)).toBe(kx[hold].v);
  });

  it("smoothness: more smoothing, fewer keyframes and a calmer camera", () => {
    // A walker with a sway (detection jitter / gait).
    const fr = frames(0, 8, (t) => [person(0.3 + 0.05 * t + 0.03 * Math.sin(t * 9))]);
    const tr = trackOf(fr);
    const run = (smoothness: number) => {
      const p = applyReframe(project({ out: 8 }), "c", tr, settings({ smoothness }));
      const kx = p.clips[0].keyframes!.x!;
      let travel = 0;
      let prev = valueAt(kx, 0);
      for (let tau = 1 / 30; tau <= 8; tau += 1 / 30) {
        const v = valueAt(kx, tau);
        travel += Math.abs(v - prev);
        prev = v;
      }
      return { keys: kx.length, travel };
    };
    const responsive = run(0);
    const smooth = run(1);
    expect(smooth.keys).toBeLessThan(responsive.keys);
    expect(smooth.travel).toBeLessThan(responsive.travel * 0.8);
  });

  it("a still subject gets a fixed camera on them", () => {
    const fr = frames(0, 5, (t) => [person(0.62 + 0.004 * Math.sin(t * 13))]);
    const p = applyReframe(project({ out: 5 }), "c", trackOf(fr), settings());
    const clip = p.clips[0];
    expect(clip.keyframes?.x).toBeUndefined();
    expect(clip.keyframes).toBeUndefined();
    expect(landing(p, 2, 0.62).x).toBeCloseTo(FRAME.width / 2, -1);
  });

  it("clamps the camera to the source: a subject at the edge is not centred past it", () => {
    const fr = frames(0, 4, () => [person(0.03, 0.05)]);
    const p = applyReframe(project({ out: 4 }), "c", trackOf(fr), settings({ framing: "wide" }));
    const g = reframeGeometry(SOURCE, FRAME, "wide");
    // The frame's left edge is the source's left edge.
    expect(p.clips[0].transform.x).toBeCloseTo(FRAME.width / 2 - (g.u[0] - 0.5) * g.width, 1);
    expectCovered(p, 4);
  });

  it("framing zoom: tight adds y keyframes, wide has no room; the crop never leaves the source and its crop", () => {
    // Someone who walks and crouches: the head goes down and up.
    const fr = frames(0, 6, (t) => [person(0.2 + 0.1 * t, 0.08, 0.55, 0.2 + 0.2 * Math.max(0, Math.sin(t)))]);
    const tr = trackOf(fr);
    const wide = applyReframe(project(), "c", tr, settings({ framing: "wide" }));
    expect(wide.clips[0].keyframes?.y).toBeUndefined();
    expect(wide.clips[0].transform.scale).toBe(1);
    const tight = applyReframe(project(), "c", tr, settings({ framing: "tight" }));
    expect(tight.clips[0].transform.scale).toBeCloseTo(1.75, 4);
    expect(tight.clips[0].keyframes?.y?.length).toBeGreaterThan(1);
    expectCovered(tight, 6);
    // The head is about a third down from the frame's top.
    const box = followSubject(tr.frames, tr.cuts).samples[30].box!;
    const head = box[1] + 0.1 * (box[3] - box[1]);
    expect(landing(tight, 3, 0.5, head).y / FRAME.height).toBeGreaterThan(0.2);
    expect(landing(tight, 3, 0.5, head).y / FRAME.height).toBeLessThan(0.45);
    // With a crop: the frame stays inside what is left.
    const crop = { left: 0.15, right: 0.1, top: 0.08, bottom: 0.05, feather: 0 };
    const cropped = applyReframe(project({ crop }), "c", tr, settings({ framing: "tight" }));
    expectCovered(cropped, 6);
    const medium = applyReframe(project({ crop }), "c", tr, settings({ framing: "medium" }));
    expectCovered(medium, 6);
    // A heavy vertical crop needs more zoom than the framing's to cover the frame.
    const deep = applyReframe(project({ crop: { top: 0.3, bottom: 0.2 } }), "c", tr, settings({ framing: "wide" }));
    expect(deep.clips[0].transform.scale).toBeCloseTo(2, 4);
    expectCovered(deep, 6);
  });

  it("automatic centring: a person who fits in the frame is shown whole, not cut at the legs with empty room above", () => {
    // 16:9 → 4:5, medium: the frame is 0.77 of the source's height and the person 0.67.
    const frame = { width: 1080, height: 1350 };
    const g = reframeGeometry(SOURCE, frame, "medium");
    const standing = [0.45, 0.3, 0.6, 0.97];
    // Nothing asked: the head a third from the top, the legs cut.
    const plain = aimPoint(standing, g);
    expect(plain.v).toBeCloseTo(standing[1] + 0.1 * 0.67 + g.halfV / 3, 6);
    expect(plain.v + g.halfV).toBeLessThan(standing[3]);
    const c = aimPoint(standing, g, { center: true }).v;
    expect(c - g.halfV).toBeLessThan(standing[1]);
    expect(c + g.halfV).toBeGreaterThan(standing[3]);
    // Less room above the head than a third of the frame.
    expect(standing[1] - (c - g.halfV)).toBeLessThan((2 * g.halfV) / 6);
    // Taller than the frame (tight): by the head, a third from the top.
    const tight = reframeGeometry(SOURCE, frame, "tight");
    expect(aimPoint(standing, tight, { center: true }).v).toBeCloseTo(standing[1] + 0.1 * 0.67 + tight.halfV / 3, 6);
    // Walking closer: the aim never jumps.
    let last = aimPoint([0.4, 0.3, 0.6, 0.6], g, { center: true }).v;
    for (let h = 0.3; h <= 0.7; h += 0.002) {
      const v = aimPoint([0.4, 0.3, 0.6, 0.3 + h], g, { center: true }).v;
      expect(Math.abs(v - last)).toBeLessThan(0.004);
      last = v;
    }
    // center wins over an offset.
    expect(aimPoint(standing, g, { center: true, offset: { x: 0.2, y: -0.3 } })).toEqual(aimPoint(standing, g, { center: true }));
  });

  it("a manual offset moves the frame from the default, and the face never leaves it", () => {
    const frame = { width: 1080, height: 1350 };
    const g = reframeGeometry(SOURCE, frame, "medium");
    const box = [0.45, 0.3, 0.6, 0.97];
    const base = aimPoint(box, g);
    // Down by a tenth of the frame.
    const down = aimPoint(box, g, { offset: { x: 0, y: 0.1 } });
    expect(down.v - base.v).toBeCloseTo(0.1 * 2 * g.halfV, 6);
    expect(down.u).toBe(base.u);
    // As far as asked, the top of the head stays inside the frame…
    const far = aimPoint(box, g, { offset: { x: 0, y: 0.5 } });
    expect(far.v - g.halfV).toBeLessThan(box[1]);
    // …and going up, the face (the top fifth of the box) does too.
    const up = aimPoint(box, g, { offset: { x: 0, y: -0.5 } });
    expect(up.v + g.halfV).toBeGreaterThan(box[1] + 0.2 * (box[3] - box[1]));
    // Sideways the person stays whole in the frame.
    const side = aimPoint(box, g, { offset: { x: 0.5, y: 0 } });
    expect(side.u - g.halfU).toBeLessThanOrEqual(box[0] + 1e-9);
    expect(side.u).toBeGreaterThan(base.u);
    // What the window stores for a dragged frame gives that frame back; a drag past the limit stores the limit.
    const o = offsetFor(box, g, down.u + 0.03, down.v);
    const again = aimPoint(box, g, { offset: o });
    expect(again.u).toBeCloseTo(down.u + 0.03, 3);
    expect(again.v).toBeCloseTo(down.v, 3);
    expect(offsetFor(box, g, base.u, base.v + 2).y).toBeCloseTo((far.v - base.v) / (2 * g.halfV), 3);
  });

  it("center and offset are written on the clip and change its keyframes; a zero offset is not kept", () => {
    const fr = frames(0, 6, (t) => [person(0.3 + 0.05 * t, 0.08, 0.3, 0.3)]);
    const tr = trackOf(fr);
    const plain = applyReframe(project(), "c", tr, settings({ framing: "tight" }));
    expect(plain.clips[0].reframe?.center).toBeUndefined();
    expect(plain.clips[0].reframe?.offset).toBeUndefined();
    const lower = applyReframe(project(), "c", tr, settings({ framing: "tight", offset: { x: 0, y: 0.1 } }));
    expect(lower.clips[0].reframe?.offset).toEqual({ x: 0, y: 0.1 });
    // The frame went down: the picture sits a tenth of the frame higher.
    expect(lower.clips[0].transform.y! - plain.clips[0].transform.y!).toBeCloseTo(-0.1 * FRAME.height, 0);
    expectCovered(lower, 6);
    const centred = applyReframe(project(), "c", tr, settings({ framing: "tight", center: true, offset: { x: 0, y: 0.1 } }));
    expect(centred.clips[0].reframe?.center).toBe(true);
    expect(centred.clips[0].reframe?.offset).toBeUndefined();
    // The person (0.3 of the height) fits in the tight frame: their middle is the frame's middle.
    expect(landing(centred, 3, 0.5, 0.45).y / FRAME.height).toBeCloseTo(0.5, 1);
    expect(applyReframe(project(), "c", tr, settings({ offset: { x: 0, y: 0 } })).clips[0].reframe?.offset).toBeUndefined();
    expect(parseProject(JSON.parse(JSON.stringify(lower))).clips[0].reframe?.offset).toEqual({ x: 0, y: 0.1 });
  });

  it("speed 2× and a trimmed clip map source times to the clip's own time", () => {
    // Source 0–12 s, walker; a cut at source 7 s. Clip plays source 3–9 s at 2× (3 s on the timeline), starting at 10 s.
    const fr = frames(0, 12, (t) => [t < 7 ? person(0.2 + 0.04 * t) : person(0.85 - 0.04 * (t - 7))]);
    const tr = trackOf(fr, [7]);
    const p = applyReframe(project({ start: 10, in: 3, out: 9, speed: 2 }), "c", tr, settings({ smoothness: 0 }));
    const kx = p.clips[0].keyframes!.x!;
    expect(kx[0].t).toBeGreaterThanOrEqual(0);
    expect(kx[kx.length - 1].t).toBeLessThanOrEqual(3 + 1e-6);
    const hold = kx.find((k) => k.ease === "hold")!;
    expect(hold.t).toBeCloseTo((6.9 - 3) / 2, 4);
    expect(kx[kx.indexOf(hold) + 1].t).toBeCloseTo((7 - 3) / 2, 4);
    const subject = (src: number) => (src < 7 ? 0.2 + 0.04 * src : 0.85 - 0.04 * (src - 7));
    for (const tau of [0.5, 1, 1.5, 2.2, 2.6]) {
      const { x } = landing(p, 10 + tau, subject(3 + 2 * tau));
      expect(Math.abs(x - FRAME.width / 2)).toBeLessThan(0.03 * FRAME.width);
    }
    expect(reframeRange(p.clips[0])).toEqual({ start: 3, end: 9 });
  });

  it("a clip without out/duration uses the analysed range; reframe is for video clips only", () => {
    const fr = frames(0, 6, (t) => [person(0.25 + 0.08 * t)]);
    const p = applyReframe(project({ out: undefined, in: 1 }), "c", trackOf(fr), settings());
    const kx = p.clips[0].keyframes!.x!;
    expect(kx[kx.length - 1].t).toBeLessThanOrEqual(5 + 1e-6);
    expect(kx[kx.length - 1].t).toBeGreaterThan(4.5);
    expect(() =>
      parseProject({
        assets: [{ id: "i", type: "image", path: "a.png" }],
        tracks: [{ id: "v1" }],
        clips: [{ id: "c", asset: "i", track: "v1", start: 0, duration: 2, reframe: { smoothness: 0.5, framing: "medium" } }],
      }),
    ).toThrow(/only video clips/);
    expect(parseProject(p).clips[0].reframe).toEqual({ smoothness: 0.5, framing: "medium" });
    const withTarget = applyReframe(project(), "c", trackOf(fr), { target: { t: 1, box: [0.3, 0.3, 0.38, 0.9] } });
    expect(withTarget.clips[0].reframe).toEqual({ target: { t: 1, box: [0.3, 0.3, 0.38, 0.9] }, smoothness: 0.5, framing: "medium" });
  });
});

describe("track v2: every person on every frame", () => {
  // Two people; a cut at 3 s. Values recorded from the version-1 code (one followed person in the track) before the change.
  const twoPeople = (): ReframeFrame[] =>
    frames(0, 6, (t) => (t < 3 ? [person(0.25 + 0.02 * Math.sin(t)), person(0.7 + (0.05 * t) / 6)] : [person(0.4), person(0.8 - 0.03 * t)]));
  const right = { t: 1, box: person(0.7 + 0.05 / 6).slice(0, 4) as [number, number, number, number] };

  it("gives the same keyframes as before for a target", () => {
    const p = applyReframe(project(), "c", trackOf(twoPeople(), [3]), { target: right, smoothness: 0.3, framing: "tight" });
    const c = p.clips[0];
    expect(c.transform).toEqual({ fit: "cover", scale: 1.75, rotation: 0, opacity: 1, x: -726.84, y: 1110.4 });
    expect(c.keyframes).toEqual({
      x: [
        { t: 0, v: -726.84, ease: "linear" },
        { t: 2.9, v: -726.84, ease: "hold" },
        { t: 3, v: -670.83, ease: "linear" },
        { t: 3.2, v: -657.39, ease: "linear" },
        { t: 3.5, v: -618.78, ease: "linear" },
        { t: 3.9, v: -552.34, ease: "linear" },
        { t: 4.9, v: -374.35, ease: "linear" },
        { t: 5.3, v: -306.03, ease: "linear" },
        { t: 5.6, v: -262.7, ease: "linear" },
        { t: 5.8, v: -243.47, ease: "linear" },
        { t: 5.9, v: -238.29, ease: "linear" },
      ],
    });
  });

  it("choosing the other person of the same track centres the camera on them, without a new analysis", () => {
    const fr = frames(0, 6, () => [person(0.3), person(0.7)]);
    const tr = trackOf(fr);
    const left = applyReframe(project(), "c", tr, { target: { t: 2, box: person(0.3).slice(0, 4) as [number, number, number, number] } });
    const rightP = applyReframe(project(), "c", tr, { target: { t: 2, box: person(0.7).slice(0, 4) as [number, number, number, number] } });
    for (const tau of [0.5, 3, 5.5]) {
      expect(landing(left, tau, 0.3).x).toBeCloseTo(FRAME.width / 2, 0);
      expect(landing(rightP, tau, 0.7).x).toBeCloseTo(FRAME.width / 2, 0);
    }
  });

  it("trackPeople: one id per person and shot, in order of appearance; passers-by dropped; the mouth kept", () => {
    const fr = frames(0, 4, (t) => [
      [...person(0.3), t < 2 ? 0.02 : 0.05],
      [...person(0.7), -1],
      ...(t >= 1 && t < 1.5 ? [person(0.5, 0.05, 0.3)] : []), // 5 of 20 frames of its shot
    ]);
    const people = trackPeople(fr, [2]);
    expect(people.map((p) => [p.id, p.shot])).toEqual([
      [0, 0],
      [1, 0],
      [2, 1],
      [3, 1],
    ]);
    expect(people[0].frames).toHaveLength(20);
    expect((people[0].frames[0].box[0] + people[0].frames[0].box[2]) / 2).toBeCloseTo(0.3, 6);
    expect(people[0].frames[0].box[5]).toBe(0.02);
    expect(people[2].frames[0].box[5]).toBe(0.05);
    expect(people[1].frames[3].box[5]).toBe(-1);
  });

  it("reviewTrack says whether the target was found", () => {
    const fr = frames(0, 4, () => [person(0.3), person(0.7)]);
    expect(reviewTrack(trackOf(fr), undefined, { t: 1, box: [0.26, 0.3, 0.34, 0.9] }).targetFound).toBe(true);
    expect(reviewTrack(trackOf(fr), undefined, { t: 1, box: [0.45, 0, 0.5, 0.1] }).targetFound).toBe(false);
    expect(reviewTrack(trackOf(fr)).targetFound).toBeUndefined();
  });
});

describe("pieces of one cut clip: the smooth change of person", () => {
  const fr = frames(0, 6, () => [person(0.3), person(0.7)]);
  const L = { t: 1, box: person(0.3).slice(0, 4) as [number, number, number, number] };
  const R = { t: 4, box: person(0.7).slice(0, 4) as [number, number, number, number] };
  const pieces = (second: Record<string, unknown> = {}) =>
    parseProject({
      format: { aspect: "9:16" },
      assets: [{ id: "a", type: "video", path: "a.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "p1", asset: "a", track: "v1", start: 0, in: 0, out: 3 },
        { id: "p2", asset: "a", track: "v1", start: 3, in: 3, out: 6, ...second },
      ],
    });
  const xAt = (p: Project, id: string, tau: number) => {
    const c = p.clips.find((x) => x.id === id)!;
    return transformAt(c, tau).x!;
  };

  it("starts from the previous piece's last framing and reaches its own path at 0.5 s", () => {
    const tr = trackOf(fr);
    let p = applyReframe(pieces(), "p1", tr, { target: L, by: "speaker" });
    p = applyReframe(p, "p2", tr, { target: R, by: "speaker", enter: "smooth" });
    const p1 = p.clips.find((c) => c.id === "p1")!;
    const p2 = p.clips.find((c) => c.id === "p2")!;
    expect(p2.reframe).toEqual({ target: R, smoothness: 0.5, framing: "medium", by: "speaker", enter: "smooth" });
    const kx = p2.keyframes!.x!;
    expect(kx[0]).toEqual({ t: 0, v: p1.transform.x, ease: "ease" });
    // Its own path (the same settings without the smooth entry) at 0.5 s.
    const plain = applyReframe(pieces(), "p2", tr, { target: R });
    expect(kx[1].t).toBe(0.5);
    expect(kx[1].v).toBeCloseTo(xAt(plain, "p2", 0.5), 1);
    expect(xAt(p, "p2", 1)).toBeCloseTo(xAt(plain, "p2", 1), 1);
  });

  it("no smooth entry when the previous clip does not continue it in the source (a plain cut; `enter` is kept)", () => {
    const tr = trackOf(fr);
    let p = parseProject({ ...pieces(), clips: pieces().clips.map((c) => (c.id === "p2" ? { ...c, in: 3.5, out: 6 } : c)) });
    p = applyReframe(p, "p1", tr, { target: L });
    p = applyReframe(p, "p2", tr, { target: R, enter: "smooth" });
    const p2 = p.clips.find((c) => c.id === "p2")!;
    expect(p2.reframe?.enter).toBe("smooth");
    expect(p2.transform.x).toBeCloseTo(applyReframe(p, "p2", tr, { target: R }).clips.find((c) => c.id === "p2")!.transform.x!, 6);
    expect(p2.keyframes?.x?.[0]?.ease).not.toBe("ease");
  });

  it("changing a piece's person works out the next smooth piece again; setting a target removes by and unsure", () => {
    const tr = trackOf(fr);
    let p = applyReframe(pieces(), "p1", tr, { target: L, by: "speaker", unsure: true });
    p = applyReframe(p, "p2", tr, { target: R, by: "speaker", enter: "smooth" });
    expect(p.clips.find((c) => c.id === "p1")!.reframe).toMatchObject({ by: "speaker", unsure: true });
    // The person changes p1 to R: p2 now starts from R's framing.
    p = applyReframe(p, "p1", tr, { ...p.clips.find((c) => c.id === "p1")!.reframe, target: R, by: undefined, unsure: undefined });
    const p1 = p.clips.find((c) => c.id === "p1")!;
    expect(p1.reframe).toEqual({ target: R, smoothness: 0.5, framing: "medium" });
    const p2 = p.clips.find((c) => c.id === "p2")!;
    expect(p2.keyframes?.x?.[0]?.v ?? p2.transform.x).toBeCloseTo(p1.keyframes?.x?.at(-1)?.v ?? p1.transform.x!, 6);
  });

  it("reframeWho numbers the people of a file left to right", () => {
    const tr = trackOf(fr);
    let p = parseProject({
      ...pieces(),
      clips: [
        ...pieces().clips,
        { id: "p3", asset: "a", track: "v1", start: 6, in: 0, out: 2 },
        { id: "p4", asset: "a", track: "v1", start: 8, in: 2, out: 4 },
      ],
    });
    p = applyReframe(p, "p1", tr, { target: R });
    p = applyReframe(p, "p2", tr, { target: L });
    p = applyReframe(p, "p3", tr, { target: { t: 1, box: [0.67, 0.3, 0.75, 0.9] } });
    const who = reframeWho(p);
    expect(Object.fromEntries(who)).toEqual({ p1: 1, p2: 0, p3: 1 });
  });
});

describe("cropFor: the window of one frame (the journey's Framing step)", () => {
  const src = { width: 1920, height: 1080 };
  const vertical = { width: 1080, height: 1920 };
  it("a vertical frame from a landscape source: a full-height window, placed by position without a box", () => {
    const mid = cropFor(null, "medium", src, vertical);
    const left = cropFor(null, "medium", src, vertical, "left");
    const right = cropFor(null, "medium", src, vertical, "right");
    for (const w of [mid, left, right]) {
      expect(w.left).toBeGreaterThanOrEqual(0);
      expect(w.top).toBeGreaterThanOrEqual(0);
      expect(w.left + w.width).toBeLessThanOrEqual(1.0001);
      expect(w.top + w.height).toBeLessThanOrEqual(1.0001);
    }
    expect(left.left).toBeLessThan(mid.left);
    expect(right.left).toBeGreaterThan(mid.left);
    expect(mid.width).toBeCloseTo(left.width, 4);
  });
  it("a box pulls the window towards the person and stays inside the source; tighter framing, smaller window", () => {
    const box = [0.75, 0.2, 0.9, 0.8];
    const w = cropFor(box, "medium", src, vertical);
    expect(w.left + w.width / 2).toBeGreaterThan(0.5);
    expect(w.left + w.width).toBeLessThanOrEqual(1.0001);
    expect(cropFor(box, "tight", src, vertical).width).toBeLessThanOrEqual(w.width);
    expect(cropFor(box, "wide", src, vertical).width).toBeGreaterThanOrEqual(w.width);
    // The same aim as the camera path.
    const g = reframeGeometry(src, vertical, "medium");
    const { u } = aimPoint(box, g);
    expect(w.left + w.width / 2).toBeCloseTo(Math.min(Math.max(u, g.u[0]), g.u[1]), 3);
  });
});

describe("auto reframe on a flipped clip", () => {
  // Two people: the one at 0.25 walks right, the one at 0.8 stands; the target is the walker, in file coordinates.
  const fr = frames(0, 6, (t) => [person(0.25 + t * 0.03), person(0.8, 0.08, 0.6, 0.3, 0.95)]);
  const target: ReframeTarget = { t: 1, box: person(0.28).slice(0, 4) as [number, number, number, number] };

  it("the camera is the mirror of the unflipped one, and the target is still found", () => {
    const plain = applyReframe(project(), "c", trackOf(fr), settings({ target }));
    const flipped = applyReframe(project({ transform: { flipH: true } }), "c", trackOf(fr), settings({ target }));
    const at = (p: Project, tau: number) => transformAt(p.clips[0], tau).x!;
    for (const tau of [0.5, 2, 3.5, 5]) {
      // Where the person lands on screen mirrors too: the frame follows the mirrored walker, not the other one.
      expect(at(flipped, tau)).toBeCloseTo(FRAME.width - at(plain, tau), 0);
      const seen = landing(flipped, tau, 1 - (0.25 + (tau * 0.03)));
      expect(Math.abs(seen.x - FRAME.width / 2)).toBeLessThan(FRAME.width / 2);
    }
    expect(flipped.clips[0].reframe?.target).toEqual(target);
    expect(flipped.clips[0].transform.flipH).toBe(true);
  });
});
