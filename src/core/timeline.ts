/**
 * Turns a validated project + media info into a flat, resolved list of clips
 * (absolute timing, stacking order, source sizes). Shared by render and preview.
 * No Node imports.
 */
import { clipDuration, clipReversed, clipSpeed, frameSize, speedApplies, type Asset, type Clip, type Project } from "../schema/project.js";
import { hasKeyframes, valueAt } from "./animation.js";
import type { CompositionSound } from "./composition-audio.js";
import { t } from "../i18n/index.js";

/** The subset of MediaInfo the timeline needs (keeps this module browser-safe). */
export interface SourceInfo {
  kind: "video" | "image" | "audio";
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  /** HDR source: the browser cannot show the original; the proxy is tone mapped. */
  hdr?: boolean;
  /** Transfer characteristic (render: picks the tone mapping). */
  transfer?: string;
  /** Rendered with transparency (HyperFrames animation): decoded with libvpx-vp9. */
  alpha?: boolean;
  /** YUV matrix of a video source (render: untagged video is treated as BT.709, like the browser). */
  colorSpace?: string;
  /** HyperFrames animation: the sounds inside the composition, played by the editor's mixer (composition time). */
  sounds?: CompositionSound[];
  /** Average frames per second of a video (a reversed clip is played on a grid of `steadyFps(fps)`). */
  fps?: number;
}

/**
 * The steady frame rate of a video: its average, snapped to the usual rates (the preview
 * proxies are made at it, and a reversed clip is reversed on its grid in the render too).
 */
export function steadyFps(fps: number | undefined): number {
  const common = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60];
  const v = fps || 30;
  const near = common.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
  return Math.abs(near - v) / near < 0.03 ? near : Math.min(120, Math.max(1, Math.round(v)));
}

/** A steady rate as ffmpeg's exact fraction ("30", "30000/1001"). */
export function fpsFraction(fps: number): string {
  return Number.isInteger(fps) ? String(fps) : `${Math.round(fps * 1001)}/1001`;
}

/** The exact value of `fpsFraction(fps)`. */
export function fpsValue(fps: number): number {
  return Number.isInteger(fps) ? fps : Math.round(fps * 1001) / 1001;
}

/** Decoded picture one ffmpeg run may hold while it reverses (src/core/reverse.ts) (bytes, counted generously: 3 bytes a pixel covers 10-bit 4:2:0). */
export const REVERSE_CHUNK_BYTES = 384 * 1024 * 1024;

/** Frames reversed by one run for a picture of this size. */
export function chunkFrames(width: number, height: number): number {
  return Math.max(4, Math.min(240, Math.floor(REVERSE_CHUNK_BYTES / Math.max(1, width * height * 3))));
}

/**
 * The grid frames a clip played in reverse shows while its source time runs from `top` down
 * to `bottom` (lo ≤ hi): the one under `top` first, the one just above `bottom` last.
 */
export function gridFrames(top: number, bottom: number, rate: number): { lo: number; hi: number } {
  const d = 1 / fpsValue(rate);
  const hi = Math.max(0, Math.ceil(top / d - 1e-6) - 1);
  const lo = Math.min(hi, Math.max(0, Math.ceil(bottom / d - 1e-6) - 1));
  return { lo, hi };
}

/** A linear 0→1 (in) or 1→0 (out) ramp, in timeline seconds. */
export interface Ramp {
  start: number;
  duration: number;
}

/** A cross dissolve between two touching clips, for drawing it on the timeline. */
export interface Dissolve {
  /** Time of the cut (where the clips touch). */
  cut: number;
  /** Seconds before / after the cut (they differ when a clip lacks footage). */
  before: number;
  after: number;
  /** Clip ids: outgoing (A) and incoming (B). */
  from: string;
  to: string;
}

