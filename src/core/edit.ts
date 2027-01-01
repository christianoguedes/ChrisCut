/**
 * Pure editing operations on a project, used by the timeline/inspector UI
 * (and usable by agents). Every function returns a NEW project and never
 * mutates its input. No Node imports.
 *
 * Times are snapped to whole frames so that edits made in the UI land on the
 * same frame in preview and render.
 */
import { clipDuration, clipReversed, clipSpeed, COLOR_PROPS, isAnimationAsset, MAX_SPEED, MIN_SPEED, reverseApplies, speedApplies, type ColorProp, type KeyProp as Animatable, type Asset, type Aspect, type Clip, type Ease, type Keyframe, type Project, type SubtitleItem, type Track, frameSize } from "../schema/project.js";
import { cropAt, transformAt, valueAt } from "./animation.js";
import { colorFrozenAt } from "./color-grade.js";
import { placeClip } from "./layout.js";
import type { SourceInfo } from "./timeline.js";
import { t } from "../i18n/index.js";

export type Sources = Map<string, SourceInfo> | Record<string, SourceInfo>;

const MIN_FRAMES = 1;
/** Default length of a still image dropped on the timeline (s). */
export const DEFAULT_IMAGE_DURATION = 5;

function src(sources: Sources, id: string): SourceInfo | undefined {
  return sources instanceof Map ? sources.get(id) : sources[id];
}

function clone(p: Project): Project {
  return structuredClone(p);
}

/** Rounds a time to the nearest frame (and drops float noise). */
export function snapFrame(tt: number, fps: number): number {
  return Math.round(tt * fps) / fps;
}

function round(tt: number): number {
  return Math.round(tt * 1e6) / 1e6;
}

function findClip(p: Project, id: string): Clip {
  const c = p.clips.find((c) => c.id === id);
  if (!c) throw new Error(t("edit.noClip", { id: id }));
  return c;
}

