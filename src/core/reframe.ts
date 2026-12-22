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
import { clipDuration, clipReversed, clipSpeed, frameSize, type Clip, type Keyframe, type Project, type Reframe } from "../schema/project.js";
import { cropOf, placeClip, type Size } from "./layout.js";
import { gaussianSmooth, hungarian, iou, median, rdp, type Box } from "./reframe-math.js";

export { gaussianSmooth, hungarian, iou, rdp, type Box } from "./reframe-math.js";

/** Version of the cached track's shape (`ReframeTrack.version`). 2: every analysed frame's people (`frames`), not one followed person. */
export const REFRAME_TRACK_VERSION = 2;
/** Frames analysed per second of source (fewer when the source has fewer). */
export const ANALYSIS_FPS = 10;
/** Zoom over "cover" of each framing. */
export const FRAMING_ZOOM = { wide: 1, medium: 1.3, tight: 1.75 } as const;
export const DEFAULT_SMOOTHNESS = 0.5;
export const DEFAULT_FRAMING: ReframeFraming = "medium";
/** Length (s, clip time) of the smooth change of person ("Who speaks", `reframe.enter: "smooth"`). */
export const SMOOTH_S = 0.5;
/** One colour per person on the timeline's dot and the dialog's boxes (`reframeWho`'s index, modulo 6). */
export const PERSON_COLOURS = ["#ff4040", "#40c8ff", "#ffd000", "#60e060", "#e060ff", "#ff9030"] as const;

/** Settings of a clip's reframe, as in the project (`clip.reframe`). */
export type ReframeSettings = Reframe;
export type ReframeFraming = Reframe["framing"];
export type ReframeTarget = NonNullable<Reframe["target"]>;

/** People found in one analysed frame. */
export interface ReframeFrame {
  /** Source seconds. */
  t: number;
  /** One per person: [x1, y1, x2, y2, score, mouth]. Fractions of the frame. `mouth` = opening ÷ face height, or -1 (not read / no face). */
  boxes: number[][];
}

/** A span of speech. `speaker`: the transcript's speaker id, when the transcript has one. `text`: the words said, for the assistant. */
export interface ReframeSpeech {
  start: number;
  end: number;
  speaker?: string;
  text?: string;
}

/** The followed subject at one analysed frame. */
export interface ReframeSample {
  /** Source seconds. */
  t: number;
  /** Box `[x1, y1, x2, y2]` in fractions of the source frame; null: nobody followed at this frame. */
  box: Box | null;
}

/**
 * The cached analysis of a clip (`.chris-cache/reframe/<tag>.json`): what was
 * detected on every analysed frame, so any person can be followed later
 * without a new analysis (`followSubject` works out the followed person from
 * `frames` and a target).
 */