export interface ResolvedClip {
  clip: Clip;
  asset: Asset;
  source: SourceInfo;
  /** Index of the clip's track: higher = drawn on top. */
  layer: number;
  /**
   * Timeline span actually drawn/played. Equals the clip's own span except
   * around a cross dissolve, where the clips get extra footage ("handles").
   */
  start: number;
  end: number;
  duration: number;
  /**
   * The lower end of the source range played (= clip.in, minus the handle of a dissolve on
   * the side that plays it). Forwards it shows at `start`; reversed, at `end`.
   */
  srcIn: number;
  /**
   * Playback speed: source seconds per timeline second (1 = normal; 1 for
   * images and animations). The clip shows `srcIn + (t - start) * speed`
   * (reversed: `srcIn + (end - t) * speed`; always through `sourceTimeAt`).
   */
  speed: number;
  /** Plays backwards (`clip.reverse` on a video clip): from the top of its source range down to `srcIn`. */
  reverse: boolean;
  /** Opacity ramps from transitions (multiply the clip's opacity). */
  fadeIn?: Ramp;
  fadeOut?: Ramp;
  /** Volume ramps (fades and cross dissolves). */
  audioIn?: Ramp;
  audioOut?: Ramp;
  /** The clip's own audio fades (`audio.fadeIn/fadeOut`), multiplied with the ramps above. */
  soundIn?: Ramp;
  soundOut?: Ramp;
  /**
   * Seam fades: a few milliseconds of fade at each end of an audible clip, so a
   * cut never clicks (`SEAM_FADE`). Absent at a continuous join (a split with
   * nothing removed) and on a side a transition already fades. Engine
   * behaviour, never stored in the project. The render applies them with
   * `afade` (sample accurate), never in the `volume` expression.
   */
  seamIn?: Ramp;
  seamOut?: Ramp;
  /** Cross dissolve that brings this clip in. */
  dissolve?: Dissolve;
  /** Track/clip-level visibility and audibility. */
  visible: boolean;
  audible: boolean;
}

export interface ResolvedTimeline {
  width: number;
  height: number;
  fps: number;
  duration: number;
  /** Sorted bottom layer first, then by start time. */
  clips: ResolvedClip[];
  /** Every cross dissolve, for the timeline view. */
  dissolves: Dissolve[];
  warnings: string[];
}

/**
 * `skipMissing`: clips whose file has no media info (missing file, still being
 * read) are left out with a warning instead of failing. The editor uses it so
 * one bad path does not blank the whole preview; the render does not.
 */
