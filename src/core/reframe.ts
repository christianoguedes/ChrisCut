/**
 * Auto reframe ("Enquadramento automático"): the camera of a video clip (its
 * position keyframes, with `fit: "cover"` and the framing's zoom) follows a
 * person. This module is the pure part, shared by the server (after the
 * analysis) and the web interface (smoothness / framing changes are worked out
 * again in the browser from the cached track):
 *
 * 1. `trackSubject`: people detected per analysed frame → IoU tracks (Hungarian
 *    matching, constant-velocity prediction, all tracks end at a shot cut) →
 *    the followed person per frame (the chosen target, re-acquired after an
 *    occlusion, else the most prominent person of the shot).
 * 2. `reframeClip`: the followed boxes → a camera path (gaussian smoothing per
 *    shot, the subject kept inside the crop, clamped to the source and its
 *    crop, a near-still path becomes a fixed camera) → few keyframes (RDP),
 *    with a jump exactly at each cut.
 * 3. `applyReframe`: writes that on the clip of a project.
 *
 * Geometry is the editor's own (`placeClip` / `croppedPlacement` in
 * src/core/layout.ts): the render and the preview show exactly this. No Node
 * imports: the web interface imports it.
 */
import { clipDuration, clipSpeed, frameSize, type Clip, type Keyframe, type Project, type Reframe } from "../schema/project.js";
import { cropOf, placeClip, type Size } from "./layout.js";
import { gaussianSmooth, hungarian, iou, median, rdp, type Box } from "./reframe-math.js";

export { gaussianSmooth, hungarian, iou, rdp, type Box } from "./reframe-math.js";

/** Version of the cached track's shape (`ReframeTrack.version`). */
export const REFRAME_TRACK_VERSION = 1;
/** Frames analysed per second of source (fewer when the source has fewer). */
export const ANALYSIS_FPS = 10;
/** Zoom over "cover" of each framing. */
export const FRAMING_ZOOM = { wide: 1, medium: 1.3, tight: 1.75 } as const;
export const DEFAULT_SMOOTHNESS = 0.5;
export const DEFAULT_FRAMING: ReframeFraming = "medium";

/** Settings of a clip's reframe, as in the project (`clip.reframe`). */
export type ReframeSettings = Reframe;
export type ReframeFraming = Reframe["framing"];
export type ReframeTarget = NonNullable<Reframe["target"]>;

/** People found in one analysed frame: `[x1, y1, x2, y2, score]`, coordinates in fractions (0..1) of the source frame. */
export interface ReframeFrame {
  /** Source seconds. */
  t: number;
  boxes: number[][];
}

/** The followed subject at one analysed frame. */
export interface ReframeSample {
  /** Source seconds. */
  t: number;
  /** Box `[x1, y1, x2, y2]` in fractions of the source frame; null: nobody followed at this frame. */
  box: Box | null;
}

/** The cached analysis of a clip (`.chris-cache/reframe/<tag>.json`): what the camera path is computed from. */
export interface ReframeTrack {
  version: number;
  /** Size of the source frame (px). */
  source: { width: number; height: number };
  /** Source seconds analysed. */
  range: { start: number; end: number };
  /** Analysed frames per second. */
  fps: number;
  samples: ReframeSample[];
  /** Source seconds of the shot cuts inside the range (the first frame of each new shot). */
  cuts: number[];
  /** The target asked for (absent: the most prominent person of each shot). */
  target?: ReframeTarget;
  /** Whether the target was found among the tracked people (false: the most prominent person was followed instead). */
  targetFound?: boolean;
  /** Fraction (0..1) of the analysed frames that show two people or more (absent in tracks made before it was recorded). */
  crowded?: number;
}

// ------------------------------------------------------------------ tracking

/** IoU needed to continue a track with a detection. */
const MATCH_IOU = 0.2;
/** Score needed to start a new track. */
const NEW_TRACK_SCORE = 0.5;
/** A track ends after this long without a detection (s). */
const TRACK_MAX_GAP_S = 2;
/** A lost target is re-acquired by a track starting within this long (s). */
const REACQUIRE_S = 1.5;
/** IoU with the chosen box needed to recognise the target. */
const TARGET_IOU = 0.1;
/** The target's box is looked for this far from its time (s). */
const TARGET_WINDOW_S = 0.6;
/** Without a target, the camera opens a shot on someone seen within this long of its first person (s). */
const OPENING_S = 0.5;