/** Unique id with a prefix: c1, c2, ... */
export function nextId(prefix: string, taken: Iterable<string>): string {
  const set = new Set(taken);
  for (let i = 1; ; i++) if (!set.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

/**
 * Hands out the same ids as calling nextId again and again (the lowest free
 * `<prefix>N`, in order), each counted as taken, without building the set each
 * time: for loops that make many (one caption per phrase of a long video).
 */
export function idMaker(prefix: string, taken: Iterable<string>): () => string {
  const set = new Set(taken);
  let i = 0;
  return () => {
    do i++;
    while (set.has(`${prefix}${i}`));
    const id = `${prefix}${i}`;
    set.add(id);
    return id;
  };
}

/** Effective playback speed of a clip: its own for video/audio, 1 for images and animations. */
export function speedOf(c: Clip, assets: Asset[]): number {
  return speedApplies(assets.find((a) => a.id === c.asset)?.type) ? clipSpeed(c) : 1;
}

/** Timeline duration of a clip (source length needed when it has no out/duration). */
export function lengthOf(c: Clip, sources: Sources, assets: Asset[]): number {
  const a = assets.find((a) => a.id === c.asset);
  const s = a ? src(sources, a.id) : undefined;
  return clipDuration(c, s && s.kind !== "image" ? s.duration : undefined, speedOf(c, assets));
}

/** True when the clip plays backwards (`reverse` on a video clip). */
export function reversedOf(c: Clip, assets: Asset[]): boolean {
  return clipReversed(c, assets.find((a) => a.id === c.asset)?.type);
}

/**
 * Source time a clip shows at timeline time `tt` (`len`: its timeline length). Reversed, the
 * clip runs from the top of its range (`in + len × speed`) down to `in`.
 */
export function clipSourceAt(c: Clip, assets: Asset[], len: number, tt: number): number {
  const sp = speedOf(c, assets);
  return reversedOf(c, assets) ? c.in + (c.start + len - tt) * sp : c.in + (tt - c.start) * sp;
}

/** Timeline time at which a clip shows source time `src` (inverse of clipSourceAt). */
export function clipTimeOf(c: Clip, assets: Asset[], len: number, src: number): number {
  const sp = speedOf(c, assets);
  return reversedOf(c, assets) ? c.start + len - (src - c.in) / sp : c.start + (src - c.in) / sp;
}

/** Sets a clip's timeline length, keeping whichever field (out or duration) it uses (`out` in source time: len × speed). */
function setLength(c: Clip, len: number, kind: SourceInfo["kind"] | undefined, speed = 1): void {
  if (kind === "image" || c.duration !== undefined) {
    c.duration = round(len);
    delete c.out;
  } else {
    c.out = round(c.in + len * speed);
  }
}

// ---------------------------------------------------------------- clips

export interface AddClipOptions {
  assetId: string;
  trackId: string;
  start: number;
  /** Image/explicit length (s). Videos default to their full length. */
  duration?: number;
}

export function addClip(p: Project, sources: Sources, o: AddClipOptions): { project: Project; clipId: string } {
  const next = clone(p);
  const asset = next.assets.find((a) => a.id === o.assetId);
  if (!asset) throw new Error(t("edit.noAsset", { assetId: o.assetId }));
  if (!next.tracks.some((tt) => tt.id === o.trackId)) throw new Error(t("server.noTrack", { trackId: o.trackId }));
  const info = src(sources, asset.id);
  const fps = next.format.fps;
  const id = nextId("c", next.clips.map((c) => c.id));
  // An image keeps its own size (a logo, a sticker), unless it is larger than the frame (a photo):
  // at its own size only its middle would show, so it is shown whole like a video.
  const frame = frameSize(next);
  const large = !!info && (info.width > frame.width || info.height > frame.height);
  const clip: Clip = {
    id,
    asset: asset.id,
    track: o.trackId,
    start: snapFrame(Math.max(0, o.start), fps),
    in: 0,
    transform: { fit: asset.type === "image" && !large ? "none" : "contain", scale: 1, rotation: 0, opacity: 1 },
    audio: { volume: 1, muted: false },
  };
  if (asset.type === "image" || info?.kind === "image") {
    clip.duration = o.duration ?? DEFAULT_IMAGE_DURATION;
  } else if (o.duration !== undefined) {
    clip.out = round(Math.min(o.duration, info?.duration ?? o.duration));
  } else if (info) {
    clip.out = round(info.duration);
  }
  next.clips.push(clip);
  return { project: next, clipId: id };
}

/** Moves a clip in time (and optionally to another track). */
export function moveClip(p: Project, id: string, start: number, trackId?: string): Project {
  const next = clone(p);
  const c = findClip(next, id);
  c.start = snapFrame(Math.max(0, start), next.format.fps);
  if (trackId !== undefined) {
    if (!next.tracks.some((tt) => tt.id === trackId)) throw new Error(t("server.noTrack", { trackId: trackId }));
    c.track = trackId;
  }
  return next;
}

/**
 * Drags the LEFT edge of a clip to timeline time `t`: start and `in` move
 * together so the content under the right edge stays put.
 */
export function trimStart(p: Project, sources: Sources, id: string, tt: number): Project {
  const next = clone(p);
  const fps = next.format.fps;
  const c = findClip(next, id);
  const kind = src(sources, c.asset)?.kind;
  const sp = speedOf(c, next.assets);
  const len0 = lengthOf(c, sources, next.assets);
  const end = c.start + len0;
  const rev = reversedOf(c, next.assets);
  const fileLen = src(sources, c.asset)?.duration ?? 0;
  let start = snapFrame(tt, fps);
  // Videos cannot start before the beginning of the file (reversed: past its end, the top of the range moves up).
  if (kind !== "image" && !rev) start = Math.max(start, c.start - c.in / sp);
  if (rev && fileLen > 0) start = Math.max(start, c.start - Math.max(0, fileLen - (c.in + len0 * sp)) / sp);
  start = Math.max(0, Math.min(start, end - MIN_FRAMES / fps));
  const delta = start - c.start;
  // Reversed, the head is the top of the range: `in` (the bottom, at the end) stays.
  if (kind !== "image" && !rev) c.in = round(Math.max(0, c.in + delta * sp));
  c.start = round(start);
  // Keyframes stay on the same content (their times count from the clip start).
  shiftKeyframes(c, -delta);
  setLength(c, end - start, kind, sp);
  return next;
}

/** Drags the RIGHT edge of a clip to timeline time `t`. */
export function trimEnd(p: Project, sources: Sources, id: string, tt: number): Project {
  const next = clone(p);
  const fps = next.format.fps;
  const c = findClip(next, id);
  const info = src(sources, c.asset);
  let end = snapFrame(tt, fps);
  end = Math.max(end, c.start + MIN_FRAMES / fps);
  // Videos cannot run past the end of the file.
  const sp = speedOf(c, next.assets);
  if (reversedOf(c, next.assets)) {
    // Reversed, the tail is the bottom of the range: the top stays, `in` moves (not below the file's start).
    const top = c.in + lengthOf(c, sources, next.assets) * sp;
    end = Math.min(end, c.start + top / sp);
    c.in = round(Math.max(0, top - (end - c.start) * sp));
    setLength(c, end - c.start, info?.kind, sp);
    return next;
  }
  if (info && info.kind !== "image" && info.duration > 0) end = Math.min(end, c.start + (info.duration - c.in) / sp);
  setLength(c, end - c.start, info?.kind, sp);
  return next;
}

/** Cuts a clip in two at timeline time t. Returns the id of the new (right) piece. */
export function splitClip(p: Project, sources: Sources, id: string, tt: number): { project: Project; newId: string | null } {
  const fps = p.format.fps;
  const c0 = findClip(p, id);
  const len = lengthOf(c0, sources, p.assets);
  const at = snapFrame(tt, fps);
  if (at <= c0.start + 1e-6 || at >= c0.start + len - 1e-6) return { project: p, newId: null };
  const next = clone(p);
  const left = findClip(next, id);
  const kind = src(sources, left.asset)?.kind;
  const sp = speedOf(left, next.assets);
  const right: Clip = structuredClone(left);
  right.id = nextId(`${left.id}_`, next.clips.map((c) => c.id));
  const leftLen = round(at - left.start);
  right.start = round(at);
  if (reversedOf(left, next.assets)) {
    // Reversed: the left piece plays the top of the range, the right piece the bottom (from `in`).
    left.in = round(left.in + (len - leftLen) * sp);
    setLength(left, leftLen, kind, sp);
    setLength(right, len - leftLen, kind, sp);
  } else {
    setLength(left, leftLen, kind, sp);
    if (kind !== "image") right.in = round(left.in + leftLen * sp);
    setLength(right, len - leftLen, kind, sp);
  }
  shiftKeyframes(right, -leftLen);
  // The left piece keeps the transition at the start, the right piece the one at the end.
  delete left.transitionOut;
  delete right.transitionIn;
  next.clips.splice(next.clips.indexOf(left) + 1, 0, right);
  return { project: next, newId: right.id };
}

/**
 * Several clips and subtitles moved together by `delta` seconds (a group selected with
 * Ctrl+A or Ctrl+click). The group never goes before 0: the delta is clamped as a whole,
 * so the gaps between its members stay the same.
 */
export function moveGroup(p: Project, clipIds: string[], subIndexes: number[], delta: number): Project {
  const fps = p.format.fps;
  const starts = [...clipIds.map((id) => findClip(p, id).start), ...subIndexes.map((i) => p.subtitles.items[i]!.start)];
  if (!starts.length) return p;
  const d = snapFrame(Math.max(delta, -Math.min(...starts)), fps);
  let next = clone(p);
  for (const id of clipIds) {
    const c = findClip(next, id);
    c.start = snapFrame(Math.max(0, c.start + d), fps);
  }
  for (const i of subIndexes) next = moveSubtitle(next, i, next.subtitles.items[i]!.start + d);
  return next;
}

/** Deletes several clips and subtitles at once (one undo step). */
export function deleteGroup(p: Project, clipIds: string[], subIndexes: number[]): Project {
  const next = clone(p);
  const ids = new Set(clipIds);
  const subs = new Set(subIndexes);
  next.clips = next.clips.filter((c) => !ids.has(c.id));
  next.subtitles.items = next.subtitles.items.filter((_, i) => !subs.has(i));
  return next;
}

export function deleteClip(p: Project, id: string): Project {
  const next = clone(p);
  next.clips = next.clips.filter((c) => c.id !== id);
  return next;
}

export function duplicateClip(p: Project, sources: Sources, id: string): { project: Project; newId: string } {
  const next = clone(p);
  const c = findClip(next, id);
  const copy = structuredClone(c);
  copy.id = nextId(`${c.id}_`, next.clips.map((x) => x.id));
  copy.start = round(c.start + lengthOf(c, sources, next.assets));
  next.clips.push(copy);
  return { project: next, newId: copy.id };
}

function shiftKeyframes(c: Clip, dt: number): void {
  if (!c.keyframes || Math.abs(dt) < 1e-9) return;
  for (const list of Object.values(c.keyframes)) for (const k of list ?? []) k.t = round(k.t + dt);
}

/** Moves a clip by whole frames (Alt+←/→). */
export function nudgeClip(p: Project, id: string, frames: number): Project {
  const c = findClip(p, id);
  return moveClip(p, id, c.start + frames / p.format.fps);
}

/** Clips on the same track that touch `c` on the left / right (within half a frame). */
export function neighbors(p: Project, sources: Sources, id: string): { prev?: Clip; next?: Clip } {
  const c = findClip(p, id);
  const half = 0.5 / p.format.fps;
  const end = c.start + lengthOf(c, sources, p.assets);
  const same = p.clips.filter((x) => x.track === c.track && x.id !== c.id);
  return {
    prev: same.find((x) => Math.abs(x.start + lengthOf(x, sources, p.assets) - c.start) <= half),
    next: same.find((x) => Math.abs(x.start - end) <= half),
  };
}

/** Moves a caption and the time of each of its words (they are timeline seconds too). */
function shiftCaption(s: SubtitleItem, d: number): void {
  s.start = round(s.start + d);
  s.end = round(s.end + d);
  for (const w of s.words ?? []) ((w.start = round(w.start + d)), (w.end = round(w.end + d)));
}

/**
 * Opens a gap: every clip and subtitle starting at or after `at` moves `d`
 * seconds later (used to put an opening vinheta in front of the edit). A
 * caption linked to a clip goes where its clip goes (syncLinked), so the words
 * of a clip that spans `at` stay under its sound.
 */
export function insertGap(p: Project, at: number, d: number): Project {
  const next = clone(p);
  const eps = 1e-6;
  for (const c of next.clips) if (c.start >= at - eps) c.start = round(c.start + d);
  const ids = new Set(next.clips.map((c) => c.id));
  for (const s of next.subtitles.items) if (!(s.clip && ids.has(s.clip)) && s.start >= at - eps) shiftCaption(s, d);
  if (next.duration !== undefined) next.duration = round(next.duration + d);
  return syncLinked(p, next);
}

export interface ShiftOptions {
  /** Timeline seconds: what starts at or after it moves. */
  from: number;
  /** Seconds, rounded to a frame; negative: earlier. */
  by: number;
  /** Track ids; without them, every track. */
  tracks?: string[];
  /** The captions layer. Default: with every track, yes; with chosen tracks, only the captions linked to a clip that moves. */
  captions?: boolean;
}
export interface ShiftResult {
  project: Project;
  by: number;
  clips: string[];
  captions: number;
  /** Clips that began before `from` and still play there: they stay where they are. */
  spanning: string[];
  /** Captions moved away from the clip they were linked to (their clip stayed): independent from now on. */
  unlinked: number;
}

/**
 * Moves everything from a point of the timeline on, in every track or in some:
 * clips, captions and the time of each word. `blocked`: moving earlier would
 * go before 0 or over what stays; `room` is how far it can go (s).
 */
export function shiftFrom(p: Project, sources: Sources, o: ShiftOptions): ShiftResult | { blocked: string; room: number } {
  const eps = 1e-6;
  const by = snapFrame(o.by, p.format.fps);
  const on = o.tracks ? new Set(o.tracks) : null;
  const all = !on;
  const captions = o.captions ?? all;
  const mine = p.clips.filter((c) => !on || on.has(c.track));
  const moving = new Set(mine.filter((c) => c.start >= o.from - eps).map((c) => c.id));
  const spanning = mine.filter((c) => !moving.has(c.id) && c.start + lengthOf(c, sources, p.assets) > o.from + eps).map((c) => c.id);
  const ids = new Set(p.clips.map((c) => c.id));
  const linked = (s: SubtitleItem) => !!s.clip && ids.has(s.clip);
  // With every track, the captions of a clip that stays keep to its sound; a captions layer asked for by name moves whole.
  const own = (s: SubtitleItem) => captions && s.start >= o.from - eps && (!linked(s) || (!all && !moving.has(s.clip!)));

  if (by < 0) {
    let room = Infinity;
    let blocked = "";
    const limit = (r: number, id: string) => {
      if (r < room) ((room = Math.max(0, r)), (blocked = id));
    };
    for (const c of mine) {
      if (!moving.has(c.id)) continue;
      limit(c.start, c.id);
      for (const x of mine) {
        if (x.track !== c.track || moving.has(x.id)) continue;
        const end = x.start + lengthOf(x, sources, p.assets);
        if (end <= c.start + eps) limit(c.start - end, x.id);
      }
    }
    for (const s of p.subtitles.items) {
      if (!own(s)) continue;
      limit(s.start, s.id ?? s.text);
      for (const x of p.subtitles.items) if (x !== s && !own(x) && !(x.clip && moving.has(x.clip)) && x.end <= s.start + eps) limit(s.start - x.end, x.id ?? x.text);
    }
    if (-by > room + eps) return { blocked, room: round(room) };
  }

  const next = clone(p);
  for (const c of next.clips) if (moving.has(c.id)) c.start = round(c.start + by);
  let unlinked = 0;
  let count = p.subtitles.items.filter((s) => linked(s) && moving.has(s.clip!)).length;
  p.subtitles.items.forEach((s, i) => {
    if (!own(s)) return;
    const it = next.subtitles.items[i];
    if (linked(s)) (delete it.clip, unlinked++);
    shiftCaption(it, by);
    count++;
  });
  if (all && next.duration !== undefined) next.duration = round(Math.max(1 / next.format.fps, next.duration + by));
  next.subtitles.items.sort((a, b) => a.start - b.start);
  return { project: syncLinked(p, next), by, clips: [...moving], captions: count, spanning, unlinked };
}

// ---------------------------------------------------------------- freeze frame

/** Length of the still a freeze frame puts at the cut (s). */
export const FREEZE_SECONDS = 3;
/** A reversed clip shows the frame that began before the source time under the playhead: the still is taken this much earlier. */
const REVERSE_STILL_EPS = 0.001;

/**
 * Where a freeze at timeline time `tt` would cut the clip and which source time
 * it shows; null when it cannot (not a video clip, an animation, a locked
 * track, or `tt` outside the clip). `sourceTime` is exactly the `in` the right
 * piece gets from splitClip (the frame the render shows at the cut); at the
 * clip's first frame there is no split and the still goes in front of it.
 */
export function freezePoint(p: Project, sources: Sources, clipId: string, tt: number): { at: number; sourceTime: number; split: boolean } | null {
  const c = p.clips.find((x) => x.id === clipId);
  if (!c) return null;
  const asset = p.assets.find((a) => a.id === c.asset);
  if (!asset || isAnimationAsset(asset)) return null;
  const kind = src(sources, asset.id)?.kind ?? asset.type;
  if (kind !== "video" || asset.type !== "video") return null;
  if (p.tracks.find((tr) => tr.id === c.track)?.locked) return null;
  const at = snapFrame(tt, p.format.fps);
  const len = lengthOf(c, sources, p.assets);
  if (at < c.start - 1e-6 || at >= c.start + len - 1e-6) return null;
  const leftLen = at <= c.start + 1e-6 ? 0 : round(at - c.start);
  const split = leftLen > 0;
  if (reversedOf(c, p.assets)) {
    // Reversed: the frame shown at the cut is the one playing just before the source time there
    // (the right piece's top, the same sum as splitClip); the still is made from a hair before it.
    const top = round(c.in + (len - leftLen) * speedOf(c, p.assets));
    return { at: split ? at : c.start, sourceTime: Math.max(0, round(top - REVERSE_STILL_EPS)), split };
  }
  if (!split) return { at: c.start, sourceTime: c.in, split: false };
  // The same sums as splitClip, so the still is the right piece's first frame.
  return { at, sourceTime: round(c.in + leftLen * speedOf(c, p.assets)), split: true };
}

/**
 * Freeze frame: cuts the clip at `tt`, opens `seconds` of room there on every
 * track (insertGap: clips and subtitles starting at or after the cut move
 * later; one that spans the cut keeps playing through) and puts the still (an
 * image asset already in the project, made from the frame at `sourceTime`) in
 * it, with the video's look at that instant made static: position, zoom,
 * rotation, opacity and crop at that instant; fit, flips, chroma key,
 * backdrop, cutout and the zoom marker copied. Not copied: keyframes, sound,
 * speed, reframe, transcript, transitions, variables and role.
 */
export function freezeFrame(
  p: Project,
  sources: Sources,
  clipId: string,
  tt: number,
  stillAsset: string,
  seconds = FREEZE_SECONDS,
): { project: Project; stillId: string } | null {
  const fp = freezePoint(p, sources, clipId, tt);
  if (!fp || !p.assets.some((a) => a.id === stillAsset)) return null;
  const clip = findClip(p, clipId);
  const local = fp.at - clip.start;
  let next = p;
  // The captions after the cut go with the new piece before anything moves: left linked to the first piece, the next edit would cut them away.
  if (fp.split) next = syncLinked(p, splitClip(next, sources, clipId, fp.at).project);
  next = insertGap(next, fp.at, round(seconds));

  const tr = transformAt(clip, local);
  const transform: Clip["transform"] = { fit: tr.fit, scale: tr.scale, rotation: tr.rotation, opacity: tr.opacity };
  if (tr.x !== undefined) transform.x = tr.x;
  if (tr.y !== undefined) transform.y = tr.y;
  if (tr.flipH) transform.flipH = true;
  if (tr.flipV) transform.flipV = true;
  const still: Clip = {
    id: nextId("c", next.clips.map((c) => c.id)),
    asset: stillAsset,
    track: clip.track,
    start: fp.at,
    in: 0,
    duration: round(seconds),
    transform,
    audio: { volume: 1, muted: false },
  };
  if (clip.crop || CROP_KEYS.some((k) => clip.keyframes?.[k]?.length)) {
    const cr = cropAt(clip, local);
    still.crop = { ...cr, feather: clip.crop?.feather ?? 0 };
  }
  if (clip.chromaKey) still.chromaKey = structuredClone(clip.chromaKey);
  // The colour of that instant, as the crop and the placement: a still has no keyframes.
  const color = colorFrozenAt(clip, local);
  if (color) still.color = color;
  if (clip.backdrop) still.backdrop = structuredClone(clip.backdrop);
  if (clip.cutout) still.cutout = {};
  if (clip.autoZoom !== undefined) still.autoZoom = clip.autoZoom;
  // Right after the left piece (or in front of the clip when there was no split).
  const at = next.clips.findIndex((c) => c.id === clipId);
  next.clips.splice(fp.split ? at + 1 : at, 0, still);
  return { project: next, stillId: still.id };
}

const CROP_KEYS = ["cropLeft", "cropTop", "cropRight", "cropBottom"] as const;

/** Deletes a clip and pulls the later clips of its track left to close the gap (Shift+Delete). */
export function rippleDelete(p: Project, sources: Sources, id: string): Project {
  const c = findClip(p, id);
  const len = lengthOf(c, sources, p.assets);
  const end = c.start + len - 1e-6;
  const next = deleteClip(p, id);
  for (const x of next.clips) if (x.track === c.track && x.start >= end) x.start = round(x.start - len);
  return next;
}

/**
 * Ripple trim to the playhead (Q / W): cuts the part of the clip before (Q)
 * or after (W) time t and pulls everything after it on the track left.
 */
export function rippleTrim(p: Project, sources: Sources, id: string, tt: number, side: "start" | "end"): Project {
  const c = findClip(p, id);
  const len = lengthOf(c, sources, p.assets);
  const at = snapFrame(tt, p.format.fps);
  if (at <= c.start + 1e-6 || at >= c.start + len - 1e-6) return p;
  const removed = side === "start" ? at - c.start : c.start + len - at;
  const oldEnd = c.start + len - 1e-6;
  let next = side === "start" ? trimStart(p, sources, id, at) : trimEnd(p, sources, id, at);
  if (side === "start") next = moveClip(next, id, c.start);
  for (const x of next.clips) if (x.track === c.track && x.id !== id && x.start >= oldEnd) x.start = round(x.start - removed);
  return next;
}

/** Inserts a copy of a clip (from the clipboard) at time `start`, on its track or `trackId`. */
export function pasteClip(p: Project, clip: Clip, start: number, trackId?: string): { project: Project; clipId: string } {
  const next = clone(p);
  const copy = structuredClone(clip);
  copy.id = nextId(`${clip.id.replace(/_\d+$/, "")}_`, next.clips.map((x) => x.id));
  copy.start = snapFrame(Math.max(0, start), next.format.fps);
  const track = trackId ?? copy.track;
  copy.track = next.tracks.some((tt) => tt.id === track) ? track : (next.tracks[0]?.id ?? track);
  next.clips.push(copy);
  return { project: next, clipId: copy.id };
}

// ---------------------------------------------------------------- transitions

export type Side = "in" | "out";
export const DEFAULT_TRANSITION_SECONDS = 1;

/**
 * Applies a dissolve to one edge of a clip (Ctrl+D or a drop). If another clip
 * touches that edge on the same track right now, it is a cross dissolve
 * (`cross: true`), stored as the `transitionIn` of the clip on the right
 * (whatever edge was clicked). Otherwise it is a fade (`cross: false`) and
 * stays one even if a clip is later placed against that edge.
 * Returns the clip/side where it was stored.
 */
export function applyDissolve(p: Project, sources: Sources, id: string, side: Side, duration = DEFAULT_TRANSITION_SECONDS): { project: Project; clipId: string; side: Side } {
  const { prev, next: nxt } = neighbors(p, sources, id);
  // Cross dissolve: owner is the clip on the right of the cut, `left` the one before it.
  let owner = id;
  let ownerSide: Side = side;
  let left: string | undefined = side === "in" ? prev?.id : undefined;
  if (side === "out" && nxt) {
    owner = nxt.id;
    ownerSide = "in";
    left = id;
  }
  const next = clone(p);
  const c = findClip(next, owner);
  // Cross only when a clip touches this edge now; a fade stays a fade if a clip is placed here later.
  const tt = { type: "dissolve" as const, duration: round(duration), cross: Boolean(left) };
  if (ownerSide === "in") c.transitionIn = tt;
  else c.transitionOut = tt;
  if (left) delete findClip(next, left).transitionOut;
  return { project: next, clipId: owner, side: ownerSide };
}

/** Changes (or with `duration` undefined, removes) a clip's transition. */
export function setTransition(p: Project, id: string, side: Side, duration: number | undefined): Project {
  const next = clone(p);
  const c = findClip(next, id);
  const key = side === "in" ? "transitionIn" : "transitionOut";
  if (duration === undefined) delete c[key];
  else c[key] = { ...c[key], type: "dissolve", duration: round(Math.max(1 / next.format.fps, duration)) };
  return next;
}

/**
 * Where Ctrl+D puts a dissolve when no clip is selected (Premiere's "apply
 * default transition"): the edit point nearest time t. An edge within
 * `tolerance` seconds wins first, on `preferTrack` (the active track), then on
 * a video/image track, then on the top one; with none that close, the nearest
 * edge of a video/image clip (audio clips only when there is none). Locked
 * tracks are left out. Undefined: no clip to put it on.
 */
export function defaultDissolveTarget(
  p: Project,
  sources: Sources,
  tt: number,
  opts: { tolerance: number; preferTrack?: string | null },
): { clipId: string; side: Side } | undefined {
  const locked = new Set(p.tracks.filter((tr) => tr.locked).map((tr) => tr.id));
  const order = new Map(p.tracks.map((tr, i) => [tr.id, i]));
  type Cand = { clipId: string; side: Side; key: number[] };
  const cands: Cand[] = [];
  for (const c of p.clips) {
    if (locked.has(c.track)) continue;
    let len: number;
    try {
      len = lengthOf(c, sources, p.assets);
    } catch {
      continue;
    }
    const audio = src(sources, c.asset)?.kind === "audio" ? 1 : 0;
    const pref = opts.preferTrack && c.track === opts.preferTrack ? 0 : 1;
    const top = -(order.get(c.track) ?? -1);
    for (const [side, at] of [["in", c.start], ["out", c.start + len]] as const) {
      const d = Math.abs(at - tt);
      const near = d <= opts.tolerance;
      // Close to the playhead: the active track, then video, then the top track. Farther: the nearest edge.
      const key = near ? [0, pref, audio, top, d] : [1, audio, d, pref, top];
      cands.push({ clipId: c.id, side, key });
    }
  }
  const cmp = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
    return 0;
  };
  // An incoming edge first on ties: the cross dissolve of a cut is stored there anyway.
  cands.sort((a, b) => cmp(a.key, b.key) || (a.side === "in" ? -1 : 1));
  const best = cands[0];
  return best && { clipId: best.clipId, side: best.side };
}

// ---------------------------------------------------------------- keyframes

const CROP_FIELD = { cropLeft: "left", cropTop: "top", cropRight: "right", cropBottom: "bottom" } as const;
const isCrop = (prop: Animatable): prop is keyof typeof CROP_FIELD => prop in CROP_FIELD;
const isColor = (prop: Animatable): prop is ColorProp => (COLOR_PROPS as readonly string[]).includes(prop);

const fallbackValue = (c: Clip, prop: Animatable, frameW: number, frameH: number): number =>
  prop === "volume"
    ? c.audio.volume
    : isCrop(prop)
      ? (c.crop?.[CROP_FIELD[prop]] ?? 0)
      : isColor(prop)
        ? (c.color?.[prop] ?? 0)
        : (c.transform[prop] ?? (prop === "x" ? frameW / 2 : prop === "y" ? frameH / 2 : 0));

/** Sets the static (not animated) value of a property. */
function setStatic(c: Clip, prop: Animatable, value: number): void {
  scaleEdited(c, prop);
  if (prop === "volume") c.audio.volume = value;
  else if (isCrop(prop)) c.crop = { left: 0, top: 0, right: 0, bottom: 0, feather: 0, ...c.crop, [CROP_FIELD[prop]]: Math.max(0, Math.min(1, value)) };
  else if (isColor(prop)) {
    // A control at 0 says nothing: it is left out, as the inspector's slider leaves it (cleanColor).
    const v = Math.max(-1, Math.min(1, Math.round(value * 1000) / 1000));
    const { [prop]: _old, ...rest } = c.color ?? {};
    c.color = Math.abs(v) > 1e-4 ? { ...rest, [prop]: v } : rest;
  } else c.transform[prop] = value;
}

/**
 * The person set the zoom by hand: "Hide the jumps" no longer owns a factor of it, so its
 * marker goes (taking the jumps' zoom away later would otherwise divide the person's value).
 */
function scaleEdited(c: Clip, prop: string): void {
  if (prop === "scale") delete c.autoZoom;
}

/** Current value of a property at local time t (keyframes or static). */
export function propValue(c: Clip, prop: Animatable, tt: number, frame: { width: number; height: number }): number {
  const k = c.keyframes?.[prop];
  return k?.length ? valueAt(k, tt) : fallbackValue(c, prop, frame.width, frame.height);
}

/**
 * Sets a property at local time t: with keyframes, adds/updates the keyframe
 * at t (Premiere's behaviour once the stopwatch is on); without, changes the
 * static value.
 */
export function setPropAt(p: Project, id: string, prop: Animatable, time: number, value: number): Project {
  const next = clone(p);
  const c = findClip(next, id);
  const list = c.keyframes?.[prop];
  if (!list?.length) {
    setStatic(c, prop, value);
    return next;
  }
  scaleEdited(c, prop);
  const tt = snapFrame(time, next.format.fps);
  const half = 0.5 / next.format.fps;
  const hit = list.find((k) => Math.abs(k.t - tt) <= half);
  if (hit) hit.v = value;
  else {
    const prev = [...list].reverse().find((k) => k.t < tt);
    list.push({ t: tt, v: value, ease: prev?.ease ?? "linear" });
    list.sort((a, b) => a.t - b.t);
  }
  // x and y form one "position" keyframe: keep the other axis keyed at the same instant.
  const other = prop === "x" ? "y" : prop === "y" ? "x" : null;
  const olist = other ? c.keyframes?.[other] : undefined;
  if (other && olist?.length && !olist.some((k) => Math.abs(k.t - tt) <= half)) {
    const prev = [...olist].reverse().find((k) => k.t < tt);
    olist.push({ t: tt, v: valueAt(olist, tt), ease: prev?.ease ?? "linear" });
    olist.sort((a, b) => a.t - b.t);
  }
  return next;
}

/** Stopwatch: turns animation of a property on (first keyframe at t) or off (keeps the value at t). */
export function setAnimated(p: Project, id: string, prop: Animatable, tt: number, on: boolean, frame: { width: number; height: number }): Project {
  const next = clone(p);
  const c = findClip(next, id);
  const value = propValue(c, prop, tt, frame);
  scaleEdited(c, prop);
  if (on) {
    c.keyframes = { ...c.keyframes, [prop]: [{ t: snapFrame(tt, next.format.fps), v: value, ease: "linear" }] };
  } else {
    setStatic(c, prop, value);
    if (c.keyframes) {
      delete c.keyframes[prop];
      if (!Object.keys(c.keyframes).length) delete c.keyframes;
    }
  }
  return next;
}

/** Adds a keyframe at t with the current value, or removes the one there (the ◆ button / Alt+K). */
export function toggleKeyframe(p: Project, id: string, prop: Animatable, tt: number, frame: { width: number; height: number }): Project {
  const c = findClip(p, id);
  const list = c.keyframes?.[prop];
  if (!list?.length) return setAnimated(p, id, prop, tt, true, frame);
  const half = 0.5 / p.format.fps;
  const i = list.findIndex((k) => Math.abs(k.t - tt) <= half);
  if (i < 0) return setPropAt(p, id, prop, tt, propValue(c, prop, tt, frame));
  const next = clone(p);
  const nc = findClip(next, id);
  const nl = nc.keyframes![prop]!;
  if (nl.length === 1) return setAnimated(p, id, prop, tt, false, frame);
  nl.splice(i, 1);
  scaleEdited(nc, prop);
  return next;
}

/** Keyframe times (local) of a clip, all properties together, sorted and unique. */
export function keyframeTimes(c: Clip, prop?: Animatable): number[] {
  const lists = prop ? [c.keyframes?.[prop] ?? []] : Object.values(c.keyframes ?? {});
  return [...new Set(lists.flatMap((l) => (l ?? []).map((k: Keyframe) => k.t)))].sort((a, b) => a - b);
}

/** A keyframe time the timeline draws, and how many hidden ones it stands for (they are nearer to it than to another drawn one). */
export interface ShownKeyframe {
  t: number;
  hidden: number;
}

/**
 * Level of detail of the timeline's keyframe diamonds: which of `times`
 * (sorted, unique, seconds from the clip's start) to draw at `pps` pixels a
 * second so that no two are closer than `minPx`. Every time gets a rank that
 * does not depend on the zoom (the first time of a cell of 2^k seconds ranks
 * k, for the biggest such k); times are taken by rank, then by time, skipping
 * any too close to one already taken. So the same diamonds show at a zoom
 * wherever the view scrolls, the ones shown when zoomed out stay as the zoom
 * grows (more appear between them), and all show once there is room.
 * `pinned` times (the diamond being dragged, the one at the playhead) are
 * taken first when they are keyframes. Returns the shown times in order.
 */
export function shownKeyframes(times: readonly number[], pps: number, minPx: number, pinned: readonly number[] = []): ShownKeyframe[] {
  const sorted = [...times].sort((a, b) => a - b);
  if (!sorted.length) return [];
  const minS = minPx / Math.max(1e-9, pps);
  const rank = new Map<number, number>();
  const span = Math.max(1e-3, sorted[sorted.length - 1] - Math.min(0, sorted[0]));
  for (let k = Math.ceil(Math.log2(span)) + 1; rank.size < sorted.length && k > -40; k--) {
    const w = 2 ** k;
    let cell = NaN;
    for (const tt of sorted) {
      const c = Math.floor(tt / w);
      if (c === cell) continue;
      cell = c;
      if (!rank.has(tt)) rank.set(tt, k);
    }
  }
  const pin = new Set(sorted.filter((tt) => pinned.some((p) => Math.abs(p - tt) < 1e-6)));
  const order = [...sorted].sort((a, b) => Number(pin.has(b)) - Number(pin.has(a)) || (rank.get(b) ?? -99) - (rank.get(a) ?? -99) || a - b);
  /** Index of the first taken time ≥ tt. */
  const taken: number[] = [];
  const at = (tt: number) => {
    let lo = 0;
    let hi = taken.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (taken[mid] < tt) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const eps = 1e-9;
  for (const tt of order) {
    const i = at(tt);
    if (!pin.has(tt) && ((i < taken.length && taken[i] - tt < minS - eps) || (i > 0 && tt - taken[i - 1] < minS - eps))) continue;
    taken.splice(i, 0, tt);
  }
  const hidden = new Array<number>(taken.length).fill(0);
  if (taken.length < sorted.length) {
    const shown = new Set(taken);
    for (const tt of sorted) {
      if (shown.has(tt)) continue;
      const i = at(tt);
      const j = i >= taken.length || (i > 0 && tt - taken[i - 1] <= taken[i] - tt) ? i - 1 : i;
      hidden[j]++;
    }
  }
  return taken.map((tt, i) => ({ t: tt, hidden: hidden[i] }));
}

/** Changes the interpolation from the keyframe at t to the next. */
export function setKeyframeEase(p: Project, id: string, prop: Animatable, tt: number, ease: Ease): Project {
  const next = clone(p);
  const k = findClip(next, id).keyframes?.[prop]?.find((k) => Math.abs(k.t - tt) <= 0.5 / next.format.fps);
  if (k) k.ease = ease;
  return next;
}

/**
 * Moves every property's keyframe at `from` to `to` (local seconds, snapped to a frame,
 * kept inside 0..len): the timeline's diamond, which stands for all of them. Nothing moves
 * when a property already has another keyframe at the new time.
 */
export function moveKeyframesAt(p: Project, id: string, from: number, to: number, len: number): Project {
  const next = clone(p);
  const c = findClip(next, id);
  const half = 0.5 / next.format.fps;
  const tt = Math.min(Math.max(0, snapFrame(to, next.format.fps)), len);
  const moving = Object.values(c.keyframes ?? {}).flatMap((list) => {
    const k = list?.find((k) => Math.abs(k.t - from) <= half);
    return list && k ? [{ list, k }] : [];
  });
  if (!moving.length || moving.some(({ list, k }) => list.some((o) => o !== k && Math.abs(o.t - tt) <= half))) return p;
  for (const { list, k } of moving) {
    k.t = tt;
    list.sort((a, b) => a.t - b.t);
  }
  return next;
}

/** Moves a keyframe in time (local seconds), keeping the list sorted. */
export function moveKeyframe(p: Project, id: string, prop: Animatable, from: number, to: number): Project {
  const next = clone(p);
  const list = findClip(next, id).keyframes?.[prop];
  const half = 0.5 / next.format.fps;
  const k = list?.find((k) => Math.abs(k.t - from) <= half);
  if (!list || !k) return p;
  const tt = snapFrame(to, next.format.fps);
  if (list.some((o) => o !== k && Math.abs(o.t - tt) <= half)) return p;
  k.t = tt;
  list.sort((a, b) => a.t - b.t);
  return next;
}

/** Shallow-merges fields into a clip (transform/chromaKey/audio are merged one level deep). */
export function updateClip(p: Project, id: string, patch: Partial<Clip>): Project {
  const next = clone(p);
  const c = findClip(next, id);
  // A new zoom (or zoom keyframes) set by hand: the jumps' zoom marker goes, unless the patch sets it.
  const touchesScale =
    (patch.transform && "scale" in patch.transform) || ("keyframes" in patch && JSON.stringify(patch.keyframes?.scale) !== JSON.stringify(c.keyframes?.scale));
  if (touchesScale && !("autoZoom" in patch)) delete c.autoZoom;
  for (const [k, v] of Object.entries(patch) as [keyof Clip, unknown][]) {
    if (v === undefined) delete (c as Record<string, unknown>)[k];
    else if ((k === "transform" || k === "chromaKey" || k === "audio") && v && typeof v === "object") {
      (c as Record<string, unknown>)[k] = { ...((c as Record<string, unknown>)[k] as object), ...(v as object) };
    } else (c as Record<string, unknown>)[k] = v;
  }
  return next;
}

/**
 * Mirrors a clip on one axis (`transform.flipH`/`flipV`), keeping what is
 * visible in place where that is well defined. The flip itself mirrors the
 * source picture before anything else; on top of it this:
 * - swaps the crop edges of that axis (static and keyed), so the same part of
 *   the picture stays shown (mirrored);
 * - on a reframed clip, mirrors the camera about the frame's centre (exact with
 *   no `reframe.offset`; the editor recomputes it from the track when it can);
 * - otherwise, with an asymmetric static crop on that axis and a static
 *   position and rotation, moves the box so the visible part stays where it
 *   was (needs the source's size from `sources`; skipped when anything of it
 *   is keyed or unknown).
 * Flipping twice gives back the same project.
 */
export function flipClip(p: Project, id: string, axis: "h" | "v", sources?: Sources): Project {
  const next = clone(p);
  const c = findClip(next, id);
  const field = axis === "h" ? "flipH" : "flipV";
  if (c.transform[field]) delete c.transform[field];
  else c.transform[field] = true;

  const [a, b] = axis === "h" ? (["left", "right"] as const) : (["top", "bottom"] as const);
  const [ka, kb] = axis === "h" ? (["cropLeft", "cropRight"] as const) : (["cropTop", "cropBottom"] as const);
  const before = { ...(c.crop ?? {}) };
  if (c.crop) [c.crop[a], c.crop[b]] = [c.crop[b], c.crop[a]];
  if (c.keyframes && (c.keyframes[ka] || c.keyframes[kb])) {
    const A = c.keyframes[ka];
    const B = c.keyframes[kb];
    if (B) c.keyframes[ka] = B;
    else delete c.keyframes[ka];
    if (A) c.keyframes[kb] = A;
    else delete c.keyframes[kb];
  }

  const frame = frameSize(next);
  const pos = axis === "h" ? "x" : "y";
  const size = axis === "h" ? frame.width : frame.height;
  // A position at the frame's centre is the default: left out, so flipping twice gives back the same clip.
  const place = (prop: "x" | "y", v: number) => {
    const mid = (prop === "x" ? frame.width : frame.height) / 2;
    if (Math.abs(v - mid) < 1e-6) delete c.transform[prop];
    else c.transform[prop] = round(v);
  };
  if (c.reframe) {
    // The camera follows the mirrored person: mirror it about the frame's centre.
    place(pos, size - (c.transform[pos] ?? size / 2));
    for (const k of c.keyframes?.[pos] ?? []) k.v = round(size - k.v);
    return next;
  }
  const lo = before[a] ?? 0;
  const hi = before[b] ?? 0;
  const keyed = (prop: Animatable) => !!c.keyframes?.[prop]?.length;
  if (Math.abs(lo - hi) < 1e-9 || keyed("x") || keyed("y") || keyed("rotation") || keyed(ka) || keyed(kb)) return next;
  const info = sources ? src(sources, c.asset) : undefined;
  if (!info?.width || !info.height) return next;
  const box = placeClip({ width: info.width, height: info.height }, frame, c.transform);
  // croppedPlacement moves the centre by (lo - hi) / 2 of the box: after the swap by (hi - lo) / 2,
  // so the box moves by (lo - hi) of its size along its own rotated axis.
  const d = (lo - hi) * (axis === "h" ? box.width : box.height);
  const r = (box.rotation * Math.PI) / 180;
  const [dx, dy] = axis === "h" ? [d * Math.cos(r), d * Math.sin(r)] : [-d * Math.sin(r), d * Math.cos(r)];
  place("x", box.cx + dx);
  place("y", box.cy + dy);
  return next;
}

/** Automatic ducking of a clip (`undefined`: off). */
export function setClipDuck(p: Project, id: string, duck: Clip["audio"]["duck"]): Project {
  const next = clone(p);
  const c = findClip(next, id);
  if (duck) c.audio.duck = Object.fromEntries(Object.entries(duck).filter(([, v]) => v !== undefined)) as typeof duck;
  else delete c.audio.duck;
  return next;
}

/** "Lock as keyframes": the ducked curve becomes the clip's volume keyframes; the rule waits, locked. */
export function lockDuck(p: Project, id: string, keyframes: Keyframe[]): Project {
  const next = clone(p);
  const c = findClip(next, id);
  if (!c.audio.duck) return next;
  c.audio.duck = { ...c.audio.duck, locked: true };
  c.keyframes = { ...(c.keyframes ?? {}), volume: keyframes };
  return next;
}

/** "Restore automatic": back to the rule; the locked volume keyframes go away. */
export function unlockDuck(p: Project, id: string): Project {
  const next = clone(p);
  const c = findClip(next, id);
  if (!c.audio.duck) return next;
  const { locked: _locked, ...rule } = c.audio.duck;
  c.audio.duck = rule;
  if (c.keyframes?.volume) {
    const { volume: _v, ...rest } = c.keyframes;
    if (Object.keys(rest).length) c.keyframes = rest;
    else delete c.keyframes;
  }
  return next;
}

/** "Improve voice" of a clip (`undefined`: back to the original sound). */
export function setClipVoice(p: Project, id: string, voice: Clip["audio"]["voice"]): Project {
  const next = clone(p);
  const c = findClip(next, id);
  if (voice) c.audio.voice = { ...voice };
  else delete c.audio.voice;
  return next;
}

/** Turns "remove background" (AI mask around the person) on or off for a video or image clip. */
export function setClipCutout(p: Project, id: string, on: boolean): Project {
  const next = clone(p);
  const c = findClip(next, id);
  if (on) c.cutout = {};
  else delete c.cutout;
  return next;
}

/**
 * Changes a video/audio clip's playback speed (0.5 = slow motion, 2 = twice
 * as fast; 1 removes the field). The clip keeps its start and the same piece
 * of the file (`in`/`out` in source time), so it gets longer or shorter on
 * the timeline; keyframes stay on the same content. With `ripple` (default)
 * the clips after it on the same track move by the difference, so nothing
 * overlaps and no gap opens. Linked captions follow through syncLinked.
 */
export function setClipSpeed(p: Project, sources: Sources, id: string, speed: number, o: { ripple?: boolean } = {}): Project {
  const c0 = findClip(p, id);
  const asset = p.assets.find((a) => a.id === c0.asset);
  if (!speedApplies(asset?.type)) throw new Error(t("edit.speedVideoOnly"));
  const sp = Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(speed * 1000) / 1000));
  const old = clipSpeed(c0);
  if (Math.abs(sp - old) < 1e-9) return p;
  const oldLen = lengthOf(c0, sources, p.assets);
  const next = clone(p);
  const c = findClip(next, id);
  // A clip measured by `duration` keeps the same piece of the file too.
  if (c.duration !== undefined) c.duration = round((c.duration * old) / sp);
  if (sp === 1) delete c.speed;
  else c.speed = sp;
  // Keyframe times count from the clip start in timeline time: scale them with the clip.
  if (c.keyframes) for (const list of Object.values(c.keyframes)) for (const k of list ?? []) k.t = round((k.t * old) / sp);
  const newLen = lengthOf(c, sources, next.assets);
  if (o.ripple !== false) {
    const oldEnd = c0.start + oldLen - 1e-6;
    const d = newLen - oldLen;
    for (const x of next.clips) if (x.track === c.track && x.id !== id && x.start >= oldEnd) x.start = round(Math.max(0, x.start + d));
  }
  return next;
}

