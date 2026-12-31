/**
 * Sound of HyperFrames compositions, read from their HTML.
 *
 * The `<audio>` elements and the `<video>` elements with sound inside a
 * composition become virtual audio sources of the animation's clip: the
 * preview plays them with the editor's own mixer and the render mixes them
 * with ffmpeg, under the clip's own volume, keyframes, fades and mute.
 *
 * The attribute rules follow HyperFrames 0.10.25, unchanged through 0.10.52 (@hyperframes/parsers
 * `media-duration` / `media-timing`, @hyperframes/core `audio-fade` /
 * `audio-gain` and the runtime's `refreshRuntimeMediaCache`):
 *
 * - `data-start`: composition seconds, or a reference to another element's id
 *   (`"intro"`, `"intro + 0.5"`: after that element ends). Missing = 0.
 * - `data-duration` (> 0) or `data-end`: how long it plays. Without either,
 *   until the media ends (looped media: until the composition ends).
 * - `data-playback-start` (or the older `data-media-start`): seconds into the file.
 * - `data-playback-rate`, `loop`.
 * - `data-volume`: gain, 0 to +12 dB (≈ 3.98); default 1.
 * - `data-fade-in` / `data-fade-out`: seconds, linear, scaled down so they meet
 *   inside a short window.
 * - A `<video>` counts unless it has `muted` or `data-has-audio="false"`.
 * - Nested compositions (`data-composition-src`, or an inner element with
 *   `data-composition-id` and `data-start`): their media starts at the host's
 *   start minus its in-point (`data-playback-start`/`data-media-start` on the
 *   host) and is cut to the host's window. `data-hf-media-start-basis="global"`
 *   on a media element keeps its start in root time.
 *
 * Not covered: GSAP tweens of `volume`, audio groups/FX/automation lanes and
 * sound made by scripts (Web Audio). Remote (http) sources are skipped.
 *
 * No Node imports: runs in the browser too.
 */
import { levelFactor, volumeAt } from "./animation.js";
import { audioGainAt, type ResolvedClip } from "./timeline.js";

/** HyperFrames' gain ceiling (+12 dB), shared by its preview and render. */
export const MAX_SOUND_GAIN = 10 ** (12 / 20);

/** A sound as written in the HTML (before the media files are measured). */
export interface CompositionSoundRef {
  /** File relative to the root composition's folder, with "/" (nested compositions already rebased). */
  src: string;
  kind: "audio" | "video";
  /** Root composition seconds. */
  start: number;
  /** Authored length (seconds); null = until the media ends. */
  duration: number | null;
  /** Seconds into the file at `start`. */
  mediaStart: number;
  rate: number;
  loop: boolean;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  /** Windows of the nested compositions that hold it (root seconds): it only sounds inside them. */
  hosts?: { start: number; end: number }[];
}

/** A sound with its window resolved: what the mixer plays. */
export interface CompositionSound {
  src: string;
  kind: "audio" | "video";
  /** Composition seconds where it starts. */
  start: number;
  /** Seconds it plays (composition time). */
  duration: number;
  mediaStart: number;
  rate: number;
  loop: boolean;
  /** Length of the media file (seconds), when known: looped media wraps on it. */
  length?: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  /** Where the browser fetches the file (filled by the server). */
  url?: string;
}

// ---------------------------------------------------------------- HTML scanning

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr", "param"]);

interface Tag {
  name: string;
  attrs: Map<string, string>;
  /** Index of the open element (for <source> children). */
  parent?: Tag;
  /** Nesting context when the tag was opened. */
  ctx: Ctx;
  children: Tag[];
}

interface Ctx {
  /** Root seconds of this scope's local 0. */
  origin: number;
  /** Windows of enclosing hosts (root seconds). */
  hosts: { start: number; end: number }[];
  /** Inside the root composition element (or below a host). */
  inRoot: boolean;
}

function parseAttrs(src: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const name = m[1].toLowerCase();
    if (!out.has(name)) out.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return out;
}