interface DenseTrack {
  id: number;
  shot: number;
  first: number;
  last: number;
  /** Boxes + score per frame index in [first, last] (interpolated between detections). */
  boxes: number[][];
  observations: number;
}

const boxAt = (tr: DenseTrack, i: number): number[] | undefined => (i >= tr.first && i <= tr.last ? tr.boxes[i - tr.first] : undefined);

const validBox = (b: number[]) => b.length >= 4 && b.slice(0, 4).every(Number.isFinite) && b[2] > b[0] && b[3] > b[1];

/** Analysed frames per second, from the frame times (median spacing). */
function framesPerSecond(times: readonly number[], fallback = ANALYSIS_FPS): number {
  if (times.length < 2) return fallback;
  const d = median(times.slice(1).map((t, i) => t - times[i]).filter((x) => x > 0));
  return d > 0 ? 1 / d : fallback;
}

/** Shot index of each frame: a cut at c starts a new shot at the first frame with t >= c. */
function shotsOf(times: readonly number[], cuts: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < times.length; i++) {
    if (i === 0) out.push(0);
    else out.push(out[i - 1] + (cuts.some((c) => c > times[i - 1] && c <= times[i]) ? 1 : 0));
  }
  return out;
}

/**
 * IoU tracker (ByteTrack-like): detections are matched to the tracks'
 * predicted boxes (constant velocity) with the Hungarian algorithm; a track
 * ends after ~2 s unseen and every track ends at a cut.
 */
function trackPeople(frames: readonly ReframeFrame[], shot: readonly number[], fps: number): DenseTrack[] {
  const maxMiss = Math.max(2, Math.round(TRACK_MAX_GAP_S * fps));
  interface Live {
    id: number;
    box: number[];
    vel: number[];
    miss: number;
  }
  const obs = new Map<number, Map<number, number[]>>();
  const shotOfTrack = new Map<number, number>();
  let live: Live[] = [];
  let nextId = 0;
  frames.forEach((fr, i) => {
    if (i > 0 && shot[i] !== shot[i - 1]) live = [];
    const dets = fr.boxes.filter(validBox).map((b) => [b[0], b[1], b[2], b[3], Number.isFinite(b[4]) ? b[4] : 1]);
    const unmatched = new Set(dets.map((_, k) => k));
    const matched = new Set<Live>();
    if (live.length && dets.length) {
      const preds = live.map((t) => t.box.map((v, k) => v + t.vel[k] * (t.miss + 1)));
      const m = preds.map((p) => dets.map((d) => iou(p, d)));
      const assign = hungarian(m.map((row) => row.map((v) => -v)));
      assign.forEach((c, r) => {
        if (c < 0 || m[r][c] < MATCH_IOU) return;
        const t = live[r];
        const d = dets[c];
        const steps = t.miss + 1;
        t.vel = t.vel.map((v, k) => 0.6 * v + (0.4 * (d[k] - t.box[k])) / steps);
        t.box = d.slice(0, 4);
        t.miss = 0;
        obs.get(t.id)!.set(i, d);
        unmatched.delete(c);
        matched.add(t);
      });
    }
    for (const t of live) if (!matched.has(t)) t.miss++;
    live = live.filter((t) => t.miss <= maxMiss);
    for (const c of unmatched) {
      const d = dets[c];
      if (d[4] < NEW_TRACK_SCORE) continue;
      const id = nextId++;
      live.push({ id, box: d.slice(0, 4), vel: [0, 0, 0, 0], miss: 0 });
      obs.set(id, new Map([[i, d]]));
      shotOfTrack.set(id, shot[i]);
    }
  });
  const out: DenseTrack[] = [];
  for (const [id, m] of obs) {
    if (m.size < 2) continue; // a single detection is noise
    const keys = [...m.keys()].sort((a, b) => a - b);
    const first = keys[0];
    const last = keys[keys.length - 1];
    const boxes: number[][] = [];
    for (let k = 0; k < keys.length - 1; k++) {
      const a = m.get(keys[k])!;
      const b = m.get(keys[k + 1])!;
      for (let i = keys[k]; i < keys[k + 1]; i++) {
        const u = (i - keys[k]) / (keys[k + 1] - keys[k]);
        boxes.push(a.map((v, j) => v + (b[j] - v) * u));
      }
    }
    boxes.push(m.get(last)!);
    out.push({ id, shot: shotOfTrack.get(id)!, first, last, boxes, observations: m.size });
  }
  return out;
}