/**
 * Plays a video clip backwards (`on`) or forwards again: the same source range, so the clip
 * keeps its place and length. Keyframes keep their timeline times (a zoom that grows still
 * grows), except a reframed camera, which follows the picture: its x/y keys are mirrored in
 * time (the editor then recomputes it from the analysis, as for a flip).
 */
export function setClipReverse(p: Project, sources: Sources, id: string, on: boolean): Project {
  const c0 = findClip(p, id);
  const asset = p.assets.find((a) => a.id === c0.asset);
  if (!reverseApplies(asset?.type)) throw new Error(t("edit.reverseVideoOnly"));
  if (!!c0.reverse === on) return p;
  const next = clone(p);
  const c = findClip(next, id);
  if (on) c.reverse = true;
  else delete c.reverse;
  if (c.reframe && c.keyframes) {
    const len = lengthOf(c, sources, next.assets);
    for (const prop of ["x", "y"] as const) {
      const list = c.keyframes[prop];
      if (!list?.length) continue;
      c.keyframes[prop] = list.map((k) => ({ ...k, t: round(Math.max(0, len - k.t)), ease: k.ease === "hold" ? "linear" : k.ease })).reverse();
    }
  }
  return next;
}

/**
 * Sets one value of an animation clip's variables (`undefined` goes back to
 * the composition's default); an empty map is removed.
 */
