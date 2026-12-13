/**
 * Pure editing operations on a project, used by the timeline/inspector UI
 * (and usable by agents). Every function returns a NEW project and never
 * mutates its input. No Node imports.
 *
 * Copy-on-write: an edit copies only what it changes (the project object, the
 * list it touches, the clip or caption it edits) and shares the rest with its
 * input, so it costs the same on a two-minute project and on a two-hour one,
 * and whoever draws the result can tell what changed by comparing objects
 * (`===`). That makes two rules for this file and for its callers:
 *
 * - a project that was handed out is never written on again: not its lists,
 *   not the objects in them. To change something, copy that one thing;
 * - in here, only assign on objects made in the same call (`fork` gives a
 *   clip copy to assign fields on; what hangs from it, like `audio` or
 *   `keyframes`, still belongs to the input and is replaced, never edited).
 *
 * Times are snapped to whole frames so that edits made in the UI land on the
 * same frame in preview and render.
 */
import { clipDuration, clipSpeed, MAX_SPEED, MIN_SPEED, speedApplies, type KeyProp as Animatable, type Asset, type Aspect, type Clip, type Ease, type Keyframe, type Project, type SubtitleItem, type Track, frameSize } from "../schema/project.js";
import { valueAt } from "./animation.js";
import type { SourceInfo } from "./timeline.js";
import { t } from "../i18n/index.js";

export type Sources = Map<string, SourceInfo> | Record<string, SourceInfo>;

const MIN_FRAMES = 1;
/** Default length of a still image dropped on the timeline (s). */
export const DEFAULT_IMAGE_DURATION = 5;

function src(sources: Sources, id: string): SourceInfo | undefined {
  return sources instanceof Map ? sources.get(id) : sources[id];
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

/**
 * Start of an edit of one clip: a new project that shares everything with `p`
 * except its clips list, where clip `id` is a shallow copy. The caller assigns
 * the copy's fields; `transform`, `audio`, `keyframes`… still belong to `p`.
 */
function fork(p: Project, id: string): { next: Project; c: Clip } {
  const i = p.clips.findIndex((c) => c.id === id);
  if (i < 0) throw new Error(t("edit.noClip", { id: id }));
  const clips = p.clips.slice();
  const c = (clips[i] = { ...clips[i]! });
  return { next: { ...p, clips }, c };
}

/** The list with `change` applied to each element; the same list when none changed. */
export function mapList<T>(list: T[], change: (x: T) => T): T[] {
  let out: T[] | null = null;
  for (let i = 0; i < list.length; i++) {
    const x = change(list[i]!);
    if (x !== list[i]) (out ??= list.slice())[i] = x;
  }
  return out ?? list;
}

/** `p` with these captions (its style and the rest shared). */
function withItems(p: Project, items: SubtitleItem[]): Project {
  return { ...p, subtitles: { ...p.subtitles, items } };
}

/** Unique id with a prefix: c1, c2, ... */
export function nextId(prefix: string, taken: Iterable<string>): string {
  const set = taken instanceof Set ? (taken as Set<string>) : new Set(taken);
  for (let i = 1; ; i++) if (!set.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

/**
 * Ids for many new things at once: each call gives what `nextId` would give
 * with the ids taken so far plus the ones already given here. One set and a
 * counter that only goes forward (the lowest free number never goes down while
 * ids are only added), instead of a new set and a new search per id.
 */
export function idMaker(prefix: string, taken: Iterable<string>): () => string {
  const set = new Set(taken);
  let i = 1;
  return () => {
    while (set.has(`${prefix}${i}`)) i++;
    const id = `${prefix}${i++}`;
    set.add(id);
    return id;
  };
}

// ---------------------------------------------------------------- indexes

/*
 * Lookups by id, built once per list and kept while the list lives (WeakMap by
 * the list itself). Safe because a project's lists are never changed in place
 * (see the top of this file): a different content is a different list. The
 * one in-place change that exists in the wild, a list that grew before it was
 * handed out (`assets.push` on a private copy), is caught by the length.
 */

interface ClipIndex {
  length: number;
  byId: Map<string, Clip>;
  /** Position in the list. */
  at: Map<string, number>;
  /** No two clips with the same id. */
  unique: boolean;
}
const clipIndexes = new WeakMap<Clip[], ClipIndex>();
function indexClips(clips: Clip[]): ClipIndex {
  let x = clipIndexes.get(clips);
  if (x && x.length === clips.length) return x;
  x = { length: clips.length, byId: new Map(), at: new Map(), unique: true };
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i]!;
    // The first one wins, as with `find`.
    if (x.byId.has(c.id)) x.unique = false;
    else (x.byId.set(c.id, c), x.at.set(c.id, i));
  }
  clipIndexes.set(clips, x);
  return x;
}

/** Clips by id (`p.clips`): built once per list, for code that looks up many. */
export function clipIndex(clips: Clip[]): ReadonlyMap<string, Clip> {
  return indexClips(clips).byId;
}

const assetIndexes = new WeakMap<Asset[], { length: number; byId: Map<string, Asset> }>();
/** Assets by id (`p.assets`): built once per list. */
export function assetIndex(assets: Asset[]): ReadonlyMap<string, Asset> {
  let x = assetIndexes.get(assets);
  if (x && x.length === assets.length) return x.byId;
  x = { length: assets.length, byId: new Map() };
  for (const a of assets) if (!x.byId.has(a.id)) x.byId.set(a.id, a);
  assetIndexes.set(assets, x);
  return x.byId;
}

interface CaptionIndex {
  length: number;
  /** Every clip id some caption is linked to. */
  linked: Set<string>;
  /** Some caption has a clip (what syncLinked asks first). */
  anyLinked: boolean;
  /** Positions of the captions syncLinked keeps with each clip (linked, with an id). */
  byClip: Map<string, number[]>;
  /** No two captions with the same id. */
  uniqueIds: boolean;
  /** Captions by id (the last one wins, as `new Map(entries)` does), made when first asked for. */
  byId?: Map<string, SubtitleItem>;
  /** Position of each caption object, made when first asked for. */
  pos?: Map<SubtitleItem, number>;
  /** Filled by syncLinked: see `unsettledOf`. */
  unsettled?: { clips: Clip[]; assets: Asset[]; fps: number; at: Set<number> };
}
const captionIndexes = new WeakMap<SubtitleItem[], CaptionIndex>();
function indexCaptions(items: SubtitleItem[]): CaptionIndex {
  let x = captionIndexes.get(items);
  if (x && x.length === items.length) return x;
  x = { length: items.length, linked: new Set(), anyLinked: false, byClip: new Map(), uniqueIds: true };
  const ids = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (it.id) {
      if (ids.has(it.id)) x.uniqueIds = false;
      ids.add(it.id);
    }
    if (it.clip === undefined) continue;
    x.linked.add(it.clip);
    if (!it.clip) continue;
    x.anyLinked = true;
    if (it.id) {
      const list = x.byClip.get(it.clip);
      if (list) list.push(i);
      else x.byClip.set(it.clip, [i]);
    }
  }
  captionIndexes.set(items, x);
  return x;
}
function captionsById(items: SubtitleItem[]): Map<string, SubtitleItem> {
  const x = indexCaptions(items);
  if (!x.byId) {
    x.byId = new Map();
    for (const it of items) if (it.id) x.byId.set(it.id, it);
  }
  return x.byId;
}
function captionPositions(items: SubtitleItem[]): Map<SubtitleItem, number> {
  const x = indexCaptions(items);
  if (!x.pos) {
    x.pos = new Map();
    for (let i = 0; i < items.length; i++) x.pos.set(items[i]!, i);
  }
  return x.pos;
}