/**
 * How much a track deserves the camera over frames lo..hi (the prototype's
 * `plan()`): bigger, surer, moving and staying longer wins. -1 when absent.
 */
function prominence(tr: DenseTrack, lo: number, hi: number, fps: number): { score: number; frames: number } {
  const a = Math.max(lo, tr.first);
  const b = Math.min(hi, tr.last);
  if (b < a) return { score: -1, frames: 0 };
  let sum = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  for (let i = a; i <= b; i++) {
    const [x1, y1, x2, y2, s] = tr.boxes[i - tr.first];
    sum += Math.sqrt(Math.max(0, (x2 - x1) * (y2 - y1))) * s;
    const cx = (x1 + x2) / 2;
    minX = Math.min(minX, cx);
    maxX = Math.max(maxX, cx);
  }
  const n = b - a + 1;
  return { score: (sum / n) * (1 + 2 * (maxX - minX)) * Math.min(1, n / (2 * fps)), frames: n };
}

function mostProminent(tracks: readonly DenseTrack[], shot: number, lo: number, hi: number, fps: number, exclude?: DenseTrack): DenseTrack | undefined {
  const minFrames = Math.max(3, 0.4 * fps);
  let best: DenseTrack | undefined;
  let bestScore = -1;
  let bestShort: DenseTrack | undefined;
  let bestShortScore = -1;
  for (const tr of tracks) {
    if (tr === exclude || tr.shot !== shot) continue;
    const p = prominence(tr, lo, hi, fps);
    if (p.frames === 0) continue;
    if (p.frames >= minFrames) {
      if (p.score > bestScore) [best, bestScore] = [tr, p.score];
    } else if (p.score > bestShortScore) [bestShort, bestShortScore] = [tr, p.score];
  }
  return best ?? bestShort;
}

/**
 * Who the camera opens a shot on when it has no target there: the most
 * prominent of the people seen in its first moments (OPENING_S). Someone who
 * only walks in later, however prominent, would swing the camera mid-shot
 * away from a person still in view.
 */
function openingSubject(tracks: readonly DenseTrack[], shot: number, lo: number, hi: number, fps: number): DenseTrack | undefined {
  const inShot = tracks.filter((tr) => tr.shot === shot && tr.last >= lo && tr.first <= hi);
  if (!inShot.length) return undefined;
  const opening = Math.min(...inShot.map((tr) => Math.max(lo, tr.first))) + Math.max(1, Math.round(OPENING_S * fps));
  return mostProminent(inShot.filter((tr) => tr.first <= opening), shot, lo, hi, fps);
}

/** Edge velocity (per frame) of a track at its end in direction `dir`. */
function edgeVelocity(tr: DenseTrack, dir: 1 | -1): number[] {
  const e = dir > 0 ? tr.last : tr.first;
  const k = Math.min(3, tr.last - tr.first);
  if (k < 1) return [0, 0, 0, 0];
  const a = boxAt(tr, e)!;
  const b = boxAt(tr, e - dir * k)!;
  return [0, 1, 2, 3].map((j) => (a[j] - b[j]) / (dir * k));
}

/** A track that starts (or, going back, ends) near where `lost` vanished, with a similar size. */
function reacquire(tracks: readonly DenseTrack[], lost: DenseTrack, i: number, dir: 1 | -1, lo: number, hi: number, fps: number): { track: DenseTrack; j: number } | undefined {
  const win = Math.max(1, Math.round(REACQUIRE_S * fps));
  const e = dir > 0 ? lost.last : lost.first;
  const eb = boxAt(lost, e)!;
  const vel = edgeVelocity(lost, dir);
  const w = eb[2] - eb[0];
  const h = eb[3] - eb[1];
  let best: { track: DenseTrack; j: number } | undefined;
  let bestD = Infinity;
  for (const d of tracks) {
    if (d === lost || d.shot !== lost.shot) continue;
    let j: number;
    if (dir > 0) {
      if (d.first <= lost.first || d.last < i || d.first > e + win) continue;
      j = Math.max(d.first, i);
    } else {
      if (d.last >= lost.last || d.first > i || d.last < e - win) continue;
      j = Math.min(d.last, i);
    }
    if (j < lo || j > hi) continue;
    const steps = Math.max(-win, Math.min(win, j - e));
    const pred = eb.slice(0, 4).map((v, k) => v + vel[k] * steps);
    const b = boxAt(d, j)!;
    const dx = Math.abs((b[0] + b[2]) / 2 - (pred[0] + pred[2]) / 2);
    const dy = Math.abs((b[1] + b[3]) / 2 - (pred[1] + pred[3]) / 2);
    const ratio = (b[3] - b[1]) / Math.max(1e-6, h);
    if (dx > Math.max(1.5 * w, 0.08) || dy > Math.max(0.75 * h, 0.08) || ratio < 0.5 || ratio > 2) continue;
    const dist = dx / Math.max(w, 1e-3) + dy / Math.max(h, 1e-3);
    if (dist < bestD) [best, bestD] = [{ track: d, j }, dist];
  }
  return best;
}