export function setClipVariable(p: Project, id: string, varId: string, value: string | number | boolean | undefined): Project {
  const next = clone(p);
  const c = findClip(next, id);
  const vars = { ...(c.variables ?? {}) };
  if (value === undefined) delete vars[varId];
  else vars[varId] = value;
  if (Object.keys(vars).length) c.variables = vars;
  else delete c.variables;
  return next;
}

// ---------------------------------------------------------------- tracks

export function addTrack(p: Project, name?: string): { project: Project; trackId: string } {
  const next = clone(p);
  const id = nextId("v", next.tracks.map((tt) => tt.id));
  next.tracks.push({ id, name: name ?? t("edit.trackN", { n: next.tracks.length + 1 }), hidden: false, muted: false, locked: false });
  return { project: next, trackId: id };
}

/**
 * The lowest track that holds nothing and can take a clip (the "Base" of a new project): where the
 * first file of an empty edit goes, before a new track is made for it.
 */
export function emptyTrack(p: Project): string | undefined {
  return p.tracks.find((tt) => !tt.locked && !tt.hidden && !p.clips.some((c) => c.track === tt.id))?.id;
}

/** Removes a track and every clip on it. */
export function removeTrack(p: Project, id: string): Project {
  const next = clone(p);
  next.tracks = next.tracks.filter((tt) => tt.id !== id);
  next.clips = next.clips.filter((c) => c.track !== id);
  return next;
}