function decodeEntities(s: string): string {
  return s.replace(/&(amp|quot|apos|lt|gt|#39|#34);/g, (_, e: string) => ({ amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", "#39": "'", "#34": '"' })[e] ?? _);
}

/** Every element of the document as a tree (enough for well-formed HTML; scripts, styles and comments skipped). */
function scan(html: string): Tag[] {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    // A <template> wrapper (sub-compositions) is just markup to us.
    .replace(/<\/?template\b[^>]*>/gi, "");
  const all: Tag[] = [];
  const stack: Tag[] = [];
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:\s+(?:[^\s"'<>/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) {
    const name = m[2].toLowerCase();
    if (m[1]) {
      const i = stack.map((t) => t.name).lastIndexOf(name);
      if (i >= 0) stack.length = i;
      continue;
    }
    const parent = stack.at(-1);
    const tag: Tag = { name, attrs: parseAttrs(m[3]), parent, ctx: { origin: 0, hosts: [], inRoot: false }, children: [] };
    parent?.children.push(tag);
    all.push(tag);
    if (!VOID.has(name) && !m[4]) stack.push(tag);
  }
  return all;
}

const num = (v: string | undefined): number | null => {
  if (v == null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** `data-playback-start`, else `data-media-start`; invalid or negative falls through. */
function mediaOffset(a: Map<string, string>): number {
  for (const k of ["data-playback-start", "data-media-start"]) {
    const v = num(a.get(k));
    if (v !== null && v >= 0) return v;
  }
  return 0;
}

function playbackRate(a: Map<string, string>): number {
  const r = Number.parseFloat(a.get("data-playback-rate") ?? "");
  return Number.isFinite(r) && r > 0 ? Math.max(0.1, Math.min(10, r)) : 1;
}

const clampGain = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(MAX_SOUND_GAIN, v)) : 1);
const fadeSeconds = (v: string | undefined) => {
  const n = Number.parseFloat(v ?? "");
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Start (local seconds) of an element, following id references ("intro", "intro + 1"). */
function startResolver(tags: Tag[]) {
  const byId = new Map<string, Tag>();
  for (const t of tags) {
    const id = t.attrs.get("id");
    if (id && !byId.has(id)) byId.set(id, t);
  }
  const cache = new Map<Tag, number>();
  const visiting = new Set<Tag>();
  const lengthOf = (t: Tag): number | null => {
    const d = num(t.attrs.get("data-duration"));
    if (d !== null && d > 0) return d;
    const e = num(t.attrs.get("data-end"));
    if (e !== null) {
      const delta = e - start(t);
      if (delta > 0) return delta;
    }
    return null;
  };
  const start = (t: Tag): number => {
    const hit = cache.get(t);
    if (hit !== undefined) return hit;
    if (visiting.has(t)) return 0;
    visiting.add(t);
    try {
      const raw = (t.attrs.get("data-start") ?? "").trim();
      let v = 0;
      const abs = num(raw);
      if (abs !== null) v = Math.max(0, abs);
      else if (raw) {
        const m = raw.match(/^([A-Za-z_][\w-]*)\s*(?:([+-])\s*(\d+(?:\.\d+)?))?$/);
        const target = m ? byId.get(m[1]) : undefined;
        if (target) {
          const off = m![3] ? (m![2] === "-" ? -1 : 1) * Number(m![3]) : 0;
          const len = lengthOf(target);
          v = Math.max(0, start(target) + (len ?? 0) + off);
        }
      }
      cache.set(t, v);
      return v;
    } finally {
      visiting.delete(t);
    }
  };
  return start;
}

/** Joins a composition-relative folder and a relative path; null when it leaves the folder or is not a local file. */
export function joinSoundPath(base: string, src: string): string | null {
  const s = src.trim().split(/[?#]/)[0];
  if (!s || /^[a-z][a-z\d+.-]*:/i.test(s) || s.startsWith("/") || s.startsWith("\\")) return null;
  const parts: string[] = [];
  for (const p of `${base}/${s}`.replace(/\\/g, "/").split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(safeDecode(p));
  }
  return parts.length ? parts.join("/") : null;
}
const safeDecode = (p: string) => {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
};
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

export interface CompositionAudioOptions {
  /** Contents of a nested composition (path relative to the root composition's folder); undefined when missing. */
  loadSub?: (src: string) => string | undefined;
}

/**
 * The sounds of a composition, as written: `<audio>` and audible `<video>`,
 * with nested compositions expanded when `loadSub` is given.
 */
export function compositionAudio(html: string, opts: CompositionAudioOptions = {}): CompositionSoundRef[] {
  const out: CompositionSoundRef[] = [];
  walk(html, "", { origin: 0, hosts: [] }, opts, out, 0, new Set());
  return out;
}

function walk(
  html: string,
  base: string,
  scope: { origin: number; hosts: { start: number; end: number }[] },
  opts: CompositionAudioOptions,
  out: CompositionSoundRef[],
  depth: number,
  seen: Set<string>,
): void {
  const tags = scan(html);
  const startOf = startResolver(tags);
  // Each element's context comes from its parent's: the first data-composition-id is this file's root;
  // inner compositions and data-composition-src hosts shift and cut what they hold.
  for (const t of tags) {
    const p = t.parent;
    const parentCtx: Ctx = p ? childCtx(p, startOf) : { origin: scope.origin, hosts: scope.hosts, inRoot: false };
    t.ctx = parentCtx;
  }
  for (const t of tags) {
    if (t.name === "audio" || t.name === "video") {
      const ref = soundOf(t, base, startOf);
      if (ref) out.push(ref);
    }
    const sub = t.attrs.get("data-composition-src");
    if (sub && opts.loadSub && depth < 4) {
      const rel = joinSoundPath(base, sub);
      if (!rel || seen.has(rel)) continue;
      const text = opts.loadSub(rel);
      if (text === undefined) continue;
      const host = hostWindow(t, startOf);
      walk(text, dirOf(rel), { origin: host.origin, hosts: [...host.hosts] }, opts, out, depth + 1, new Set([...seen, rel]));
    }
  }
}

/** Root-time window and origin of a host element (inner composition or data-composition-src). */
function hostWindow(t: Tag, startOf: (t: Tag) => number): { origin: number; hosts: { start: number; end: number }[] } {
  const ctx = t.ctx;
  const start = ctx.origin + startOf(t);
  const d = num(t.attrs.get("data-duration"));
  const e = num(t.attrs.get("data-end"));
  const len = d !== null && d > 0 ? d : e !== null && e > startOf(t) ? e - startOf(t) : Infinity;
  return { origin: start - mediaOffset(t.attrs), hosts: [...ctx.hosts, { start, end: start + len }] };
}

/** Context for the children of `t`. */
function childCtx(t: Tag, startOf: (t: Tag) => number): Ctx {
  const ctx = t.ctx;
  const isComp = t.attrs.has("data-composition-id");
  if (isComp && !ctx.inRoot) return { ...ctx, inRoot: true };
  if (isComp && t.attrs.has("data-start")) {
    const h = hostWindow(t, startOf);
    return { origin: h.origin, hosts: h.hosts, inRoot: true };
  }
  return ctx;
}

function soundOf(t: Tag, base: string, startOf: (t: Tag) => number): CompositionSoundRef | null {
  const a = t.attrs;
  if (t.name === "video" && (a.has("muted") || a.get("data-has-audio") === "false")) return null;
  // Muted in the sequence editor (the speaker of its layer): silent in the preview and the export.
  if (t.name === "audio" && a.has("muted")) return null;
  let raw = a.get("src");
  if (!raw) {
    for (const c of t.children) {
      const s = c.name === "source" ? c.attrs.get("src") : undefined;
      if (s && !/^https?:/i.test(s)) {
        raw = s;
        break;
      }
    }
  }
  const src = raw ? joinSoundPath(base, raw) : null;
  if (!src) return null;
  const local = startOf(t);
  const d = num(a.get("data-duration"));
  const e = num(a.get("data-end"));
  // Known to never play (HyperFrames skips these too).
  if ((d !== null && d <= 0) || (e !== null && e <= local)) return null;
  const duration = d !== null ? d : e !== null ? e - local : null;
  const global = (a.get("data-hf-media-start-basis") ?? "").trim().toLowerCase() === "global";
  const ref: CompositionSoundRef = {
    src,
    kind: t.name === "video" ? "video" : "audio",
    start: global ? local : t.ctx.origin + local,
    duration,
    mediaStart: mediaOffset(a),
    rate: playbackRate(a),
    loop: a.has("loop"),
    volume: a.has("data-volume") ? clampGain(Number.parseFloat(a.get("data-volume")!)) : 1,
    fadeIn: fadeSeconds(a.get("data-fade-in")),
    fadeOut: fadeSeconds(a.get("data-fade-out")),
  };
  if (t.ctx.hosts.length) ref.hosts = t.ctx.hosts;
  return ref;
}

// ---------------------------------------------------------------- windows

/**
 * The window each sound plays in, given the length of its file (seconds; null
 * when unknown or the file has no sound) and the composition's duration.
 * Sounds that never play inside the composition are dropped.
 */
export function resolveSounds(refs: CompositionSoundRef[], compositionDuration: number, lengthOf: (src: string) => number | null | undefined): CompositionSound[] {
  const out: CompositionSound[] = [];
  for (const r of refs) {
    const len = lengthOf(r.src);
    if (len === null || len === undefined || !(len > 0)) continue;
    const natural = Math.max(0, len - r.mediaStart) / r.rate;
    const remaining = compositionDuration - r.start;
    // A video slot (or a loop) fills its authored length; other audio stops with the file.
    const fills = r.kind === "video" || r.loop;
    const candidates = fills ? [r.duration ?? (r.loop ? Infinity : natural), remaining] : [natural, r.duration ?? Infinity, remaining];
    let start = r.start;
    let end = start + Math.min(...candidates);
    let mediaStart = r.mediaStart;
    for (const h of r.hosts ?? []) {
      const s = Math.max(start, h.start);
      const e = Math.max(s, Math.min(end, h.end));
      mediaStart += (s - start) * r.rate;
      start = s;
      end = e;
    }
    // Past the file's end a (non-looped) video only holds its last frame: no more sound.
    if (!r.loop) end = Math.min(end, start + Math.max(0, len - mediaStart) / r.rate);
    if (!Number.isFinite(end) || end - start < 1e-3 || start >= compositionDuration) continue;
    out.push({
      src: r.src,
      kind: r.kind,
      start,
      duration: end - start,
      mediaStart,
      rate: r.rate,
      loop: r.loop,
      length: len,
      volume: r.volume,
      fadeIn: r.fadeIn,
      fadeOut: r.fadeOut,
    });
  }
  return out;
}

/** HyperFrames' fades: scaled down to meet inside a window shorter than both. */
export function clampedFades(s: Pick<CompositionSound, "fadeIn" | "fadeOut" | "duration">): { fadeIn: number; fadeOut: number } {
  const total = s.fadeIn + s.fadeOut;
  if (total <= s.duration || total <= 0) return { fadeIn: s.fadeIn, fadeOut: s.fadeOut };
  const k = s.duration / total;
  return { fadeIn: s.fadeIn * k, fadeOut: s.fadeOut * k };
}

/** Gain of a sound at composition time u: data-volume × its fades (0 outside its window). */
export function soundGainAt(s: CompositionSound, u: number): number {
  const e = u - s.start;
  if (e < 0 || e > s.duration) return 0;
  const { fadeIn, fadeOut } = clampedFades(s);
  let g = s.volume;
  if (fadeIn > 0) g *= Math.min(1, Math.max(0, e / fadeIn));
  if (fadeOut > 0) g *= Math.min(1, Math.max(0, (s.duration - e) / fadeOut));
  return g;
}

/** Seconds into the media file at composition time u (looped media wraps back to its start point). */
export function soundSourceTime(s: CompositionSound, u: number): number {
  const target = s.mediaStart + Math.max(0, u - s.start) * s.rate;
  if (s.loop && s.length && target >= s.length) {
    const lap = s.length - s.mediaStart;
    if (lap > 0) return s.mediaStart + ((target - s.mediaStart) % lap);
  }
  return target;
}

// ---------------------------------------------------------------- on the timeline

export interface ClipSound {
  /** Index in the source's `sounds`. */
  index: number;
  sound: CompositionSound;
  /** Timeline span where it sounds (inside the clip's span). */
  start: number;
  end: number;
}

/** The sounds of an animation clip that fall inside its (trimmed) span, in timeline seconds. */
export function clipSounds(c: ResolvedClip): ClipSound[] {
  const list = c.source.sounds;
  if (!list?.length) return [];
  const out: ClipSound[] = [];
  list.forEach((sound, index) => {
    // Composition time u shows at timeline time c.start + (u - c.srcIn) / speed.
    const start = Math.max(c.start, c.start + (sound.start - c.srcIn) / c.speed);
    const end = Math.min(c.end, c.start + (sound.start + sound.duration - c.srcIn) / c.speed);
    if (end - start > 1e-6) out.push({ index, sound, start, end });
  });
  return out;
}

/** Composition time of an animation clip at timeline time t (the clip's speed included). */
export const compositionTimeAt = (c: ResolvedClip, t: number): number => c.srcIn + (t - c.start) * c.speed;

/**
 * Volume of one of a clip's sounds at timeline time t: the clip's volume
 * (keyframes), its fades and dissolves, and the sound's own volume and fades.
 */
export function clipSoundGainAt(c: ResolvedClip, s: CompositionSound, t: number, seam?: number): number {
  return volumeAt(c.clip, t - c.clip.start) * levelFactor(c.clip) * audioGainAt(c, t, seam) * soundGainAt(s, compositionTimeAt(c, t));
}