export interface FollowResult {
  samples: ReframeSample[];
  /** The target was recognised among the tracked people. */
  targetFound: boolean;
}

/**
 * The person the camera follows at every analysed frame. `frames`: detections
 * per analysed frame (sorted by time, boxes in fractions of the source);
 * `cuts`: source seconds where shots start; `target`: the chosen person (a box
 * at a source time). Without a target, or when it is not found, the most
 * prominent person of each shot. A lost target (occlusion, out of frame) is
 * re-acquired by a track appearing nearby within ~1.5 s, else the most
 * prominent person takes over (and is then followed); after a cut, the most
 * prominent person of the new shot.
 */
export function followSubject(frames: readonly ReframeFrame[], cuts: readonly number[], target?: ReframeTarget, opts: { fps?: number } = {}): FollowResult {
  const sorted = [...frames].sort((a, b) => a.t - b.t);
  const times = sorted.map((f) => f.t);
  const fps = opts.fps ?? framesPerSecond(times);
  const shot = shotsOf(times, cuts);
  const tracks = trackPeople(sorted, shot, fps);
  const assign: (DenseTrack | null)[] = new Array(sorted.length).fill(null);
  const shotRange = new Map<number, [number, number]>();
  shot.forEach((s, i) => {
    const r = shotRange.get(s);
    if (r) r[1] = i;
    else shotRange.set(s, [i, i]);
  });

  const follow = (start: DenseTrack, from: number, dir: 1 | -1, lo: number, hi: number) => {
    let cur = start;
    let i = from;
    while (i >= lo && i <= hi) {
      if (i >= cur.first && i <= cur.last) {
        assign[i] = cur;
        i += dir;
        continue;
      }
      let next = reacquire(tracks, cur, i, dir, lo, hi, fps);
      if (!next) {
        const p = dir > 0 ? mostProminent(tracks, cur.shot, i, hi, fps, cur) : mostProminent(tracks, cur.shot, lo, i, fps, cur);
        if (p) next = { track: p, j: dir > 0 ? Math.max(p.first, i) : Math.min(p.last, i) };
      }
      if (!next) break;
      cur = next.track;
      i = next.j;
    }
  };

  // The target: the track whose box best overlaps the chosen one, near its time.
  let found: { track: DenseTrack; i: number } | undefined;
  if (target && sorted.length) {
    let bestScore = TARGET_IOU;
    for (const tr of tracks) {
      let bestI = -1;
      let bestDt = Infinity;
      for (let i = tr.first; i <= tr.last; i++) {
        const dt = Math.abs(times[i] - target.t);
        if (dt <= TARGET_WINDOW_S && dt < bestDt) [bestI, bestDt] = [i, dt];
      }
      if (bestI < 0) continue;
      const s = iou(boxAt(tr, bestI)!, target.box);
      if (s > bestScore) [found, bestScore] = [{ track: tr, i: bestI }, s];
    }
  }

  for (const [s, [lo, hi]] of shotRange) {
    if (found && found.track.shot === s) {
      follow(found.track, found.i, 1, lo, hi);
      follow(found.track, found.i - 1, -1, lo, hi);
      continue;
    }
    // No target here: the camera opens on someone already there and keeps them until they are lost
    // (the frames before them hold their first position).
    const p = openingSubject(tracks, s, lo, hi, fps);
    if (p) follow(p, Math.max(lo, p.first), 1, lo, hi);
  }

  const samples = sorted.map((f, i): ReframeSample => {
    const tr = assign[i];
    const b = tr ? boxAt(tr, i)! : null;
    return { t: f.t, box: b ? clampBox(b) : null };
  });
  return { samples, targetFound: !!found };
}

/** The followed subject per analysed frame (see followSubject). */
export function trackSubject(frames: readonly ReframeFrame[], cuts: readonly number[], target?: ReframeTarget): ReframeSample[] {
  return followSubject(frames, cuts, target).samples;
}