/** Moves a track up (+1 = drawn more on top) or down (-1). */
export function moveTrack(p: Project, id: string, dir: 1 | -1): Project {
  const next = clone(p);
  const i = next.tracks.findIndex((tt) => tt.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= next.tracks.length) return p;
  [next.tracks[i], next.tracks[j]] = [next.tracks[j], next.tracks[i]];
  return next;
}

export function updateTrack(p: Project, id: string, patch: Partial<Track>): Project {
  const next = clone(p);
  const tt = next.tracks.find((tt) => tt.id === id);
  if (!tt) throw new Error(t("edit.noTrackId", { id: id }));
  Object.assign(tt, patch);
  return next;
}

// ---------------------------------------------------------------- subtitles

export function updateSubtitle(p: Project, index: number, patch: Partial<SubtitleItem>): Project {
  const next = clone(p);
  const it = next.subtitles.items[index];
  if (!it) throw new Error(t("edit.noCaption", { index: index }));
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete (it as Record<string, unknown>)[k];
    else (it as Record<string, unknown>)[k] = typeof v === "number" && (k === "start" || k === "end") ? snapFrame(v, next.format.fps) : v;
  }
  if (it.end <= it.start) it.end = round(it.start + 1 / next.format.fps);
  return next;
}

/** Moves a subtitle keeping its length. */
export function moveSubtitle(p: Project, index: number, start: number): Project {
  const it = p.subtitles.items[index];
  const len = it.end - it.start;
  const s = snapFrame(Math.max(0, start), p.format.fps);
  const d = s - it.start;
  // Word timings (captions of a transcription) move with the text.
  const words = it.words?.map((w) => ({ ...w, start: round(Math.max(0, w.start + d)), end: round(Math.max(0, w.end + d)) }));
  return updateSubtitle(p, index, { start: s, end: s + len, ...(words ? { words } : {}) });
}

