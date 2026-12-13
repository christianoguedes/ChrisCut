/**
 * Automatic ducking: a music clip with `audio.duck` gets quieter while
 * someone speaks in the other clips, and comes back up in the pauses.
 *
 * It is a rule, not keyframes: the curve is worked out from where the speech
 * is on the timeline now, so moving, trimming or adding clips moves it too.
 * Speech comes per media file (source seconds): the transcript's words when
 * the file was transcribed, else a voice detector run once per file
 * (src/core/speech.ts). Speaking clips are the audible video and audio clips
 * that are not ducked themselves (animations are left out).
 *
 * The curve: for each stretch of speech [a, b] (pauses shorter than `gap`
 * joined), the gain goes down linearly from `a − lead` to `a`, stays at
 * −`amount` dB until `b` and comes back up by `b + release`; overlapping
 * ramps take the lower gain. The preview (video-pool.ts), the timeline's gain
 * line and the render (`duckExpr` in render/plan.ts) use the same numbers.
 *
 * Browser-safe: no Node imports.
 */
import type { Clip, Keyframe } from "../schema/project.js";
import { volumeAt } from "./animation.js";
import type { ResolvedClip } from "./timeline.js";

/** A stretch of time [start, end] in seconds. */
export type Span = [number, number];

export interface DuckSettings {
  /** How much quieter while someone speaks (dB). */
  amount: number;
  /** Seconds before the speech when the music starts going down. */
  lead: number;
  /** Seconds the music takes to come back up after the speech. */
  release: number;
  /** Pauses shorter than this (seconds) keep the music down. */
  gap: number;
}

export const DUCK_DEFAULTS: DuckSettings = { amount: 12, lead: 0.3, release: 0.8, gap: 1 };

export type DuckRule = NonNullable<Clip["audio"]["duck"]>;

export function duckSettings(d: DuckRule | undefined): DuckSettings {
  const { amount, lead, release, gap } = d ?? {};
  return { ...DUCK_DEFAULTS, ...Object.fromEntries(Object.entries({ amount, lead, release, gap }).filter(([, v]) => v !== undefined)) } as DuckSettings;
}

/** The rule applies (set and not locked as keyframes). */
export const ducking = (c: Pick<Clip, "audio">): boolean => !!c.audio.duck && !c.audio.duck.locked;