/** A box limited to the frame (0..1), corners in order. */
export function clampBox(b: readonly number[]): Box {
  const c = (v: number) => Math.min(1, Math.max(0, v));
  const x1 = c(Math.min(b[0], b[2]));
  const x2 = c(Math.max(b[0], b[2]));
  const y1 = c(Math.min(b[1], b[3]));
  const y2 = c(Math.max(b[1], b[3]));
  return [x1, y1, x2, y2];
}

// ------------------------------------------------------------------ shot cuts

/** Colour histogram distance (L1, 0..2) above which two analysed frames are a cut. */
export const CUT_THRESHOLD = 0.7;
/** Shots shorter than this (s) do not count (flashes). */
export const MIN_SHOT_S = 0.3;

/**
 * HSV colour histogram (8 hue × 4 saturation × 4 value bins, sums to 1) of an
 * RGB24 frame, from a ~64×36 grid of its pixels: compared between analysed
 * frames to find the shot cuts.
 */
export function frameHistogram(rgb: Uint8Array | Uint8ClampedArray, width: number, height: number): Float64Array {
  const hist = new Float64Array(8 * 4 * 4);
  const sx = Math.max(1, Math.floor(width / 64));
  const sy = Math.max(1, Math.floor(height / 36));
  let n = 0;
  for (let y = 0; y < height; y += sy) {
    for (let x = 0; x < width; x += sx) {
      const o = (y * width + x) * 3;
      const r = rgb[o] / 255;
      const g = rgb[o + 1] / 255;
      const b = rgb[o + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      let h = 0;
      if (d > 0) {
        if (max === r) h = ((g - b) / d + 6) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
      }
      const s = max > 0 ? d / max : 0;
      const hb = Math.min(7, Math.floor((h / 6) * 8));
      const sb = Math.min(3, Math.floor(s * 4));
      const vb = Math.min(3, Math.floor(max * 4));
      hist[hb * 16 + sb * 4 + vb]++;
      n++;
    }
  }
  if (n) for (let i = 0; i < hist.length; i++) hist[i] /= n;
  return hist;
}

/** L1 distance between two histograms. */
export function histogramDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d;
}

/** Shot cuts (source seconds: the first frame of each new shot) from the histograms of consecutive analysed frames. */
export function findCuts(times: readonly number[], hists: readonly ArrayLike<number>[]): number[] {
  const cuts: number[] = [];
  let lastStart = times[0] ?? 0;
  for (let i = 1; i < times.length; i++) {
    if (histogramDistance(hists[i - 1], hists[i]) > CUT_THRESHOLD && times[i] - lastStart > MIN_SHOT_S) {
      cuts.push(times[i]);
      lastStart = times[i];
    }
  }
  return cuts;
}

// ------------------------------------------------------------------ camera path

/** Gaussian sigma (timeline seconds) of the camera path: smoothness 0 → 0.15 s, 0.5 → 0.7 s, 1 → 2 s (log-linear). */
export function sigmaSeconds(smoothness: number): number {
  const s = Math.min(1, Math.max(0, Number.isFinite(smoothness) ? smoothness : DEFAULT_SMOOTHNESS));
  const [a, b, c] = [Math.log(0.15), Math.log(0.7), Math.log(2)];
  return Math.exp(s <= 0.5 ? a + ((b - a) * s) / 0.5 : b + ((c - b) * (s - 0.5)) / 0.5);
}

/** Where the person's head goes: this fraction of the box height below its top. */
const HEAD_FRACTION = 0.1;
/** A camera path spanning less than this (fraction of the source) is a fixed camera. */
const STATIC_SPAN = 0.03;
/** Keyframes stay within this many output px of the smoothed path. */
const KEY_TOLERANCE_PX = 2;

export interface ReframeGeometry {
  /** `transform.scale` (the framing zoom, more when a crop would not cover the frame). */
  scale: number;
  /** Size of the whole (uncropped) picture in output px. */
  width: number;
  height: number;
  /** Half the frame, in fractions of the source width / height. */
  halfU: number;
  halfV: number;
  /** Allowed centres of the window (fractions of the source) so it stays inside the source and its crop. */
  u: [number, number];
  v: [number, number];
}

/** One of the framings ("tight", "medium", "wide"); not a key Object.prototype brings ("constructor"…). */
export function isFraming(v: unknown): v is ReframeFraming {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(FRAMING_ZOOM, v);
}

/**
 * The picture's size for a framing and where the frame's centre may go on the
 * source (fractions) so the frame never shows past the source or its crop.
 */