export function resolveTimeline(project: Project, sources: Map<string, SourceInfo>, opts: { skipMissing?: boolean } = {}): ResolvedTimeline {
  const { width, height } = frameSize(project);
  const warnings: string[] = [];
  const trackIndex = new Map(project.tracks.map((tt, i) => [tt.id, i]));
  const tracks = new Map(project.tracks.map((tt) => [tt.id, tt]));
  const assets = new Map(project.assets.map((a) => [a.id, a]));

  const clips: ResolvedClip[] = [];
  for (const clip of project.clips) {
    const asset = assets.get(clip.asset)!;
    const source = sources.get(asset.id);
    if (!source) {
      if (!opts.skipMissing) throw new Error(t("timelineCore.noInfo", { id: asset.id }));
      warnings.push(t("timelineCore.unavailable", { clip: clip.id, asset: asset.id }));
      continue;
    }
    const track = tracks.get(clip.track)!;

    const speed = speedApplies(asset.type) ? clipSpeed(clip) : 1;
    let duration = clipDuration(clip, source.kind === "image" ? undefined : source.duration, speed);
    if (source.kind !== "image" && source.duration > 0 && clip.in + duration * speed > source.duration + 0.05) {
      warnings.push(
        t("timelineCore.trimmed", { clip: clip.id, want: (clip.in + duration * speed).toFixed(2), asset: asset.id, len: source.duration.toFixed(2) }),
      );
      duration = Math.max(0, source.duration - clip.in) / speed;
    }
    if (duration <= 0) {
      warnings.push(t("timelineCore.empty", { clip: clip.id }));
      continue;
    }
    const opacityKf = clip.keyframes?.opacity;
    clips.push({
      clip,
      asset,
      source,
      layer: trackIndex.get(clip.track)!,
      start: clip.start,
      end: clip.start + duration,
      duration,
      srcIn: clip.in,
      speed,
      reverse: clipReversed(clip, asset.type),
      visible:
        !track.hidden && source.kind !== "audio" && (opacityKf?.length ? opacityKf.some((k) => k.v > 0) : clip.transform.opacity > 0),
      audible:
        !track.muted &&
        !clip.audio.muted &&
        (clip.keyframes?.volume?.length ? clip.keyframes.volume.some((k) => k.v > 0) : clip.audio.volume > 0) &&
        source.hasAudio &&
        source.kind !== "image",
      soundIn: clip.audio.fadeIn ? { start: clip.start, duration: Math.min(clip.audio.fadeIn, duration) } : undefined,
      soundOut: clip.audio.fadeOut ? { start: clip.start + duration - Math.min(clip.audio.fadeOut, duration), duration: Math.min(clip.audio.fadeOut, duration) } : undefined,
    });
  }
  const dissolves = applyTransitions(clips, project.format.fps, warnings);
  applySeams(clips);
  clips.sort((a, b) => a.layer - b.layer || a.start - b.start);

  const lastClip = clips.reduce((m, c) => Math.max(m, c.end), 0);
  const lastSub = project.subtitles.hidden ? 0 : project.subtitles.items.reduce((m, s) => Math.max(m, s.end), 0);
  const duration = project.duration ?? Math.max(lastClip, lastSub);
  if (duration <= 0) warnings.push(t("timelineCore.emptyProject"));

  return { width, height, fps: project.format.fps, duration, clips, dissolves, warnings };
}

/**
 * Turns transitionIn/transitionOut into ramps. Two clips that touch on the
 * same track get a cross dissolve centered on the cut, like Premiere: the
 * incoming clip starts earlier (using footage before its `in`) and fades in
 * over the outgoing clip, which plays on (using footage after its end).
 * When a clip lacks footage on one side, the dissolve shifts to the other
 * side; with no footage at all it is skipped with a warning.
 */
function applyTransitions(clips: ResolvedClip[], fps: number, warnings: string[]): Dissolve[] {
  const dissolves: Dissolve[] = [];
  const frame = 1 / fps;
  const byTrack = new Map<number, ResolvedClip[]>();
  for (const c of clips) {
    if (!byTrack.has(c.layer)) byTrack.set(c.layer, []);
    byTrack.get(c.layer)!.push(c);
  }
  const usedOut = new Set<ResolvedClip>();
  const usedIn = new Set<ResolvedClip>();
  for (const list of byTrack.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 0; i + 1 < list.length; i++) {
      const a = list[i];
      const b = list[i + 1];
      if (Math.abs(a.end - b.start) > frame / 2) continue;
      // A dissolve made as a fade (cross: false) stays a fade when a clip is placed against it.
      const tr = [b.clip.transitionIn, a.clip.transitionOut].find((tt) => tt && tt.cross !== false);
      if (!tr) continue;
      usedOut.add(a);
      usedIn.add(b);
      const want = Math.min(tr.duration, a.duration, b.duration);
      // Footage around the cut, in timeline seconds (source seconds / speed). A reversed clip takes
      // its handles from the other side of its range: before its start is the footage after its top.
      const above = (c: ResolvedClip) => Math.max(0, c.source.duration - (c.srcIn + c.duration * c.speed)) / c.speed;
      const below = (c: ResolvedClip) => c.srcIn / c.speed;
      const handleB = b.source.kind === "image" ? Infinity : b.reverse ? above(b) : below(b);
      const handleA = a.source.kind === "image" ? Infinity : a.reverse ? below(a) : above(a);
      let before = Math.min(want / 2, handleB);
      const after = Math.min(want - before, handleA);
      before = Math.min(want - after, handleB);
      const total = before + after;
      if (total < frame) {
        warnings.push(t("timelineCore.noHandles", { a: a.clip.id, b: b.clip.id }));
        continue;
      }
      if (total < want - frame / 2) {
        warnings.push(t("timelineCore.shortHandles", { a: a.clip.id, b: b.clip.id, len: total.toFixed(2) }));
      }
      const cut = b.start;
      b.start -= before;
      if (!b.reverse) b.srcIn -= before * b.speed;
      b.duration += before;
      a.end += after;
      a.duration += after;
      if (a.reverse) a.srcIn -= after * a.speed;
      const ramp = { start: cut - before, duration: total };
      b.fadeIn = ramp;
      b.audioIn = ramp;
      a.audioOut = ramp;
      const d: Dissolve = { cut, before, after, from: a.clip.id, to: b.clip.id };
      b.dissolve = d;
      dissolves.push(d);
    }
  }
  // Transitions without a touching neighbor: fade from/to transparent (and silence).
  for (const c of clips) {
    const tin = c.clip.transitionIn;
    if (tin && !usedIn.has(c)) {
      const ramp = { start: c.start, duration: Math.min(tin.duration, c.duration) };
      c.fadeIn = ramp;
      c.audioIn = ramp;
    }
    const tout = c.clip.transitionOut;
    if (tout && !usedOut.has(c)) {
      const d = Math.min(tout.duration, c.duration);
      const ramp = { start: c.end - d, duration: d };
      c.fadeOut = ramp;
      c.audioOut = ramp;
    }
  }
  return dissolves;
}