export function addSubtitle(p: Project, start: number, text = t("edit.newCaption"), duration = 2): { project: Project; index: number } {
  const next = clone(p);
  const fps = next.format.fps;
  const s = snapFrame(Math.max(0, start), fps);
  const item: SubtitleItem = { id: nextId("s", next.subtitles.items.map((i) => i.id ?? "")), start: s, end: snapFrame(s + duration, fps), text };
  next.subtitles.items.push(item);
  next.subtitles.items.sort((a, b) => a.start - b.start);
  return { project: next, index: next.subtitles.items.indexOf(item) };
}

export function deleteSubtitle(p: Project, index: number): Project {
  const next = clone(p);
  next.subtitles.items.splice(index, 1);
  return next;
}

// ---------------------------------------------------------------- snapping

/** Times worth snapping to: 0, the playhead, every clip/subtitle edge (except `ignoreClip`'s own). */
export function snapPoints(p: Project, sources: Sources, opts: { playhead?: number; ignoreClip?: string; ignoreSubtitle?: number } = {}): number[] {
  const pts = new Set<number>([0]);
  if (opts.playhead !== undefined) pts.add(opts.playhead);
  for (const c of p.clips) {
    if (c.id === opts.ignoreClip) continue;
    const s = c.start;
    pts.add(s);
    try {
      pts.add(round(s + lengthOf(c, sources, p.assets)));
    } catch {
      /* unknown length */
    }
  }
  p.subtitles.items.forEach((it, i) => {
    if (i === opts.ignoreSubtitle) return;
    pts.add(it.start);
    pts.add(it.end);
  });
  return [...pts].sort((a, b) => a - b);
}