export interface ReframeTrack {
  /** REFRAME_TRACK_VERSION (2). */
  version: number;
  /** Size of the source frame (px). */
  source: { width: number; height: number };
  /** Source seconds analysed. */
  range: { start: number; end: number };
  /** Analysed frames per second (10, or 12 with mouths). */
  fps: number;
  /** Every analysed frame. */
  frames: ReframeFrame[];
  /** Source seconds of the shot cuts inside the range (the first frame of each new shot). */
  cuts: number[];
  /** Fraction (0..1) of the analysed frames that show two people or more. */
  crowded?: number;
  /** True when the mouths were read (frames inside speech carry a real `mouth`). */
  mouth?: boolean;
  /** With `mouth`: the speech the mouths were read in (source seconds), as given to the analysis. */
  speech?: ReframeSpeech[];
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
  /** The detections themselves by frame index, as found (with the mouth when read). */
  seen: Map<number, number[]>;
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
function denseTracks(frames: readonly ReframeFrame[], shot: readonly number[], fps: number): DenseTrack[] {
  const maxMiss = Math.max(2, Math.round(TRACK_MAX_GAP_S * fps));
  interface Live {
    id: number;
    box: number[];
    vel: number[];
    miss: number;
  }
  const obs = new Map<number, Map<number, number[]>>();
  const raw = new Map<number, Map<number, number[]>>();
  const shotOfTrack = new Map<number, number>();
  let live: Live[] = [];
  let nextId = 0;
  frames.forEach((fr, i) => {
    if (i > 0 && shot[i] !== shot[i - 1]) live = [];
    const valid = fr.boxes.filter(validBox);
    const dets = valid.map((b) => [b[0], b[1], b[2], b[3], Number.isFinite(b[4]) ? b[4] : 1]);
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
        raw.get(t.id)!.set(i, valid[c]);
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
      raw.set(id, new Map([[i, valid[c]]]));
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
    out.push({ id, shot: shotOfTrack.get(id)!, first, last, boxes, observations: m.size, seen: raw.get(id)! });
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
  const tracks = denseTracks(sorted, shot, fps);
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

/** One person of one shot: where they are on each analysed frame they were seen (`box`: the detection as found, `[x1, y1, x2, y2, score, mouth]`). */
export interface TrackedPerson {
  id: number;
  shot: number;
  frames: { t: number; box: number[] }[];
}

/** A tracked person must be seen on at least this share of their shot's frames (else: a passer-by, a false box). */
const PERSON_MIN_SHARE = 0.3;

/**
 * The people of a track, shot by shot, with the same IoU tracker
 * `followSubject` uses. A shot is the frames between two `cuts`; a person is a
 * new id in every shot (no recognition across shots). Ids are 0, 1, 2… in
 * order of first appearance. People seen on fewer than 30% of their shot's
 * frames are dropped.
 */
export function trackPeople(frames: readonly ReframeFrame[], cuts: readonly number[]): TrackedPerson[] {
  const sorted = [...frames].sort((a, b) => a.t - b.t);
  const times = sorted.map((f) => f.t);
  const fps = framesPerSecond(times);
  const shot = shotsOf(times, cuts);
  const perShot = new Map<number, number>();
  for (const s of shot) perShot.set(s, (perShot.get(s) ?? 0) + 1);
  const out: TrackedPerson[] = [];
  const kept = denseTracks(sorted, shot, fps)
    .filter((tr) => tr.seen.size >= PERSON_MIN_SHARE * (perShot.get(tr.shot) ?? 1))
    .sort((a, b) => a.first - b.first || a.id - b.id);
  for (const tr of kept) {
    const keys = [...tr.seen.keys()].sort((a, b) => a - b);
    out.push({ id: out.length, shot: tr.shot, frames: keys.map((i) => ({ t: times[i], box: [...tr.seen.get(i)!] })) });
  }
  return out;
}

/** Shot index of a source time: how many of `cuts` are after the first analysed frame and at or before `t` (as followSubject counts them). */
export function shotAt(cuts: readonly number[], t: number, first = -Infinity): number {
  let n = 0;
  for (const c of cuts) if (c > first && c <= t + 1e-9) n++;
  return n;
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
/** The frame is this many times the person's height or more: the whole person is shown, centred (between 1 and this, part of the way). */
const WHOLE_BODY_FIT = 1.12;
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

/** What `clip.reframe` says about where the person sits in the frame. */
export type ReframeAim = Pick<Reframe, "center" | "offset">;

/** A manual offset moves the frame at most this far (fraction of the frame) on each axis. */
export const OFFSET_MAX = 0.5;
/** With a manual offset the face (this share of the box, from its top) stays this far (fraction of the frame) inside the frame. */
const FACE_FRACTION = 0.2;
const OFFSET_MARGIN = 0.02;
/** Sideways the person stays whole in the frame, or (a person wider than it) their middle within this share of half the frame. */
const SIDE_ROOM = 0.3;

/** The head a third of the frame from its top: the framing when nothing else is asked. */
const headV = (box: readonly number[], g: ReframeGeometry) => box[1] + HEAD_FRACTION * (box[3] - box[1]) + g.halfV / 3;

/**
 * Automatic centring, vertically: a person taller than the frame is framed by
 * the head (a third from the top); a person who fits is shown whole, centred,
 * so the frame never leaves empty room above the head while it cuts the legs.
 * In between the two blend, so someone walking closer never makes the camera jump.
 */
function wholeV(box: readonly number[], g: ReframeGeometry): number {
  const h = box[3] - box[1];
  const head = headV(box, g);
  if (!(h > 0)) return head;
  const w = clamp(((2 * g.halfV) / h - 1) / (WHOLE_BODY_FIT - 1), 0, 1);
  const whole = Math.max(head, (box[1] + box[3]) / 2);
  return head + (whole - head) * w * w * (3 - 2 * w);
}

/**
 * Where the frame's centre goes (fractions of the source) for a person's box,
 * before the source's edges limit it. Nothing asked: the person in the middle
 * sideways, the head a third from the top. `center`: the person whole and
 * centred when they fit (see wholeV); the offset is ignored. `offset`: the
 * frame moved from the default by that share of its own size (y > 0: down,
 * more of what is below the person's head; x > 0: right), as far as the face
 * stays inside the frame and the person stays in it sideways.
 */
export function aimPoint(box: readonly number[], g: ReframeGeometry, aim: ReframeAim = {}): { u: number; v: number } {
  const cx = (box[0] + box[2]) / 2;
  const head = headV(box, g);
  if (aim.center) return { u: cx, v: wholeV(box, g) };
  const o = aim.offset;
  if (!o) return { u: cx, v: head };
  const h = box[3] - box[1];
  const m = OFFSET_MARGIN * 2 * g.halfV;
  const lo = Math.min(head, box[1] + FACE_FRACTION * h + m - g.halfV);
  const hi = Math.max(head, box[1] - m + g.halfV);
  const side = Math.max(g.halfU - (box[2] - box[0]) / 2, SIDE_ROOM * g.halfU);
  return {
    u: clamp(cx + (Number.isFinite(o.x) ? o.x : 0) * 2 * g.halfU, cx - side, cx + side),
    v: clamp(head + (Number.isFinite(o.y) ? o.y : 0) * 2 * g.halfV, lo, hi),
  };
}

/**
 * The offset that puts the frame's centre at (`u`, `v`) for this box: what the
 * window stores when the person drags the frame. Limited as aimPoint limits it.
 */
export function offsetFor(box: readonly number[], g: ReframeGeometry, u: number, v: number): { x: number; y: number } {
  const base = aimPoint(box, g);
  const raw = { x: (u - base.u) / (2 * g.halfU), y: (v - base.v) / (2 * g.halfV) };
  const at = aimPoint(box, g, { offset: raw });
  return { x: r4((at.u - base.u) / (2 * g.halfU)), y: r4((at.v - base.v) / (2 * g.halfV)) };
}

/**
 * The window one frame shows (fractions of the source: left, top, width, height) when the
 * camera aims at `box` with `framing`: the same geometry and aim as the reframe's path, for
 * one moment (the Edit with AI journey's Framing step draws it). No box: the window sits at
 * `position` sideways, in the middle vertically.
 */
export function cropFor(box: readonly number[] | null, framing: ReframeFraming, source: Size, frame: Size, position: "center" | "left" | "right" = "center", aim: ReframeAim = {}): { left: number; top: number; width: number; height: number } {
  const g = reframeGeometry(source, frame, framing);
  let u: number;
  let v: number;
  if (box) ({ u, v } = aimPoint(box, g, aim));
  else {
    u = position === "left" ? g.u[0] : position === "right" ? g.u[1] : (g.u[0] + g.u[1]) / 2;
    v = (g.v[0] + g.v[1]) / 2;
  }
  u = clamp(u, g.u[0], g.u[1]);
  v = clamp(v, g.v[0], g.v[1]);
  return { left: r4(u - g.halfU), top: r4(v - g.halfV), width: r4(2 * g.halfU), height: r4(2 * g.halfV) };
}

/** Vertical drift allowed around the aim `v`: half of half the frame, less when the aim was moved from the head rule or holds a whole person. */
function slackOfV(box: readonly number[], g: ReframeGeometry, v: number, aim: ReframeAim): number {
  const least = 0.1 * g.halfV;
  const most = 0.5 * g.halfV;
  const h = box[3] - box[1];
  if (aim.center) return h < 2 * g.halfV ? clamp(g.halfV - h / 2, least, most) : most;
  return Math.max(most - Math.abs(v - headV(box, g)), least);
}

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
  /** With `reframe.enter: "smooth"`: the previous contiguous piece's last `x`/`y`, where this clip's camera starts from. */
  enterFrom?: { x: number; y: number };
  /** The clip's flips (`transform.flipH`/`flipV`): the track stays in the file's coordinates and is mirrored here. */
  flipH?: boolean;
  flipV?: boolean;
  /** The clip plays backwards (`clip.reverse`): the track's times are mirrored inside the clip's range here. */
  reverse?: boolean;
}

/**
 * A track as a reversed clip sees it: every time `t` becomes `top + bottom - t` (the clip's
 * source range mirrored on itself), the frames in that new order, the cuts on the same frame
 * boundaries. The camera code then works as for a clip played forwards from `bottom`.
 */
function mirrorTrackTime(track: ReframeTrack, bottom: number, top: number): ReframeTrack {
  const m = bottom + top;
  return {
    ...track,
    range: { start: m - track.range.end, end: m - track.range.start },
    frames: [...track.frames].reverse().map((f) => ({ ...f, t: m - f.t })),
    // A cut is the first frame of a new shot: mirrored, the frame boundary lies just after `m - cut`.
    cuts: track.cuts.map((c) => m - c + 1e-6).sort((a, b) => a - b),
  };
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
  if (clip.reverse) {
    const top = clip.srcIn + clip.duration * (clip.speed > 0 ? clip.speed : 1);
    const target = settings.target ? { ...settings.target, t: clip.srcIn + top - settings.target.t } : undefined;
    return reframeClip(mirrorTrackTime(track, clip.srcIn, top), { ...clip, reverse: false }, frame, { ...settings, ...(target ? { target } : {}) });
  }
  const framing = settings.framing ?? DEFAULT_FRAMING;
  const g = reframeGeometry(clip.source, frame, framing, clip.crop);
  const midU = (g.u[0] + g.u[1]) / 2;
  const midV = (g.v[0] + g.v[1]) / 2;
  const speed = clip.speed > 0 ? clip.speed : 1;
  // The target is found in the file's own coordinates; the boxes are then mirrored like the picture.
  const samples = mirrorSamples(followSubject(track.frames, track.cuts, settings.target, track.fps > 0 ? { fps: track.fps } : {}).samples, clip);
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
    const aims = part.map((s) => (s.box ? aimPoint(s.box, g, settings) : null));
    const tx = hold(aims.map((a) => (a ? a.u : null)), midU);
    const ty = hold(aims.map((a) => (a ? a.v : null)), midV);
    // How far the smoothed camera may drift from its aim and still hold the person: less when the aim itself was moved.
    const slackU = hold(part.map((s, i) => (s.box ? Math.max(g.halfU - ((s.box[2] - s.box[0]) / 2) * 1.15 - Math.abs(aims[i]!.u - (s.box[0] + s.box[2]) / 2), 0.12 * g.halfU) : null)), g.halfU);
    const slackV = hold(part.map((s, i) => (s.box ? slackOfV(s.box, g, aims[i]!.v, settings) : null)), 0.5 * g.halfV);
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

  let kx = keysFor(camU, (u) => centreToX(g, frame, u));
  let ky = keysFor(camV, (v) => centreToY(g, frame, v));
  if (settings.enter === "smooth" && clip.enterFrom && clip.duration >= 2 * SMOOTH_S) {
    // The camera glides from the previous piece's framing to this one's path in SMOOTH_S.
    const fallbackX = kx[0]?.v ?? r2(centreToX(g, frame, midU));
    const fallbackY = ky[0]?.v ?? r2(centreToY(g, frame, midV));
    kx = smoothEntry(kx, clip.enterFrom.x, fallbackX);
    ky = smoothEntry(ky, clip.enterFrom.y, fallbackY);
  }
  const moving = (k: Keyframe[]) => k.length > 1 && k.some((x) => x.v !== k[0].v);
  const x = kx[0]?.v ?? r2(centreToX(g, frame, midU));
  const y = ky[0]?.v ?? r2(centreToY(g, frame, midV));
  const keyframes: ReframeResult["keyframes"] = {};
  if (moving(kx)) keyframes.x = kx;
  if (moving(ky)) keyframes.y = ky;
  return { transform: { fit: "cover", scale: r4(g.scale), x, y }, keyframes };
}

/** Samples with their boxes mirrored for a flipped clip (`[x1, y1, x2, y2]` → `[1 - x2, y1, 1 - x1, y2]` for H, likewise for V). */
function mirrorSamples<S extends { box?: Box | null }>(samples: S[], flip: { flipH?: boolean; flipV?: boolean }): S[] {
  if (!flip.flipH && !flip.flipV) return samples;
  return samples.map((s) => (s.box ? { ...s, box: mirrorBox(s.box, flip) } : s));
}

/** A box `[x1, y1, x2, y2]` (fractions of the picture) as it is seen on a flipped clip. */
export function mirrorBox(b: Box, flip: { flipH?: boolean; flipV?: boolean }): Box {
  const [x1, y1, x2, y2] = b;
  return [flip.flipH ? 1 - x2 : x1, flip.flipV ? 1 - y2 : y1, flip.flipH ? 1 - x1 : x2, flip.flipV ? 1 - y1 : y2];
}

/** A path's value at clip time `t` (linear between keys; before the first, the first; after the last, the last; a hold keeps its value). */
function pathAt(keys: readonly Keyframe[], t: number, fallback: number): number {
  if (!keys.length) return fallback;
  if (t <= keys[0].t) return keys[0].v;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t >= a.t && t <= b.t) {
      if (a.ease === "hold") return t < b.t ? a.v : b.v;
      const u = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
      return a.v + (b.v - a.v) * u;
    }
  }
  return keys[keys.length - 1].v;
}

/** The keys of one axis with a smooth entry: every key before SMOOTH_S goes; a key at 0 with `from` (ease "ease") and one at SMOOTH_S with the path's own value. */
function smoothEntry(keys: Keyframe[], from: number, fallback: number): Keyframe[] {
  const at = r2(pathAt(keys, SMOOTH_S, fallback));
  const rest = keys.filter((k) => k.t > SMOOTH_S + 1e-6);
  const out: Keyframe[] = [{ t: 0, v: r2(from), ease: "ease" }, { t: SMOOTH_S, v: at, ease: "linear" }];
  // A hold that ended before SMOOTH_S (a shot cut there) is no longer before a jump of its own.
  return [...out, ...rest];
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
  /** With a target: whether it was recognised among the tracked people (false: the most prominent person is followed instead). */
  targetFound?: boolean;
}

/**
 * Reads a track for the signs of a wrong result: frames with nobody, and the
 * followed box leaving for another place of the picture inside a shot (the
 * target was lost and someone else taken, or the same person found again
 * farther away: only the picture tells which).
 */
export function reviewTrack(track: ReframeTrack, range: { start: number; end: number } = track.range, target?: ReframeTarget): ReframeReview {
  const step = track.fps > 0 ? 1 / track.fps : 1 / ANALYSIS_FPS;
  const follow = followSubject(track.frames, track.cuts, target, track.fps > 0 ? { fps: track.fps } : {});
  const samples = follow.samples.filter((s) => s.t >= range.start - 1e-6 && s.t < range.end - 1e-6);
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
  return {
    followed: samples.length ? r3(samples.filter((s) => s.box).length / samples.length) : 0,
    switches,
    empty,
    cuts: cuts.map(r3),
    ...(target ? { targetFound: follow.targetFound } : {}),
  };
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
  if (s.by === "speaker") out.by = "speaker";
  if (s.enter === "smooth") out.enter = "smooth";
  if (s.unsure === true) out.unsure = true;
  if (s.center === true) out.center = true;
  else if (s.offset) {
    const lim = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? r4(clamp(v, -OFFSET_MAX, OFFSET_MAX)) : 0);
    const o = { x: lim(s.offset.x), y: lim(s.offset.y) };
    if (o.x || o.y) out.offset = o;
  }
  return out;
}

/** One frame of the project's rate, in timeline seconds. */
const frameOf = (p: Project) => 1 / Math.max(1, p.format.fps || 30);

/**
 * The clip that plays just before `clip` as one piece of the same cut clip:
 * on the same track, of the same file, ending where it starts (within one
 * frame) and whose source end is this one's `in` (within one frame), reframed
 * with the same framing.
 */
function previousPiece(p: Project, clip: Clip, sourceDuration?: number): Clip | undefined {
  const f = frameOf(p);
  return p.clips.find((c) => {
    if (c.id === clip.id || c.track !== clip.track || c.asset !== clip.asset || !c.reframe || c.reframe.framing !== clip.reframe?.framing) return false;
    const sp = clipSpeed(c);
    const len = clipDuration(c, sourceDuration, sp);
    return Math.abs(c.start + len - clip.start) <= f + 1e-6 && Math.abs(c.in + len * sp - clip.in) <= f * Math.max(sp, clipSpeed(clip)) + 1e-6;
  });
}

/** The clip that plays just after `clip` as the next piece (see previousPiece). */
function nextPiece(p: Project, clip: Clip, sourceDuration?: number): Clip | undefined {
  return p.clips.find((c) => c.id !== clip.id && c.reframe && previousPiece(p, c, sourceDuration)?.id === clip.id);
}

/** A clip's last `x`/`y` (its last keyframe, else its transform). */
function lastPosition(c: Clip): { x: number; y: number } {
  const lx = c.keyframes?.x;
  const ly = c.keyframes?.y;
  return { x: lx?.length ? lx[lx.length - 1].v : (c.transform.x ?? 0), y: ly?.length ? ly[ly.length - 1].v : (c.transform.y ?? 0) };
}

/**
 * The project with the clip reframed: `transform.fit` "cover", the framing's
 * `scale`, `x`/`y` at the first value, `keyframes.x`/`y` from the track (any
 * earlier x, y and scale keyframes are replaced) and `reframe` = settings
 * (`by`, `enter` and `unsure` exactly as given: absent ones are removed).
 * With `enter: "smooth"` the camera glides in from the previous contiguous
 * piece (see previousPiece) when there is one; the next piece, when it enters
 * smoothly, is worked out again (its starting point changed). Throws when the
 * clip does not exist (callers check first).
 */
export function applyReframe(project: Project, clipId: string, track: ReframeTrack, settings: Partial<ReframeSettings>): Project {
  const next = applyOne(project, clipId, track, settings);
  const changed = next.clips.find((c) => c.id === clipId)!;
  const after = nextPiece(next, changed, track.range.end);
  if (!after?.reframe || after.reframe.enter !== "smooth") return next;
  const r = reframeRange(after, track.range.end);
  // Only when this track covers the next piece too (the pieces of one analysis do).
  if (r.start < track.range.start - 1e-3 || r.end > track.range.end + 1e-3) return next;
  return applyOne(next, after.id, track, after.reframe);
}

function applyOne(project: Project, clipId: string, track: ReframeTrack, settings: Partial<ReframeSettings>): Project {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error(`applyReframe: unknown clip "${clipId}"`);
  const s = reframeSettings(settings);
  const speed = clipSpeed(clip);
  const duration = clipDuration(clip, track.range.end, speed);
  let enterFrom: { x: number; y: number } | undefined;
  if (s.enter === "smooth") {
    const prev = previousPiece(project, { ...clip, reframe: s }, track.range.end);
    if (prev) enterFrom = lastPosition(prev);
  }
  const r = reframeClip(track, { srcIn: clip.in, duration, speed, source: track.source, crop: clip.crop, flipH: clip.transform.flipH, flipV: clip.transform.flipV, reverse: clipReversed(clip, project.assets.find((a) => a.id === clip.asset)?.type), ...(enterFrom ? { enterFrom } : {}) }, frameSize(project), s);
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

/** Two targets are the same person when their horizontal centres differ by less than this. */
const WHO_SAME = 0.08;

/**
 * Who each reframed clip follows, as a number for the timeline's dot: per
 * file, the distinct targets (horizontal centre; closer than 0.08 = the same
 * person) of its reframed clips, numbered left to right from 0. Clips without
 * a target are left out.
 */
export function reframeWho(project: Project): Map<string, number> {
  const out = new Map<string, number>();
  const byAsset = new Map<string, Clip[]>();
  for (const c of project.clips) {
    if (!c.reframe?.target) continue;
    const list = byAsset.get(c.asset) ?? [];
    list.push(c);
    byAsset.set(c.asset, list);
  }
  for (const clips of byAsset.values()) {
    const centre = (c: Clip) => (c.reframe!.target!.box[0] + c.reframe!.target!.box[2]) / 2;
    const people: number[] = [];
    for (const x of clips.map(centre).sort((a, b) => a - b)) if (!people.length || x - people[people.length - 1] >= WHO_SAME) people.push(x);
    for (const c of clips) {
      const x = centre(c);
      let best = 0;
      people.forEach((p, i) => {
        if (Math.abs(p - x) < Math.abs(people[best] - x)) best = i;
      });
      out.set(c.id, best);
    }
  }
  return out;
}