/**
 * Seconds of fade at every cut of an audible clip (timeline time): short enough
 * not to be heard as a fade, long enough to remove the click of a hard join.
 */
export const SEAM_FADE = 0.012;
/**
 * The preview sets an element's volume once per animation frame (~16 ms), so a
 * 12 ms ramp would be one step there. It uses this wider ramp instead: an
 * approximation of the export, which applies `SEAM_FADE` sample by sample.
 */
export const PREVIEW_SEAM_FADE = 0.04;

/**
 * True when clip `b` plays straight on from clip `a` (a split with nothing
 * removed): same track, file and speed, touching on the timeline and in the
 * source, both audible. No seam fade goes between them.
 */
export function continuousJoin(a: ResolvedClip, b: ResolvedClip): boolean {
  return (
    a.audible &&
    b.audible &&
    a.clip.track === b.clip.track &&
    a.clip.asset === b.clip.asset &&
    Math.abs(a.speed - b.speed) < 1e-9 &&
    a.reverse === b.reverse &&
    Math.abs(a.end - b.start) < 1e-4 &&
    (a.reverse ? Math.abs(b.srcIn + b.duration * b.speed - a.srcIn) < 1e-3 : Math.abs(a.srcIn + a.duration * a.speed - b.srcIn) < 1e-3)
  );
}

/** Seam ramps of `seconds` (half the clip at most) at the clip's ends. */
function seamRamps(c: Pick<ResolvedClip, "start" | "end" | "duration">, seconds: number): { seamIn: Ramp; seamOut: Ramp } {
  const d = Math.min(seconds, c.duration / 2);
  return { seamIn: { start: c.start, duration: d }, seamOut: { start: c.end - d, duration: d } };
}

/** Sets `seamIn`/`seamOut` on every audible clip (after transitions changed the spans). */
function applySeams(clips: ResolvedClip[]): void {
  const byTrack = new Map<number, ResolvedClip[]>();
  for (const c of clips) {
    if (!c.audible) continue;
    if (!byTrack.has(c.layer)) byTrack.set(c.layer, []);
    byTrack.get(c.layer)!.push(c);
  }
  for (const list of byTrack.values()) {
    list.sort((a, b) => a.start - b.start);
    const joinedIn = new Set<ResolvedClip>();
    const joinedOut = new Set<ResolvedClip>();
    for (let i = 0; i + 1 < list.length; i++) {
      if (continuousJoin(list[i], list[i + 1])) {
        joinedOut.add(list[i]);
        joinedIn.add(list[i + 1]);
      }
    }
    for (const c of list) {
      if (c.duration <= 0) continue;
      const r = seamRamps(c, SEAM_FADE);
      if (!c.audioIn && !joinedIn.has(c)) c.seamIn = r.seamIn;
      if (!c.audioOut && !joinedOut.has(c)) c.seamOut = r.seamOut;
    }
  }
}