export function reframeGeometry(source: Size, frame: Size, framing: ReframeFraming, crop?: { left?: number; top?: number; right?: number; bottom?: number }): ReframeGeometry {
  const c = cropOf(crop) ?? { left: 0, top: 0, right: 0, bottom: 0 };
  const cover = placeClip(source, frame, { fit: "cover", scale: 1, rotation: 0, opacity: 1 });
  // What is left after the crop must still cover the frame.
  const base = Math.max(1, frame.width / (cover.width * (1 - c.left - c.right)), frame.height / (cover.height * (1 - c.top - c.bottom)));
  const scale = base * (isFraming(framing) ? FRAMING_ZOOM[framing] : FRAMING_ZOOM.medium);
  const width = cover.width * scale;
  const height = cover.height * scale;
  const halfU = frame.width / (2 * width);
  const halfV = frame.height / (2 * height);
  const range = (lo: number, hi: number, mid: number): [number, number] => (lo <= hi ? [lo, hi] : [mid, mid]);
  return {
    scale,
    width,
    height,
    halfU,
    halfV,
    u: range(c.left + halfU, 1 - c.right - halfU, (c.left + 1 - c.right) / 2),
    v: range(c.top + halfV, 1 - c.bottom - halfV, (c.top + 1 - c.bottom) / 2),
  };
}

/** `transform.x` that puts source fraction `u` at the frame's centre (and `transform.y` for `v`). */
export const centreToX = (g: ReframeGeometry, frame: Size, u: number): number => frame.width / 2 - (u - 0.5) * g.width;
export const centreToY = (g: ReframeGeometry, frame: Size, v: number): number => frame.height / 2 - (v - 0.5) * g.height;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Fills the gaps of a series: the last value, the next one at the start, else `fallback`. */
function hold(values: (number | null)[], fallback: number): number[] {
  const first = values.find((v) => v !== null);
  let last = first ?? fallback;
  return values.map((v) => {
    if (v !== null) last = v;
    return last;
  });
}

/** Smoothed camera centre (one axis, fractions of the source) for one shot. */
function shotPath(target: number[], slack: number[], sigma: number, range: [number, number]): number[] {
  let cam = gaussianSmooth(target, sigma);
  for (let k = 0; k < 4; k++) {
    // Keep the subject inside the frame, then smooth again lightly.
    cam = cam.map((c, i) => clamp(c, target[i] - slack[i], target[i] + slack[i]));
    cam = gaussianSmooth(cam, sigma * 0.35);
  }
  const lo = Math.min(...cam);
  const hi = Math.max(...cam);
  if (hi - lo < STATIC_SPAN) cam = cam.map(() => median(cam)); // a fixed camera
  return cam.map((c) => clamp(c, range[0], range[1]));
}

/** What the reframe needs to know about the clip. */
export interface ReframeClipInfo {
  /** Source seconds at the clip's first frame (`clip.in`). */
  srcIn: number;
  /** Timeline seconds the clip lasts. */
  duration: number;
  /** Source seconds per timeline second. */
  speed: number;
  /** Source size (px), as the render sees it. */
  source: Size;
  /** The clip's crop (fractions of the source). */
  crop?: { left?: number; top?: number; right?: number; bottom?: number };
}

