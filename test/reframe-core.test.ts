import { describe, expect, it } from "vitest";
import { transformAt, valueAt } from "../src/core/animation.js";
import { cropOf, croppedPlacement, placeClip } from "../src/core/layout.js";
import {
  applyReframe,
  findCuts,
  followSubject,
  frameHistogram,
  gaussianSmooth,
  hungarian,
  reframeGeometry,
  reframeRange,
  rdp,
  REFRAME_TRACK_VERSION,
  sigmaSeconds,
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

function trackOf(fr: ReframeFrame[], cuts: number[] = [], target?: ReframeTarget): ReframeTrack {
  const { samples, targetFound } = followSubject(fr, cuts, target);
  return {
    version: REFRAME_TRACK_VERSION,
    source: SOURCE,
    range: { start: fr[0].t, end: fr[fr.length - 1].t + 1 / FPS },
    fps: FPS,
    samples,
    cuts,
    target,
    targetFound,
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
const centres = (tr: ReframeTrack) => tr.samples.map((s) => (s.box ? (s.box[0] + s.box[2]) / 2 : null));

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
    const box = tr.samples[30].box!;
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