const rampIn = (r: Ramp | undefined, tt: number) => (r ? Math.min(1, Math.max(0, (tt - r.start) / r.duration)) : 1);
const rampOut = (r: Ramp | undefined, tt: number) => (r ? Math.min(1, Math.max(0, (r.start + r.duration - tt) / r.duration)) : 1);

/** Opacity of a clip at timeline time t: keyframes/static × transition ramps. */
export function opacityAt(c: ResolvedClip, tt: number): number {
  const base = hasKeyframes(c.clip, "opacity") ? valueAt(c.clip.keyframes!.opacity!, tt - c.clip.start) : c.clip.transform.opacity;
  return base * rampIn(c.fadeIn, tt) * rampOut(c.fadeOut, tt);
}

/**
 * Seam fade gain at timeline time t (0..1). `seconds` replaces the ramps'
 * length (the preview's wider `PREVIEW_SEAM_FADE`); the sides without a seam
 * stay without one.
 */
export function seamGainAt(c: ResolvedClip, tt: number, seconds?: number): number {
  if (!c.seamIn && !c.seamOut) return 1;
  const r = seconds === undefined ? c : seamRamps(c, seconds);
  return (c.seamIn ? rampIn(r.seamIn, tt) : 1) * (c.seamOut ? rampOut(r.seamOut, tt) : 1);
}

/**
 * Volume multiplier from fades, dissolves and seam fades at timeline time t
 * (0..1). `seam`: the seam fade's length for this player (the preview passes
 * `PREVIEW_SEAM_FADE`); default the clip's own `SEAM_FADE` ramps.
 */
export function audioGainAt(c: ResolvedClip, tt: number, seam?: number): number {
  return rampIn(c.audioIn, tt) * rampOut(c.audioOut, tt) * rampIn(c.soundIn, tt) * rampOut(c.soundOut, tt) * seamGainAt(c, tt, seam);
}

/** True when the clip's opacity changes over time. */
export function hasAnimatedOpacity(c: ResolvedClip): boolean {
  const k = c.clip.keyframes?.opacity;
  return !!(c.fadeIn || c.fadeOut || (k && k.some((x) => x.v !== k[0].v)));
}

/** Clips visible at time t, bottom layer first (what the preview draws). */
export function activeClipsAt(tl: ResolvedTimeline, tt: number): ResolvedClip[] {
  return tl.clips.filter((c) => tt >= c.start && tt < c.end);
}

/**
 * Source time (s) to show for a clip at timeline time t. Reversed, the time
 * runs down from the top of the range: the frame shown is the one playing
 * just before it (the last that started before that time, not at it).
 */
export function sourceTimeAt(c: Pick<ResolvedClip, "start" | "srcIn" | "speed" | "duration"> & { reverse?: boolean }, tt: number): number {
  return c.reverse ? c.srcIn + (c.start + c.duration - tt) * c.speed : c.srcIn + (tt - c.start) * c.speed;
}

/** Source seconds the clip plays (its timeline span × speed). */
export function sourceSpan(c: Pick<ResolvedClip, "duration" | "speed">): number {
  return c.duration * c.speed;
}

/** Timeline time at which a clip shows source time `src` (inverse of sourceTimeAt). */
export function timelineTimeOf(c: Pick<ResolvedClip, "start" | "srcIn" | "speed" | "duration"> & { reverse?: boolean }, src: number): number {
  return c.reverse ? c.start + c.duration - (src - c.srcIn) / c.speed : c.start + (src - c.srcIn) / c.speed;
}