/** Ids of the clips that have captions linked to them (`p.subtitles.items`): built once per list. */
export function linkedClipIds(items: SubtitleItem[]): ReadonlySet<string> {
  return indexCaptions(items).linked;
}

/** Effective playback speed of a clip: its own for video/audio, 1 for images and animations. */
export function speedOf(c: Clip, assets: Asset[]): number {
  return speedApplies(assetIndex(assets).get(c.asset)?.type) ? clipSpeed(c) : 1;
}

/** Timeline duration of a clip (source length needed when it has no out/duration). */
export function lengthOf(c: Clip, sources: Sources, assets: Asset[]): number {
  const a = assetIndex(assets).get(c.asset);
  const s = a ? src(sources, a.id) : undefined;
  return clipDuration(c, s && s.kind !== "image" ? s.duration : undefined, a && speedApplies(a.type) ? clipSpeed(c) : 1);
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
  const asset = assetIndex(p.assets).get(o.assetId);
  if (!asset) throw new Error(t("edit.noAsset", { assetId: o.assetId }));
  if (!p.tracks.some((tt) => tt.id === o.trackId)) throw new Error(t("server.noTrack", { trackId: o.trackId }));
  const info = src(sources, asset.id);
  const fps = p.format.fps;
  const id = nextId("c", p.clips.map((c) => c.id));
  const clip: Clip = {
    id,
    asset: asset.id,
    track: o.trackId,
    start: snapFrame(Math.max(0, o.start), fps),
    in: 0,
    transform: { fit: asset.type === "image" ? "none" : "contain", scale: 1, rotation: 0, opacity: 1 },
    audio: { volume: 1, muted: false },
  };
  if (asset.type === "image" || info?.kind === "image") {
    clip.duration = o.duration ?? DEFAULT_IMAGE_DURATION;
  } else if (o.duration !== undefined) {
    clip.out = round(Math.min(o.duration, info?.duration ?? o.duration));
  } else if (info) {
    clip.out = round(info.duration);
  }
  return { project: { ...p, clips: [...p.clips, clip] }, clipId: id };
}

/** Moves a clip in time (and optionally to another track). */
export function moveClip(p: Project, id: string, start: number, trackId?: string): Project {
  const { next, c } = fork(p, id);
  c.start = snapFrame(Math.max(0, start), p.format.fps);
  if (trackId !== undefined) {
    if (!p.tracks.some((tt) => tt.id === trackId)) throw new Error(t("server.noTrack", { trackId: trackId }));
    c.track = trackId;
  }
  return next;
}

/**
 * Drags the LEFT edge of a clip to timeline time `t`: start and `in` move
 * together so the content under the right edge stays put.
 */
export function trimStart(p: Project, sources: Sources, id: string, tt: number): Project {
  const { next, c } = fork(p, id);
  const fps = p.format.fps;
  const kind = src(sources, c.asset)?.kind;
  const sp = speedOf(c, p.assets);
  const end = c.start + lengthOf(c, sources, p.assets);
  let start = snapFrame(tt, fps);
  // Videos cannot start before the beginning of the file.
  if (kind !== "image") start = Math.max(start, c.start - c.in / sp);
  start = Math.max(0, Math.min(start, end - MIN_FRAMES / fps));
  const delta = start - c.start;
  if (kind !== "image") c.in = round(Math.max(0, c.in + delta * sp));
  c.start = round(start);
  // Keyframes stay on the same content (their times count from the clip start).
  shiftKeyframes(c, -delta);
  setLength(c, end - start, kind, sp);
  return next;
}

/** Drags the RIGHT edge of a clip to timeline time `t`. */
export function trimEnd(p: Project, sources: Sources, id: string, tt: number): Project {
  const { next, c } = fork(p, id);
  const fps = p.format.fps;
  const info = src(sources, c.asset);
  let end = snapFrame(tt, fps);
  end = Math.max(end, c.start + MIN_FRAMES / fps);
  // Videos cannot run past the end of the file.
  const sp = speedOf(c, p.assets);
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
  const kind = src(sources, c0.asset)?.kind;
  const sp = speedOf(c0, p.assets);
  const left: Clip = { ...c0 };
  // The right piece is a clip of its own from now on: nothing shared with the left one.
  const right: Clip = structuredClone(c0);
  right.id = nextId(`${left.id}_`, p.clips.map((c) => c.id));
  const leftLen = round(at - left.start);
  setLength(left, leftLen, kind, sp);
  right.start = round(at);
  if (kind !== "image") right.in = round(left.in + leftLen * sp);
  setLength(right, len - leftLen, kind, sp);
  shiftKeyframes(right, -leftLen);
  // The left piece keeps the transition at the start, the right piece the one at the end.
  delete left.transitionOut;
  delete right.transitionIn;
  const clips = p.clips.slice();
  clips.splice(clips.indexOf(c0), 1, left, right);
  return { project: { ...p, clips }, newId: right.id };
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
  const next: Project = { ...p };
  if (clipIds.length) {
    // One copy of the list for the whole group; the positions come from the index (a group can be every clip).
    const at = indexClips(p.clips).at;
    const clips = (next.clips = p.clips.slice());
    for (const id of clipIds) {
      const i = at.get(id)!;
      clips[i] = { ...clips[i]!, start: snapFrame(Math.max(0, clips[i]!.start + d), fps) };
    }
  }
  if (subIndexes.length) {
    const items = p.subtitles.items.slice();
    for (const i of subIndexes) items[i] = movedSubtitle(items[i]!, items[i]!.start + d, fps);
    next.subtitles = { ...p.subtitles, items };
  }
  return next;
}