/**
 * Snaps t to the closest point within `tolerance` seconds; returns the point used (or null).
 * The start of the timeline wins over anything else in reach (a caption that begins 0.03 s
 * in is a few pixels from it: what is dropped there is wanted at 0, not a frame after it).
 */
export function snapTo(tt: number, points: number[], tolerance: number): { t: number; snapped: number | null } {
  if (Math.abs(tt) <= tolerance && points.includes(0)) return { t: 0, snapped: 0 };
  let best: number | null = null;
  for (const p of points) if (Math.abs(p - tt) <= tolerance && (best === null || Math.abs(p - tt) < Math.abs(best - tt))) best = p;
  return best === null ? { t: tt, snapped: null } : { t: best, snapped: best };
}

// ---------------------------------------------------------------- linked captions

/** Timeline length of a clip without the media info (Infinity when unknown). */
function knownLength(c: Clip, assets: Asset[]): number {
  try {
    return clipDuration(c, undefined, speedOf(c, assets));
  } catch {
    return Infinity;
  }
}

/**
 * Keeps the captions linked to a clip (`SubtitleItem.clip`) in sync after an
 * edit `before` → `after`, wherever the edit came from:
 *
 * - the clip moved, was trimmed or rippled: its captions follow its content
 *   (the same source time stays under the same words);
 * - the clip was split: captions after the cut go with the new piece;
 * - part of the clip was cut away: captions there are cut too (words outside
 *   are dropped), captions entirely outside go away; the clip was deleted:
 *   its captions are deleted;
 * - a linked caption was dragged (start and end moved by the same amount):
 *   its clip and the other captions of the clip move along.
 *
 * Captions the edit itself changed in any other way are left as they are.
 * Returns `after` untouched when there is nothing to do.
 */