/** Joins spans closer than `gap` (sorted, merged). */
export function mergeSpans(spans: Span[], gap = 0): Span[] {
  const sorted = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Span[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && (a - last[1] < gap - 1e-9 || a <= last[1] + 1e-9)) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Speech of a transcript: its words (not sound events), short pauses joined. */
export function wordsToSpeech(words: { start: number; end: number; type: string }[]): Span[] {
  return mergeSpans(
    words.filter((w) => w.type === "word").map((w) => [w.start, w.end] as Span),
    0.3,
  );
}

/*
 * Lists of spans in order (starts and ends both going up, none ending before
 * it starts): what `mergeSpans` gives, and so every list the ducking works
 * with. Lookups in such a list can start by bisection instead of at the top.
 * Checked once per list (kept by the list itself: span lists are made and
 * handed out, never edited in place); any other list takes the plain loop.
 */
const orderedLists = new WeakMap<Span[], boolean>();
function ordered(spans: Span[]): boolean {
  let ok = orderedLists.get(spans);
  if (ok === undefined) {
    ok = true;
    for (let i = 0; i < spans.length && ok; i++) {
      const [a, b] = spans[i]!;
      if (!(a <= b) || (i > 0 && !(spans[i - 1]![0] <= a && spans[i - 1]![1] <= b))) ok = false;
    }
    orderedLists.set(spans, ok);
  }
  return ok;
}

/** First index of an ordered list whose span passes `test` (false, then true along the list); its length when none does. */
function firstSpan(spans: Span[], test: (s: Span) => boolean): number {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (test(spans[mid]!)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Clips whose sound counts as speech for the ducking. */
export function speaks(c: ResolvedClip): boolean {
  return c.audible && !c.clip.audio.muted && !c.clip.audio.duck && !!c.source.hasAudio && !c.source.sounds && (c.source.kind === "video" || c.source.kind === "audio");
}

/**
 * Where speech plays on the timeline: each speaking clip's speech (source
 * seconds, by asset) inside what the clip plays, moved to timeline seconds.
 */
export function speechOnTimeline(clips: ResolvedClip[], speech: (assetId: string) => Span[] | undefined): Span[] {
  const out: Span[] = [];
  for (const c of clips) {
    if (!speaks(c)) continue;
    const s = speech(c.asset.id);
    if (!s?.length) continue;
    const from = c.srcIn;
    const to = c.srcIn + c.duration * c.speed;
    // A clip plays a small part of its file: start at the first span that ends inside it and stop at the first
    // that starts after it (the ones before and after give nothing: `y > x` fails for them).
    const sorted = ordered(s);
    for (let i = sorted ? firstSpan(s, (sp) => sp[1] > from) : 0; i < s.length; i++) {
      const [a, b] = s[i]!;
      if (sorted && a >= to) break;
      const x = Math.max(a, from);
      const y = Math.min(b, to);
      if (y > x) out.push([c.start + (x - from) / c.speed, c.start + (y - from) / c.speed]);
    }
  }
  return mergeSpans(out);
}

/** The stretches the music goes down for (pauses shorter than `gap` joined). */
export function duckSpans(speech: Span[], s: DuckSettings): Span[] {
  return mergeSpans(speech, s.gap);
}

/** Ducked gain (linear) of `amount` dB. */
export const duckFloor = (s: DuckSettings) => Math.pow(10, -s.amount / 20);

/** 0 (no speech) to 1 (fully down) at timeline time t. */
export function duckDepthAt(spans: Span[], t: number, s: DuckSettings): number {
  let e = 0;
  // Asked for hundreds of points per clip (the timeline's gain line) and on every frame: skip the stretches
  // already over at `t`. Their `fall` below is <= 0, so they add nothing, and in an ordered list none of them
  // can stop the loop early (they start before `t`). The numbers that come out are the same.
  const release = s.release > 0;
  const i0 = t === t && s.lead >= 0 && ordered(spans) ? firstSpan(spans, release ? (sp) => sp[1] + s.release - t > 0 : (sp) => t <= sp[1]) : 0;
  for (let i = i0; i < spans.length; i++) {
    const [a, b] = spans[i]!;
    if (t < a - s.lead) break;
    const rise = s.lead > 0 ? (t - (a - s.lead)) / s.lead : t >= a ? 1 : 0;
    const fall = s.release > 0 ? (b + s.release - t) / s.release : t <= b ? 1 : 0;
    e = Math.max(e, Math.max(0, Math.min(1, rise, fall)));
    if (e >= 1) return 1;
  }
  return e;
}

/** Gain factor (1 = untouched) of a ducked clip at timeline time t. */
export function duckGainAt(spans: Span[], t: number, s: DuckSettings): number {
  return 1 - (1 - duckFloor(s)) * duckDepthAt(spans, t, s);
}

const f = (n: number) => Number(n.toFixed(4)).toString();

/**
 * ffmpeg expression of the gain at timeline time `tt` for the spans that touch
 * [from, to] (empty string: no speech there, nothing to multiply).
 */
export function duckExpr(spans: Span[], tt: string, s: DuckSettings, from: number, to: number): string {
  const near = spans.filter(([a, b]) => b + s.release > from && a - s.lead < to);
  if (!near.length) return "";
  const ramp = ([a, b]: Span) => {
    const rise = s.lead > 0 ? `(${tt}-${f(a - s.lead)})/${f(s.lead)}` : `gte(${tt},${f(a)})`;
    const fall = s.release > 0 ? `(${f(b + s.release)}-${tt})/${f(s.release)}` : `lte(${tt},${f(b)})`;
    return `clip(min(${rise},${fall}),0,1)`;
  };
  const depth = near.map(ramp).reduce((acc, e) => (acc ? `max(${acc},${e})` : e), "");
  return `(1-${f(1 - duckFloor(s))}*${depth})`;
}

/**
 * The ducked curve as volume keyframes of the clip ("Lock as keyframes"):
 * its volume (or volume keyframes) times the ducking, at every corner of the
 * curve inside the clip, linear between them.
 */
export function duckKeyframes(c: Clip, start: number, length: number, spans: Span[], s: DuckSettings): Keyframe[] {
  const times = new Set<number>([0, length]);
  const add = (tt: number) => {
    const local = tt - start;
    if (local > 0 && local < length) times.add(Number(local.toFixed(4)));
  };
  for (let i = 0; i < spans.length; i++) {
    const [a, b] = spans[i]!;
    for (const x of [a - s.lead, a, b, b + s.release]) add(x);
    // Where this one's release crosses the next one's attack (the curve's corner there).
    const next = spans[i + 1];
    if (next && b + s.release > next[0] - s.lead && s.lead > 0 && s.release > 0) {
      const x = (s.lead * (b + s.release) + s.release * (next[0] - s.lead)) / (s.lead + s.release);
      add(x);
    }
  }
  for (const k of c.keyframes?.volume ?? []) if (k.t > 0 && k.t < length) times.add(k.t);
  return [...times]
    .sort((x, y) => x - y)
    .map((local) => ({ t: local, v: Number((volumeAt(c, local) * duckGainAt(spans, start + local, s)).toFixed(4)), ease: "linear" as const }));
}

/** A ducked clip's curve: the stretches it goes down for, and its settings. */
export interface ClipDuck {
  spans: Span[];
  settings: DuckSettings;
}

/** What the last plan was worked out from: see `duckPlan`. */
let lastPlan: { clips: ResolvedClip[]; speech: Record<string, Span[]> | undefined; key: unknown[]; plan: Map<string, ClipDuck> } | null = null;

/**
 * The curve of every clip with `audio.duck` (by clip id), from the speech of the files (source seconds, by asset id).
 *
 * The last plan is kept and given again (the same map) while what it depends
 * on is the same: which clips are ducked and their settings, where the
 * speaking clips play (start, source in, length, speed) and the speech of
 * their files. So the preview, the timeline's gain line and the inspector
 * share one plan, and a drag that moves no speaking clip (a new resolved
 * timeline on every pointer move) does not work it out again. Read-only for
 * whoever gets it.
 */
export function duckPlan(clips: ResolvedClip[], speech: Record<string, Span[]> | undefined): Map<string, ClipDuck> {
  if (lastPlan && lastPlan.clips === clips && lastPlan.speech === speech) return lastPlan.plan;
  // Everything `duckPlanNow` reads, in order.
  const key: unknown[] = [];
  let any = false;
  for (const c of clips) {
    if (ducking(c.clip)) {
      const d = c.clip.audio.duck!;
      key.push("duck", c.clip.id, d.amount, d.lead, d.release, d.gap);
      any = true;
    }
    if (speaks(c)) key.push("speech", speech?.[c.asset.id], c.srcIn, c.duration, c.speed, c.start);
  }
  if (!any) return new Map();
  const old = lastPlan?.key;
  if (old && old.length === key.length && key.every((v, i) => Object.is(v, old[i]))) {
    lastPlan = { ...lastPlan!, clips, speech };
    return lastPlan.plan;
  }
  lastPlan = { clips, speech, key, plan: duckPlanNow(clips, speech) };
  return lastPlan.plan;
}

function duckPlanNow(clips: ResolvedClip[], speech: Record<string, Span[]> | undefined): Map<string, ClipDuck> {
  const out = new Map<string, ClipDuck>();
  const ducked = clips.filter((c) => ducking(c.clip));
  if (!ducked.length) return out;
  const tl = speechOnTimeline(clips, (id) => speech?.[id]);
  for (const c of ducked) {
    const settings = duckSettings(c.clip.audio.duck);
    out.set(c.clip.id, { spans: duckSpans(tl, settings), settings });
  }
  return out;
}