/** Deletes several clips and subtitles at once (one undo step). */
export function deleteGroup(p: Project, clipIds: string[], subIndexes: number[]): Project {
  const ids = new Set(clipIds);
  const subs = new Set(subIndexes);
  const clips = p.clips.filter((c) => !ids.has(c.id));
  const items = p.subtitles.items.filter((_, i) => !subs.has(i));
  const next: Project = { ...p, clips: clips.length === p.clips.length ? p.clips : clips };
  return items.length === p.subtitles.items.length ? next : withItems(next, items);
}

export function deleteClip(p: Project, id: string): Project {
  return { ...p, clips: p.clips.filter((c) => c.id !== id) };
}

export function duplicateClip(p: Project, sources: Sources, id: string): { project: Project; newId: string } {
  const c = findClip(p, id);
  const copy = structuredClone(c);
  copy.id = nextId(`${c.id}_`, p.clips.map((x) => x.id));
  copy.start = round(c.start + lengthOf(c, sources, p.assets));
  return { project: { ...p, clips: [...p.clips, copy] }, newId: copy.id };
}

/** A clip's keyframes with `change` applied to each one (new lists: the clip's own are not touched). */
function mapKeyframes(keyframes: NonNullable<Clip["keyframes"]>, change: (k: Keyframe) => Keyframe): NonNullable<Clip["keyframes"]> {
  const out: Record<string, Keyframe[] | undefined> = {};
  for (const [prop, list] of Object.entries(keyframes)) out[prop] = list && list.map(change);
  return out as NonNullable<Clip["keyframes"]>;
}