export function syncLinked(before: Project, after: Project): Project {
  if (before === after || !after.subtitles.items.some((it) => it.clip)) return after;
  const eps = 1e-6;
  const fps = after.format.fps;
  const prevItems = new Map(before.subtitles.items.filter((it) => it.id).map((it) => [it.id!, it]));
  const beforeClips = new Map(before.clips.map((c) => [c.id, c]));
  let next: Project | null = null;
  const work = () => (next ??= clone(after));

  // A linked caption dragged on its own: move its clip (and so the others) along.
  for (const it of after.subtitles.items) {
    const old = it.id ? prevItems.get(it.id) : undefined;
    if (!it.clip || !old || old.clip !== it.clip) continue;
    const d = it.start - old.start;
    if (Math.abs(d) < eps || Math.abs(it.end - old.end - d) > 1 / fps + eps || it.text !== old.text) continue;
    const bc = beforeClips.get(it.clip);
    const ac = after.clips.find((c) => c.id === it.clip);
    if (!bc || !ac || Math.abs(ac.start - bc.start) > eps) continue;
    // Only a drag when the clip plays the same stretch: a head cut changes its `in`
    // and moves its captions earlier, which is not a drag of the caption.
    if (ac.in !== bc.in || ac.out !== bc.out || speedOf(ac, after.assets) !== speedOf(bc, before.assets) || reversedOf(ac, after.assets) !== reversedOf(bc, before.assets)) continue;
    const start = round(Math.max(0, ac.start + d));
    // The clip cannot move (already at 0): nothing to follow, and no endless recursion.
    if (start === ac.start) continue;
    const p = work();
    const clip = p.clips.find((c) => c.id === it.clip)!;
    clip.start = start;
    // How far the clip really went: less than the caption when it stopped at 0. Everything
    // of the clip moves by that, the dragged caption too, so nothing lands before 0.
    const dd = start - ac.start;
    const shift = (tt: number) => round(Math.max(0, tt + dd));
    for (const other of p.subtitles.items) {
      if (other.clip !== it.clip) continue;
      const from = other.id === it.id ? old : other;
      if (other.id === it.id && Math.abs(dd - d) < eps) continue;
      other.start = shift(from.start);
      other.end = shift(from.end);
      if (from.words) other.words = from.words.map((w) => ({ ...w, start: shift(w.start), end: shift(w.end) }));
    }
    // The clip moved through the caption: the caption itself is already in place.
    return syncLinked(before, p);
  }

  const items: SubtitleItem[] = [];
  let changed = false;
  const afterClips = new Map(after.clips.map((c) => [c.id, c]));
  /** Clips the edit made (pieces of a split, pasted copies), per file. */
  const madeByAsset = new Map<string, Clip[]>();
  for (const c of after.clips) {
    if (beforeClips.has(c.id)) continue;
    const list = madeByAsset.get(c.asset) ?? [];
    list.push(c);
    madeByAsset.set(c.asset, list);
  }
  for (const it0 of (next ?? after).subtitles.items) {
    const old = it0.id ? prevItems.get(it0.id) : undefined;
    const bc = it0.clip ? beforeClips.get(it0.clip) : undefined;
    // Only captions the edit did not touch, linked to a clip that existed before.
    if (!it0.clip || !bc || !old || old.start !== it0.start || old.end !== it0.end || old.text !== it0.text) {
      items.push(it0);
      continue;
    }
    // Timeline time in the old clip → source time → timeline time in the clip that plays it now.
    const bcLen = knownLength(bc, before.assets);
    const srcOf = (tt: number) => clipSourceAt(bc, before.assets, bcLen, tt);
    const candidates = [afterClips.get(bc.id), ...(madeByAsset.get(bc.asset) ?? [])].filter((c): c is Clip => !!c);
    const homeOf = (src: number) => candidates.find((c) => src >= c.in - eps && src < c.in + knownLength(c, after.assets) * speedOf(c, after.assets) - eps);
    // Words (or the whole caption) by the clip that now plays them; a caption across a cut is split.
    const words = it0.words?.length ? it0.words : null;
    const parts: { home: Clip; words: typeof it0.words; from: number; to: number }[] = [];
    if (words) {
      for (const w of words) {
        const home = homeOf(srcOf((w.start + w.end) / 2));
        if (!home) continue;
        const last = parts[parts.length - 1];
        if (last && last.home === home) {
          last.words!.push(w);
          last.to = w.end;
        } else parts.push({ home, words: [w], from: w.start, to: w.end });
      }
      if (parts.length) {
        parts[0].from = Math.min(parts[0].from, it0.start);
        parts[parts.length - 1].to = Math.max(parts[parts.length - 1].to, it0.end);
      }
    } else {
      const home = homeOf(srcOf((it0.start + it0.end) / 2));
      if (home) parts.push({ home, words: undefined, from: it0.start, to: it0.end });
    }
    if (!parts.length) {
      // Its piece of the clip is gone (deleted or trimmed away).
      changed = true;
      continue;
    }
    if (parts.length > 1 || words?.length !== parts[0].words?.length) changed = true;
    parts.forEach((part, k) => {
      const { home } = part;
      const homeLen = knownLength(home, after.assets);
      const map = (tt: number) => round(clipTimeOf(home, after.assets, homeLen, srcOf(tt)));
      // A caption moved between a clip played forwards and one played backwards runs the other way.
      const flipped = reversedOf(home, after.assets) !== reversedOf(bc, before.assets);
      const lo = home.start;
      const hi = home.start + homeLen;
      const start = Math.max(lo, Math.min(map(part.from), map(part.to)));
      const end = Math.min(hi, Math.max(map(part.from), map(part.to)));
      // Nothing moves (most captions of a long video): keep the caption as it is, without copying it.
      if (
        k === 0 &&
        parts.length === 1 &&
        end - start >= 1 / fps - eps &&
        start === it0.start &&
        end === it0.end &&
        home.id === it0.clip &&
        (!part.words || (part.words.length === words!.length && part.words.every((w) => map(w.start) === w.start && map(w.end) === w.end)))
      ) {
        items.push(it0);
        return;
      }
      const moved: SubtitleItem = { ...structuredClone(it0), start, end, clip: home.id };
      if (part.words) {
        // A word is kept by its middle, so it may reach past its clip's edge: never before the timeline's start
        // (a negative time is not a valid project, and the whole edit was refused).
        moved.words = part.words.map((w) => ({ ...w, start: Math.max(0, Math.min(map(w.start), map(w.end))), end: Math.max(0, map(w.start), map(w.end)) }));
        if (flipped) moved.words.sort((a, b) => a.start - b.start);
        if (part.words.length !== words!.length) moved.text = part.words.map((w) => w.text).join(" ");
      }
      if (k > 0) moved.id = nextId("s", [...(next ?? after).subtitles.items.map((x) => x.id ?? ""), ...items.map((x) => x.id ?? "")]);
      if (moved.end - moved.start < 1 / fps - eps) {
        changed = true;
        return;
      }
      if (moved.start !== it0.start || moved.end !== it0.end || moved.clip !== it0.clip || moved.text !== it0.text) changed = true;
      items.push(moved);
    });
  }
  if (!changed) return next ?? after;
  const p = work();
  p.subtitles.items = items.sort((a, b) => a.start - b.start);
  return p;
}

/** Unlinks the captions of these clips: from then on they move on their own. */
export function unlinkCaptions(p: Project, clipIds: string[]): Project {
  const ids = new Set(clipIds);
  if (!p.subtitles.items.some((it) => it.clip && ids.has(it.clip))) return p;
  const next = clone(p);
  for (const it of next.subtitles.items) if (it.clip && ids.has(it.clip)) delete it.clip;
  return next;
}

/** True when some caption is linked to the clip. */
export function hasLinkedCaptions(p: Project, clipId: string): boolean {
  return p.subtitles.items.some((it) => it.clip === clipId);
}

/** Sets the audio fade in/out of a clip (seconds; 0 removes it), kept within the clip. */
export function setAudioFade(p: Project, sources: Sources, id: string, side: Side, seconds: number): Project {
  const next = clone(p);
  const c = findClip(next, id);
  let len = Infinity;
  try {
    len = lengthOf(c, sources, next.assets);
  } catch {
    /* unknown length */
  }
  const other = side === "in" ? (c.audio.fadeOut ?? 0) : (c.audio.fadeIn ?? 0);
  const v = round(Math.max(0, Math.min(seconds, len - other, 60)));
  const key = side === "in" ? "fadeIn" : "fadeOut";
  if (v < 1 / next.format.fps) delete c.audio[key];
  else c.audio[key] = snapFrame(v, next.format.fps);
  return next;
}

/**
 * Changes the output format (a preset aspect, or a custom size, which keeps
 * `aspect` as the nearest preset for the defaults) keeping the
 * layout: positions set by hand (clips, their x/y keyframes, the subtitles)
 * move with the frame, in proportion, and the subtitle size follows the
 * frame's short side. Clips without a position stay centered on their own.
 */
export function changeFormat(p: Project, aspect: Aspect, size?: { width: number; height: number }): Project {
  const from = frameSize(p);
  // A size given = custom (kept even if it matches the preset); none = the preset's size.
  const next: Project = { ...p, format: { ...p.format, aspect, width: size ? Math.round(size.width) : undefined, height: size ? Math.round(size.height) : undefined } };
  const to = frameSize(next);
  if (to.width === from.width && to.height === from.height) return next;
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  const sm = Math.min(to.width, to.height) / Math.min(from.width, from.height);
  const r = (v: number) => Math.round(v * 100) / 100;
  const kf = (list: Keyframe[] | undefined, s: number) => list?.map((k) => ({ ...k, v: r(k.v * s) }));
  next.clips = p.clips.map((c) => {
    const tr = { ...c.transform };
    if (tr.x !== undefined) tr.x = r(tr.x * sx);
    if (tr.y !== undefined) tr.y = r(tr.y * sy);
    const keyframes = c.keyframes ? { ...c.keyframes, x: kf(c.keyframes.x, sx), y: kf(c.keyframes.y, sy) } : undefined;
    if (keyframes && !keyframes.x) delete keyframes.x;
    if (keyframes && !keyframes.y) delete keyframes.y;
    return { ...c, transform: tr, ...(keyframes ? { keyframes } : {}) };
  });
  const st = { ...p.subtitles.style };
  if (st.x !== undefined) st.x = r(st.x * sx);
  if (st.y !== undefined) st.y = r(st.y * sy);
  if (st.maxWidth !== undefined) st.maxWidth = r(st.maxWidth * sx);
  st.fontSize = r(st.fontSize * sm);
  st.outlineWidth = r(st.outlineWidth * sm);
  next.subtitles = { ...p.subtitles, style: st };
  return next;
}