export interface ReframeResult {
  transform: { fit: "cover"; scale: number; x: number; y: number };
  /** Present only for an axis that moves. Times: seconds from the clip's start on the timeline. */
  keyframes: { x?: Keyframe[]; y?: Keyframe[] };
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const r4 = (v: number) => Math.round(v * 10000) / 10000;

/**
 * The camera for a clip from its analysed track: gaussian smoothing within
 * each shot, the subject kept inside the frame, clamped to the source (and the
 * clip's crop), a near-still shot becomes a fixed camera; then few keyframes
 * (RDP, linear), a hold on the last key before each cut and a key at the cut,
 * so the camera jumps exactly there.
 */
export function reframeClip(track: ReframeTrack, clip: ReframeClipInfo, frame: Size, settings: Partial<ReframeSettings> = {}): ReframeResult {
  const framing = settings.framing ?? DEFAULT_FRAMING;
  const g = reframeGeometry(clip.source, frame, framing, clip.crop);
  const midU = (g.u[0] + g.u[1]) / 2;
  const midV = (g.v[0] + g.v[1]) / 2;
  const speed = clip.speed > 0 ? clip.speed : 1;
  const samples = [...track.samples].sort((a, b) => a.t - b.t);
  const fps = track.fps > 0 ? track.fps : framesPerSecond(samples.map((s) => s.t));
  const sigma = sigmaSeconds(settings.smoothness ?? DEFAULT_SMOOTHNESS) * speed * fps;
  const times = samples.map((s) => s.t);
  const shot = shotsOf(times, track.cuts);

  // Camera centre per sample, shot by shot (never smoothed across a cut).
  const camU: number[] = [];
  const camV: number[] = [];
  for (let a = 0; a < samples.length; ) {
    let b = a;
    while (b + 1 < samples.length && shot[b + 1] === shot[a]) b++;
    const part = samples.slice(a, b + 1);
    const tx = hold(part.map((s) => (s.box ? (s.box[0] + s.box[2]) / 2 : null)), midU);
    const half = hold(part.map((s) => (s.box ? (s.box[2] - s.box[0]) / 2 : null)), 0);
    const ty = hold(part.map((s) => (s.box ? s.box[1] + HEAD_FRACTION * (s.box[3] - s.box[1]) + g.halfV / 3 : null)), midV);
    const slackU = half.map((h) => Math.max(g.halfU - h * 1.15, 0.12 * g.halfU));
    const slackV = ty.map(() => 0.5 * g.halfV);
    camU.push(...shotPath(tx, slackU, sigma, g.u));
    camV.push(...shotPath(ty, slackV, sigma, g.v));
    a = b + 1;
  }

  const end = clip.duration;
  const local = (t: number) => (t - clip.srcIn) / speed;
  const eps = 1e-6;
  const keysFor = (cam: number[], toPx: (c: number) => number): Keyframe[] => {
    const keys: Keyframe[] = [];
    for (let a = 0; a < samples.length; ) {
      let b = a;
      while (b + 1 < samples.length && shot[b + 1] === shot[a]) b++;
      const ts: number[] = [];
      const vs: number[] = [];
      for (let i = a; i <= b; i++) {
        const tl = local(samples[i].t);
        if (tl < -eps || tl > end + eps) continue;
        ts.push(tl);
        vs.push(toPx(cam[i]));
      }
      if (ts.length) {
        if (keys.length) {
          // A cut inside the clip: hold until the cut, then jump.
          keys[keys.length - 1].ease = "hold";
          const cut = track.cuts.find((c) => c > samples[a - 1].t && c <= samples[a].t);
          const tc = cut !== undefined ? local(cut) : ts[0];
          if (ts[0] - tc > 1e-4 && tc > keys[keys.length - 1].t) {
            ts.unshift(tc);
            vs.unshift(vs[0]);
          }
        }
        for (const i of rdp(ts, vs, KEY_TOLERANCE_PX)) {
          let t = r4(ts[i]);
          const prev = keys[keys.length - 1];
          if (prev && t <= prev.t) t = r4(prev.t + 1e-4);
          keys.push({ t, v: r2(vs[i]), ease: "linear" });
        }
      }
      a = b + 1;
    }
    return keys;
  };

  const kx = keysFor(camU, (u) => centreToX(g, frame, u));
  const ky = keysFor(camV, (v) => centreToY(g, frame, v));
  const moving = (k: Keyframe[]) => k.length > 1 && k.some((x) => x.v !== k[0].v);
  const x = kx[0]?.v ?? r2(centreToX(g, frame, midU));
  const y = ky[0]?.v ?? r2(centreToY(g, frame, midV));
  const keyframes: ReframeResult["keyframes"] = {};
  if (moving(kx)) keyframes.x = kx;
  if (moving(ky)) keyframes.y = ky;
  return { transform: { fit: "cover", scale: r4(g.scale), x, y }, keyframes };
}

// ------------------------------------------------------------------ review

/** A detection counts as a person of the picture (for `crowded`) from this score. */
export const CROWD_SCORE = 0.5;
/** Nobody followed for at least this long is told (s). */
const EMPTY_MIN_S = 0.5;
/** The followed box moved to another place of the picture: IoU below this and centres this far apart (fraction of the frame). */
const SWITCH_IOU = 0.05;
const SWITCH_DISTANCE = 0.15;

/** Fraction of the frames that show two people or more. */
export function crowdedFraction(frames: readonly ReframeFrame[]): number {
  if (!frames.length) return 0;
  const n = frames.filter((f) => f.boxes.filter((b) => (b[4] ?? 1) >= CROWD_SCORE).length >= 2).length;
  return Math.round((n / frames.length) * 1000) / 1000;
}

/** What a track says about its own result, over a source range: where to look before trusting it. */
export interface ReframeReview {
  /** Fraction of the analysed frames with someone followed. */
  followed: number;
  /** Source seconds where the camera goes to another place of the picture inside a shot: maybe another person. */
  switches: number[];
  /** Source ranges with nobody followed (the camera holds its place). */
  empty: { from: number; to: number }[];
  /** Source seconds of the shot cuts. */
  cuts: number[];
}

/**
 * Reads a track for the signs of a wrong result: frames with nobody, and the
 * followed box leaving for another place of the picture inside a shot (the
 * target was lost and someone else taken, or the same person found again
 * farther away: only the picture tells which).
 */
export function reviewTrack(track: ReframeTrack, range: { start: number; end: number } = track.range): ReframeReview {
  const step = track.fps > 0 ? 1 / track.fps : 1 / ANALYSIS_FPS;
  const samples = track.samples.filter((s) => s.t >= range.start - 1e-6 && s.t < range.end - 1e-6);
  const cuts = track.cuts.filter((c) => c > range.start + 1e-6 && c < range.end - 1e-6);
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const switches: number[] = [];
  const empty: { from: number; to: number }[] = [];
  let last: ReframeSample | null = null;
  let gap: number | null = null;
  const closeGap = (to: number) => {
    if (gap !== null && to - gap >= EMPTY_MIN_S) empty.push({ from: r3(gap), to: r3(to) });
    gap = null;
  };
  samples.forEach((s, i) => {
    if (i > 0 && cuts.some((c) => c > samples[i - 1].t && c <= s.t)) last = null;
    if (!s.box) {
      gap ??= s.t;
      return;
    }
    closeGap(s.t);
    if (last?.box) {
      const d = Math.hypot((s.box[0] + s.box[2] - last.box[0] - last.box[2]) / 2, (s.box[1] + s.box[3] - last.box[1] - last.box[3]) / 2);
      if (iou(s.box, last.box) < SWITCH_IOU && d > SWITCH_DISTANCE) switches.push(r3(s.t));
    }
    last = s;
  });
  if (samples.length) closeGap(samples[samples.length - 1].t + step);
  return { followed: samples.length ? r3(samples.filter((s) => s.box).length / samples.length) : 0, switches, empty, cuts: cuts.map(r3) };
}

/** Source seconds a clip plays: what its reframe analyses. */
export function reframeRange(clip: Clip, sourceDuration?: number): { start: number; end: number } {
  const speed = clipSpeed(clip);
  return { start: clip.in, end: clip.in + clipDuration(clip, sourceDuration, speed) * speed };
}

/** Settings with their defaults filled in. */
export function reframeSettings(s: Partial<ReframeSettings> = {}): ReframeSettings {
  const out: ReframeSettings = {
    smoothness: Math.min(1, Math.max(0, Number.isFinite(s.smoothness) ? s.smoothness! : DEFAULT_SMOOTHNESS)),
    framing: isFraming(s.framing) ? s.framing : DEFAULT_FRAMING,
  };
  if (s.target) out.target = { t: s.target.t, box: clampBox(s.target.box) };
  return out;
}

/**
 * The project with the clip reframed: `transform.fit` "cover", the framing's
 * `scale`, `x`/`y` at the first value, `keyframes.x`/`y` from the track (any
 * earlier x, y and scale keyframes are replaced) and `reframe` = settings.
 * Throws when the clip does not exist (callers check first).
 */
export function applyReframe(project: Project, clipId: string, track: ReframeTrack, settings: Partial<ReframeSettings>): Project {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error(`applyReframe: unknown clip "${clipId}"`);
  const s = reframeSettings(settings);
  const speed = clipSpeed(clip);
  const duration = clipDuration(clip, track.range.end, speed);
  const r = reframeClip(track, { srcIn: clip.in, duration, speed, source: track.source, crop: clip.crop }, frameSize(project), s);
  const kf = { ...clip.keyframes };
  delete kf.x;
  delete kf.y;
  delete kf.scale;
  if (r.keyframes.x) kf.x = r.keyframes.x;
  if (r.keyframes.y) kf.y = r.keyframes.y;
  const next: Clip = {
    ...clip,
    transform: { ...clip.transform, ...r.transform },
    keyframes: Object.keys(kf).length ? kf : undefined,
    reframe: s,
  };
  if (!next.keyframes) delete next.keyframes;
  return { ...project, clips: project.clips.map((c) => (c.id === clipId ? next : c)) };
}