function shiftKeyframes(c: Clip, dt: number): void {
  if (!c.keyframes || Math.abs(dt) < 1e-9) return;
  c.keyframes = mapKeyframes(c.keyframes, (k) => ({ ...k, t: round(k.t + dt) }));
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

/** Deletes a clip and pulls the later clips of its track left to close the gap (Shift+Delete). */
/**
 * Opens a gap: every clip and subtitle starting at or after `at` moves `d`
 * seconds later (used to put an opening vinheta in front of the edit).
 */
export function insertGap(p: Project, at: number, d: number): Project {
  const eps = 1e-6;
  const next: Project = { ...p, clips: mapList(p.clips, (c) => (c.start >= at - eps ? { ...c, start: round(c.start + d) } : c)) };
  const items = mapList(p.subtitles.items, (s) => (s.start >= at - eps ? { ...s, start: round(s.start + d), end: round(s.end + d) } : s));
  if (items !== p.subtitles.items) next.subtitles = { ...p.subtitles, items };
  if (p.duration !== undefined) next.duration = round(p.duration + d);
  return next;
}

export function rippleDelete(p: Project, sources: Sources, id: string): Project {
  const c = findClip(p, id);
  const len = lengthOf(c, sources, p.assets);
  const end = c.start + len - 1e-6;
  const clips: Clip[] = [];
  for (const x of p.clips) if (x.id !== id) clips.push(x.track === c.track && x.start >= end ? { ...x, start: round(x.start - len) } : x);
  return { ...p, clips };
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
  return { ...next, clips: mapList(next.clips, (x) => (x.track === c.track && x.id !== id && x.start >= oldEnd ? { ...x, start: round(x.start - removed) } : x)) };
}

/** Inserts a copy of a clip (from the clipboard) at time `start`, on its track or `trackId`. */
export function pasteClip(p: Project, clip: Clip, start: number, trackId?: string): { project: Project; clipId: string } {
  const copy = structuredClone(clip);
  copy.id = nextId(`${clip.id.replace(/_\d+$/, "")}_`, p.clips.map((x) => x.id));
  copy.start = snapFrame(Math.max(0, start), p.format.fps);
  const track = trackId ?? copy.track;
  copy.track = p.tracks.some((tt) => tt.id === track) ? track : (p.tracks[0]?.id ?? track);
  return { project: { ...p, clips: [...p.clips, copy] }, clipId: copy.id };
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
  const { next, c } = fork(p, owner);
  // Cross only when a clip touches this edge now; a fade stays a fade if a clip is placed here later.
  const tt = { type: "dissolve" as const, duration: round(duration), cross: Boolean(left) };
  if (ownerSide === "in") c.transitionIn = tt;
  else c.transitionOut = tt;
  if (left) {
    // `next.clips` is this call's own list (fork made it).
    const i = next.clips.findIndex((x) => x.id === left);
    const { transitionOut: _out, ...rest } = next.clips[i]!;
    next.clips[i] = rest;
  }
  return { project: next, clipId: owner, side: ownerSide };
}

/** Changes (or with `duration` undefined, removes) a clip's transition. */
export function setTransition(p: Project, id: string, side: Side, duration: number | undefined): Project {
  const { next, c } = fork(p, id);
  const key = side === "in" ? "transitionIn" : "transitionOut";
  if (duration === undefined) delete c[key];
  else c[key] = { ...c[key], type: "dissolve", duration: round(Math.max(1 / p.format.fps, duration)) };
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

const fallbackValue = (c: Clip, prop: Animatable, frameW: number, frameH: number): number =>
  prop === "volume"
    ? c.audio.volume
    : isCrop(prop)
      ? (c.crop?.[CROP_FIELD[prop]] ?? 0)
      : (c.transform[prop] ?? (prop === "x" ? frameW / 2 : prop === "y" ? frameH / 2 : 0));

/** Sets the static (not animated) value of a property, on a clip copy (see `fork`). */
function setStatic(c: Clip, prop: Animatable, value: number): void {
  if (prop === "volume") c.audio = { ...c.audio, volume: value };
  else if (isCrop(prop)) c.crop = { left: 0, top: 0, right: 0, bottom: 0, feather: 0, ...c.crop, [CROP_FIELD[prop]]: Math.max(0, Math.min(1, value)) };
  else c.transform = { ...c.transform, [prop]: value };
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
  const { next, c } = fork(p, id);
  setProp(c, prop, time, value, p.format.fps);
  return next;
}

/**
 * Several properties of a clip set at local time t in one edit: what chaining
 * `setPropAt` for each of them, in the order given, would give (a crop drag
 * sets four crop sides and the position on every pointer move). No property:
 * the project itself.
 */
export function setPropsAt(p: Project, id: string, values: Partial<Record<Animatable, number>>, time: number): Project {
  const sets = (Object.entries(values) as [Animatable, number | undefined][]).filter(([, v]) => v !== undefined);
  if (!sets.length) return p;
  const { next, c } = fork(p, id);
  for (const [prop, value] of sets) setProp(c, prop, time, value!, p.format.fps);
  return next;
}

/** `setPropAt` on a clip copy (see `fork`). */
function setProp(c: Clip, prop: Animatable, time: number, value: number, fps: number): void {
  const list = c.keyframes?.[prop];
  if (!list?.length) {
    setStatic(c, prop, value);
    return;
  }
  const tt = snapFrame(time, fps);
  const half = 0.5 / fps;
  const keyframes = { ...c.keyframes, [prop]: withKey(list, tt, half, value) };
  // x and y form one "position" keyframe: keep the other axis keyed at the same instant.
  const other = prop === "x" ? "y" : prop === "y" ? "x" : null;
  const olist = other ? keyframes[other] : undefined;
  if (other && olist?.length && !olist.some((k) => Math.abs(k.t - tt) <= half)) keyframes[other] = withKey(olist, tt, half, valueAt(olist, tt));
  c.keyframes = keyframes;
}

/** The keyframes with value `v` at time `tt`: on the keyframe that is there, else on a new one (with the ease of the one before it). */
function withKey(list: Keyframe[], tt: number, half: number, v: number): Keyframe[] {
  const i = list.findIndex((k) => Math.abs(k.t - tt) <= half);
  const out = list.slice();
  if (i >= 0) {
    out[i] = { ...list[i]!, v };
    return out;
  }
  const prev = [...list].reverse().find((k) => k.t < tt);
  out.push({ t: tt, v, ease: prev?.ease ?? "linear" });
  return out.sort((a, b) => a.t - b.t);
}

/** Stopwatch: turns animation of a property on (first keyframe at t) or off (keeps the value at t). */
export function setAnimated(p: Project, id: string, prop: Animatable, tt: number, on: boolean, frame: { width: number; height: number }): Project {
  const { next, c } = fork(p, id);
  const value = propValue(c, prop, tt, frame);
  if (on) {
    c.keyframes = { ...c.keyframes, [prop]: [{ t: snapFrame(tt, p.format.fps), v: value, ease: "linear" }] };
  } else {
    setStatic(c, prop, value);
    if (c.keyframes) {
      const { [prop]: _off, ...rest } = c.keyframes;
      if (Object.keys(rest).length) c.keyframes = rest;
      else delete c.keyframes;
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
  if (list.length === 1) return setAnimated(p, id, prop, tt, false, frame);
  const { next, c: nc } = fork(p, id);
  nc.keyframes = { ...nc.keyframes, [prop]: list.filter((_, j) => j !== i) };
  return next;
}

/** Keyframe times (local) of a clip, all properties together, sorted and unique. */
export function keyframeTimes(c: Clip, prop?: Animatable): number[] {
  const lists = prop ? [c.keyframes?.[prop] ?? []] : Object.values(c.keyframes ?? {});
  return [...new Set(lists.flatMap((l) => (l ?? []).map((k: Keyframe) => k.t)))].sort((a, b) => a - b);
}

/** Changes the interpolation from the keyframe at t to the next. */
export function setKeyframeEase(p: Project, id: string, prop: Animatable, tt: number, ease: Ease): Project {
  const { next, c } = fork(p, id);
  const list = c.keyframes?.[prop];
  const i = list ? list.findIndex((k) => Math.abs(k.t - tt) <= 0.5 / p.format.fps) : -1;
  if (i >= 0) c.keyframes = { ...c.keyframes, [prop]: list!.map((k, j) => (j === i ? { ...k, ease } : k)) };
  return next;
}

/** Moves a keyframe in time (local seconds), keeping the list sorted. */
export function moveKeyframe(p: Project, id: string, prop: Animatable, from: number, to: number): Project {
  const list = findClip(p, id).keyframes?.[prop];
  const half = 0.5 / p.format.fps;
  const i = list ? list.findIndex((k) => Math.abs(k.t - from) <= half) : -1;
  if (!list || i < 0) return p;
  const tt = snapFrame(to, p.format.fps);
  if (list.some((o, j) => j !== i && Math.abs(o.t - tt) <= half)) return p;
  const { next, c } = fork(p, id);
  c.keyframes = { ...c.keyframes, [prop]: list.map((k, j) => (j === i ? { ...k, t: tt } : k)).sort((a, b) => a.t - b.t) };
  return next;
}

/** Shallow-merges fields into a clip (transform/chromaKey/audio are merged one level deep). */
export function updateClip(p: Project, id: string, patch: Partial<Clip>): Project {
  const { next, c } = fork(p, id);
  for (const [k, v] of Object.entries(patch) as [keyof Clip, unknown][]) {
    if (v === undefined) delete (c as Record<string, unknown>)[k];
    else if ((k === "transform" || k === "chromaKey" || k === "audio") && v && typeof v === "object") {
      (c as Record<string, unknown>)[k] = { ...((c as Record<string, unknown>)[k] as object), ...(v as object) };
    } else (c as Record<string, unknown>)[k] = v;
  }
  return next;
}

/** Automatic ducking of a clip (`undefined`: off). */
export function setClipDuck(p: Project, id: string, duck: Clip["audio"]["duck"]): Project {
  const { next, c } = fork(p, id);
  const { duck: _old, ...audio } = c.audio;
  c.audio = duck ? { ...c.audio, duck: Object.fromEntries(Object.entries(duck).filter(([, v]) => v !== undefined)) as typeof duck } : audio;
  return next;
}

/** "Lock as keyframes": the ducked curve becomes the clip's volume keyframes; the rule waits, locked. */
export function lockDuck(p: Project, id: string, keyframes: Keyframe[]): Project {
  const { next, c } = fork(p, id);
  if (!c.audio.duck) return next;
  c.audio = { ...c.audio, duck: { ...c.audio.duck, locked: true } };
  c.keyframes = { ...(c.keyframes ?? {}), volume: keyframes };
  return next;
}

/** "Restore automatic": back to the rule; the locked volume keyframes go away. */
export function unlockDuck(p: Project, id: string): Project {
  const { next, c } = fork(p, id);
  if (!c.audio.duck) return next;
  const { locked: _locked, ...rule } = c.audio.duck;
  c.audio = { ...c.audio, duck: rule };
  if (c.keyframes?.volume) {
    const { volume: _v, ...rest } = c.keyframes;
    if (Object.keys(rest).length) c.keyframes = rest;
    else delete c.keyframes;
  }
  return next;
}

/** "Improve voice" of a clip (`undefined`: back to the original sound). */
export function setClipVoice(p: Project, id: string, voice: Clip["audio"]["voice"]): Project {
  const { next, c } = fork(p, id);
  const { voice: _old, ...audio } = c.audio;
  c.audio = voice ? { ...c.audio, voice: { ...voice } } : audio;
  return next;
}

/** Turns "remove background" (AI mask around the person) on or off for a video or image clip. */
export function setClipCutout(p: Project, id: string, on: boolean): Project {
  const { next, c } = fork(p, id);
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
  const asset = assetIndex(p.assets).get(c0.asset);
  if (!speedApplies(asset?.type)) throw new Error(t("edit.speedVideoOnly"));
  const sp = Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(speed * 1000) / 1000));
  const old = clipSpeed(c0);
  if (Math.abs(sp - old) < 1e-9) return p;
  const oldLen = lengthOf(c0, sources, p.assets);
  const { next, c } = fork(p, id);
  // A clip measured by `duration` keeps the same piece of the file too.
  if (c.duration !== undefined) c.duration = round((c.duration * old) / sp);
  if (sp === 1) delete c.speed;
  else c.speed = sp;
  // Keyframe times count from the clip start in timeline time: scale them with the clip.
  if (c.keyframes) c.keyframes = mapKeyframes(c.keyframes, (k) => ({ ...k, t: round((k.t * old) / sp) }));
  const newLen = lengthOf(c, sources, p.assets);
  if (o.ripple !== false) {
    const oldEnd = c0.start + oldLen - 1e-6;
    const d = newLen - oldLen;
    next.clips = mapList(next.clips, (x) => (x.track === c.track && x.id !== id && x.start >= oldEnd ? { ...x, start: round(Math.max(0, x.start + d)) } : x));
  }
  return next;
}

/**
 * Sets one value of an animation clip's variables (`undefined` goes back to
 * the composition's default); an empty map is removed.
 */
export function setClipVariable(p: Project, id: string, varId: string, value: string | number | boolean | undefined): Project {
  const { next, c } = fork(p, id);
  const vars = { ...(c.variables ?? {}) };
  if (value === undefined) delete vars[varId];
  else vars[varId] = value;
  if (Object.keys(vars).length) c.variables = vars;
  else delete c.variables;
  return next;
}

// ---------------------------------------------------------------- tracks

export function addTrack(p: Project, name?: string): { project: Project; trackId: string } {
  const id = nextId("v", p.tracks.map((tt) => tt.id));
  const track: Track = { id, name: name ?? t("edit.trackN", { n: p.tracks.length + 1 }), hidden: false, muted: false, locked: false };
  return { project: { ...p, tracks: [...p.tracks, track] }, trackId: id };
}

/** Removes a track and every clip on it. */
export function removeTrack(p: Project, id: string): Project {
  const clips = p.clips.filter((c) => c.track !== id);
  return { ...p, tracks: p.tracks.filter((tt) => tt.id !== id), clips: clips.length === p.clips.length ? p.clips : clips };
}

/** Moves a track up (+1 = drawn more on top) or down (-1). */
export function moveTrack(p: Project, id: string, dir: 1 | -1): Project {
  const i = p.tracks.findIndex((tt) => tt.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= p.tracks.length) return p;
  const tracks = p.tracks.slice();
  [tracks[i], tracks[j]] = [tracks[j]!, tracks[i]!];
  return { ...p, tracks };
}

export function updateTrack(p: Project, id: string, patch: Partial<Track>): Project {
  const i = p.tracks.findIndex((tt) => tt.id === id);
  if (i < 0) throw new Error(t("edit.noTrackId", { id: id }));
  const tracks = p.tracks.slice();
  tracks[i] = Object.assign({ ...tracks[i]! }, patch);
  return { ...p, tracks };
}

// ---------------------------------------------------------------- subtitles

export function updateSubtitle(p: Project, index: number, patch: Partial<SubtitleItem>): Project {
  const it = p.subtitles.items[index];
  if (!it) throw new Error(t("edit.noCaption", { index: index }));
  const items = p.subtitles.items.slice();
  items[index] = patched(it, patch, p.format.fps);
  return withItems(p, items);
}

/** A copy of a caption with the fields of `patch` (`undefined` removes one), times on whole frames. */
function patched(it0: SubtitleItem, patch: Partial<SubtitleItem>, fps: number): SubtitleItem {
  const it = { ...it0 };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete (it as Record<string, unknown>)[k];
    else (it as Record<string, unknown>)[k] = typeof v === "number" && (k === "start" || k === "end") ? snapFrame(v, fps) : v;
  }
  if (it.end <= it.start) it.end = round(it.start + 1 / fps);
  return it;
}

/** A copy of a caption starting at `start`, with the same length. */
function movedSubtitle(it: SubtitleItem, start: number, fps: number): SubtitleItem {
  const len = it.end - it.start;
  const s = snapFrame(Math.max(0, start), fps);
  const d = s - it.start;
  // Word timings (captions of a transcription) move with the text.
  const words = it.words?.map((w) => ({ ...w, start: round(Math.max(0, w.start + d)), end: round(Math.max(0, w.end + d)) }));
  return patched(it, { start: s, end: s + len, ...(words ? { words } : {}) }, fps);
}

/** Moves a subtitle keeping its length. */
export function moveSubtitle(p: Project, index: number, start: number): Project {
  const items = p.subtitles.items.slice();
  items[index] = movedSubtitle(items[index]!, start, p.format.fps);
  return withItems(p, items);
}

export function addSubtitle(p: Project, start: number, text = t("edit.newCaption"), duration = 2): { project: Project; index: number } {
  const fps = p.format.fps;
  const s = snapFrame(Math.max(0, start), fps);
  const item: SubtitleItem = { id: nextId("s", p.subtitles.items.map((i) => i.id ?? "")), start: s, end: snapFrame(s + duration, fps), text };
  const items = [...p.subtitles.items, item].sort((a, b) => a.start - b.start);
  return { project: withItems(p, items), index: items.indexOf(item) };
}

export function deleteSubtitle(p: Project, index: number): Project {
  // No caption there: the captions stay as they are (a new project all the same, as always).
  if (index >= p.subtitles.items.length) return { ...p };
  const items = p.subtitles.items.slice();
  items.splice(index, 1);
  return withItems(p, items);
}

// ---------------------------------------------------------------- snapping

/** `snapPoints` worked out from scratch. */
function snapPointsDirect(p: Project, sources: Sources, opts: { playhead?: number; ignoreClip?: string; ignoreSubtitle?: number }): number[] {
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

/** Every edge of a project, kept for the next pointer move of the same drag. */
interface SnapMemo {
  items: SubtitleItem[];
  assets: Asset[];
  sources: Sources;
  /** Source lengths the edges were worked out with (clips without out/duration): checked again on use, as media info arrives later. */
  lengths: [assetId: string, duration: number | undefined][];
  /** Sorted, unique. */
  all: number[];
  /** How many edges sit on each time (0 counts once more: it is always a point). */
  count: Map<number, number>;
}
const snapMemos = new WeakMap<Clip[], SnapMemo>();

const sourceLength = (sources: Sources, assetId: string): number | undefined => {
  const s = src(sources, assetId);
  return s && s.kind !== "image" ? s.duration : undefined;
};

function snapMemo(p: Project, sources: Sources): SnapMemo {
  let m = snapMemos.get(p.clips);
  if (m && m.items === p.subtitles.items && m.assets === p.assets && m.sources === sources && m.lengths.every(([id, d]) => sourceLength(sources, id) === d)) return m;
  const count = new Map<number, number>([[0, 1]]);
  const add = (v: number) => count.set(v, (count.get(v) ?? 0) + 1);
  const lengths = new Map<string, number | undefined>();
  const assets = assetIndex(p.assets);
  for (const c of p.clips) {
    add(c.start);
    if (c.duration === undefined && c.out === undefined) {
      const a = assets.get(c.asset);
      if (a) lengths.set(a.id, sourceLength(sources, a.id));
    }
    try {
      add(round(c.start + lengthOf(c, sources, p.assets)));
    } catch {
      /* unknown length */
    }
  }
  for (const it of p.subtitles.items) (add(it.start), add(it.end));
  m = { items: p.subtitles.items, assets: p.assets, sources, lengths: [...lengths], all: [...count.keys()].sort((a, b) => a - b), count };
  snapMemos.set(p.clips, m);
  return m;
}

/**
 * Times worth snapping to: 0, the playhead, every clip/subtitle edge (except `ignoreClip`'s own).
 *
 * Asked on every pointer move of a drag, for the same project (the one the
 * drag started from): the edges are worked out once per project (kept by its
 * clips list, which like every list of a project is never changed in place)
 * and each call only takes out the dragged thing's own edges and puts the
 * playhead in.
 */
export function snapPoints(p: Project, sources: Sources, opts: { playhead?: number; ignoreClip?: string; ignoreSubtitle?: number } = {}): number[] {
  const clips = indexClips(p.clips);
  // Odd inputs (two clips with one id, a playhead that is not a number) take the plain road.
  if (!clips.unique || (opts.playhead !== undefined && !Number.isFinite(opts.playhead))) return snapPointsDirect(p, sources, opts);
  const m = snapMemo(p, sources);
  // The edges of what is ignored: a time goes away when nothing else sits on it.
  const left = new Map<number, number>();
  const take = (v: number) => left.set(v, (left.get(v) ?? m.count.get(v)!) - 1);
  const c = opts.ignoreClip !== undefined ? clips.byId.get(opts.ignoreClip) : undefined;
  if (c) {
    take(c.start);
    try {
      take(round(c.start + lengthOf(c, sources, p.assets)));
    } catch {
      /* unknown length */
    }
  }
  const it = opts.ignoreSubtitle !== undefined ? p.subtitles.items[opts.ignoreSubtitle] : undefined;
  if (it) (take(it.start), take(it.end));
  let gone = false;
  for (const n of left.values()) if (n <= 0) gone = true;
  const out = gone ? m.all.filter((v) => (left.get(v) ?? 1) > 0) : m.all.slice();
  const ph = opts.playhead;
  if (ph !== undefined && !(m.count.has(ph) && (left.get(ph) ?? 1) > 0)) {
    let lo = 0;
    let hi = out.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (out[mid]! < ph) lo = mid + 1;
      else hi = mid;
    }
    out.splice(lo, 0, ph);
  }
  return out;
}

/** Snaps t to the closest point within `tolerance` seconds; returns the point used (or null). */
export function snapTo(tt: number, points: number[], tolerance: number): { t: number; snapped: number | null } {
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

/** What syncLinked needs to place one caption. */
interface SyncContext {
  eps: number;
  fps: number;
  /** Assets of the project before / after the edit. */
  from: Asset[];
  to: Asset[];
  /** Ids already taken, for the pieces of a caption that was split (called only then). */
  taken: () => string[];
}

/**
 * One linked caption after an edit: pushes what becomes of it on `items`
 * (itself, the very same object, when nothing moves; a moved or cut copy; one
 * piece per clip that now plays its words; nothing when its piece of the clip
 * is gone). `bc` is its clip before the edit, `candidates` the clips that may
 * play its content now. True when the captions changed.
 */
function placeCaption(it0: SubtitleItem, bc: Clip, candidates: Clip[], items: SubtitleItem[], x: SyncContext): boolean {
  const { eps, fps } = x;
  let changed = false;
  // Timeline time in the old clip → source time → timeline time in the clip that plays it now.
  const srcOf = (tt: number) => (tt - bc.start) * speedOf(bc, x.from) + bc.in;
  const homeOf = (src: number) => candidates.find((c) => src >= c.in - eps && src < c.in + knownLength(c, x.to) * speedOf(c, x.to) - eps);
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
      parts[0]!.from = Math.min(parts[0]!.from, it0.start);
      parts[parts.length - 1]!.to = Math.max(parts[parts.length - 1]!.to, it0.end);
    }
  } else {
    const home = homeOf(srcOf((it0.start + it0.end) / 2));
    if (home) parts.push({ home, words: undefined, from: it0.start, to: it0.end });
  }
  // No part: its piece of the clip is gone (deleted or trimmed away).
  if (!parts.length) return true;
  if (parts.length > 1 || words?.length !== parts[0]!.words?.length) changed = true;
  parts.forEach((part, k) => {
    const { home } = part;
    const map = (tt: number) => round((srcOf(tt) - home.in) / speedOf(home, x.to) + home.start);
    const lo = home.start;
    const hi = home.start + knownLength(home, x.to);
    const start = Math.max(lo, map(part.from));
    const end = Math.min(hi, map(part.to));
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
    // A copy of the caption alone; what it holds besides the words is shared (never edited in place).
    const moved: SubtitleItem = { ...it0, start, end, clip: home.id };
    if (part.words) {
      moved.words = part.words.map((w) => ({ ...w, start: map(w.start), end: map(w.end) }));
      if (part.words.length !== words!.length) moved.text = part.words.map((w) => w.text).join(" ");
    }
    if (k > 0) moved.id = nextId("s", [...x.taken(), ...items.map((i) => i.id ?? "")]);
    if (moved.end - moved.start < 1 / fps - eps) {
      changed = true;
      return;
    }
    if (moved.start !== it0.start || moved.end !== it0.end || moved.clip !== it0.clip || moved.text !== it0.text) changed = true;
    items.push(moved);
  });
  return changed;
}

/**
 * Positions of the captions of `p` that syncLinked would change even when
 * their clip is not touched (a caption that hangs out of its clip is cut to
 * it, on whatever edit comes first). Usually none. Worked out once per
 * project (kept with the captions list, for these clips, assets and frame
 * rate; `x` must have the project's assets on both sides): during a
 * drag every pointer move syncs from the same starting project.
 */
function unsettledOf(p: Project, x: SyncContext): Set<number> {
  const items = p.subtitles.items;
  const index = indexCaptions(items);
  const memo = index.unsettled;
  if (memo && memo.clips === p.clips && memo.assets === p.assets && memo.fps === x.fps) return memo.at;
  const at = new Set<number>();
  const clips = indexClips(p.clips).byId;
  const scratch: SubtitleItem[] = [];
  for (const [clipId, list] of index.byClip) {
    const c = clips.get(clipId);
    if (!c) continue;
    const only = [c];
    for (const i of list) {
      scratch.length = 0;
      if (placeCaption(items[i]!, c, only, scratch, x) || scratch.length !== 1 || scratch[0] !== items[i]) at.add(i);
    }
  }
  index.unsettled = { clips: p.clips, assets: p.assets, fps: x.fps, at };
  return at;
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
 *
 * It runs on every pointer move of a drag, so it looks only at what the edit
 * can have changed. A caption needs no look when it is the same object as
 * before, its clip is the same object as before, no new clip plays its file
 * and it was in place before the edit (`unsettledOf`): what becomes of a
 * caption depends on nothing else. That reasoning needs ids that name one
 * thing and the same assets on both sides (`trust`); otherwise every caption
 * is worked out, as before. Captions that do not move stay the same objects.
 */
export function syncLinked(before: Project, after: Project): Project {
  return syncLinkedFrom(before, after, null);
}

/** `stuck`: clips a dragged caption could not move (already at 0), so its drag is not looked at again. */
function syncLinkedFrom(before: Project, after: Project, stuck: Set<string> | null): Project {
  if (before === after) return after;
  const afterItems = after.subtitles.items;
  if (!indexCaptions(afterItems).anyLinked) return after;
  const eps = 1e-6;
  const fps = after.format.fps;
  const beforeItems = before.subtitles.items;
  const sameItems = beforeItems === afterItems;
  const bIndex = indexCaptions(beforeItems);
  const bClips = indexClips(before.clips);
  const aClips = indexClips(after.clips);
  const prevItems = captionsById(beforeItems);
  // By id, the last one winning (as when these were maps built from the lists).
  const beforeClips = bClips.unique ? bClips.byId : new Map(before.clips.map((c) => [c.id, c]));
  const afterClips = aClips.unique ? aClips.byId : new Map(after.clips.map((c) => [c.id, c]));

  // A linked caption dragged on its own: move its clip (and so the others) along.
  // (Same captions list, one caption per id: every caption is its own "before", none moved.)
  if (!(sameItems && bIndex.uniqueIds)) {
    for (const it of afterItems) {
      const old = it.id ? prevItems.get(it.id) : undefined;
      if (!it.clip || !old || old === it || old.clip !== it.clip || stuck?.has(it.clip)) continue;
      const d = it.start - old.start;
      if (Math.abs(d) < eps || Math.abs(it.end - old.end - d) > 1 / fps + eps || it.text !== old.text) continue;
      const bc = beforeClips.get(it.clip);
      const ac = aClips.byId.get(it.clip);
      if (!bc || !ac || Math.abs(ac.start - bc.start) > eps) continue;
      const clips = after.clips.slice();
      const start = round(Math.max(0, ac.start + d));
      clips[aClips.at.get(it.clip)!] = { ...ac, start };
      const items = mapList(afterItems, (other) => {
        if (other.clip !== it.clip || other.id === it.id) return other;
        const moved = { ...other, start: round(other.start + d), end: round(other.end + d) };
        if (other.words) moved.words = other.words.map((w) => ({ ...w, start: round(w.start + d), end: round(w.end + d) }));
        return moved;
      });
      // The clip moved through the caption: the caption itself is already in place.
      // A clip that stays where it was (at 0, dragged left) would be taken for a fresh drag of the same
      // caption, forever: its captions moved, as they do when the clip stops at 0 on the way, and that is all.
      const held = Math.abs(start - bc.start) > eps ? stuck : new Set(stuck).add(it.clip);
      return syncLinkedFrom(before, { ...after, clips, subtitles: items === afterItems ? after.subtitles : { ...after.subtitles, items } }, held);
    }
  }

  const ctx: SyncContext = { eps, fps, from: before.assets, to: after.assets, taken: () => afterItems.map((i) => i.id ?? "") };
  /** Clips the edit made (pieces of a split, pasted copies), per file. */
  const madeByAsset = new Map<string, Clip[]>();
  /** Clips the edit changed or removed (only looked for when `trust`). */
  const touched = new Set<string>();
  const trust = bIndex.uniqueIds && bClips.unique && aClips.unique && before.assets === after.assets;
  if (after.clips !== before.clips) {
    for (let i = 0; i < after.clips.length; i++) {
      const c = after.clips[i]!;
      // Same object in the same place (nearly every clip, after a copy-on-write edit): it existed before.
      if (c === before.clips[i] || beforeClips.has(c.id)) continue;
      const list = madeByAsset.get(c.asset);
      if (list) list.push(c);
      else madeByAsset.set(c.asset, [c]);
    }
    if (trust) {
      for (let i = 0; i < before.clips.length; i++) {
        const c = before.clips[i]!;
        if (c !== after.clips[i] && afterClips.get(c.id) !== c) touched.add(c.id);
      }
    }
  }
  /** With `trust`: this caption, linked to clip `bc`, is known to stay as it is. */
  const unsettled = trust ? unsettledOf(before, ctx) : null;
  const stays = (i: number, bc: Clip) => !unsettled!.has(i) && !touched.has(bc.id) && !madeByAsset.has(bc.asset);

  if (trust && sameItems) {
    // Nothing a caption depends on changed: no caption is looked at.
    let any = unsettled!.size > 0;
    for (const id of touched) if (bIndex.byClip.has(id)) any = true;
    if (!any && madeByAsset.size) {
      for (const clipId of bIndex.byClip.keys()) {
        const bc = beforeClips.get(clipId);
        if (bc && madeByAsset.has(bc.asset)) any = true;
      }
    }
    if (!any) return after;
  }

  const positions = trust && !sameItems ? captionPositions(beforeItems) : null;
  const items: SubtitleItem[] = [];
  let changed = false;
  for (let i = 0; i < afterItems.length; i++) {
    const it0 = afterItems[i]!;
    const bc = it0.clip ? beforeClips.get(it0.clip) : undefined;
    if (!it0.clip || !bc || !it0.id) {
      items.push(it0);
      continue;
    }
    if (trust) {
      // Where this very object was before the edit (then it is its own "before").
      const j = sameItems ? i : positions!.get(it0);
      if (j !== undefined && stays(j, bc)) {
        items.push(it0);
        continue;
      }
    }
    const old = prevItems.get(it0.id);
    // Only captions the edit did not touch, linked to a clip that existed before.
    if (!old || old.start !== it0.start || old.end !== it0.end || old.text !== it0.text) {
      items.push(it0);
      continue;
    }
    const made = madeByAsset.get(bc.asset);
    const ac = afterClips.get(bc.id);
    const candidates = ac ? (made ? [ac, ...made] : [ac]) : (made ?? []);
    if (placeCaption(it0, bc, candidates, items, ctx)) changed = true;
  }
  if (!changed) return after;
  return { ...after, subtitles: { ...after.subtitles, items: items.sort((a, b) => a.start - b.start) } };
}

/** Unlinks the captions of these clips: from then on they move on their own. */
export function unlinkCaptions(p: Project, clipIds: string[]): Project {
  const ids = new Set(clipIds);
  if (!p.subtitles.items.some((it) => it.clip && ids.has(it.clip))) return p;
  return withItems(
    p,
    mapList(p.subtitles.items, (it) => {
      if (!it.clip || !ids.has(it.clip)) return it;
      const { clip: _clip, ...free } = it;
      return free;
    }),
  );
}

/** True when some caption is linked to the clip (asked for every clip the timeline draws: an index, not a search). */
export function hasLinkedCaptions(p: Project, clipId: string): boolean {
  return indexCaptions(p.subtitles.items).linked.has(clipId);
}

/** Sets the audio fade in/out of a clip (seconds; 0 removes it), kept within the clip. */
export function setAudioFade(p: Project, sources: Sources, id: string, side: Side, seconds: number): Project {
  const { next, c } = fork(p, id);
  let len = Infinity;
  try {
    len = lengthOf(c, sources, p.assets);
  } catch {
    /* unknown length */
  }
  const other = side === "in" ? (c.audio.fadeOut ?? 0) : (c.audio.fadeIn ?? 0);
  const v = round(Math.max(0, Math.min(seconds, len - other, 60)));
  const key = side === "in" ? "fadeIn" : "fadeOut";
  const audio = { ...c.audio };
  if (v < 1 / p.format.fps) delete audio[key];
  else audio[key] = snapFrame(v, p.format.fps);
  c.audio = audio;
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
  next.clips = mapList(p.clips, (c) => {
    // No position set by hand: the clip stays centered on its own, as it is.
    if (c.transform.x === undefined && c.transform.y === undefined && !c.keyframes?.x && !c.keyframes?.y) return c;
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
  const was = p.subtitles.style;
  // Same numbers (the frame changed in one direction only and nothing depends on it): the captions are shared.
  if (st.x !== was.x || st.y !== was.y || st.maxWidth !== was.maxWidth || st.fontSize !== was.fontSize || st.outlineWidth !== was.outlineWidth) next.subtitles = { ...p.subtitles, style: st };
  return next;
}
