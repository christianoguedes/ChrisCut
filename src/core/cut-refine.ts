/**
 * Cuts that respect the sound (docs/PLAN-AUDIO-CUTS.md). The words say *what*
 * is removed; this file decides *exactly where* each cut lands: the quietest
 * allowed point near the time the word times give, on the grid the cut must
 * land on (the timeline's frames, or 5 ms for a new clip's start).
 *
 * Deterministic: the same envelope and request always give the same answer
 * (explicit tie rules, no iteration-order dependence). With no envelope the
 * answer is the grid time nearest to the wanted one: today's behaviour.
 *
 * Pure (no Node): the browser's Text screen cuts with it too.
 */
import { clipSpeed, type Clip, type Project } from "../schema/project.js";
import { envelopeDuration, maxDb, type AudioEnvelope } from "./audio-envelope.js";
import { lengthOf, type Sources } from "./edit.js";

export type SeamQuality = "clean" | "soft" | "hard" | "unknown";

/** Seconds of kept sound next to the cut that are examined (more than the 12 ms seam fade: a syllable's tail lasts longer). */
export const LISTEN = 0.03;
/** dB of penalty per second away from `wanted`. */
export const DIST_COST = 30;
/** Heard level at most this many dB over the noise floor: "clean". */
export const CLEAN_DB = 6;
/** "soft": heard level at most max(SOFT_MIN_DB, SOFT_SHARE × (speech − floor)) dB over the floor. */
export const SOFT_SHARE = 0.35;
export const SOFT_MIN_DB = 12;
/** Speech under this many dB over the floor (music under the voice, heavy noise): the envelope says nothing useful. */
export const MIN_RANGE = 10;
/** ASR word times are off by about this much; a cut may go this far into a word's reported time. */
export const WORD_SLACK = 0.04;
/** A cut never moves more than this from the wanted point. */
export const MAX_REACH = 0.3;

export interface EdgeRequest {
  /** "out": the kept sound ends here (what is before plays). "in": the kept sound starts here (what is after plays). */
  side: "in" | "out";
  /** The time today's formulas give (source seconds). The answer when nothing better exists. */
  wanted: number;
  /** The cut may not go outside [lo, hi] (source seconds). */
  lo: number;
  hi: number;
  /** Allowed times are origin + k × step (k integer). */
  grid: { origin: number; step: number };
}

export interface EdgeResult {
  time: number;
  quality: SeamQuality;
  /** Loudness heard at the cut, dB above the file's noise floor (0 = as quiet as the room). */
  level: number;
  /** time − wanted, seconds. */
  moved: number;
}

/** A word's span in source seconds. */
export interface WordSpan {
  start: number;
  end: number;
}

const EPS = 1e-9;

/** The grid time nearest to `t` (ties: the earlier one). */
export function nearestOnGrid(t: number, grid: { origin: number; step: number }): number {
  const k = Math.round((t - grid.origin) / grid.step - 1e-9);
  return grid.origin + k * grid.step;
}

/**
 * The source times where a clip's cut lands on a whole frame of the timeline
 * (what `cutSource` snaps to): `toTimeline(t)` is k / fps.
 */
export function clipGrid(c: Pick<Clip, "start" | "in" | "speed">, fps: number): { origin: number; step: number } {
  const sp = clipSpeed(c as Clip);
  return { origin: c.in - c.start * sp, step: sp / fps };
}

/** The level heard next to a cut at `g`, dB over the floor (≥ 0): only the kept side is ever played. */
export function heardAt(env: AudioEnvelope, side: "in" | "out", g: number): number {
  const db = side === "out" ? maxDb(env, g - LISTEN, g) : maxDb(env, g, g + LISTEN);
  return Math.max(0, db - env.floor);
}

/** Whether the envelope can tell speech from the room. */
export const envelopeUseful = (env: AudioEnvelope | undefined): env is AudioEnvelope => !!env && env.speech - env.floor >= MIN_RANGE;

/** Quality of a cut heard at `level` dB over the floor. */
export function qualityOf(env: AudioEnvelope, level: number): SeamQuality {
  if (level <= CLEAN_DB) return "clean";
  if (level <= Math.max(SOFT_MIN_DB, SOFT_SHARE * (env.speech - env.floor))) return "soft";
  return "hard";
}

/** Which time in [lo, hi], on the grid, is best for the sound. */
export function refineEdge(env: AudioEnvelope | undefined, r: EdgeRequest): EdgeResult {
  const snap = nearestOnGrid(r.wanted, r.grid);
  if (!envelopeUseful(env)) return { time: snap, quality: "unknown", level: 0, moved: snap - r.wanted };
  const k0 = Math.ceil((r.lo - r.grid.origin) / r.grid.step - 1e-6);
  const k1 = Math.floor((r.hi - r.grid.origin) / r.grid.step + 1e-6);
  const candidates: number[] = [];
  for (let k = k0; k <= k1 && candidates.length < 2000; k++) candidates.push(r.grid.origin + k * r.grid.step);
  if (!candidates.length) candidates.push(snap);
  let best: { g: number; cost: number; heard: number } | undefined;
  for (const g of candidates) {
    const heard = heardAt(env, r.side, g);
    const cost = heard + DIST_COST * Math.abs(g - r.wanted);
    if (!best) {
      best = { g, cost, heard };
      continue;
    }
    const d = cost - best.cost;
    if (d < -0.01) best = { g, cost, heard };
    else if (Math.abs(d) <= 0.01) {
      // Tie: nearer to wanted; still tied, the earlier one (candidates go up, so keep the first).
      const dg = Math.abs(g - r.wanted) - Math.abs(best.g - r.wanted);
      if (dg < -EPS) best = { g, cost, heard };
    }
  }
  return { time: best!.g, quality: qualityOf(env, best!.heard), level: best!.heard, moved: best!.g - r.wanted };
}

const mid = (w: WordSpan) => (w.start + w.end) / 2;

/** How a cut at `t` sounds, without moving it (keeps `was`' quality when the envelope cannot tell). */
function measureAt(env: AudioEnvelope | undefined, side: "in" | "out", t: number, was: EdgeResult): EdgeResult {
  if (!envelopeUseful(env)) return { ...was, time: t, moved: 0 };
  const level = heardAt(env, side, t);
  return { time: t, quality: qualityOf(env, level), level, moved: 0 };
}

/**
 * Limits of a cut between kept sound and removed sound.
 * - "out" (the kept word `kept` ends, then the removed `removed` starts): the
 *   cut never passes the kept word's middle nor eats more than WORD_SLACK of
 *   it, and may go WORD_SLACK into the removed word (its reported start is
 *   often early).
 * - "in" (the removed `removed`, then the kept word `kept`): a consonant's
 *   attack is quiet and comes before the reported start, so the cut may go
 *   earlier but hardly later (WORD_SLACK / 2).
 * `kept`/`removed` undefined: nothing on that side (a pause, the clip's edge).
 * Never more than MAX_REACH from `wanted`. Bad timestamps (lo > hi): both are `wanted`.
 */
export function edgeLimits(side: "in" | "out", wanted: number, kept?: WordSpan, removed?: WordSpan): { lo: number; hi: number } {
  let lo: number;
  let hi: number;
  if (side === "out") {
    lo = Math.max(wanted - MAX_REACH, kept ? Math.max(mid(kept), kept.end - WORD_SLACK) : -Infinity);
    hi = Math.min(wanted + MAX_REACH, removed ? Math.min(mid(removed), removed.start + WORD_SLACK) : Infinity);
  } else {
    lo = Math.max(wanted - MAX_REACH, removed ? Math.max(mid(removed), removed.end - WORD_SLACK) : -Infinity);
    hi = Math.min(wanted + MAX_REACH, kept ? Math.min(mid(kept), kept.start + WORD_SLACK / 2) : Infinity);
  }
  if (lo > hi) return { lo: wanted, hi: wanted };
  return { lo, hi };
}

/**
 * Refines a cut that removes source range [from, to): `from` is an "out" edge
 * (the kept sound before it ends there), `to` an "in" edge. Each side gives
 * the kept and removed words next to it (undefined: none, e.g. a pause run)
 * and `fixed` marks an edge that must not move (the clip's own edge).
 * When the two refined edges cross, both fall back to the wanted times.
 */
export function refineRange(
  env: AudioEnvelope | undefined,
  grid: { origin: number; step: number },
  out: { wanted: number; kept?: WordSpan; removed?: WordSpan; fixed?: boolean },
  inn: { wanted: number; kept?: WordSpan; removed?: WordSpan; fixed?: boolean },
  bounds: { lo: number; hi: number },
): { from: number; to: number; seamOut?: EdgeResult; seamIn?: EdgeResult } {
  const edge = (side: "in" | "out", e: typeof out): EdgeResult | undefined => {
    if (e.fixed) return undefined;
    const l = edgeLimits(side, e.wanted, e.kept, e.removed);
    return refineEdge(env, { side, wanted: e.wanted, lo: Math.max(bounds.lo, l.lo), hi: Math.min(bounds.hi, l.hi), grid });
  };
  const seamOut = edge("out", out);
  const seamIn = edge("in", inn);
  let from = seamOut ? seamOut.time : out.wanted;
  let to = seamIn ? seamIn.time : inn.wanted;
  from = Math.max(bounds.lo, from);
  to = Math.min(bounds.hi, to);
  // The two edges crossed (bad word times): the wanted range, measured where it is.
  if (to - from <= EPS && inn.wanted - out.wanted > EPS) return { from: out.wanted, to: inn.wanted, seamOut: seamOut && measureAt(env, "out", out.wanted, seamOut), seamIn: seamIn && measureAt(env, "in", inn.wanted, seamIn) };
  return { from, to, seamOut, seamIn };
}

/** The words on each side of source time t, by their middles (words in time order). */
export function wordsAround(words: readonly WordSpan[], t: number): { before?: WordSpan; after?: WordSpan } {
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (mid(words[m]!) < t) lo = m + 1;
    else hi = m;
  }
  return { before: words[lo - 1], after: words[lo] };
}

/**
 * Refines the removal of source range [from, to) of a clip when the words come
 * from a transcript rather than script tokens (passages, a cut by time): the
 * kept and removed words of each edge are found by time. `fixedFrom` /
 * `fixedTo`: that edge is the clip's own and does not move.
 */
export function refineByWords(
  env: AudioEnvelope | undefined,
  grid: { origin: number; step: number },
  words: readonly WordSpan[],
  from: number,
  to: number,
  bounds: { lo: number; hi: number },
  o: { fixedFrom?: boolean; fixedTo?: boolean } = {},
): { from: number; to: number; seamOut?: EdgeResult; seamIn?: EdgeResult } {
  const a = wordsAround(words, from);
  const b = wordsAround(words, to);
  return refineRange(
    env,
    grid,
    { wanted: from, kept: a.before, removed: a.after && mid(a.after) < to ? a.after : undefined, fixed: o.fixedFrom },
    { wanted: to, kept: b.after, removed: b.before && mid(b.before) > from ? b.before : undefined, fixed: o.fixedTo },
    bounds,
  );
}

// ------------------------------------------------------------------ what the assistant is told

const RANK: Record<SeamQuality, number> = { unknown: 0, clean: 1, soft: 2, hard: 3 };
/** The worse of two qualities ("unknown" only when both are). */
export const worse = (a: SeamQuality, b: SeamQuality): SeamQuality => (RANK[a] >= RANK[b] ? a : b);

const joins = new WeakMap<readonly WordSpan[], { env: AudioEnvelope | undefined; q: SeamQuality[] }>();

/**
 * For each join between word i and word i+1 of a transcript: how cleanly a cut
 * there can sound, at best (the worse of cutting out after word i and cutting
 * in before word i+1, each placed by `refineEdge` on a 30 fps grid). Cached
 * per words array and envelope.
 */
export function joinQualities(words: readonly WordSpan[], env: AudioEnvelope | undefined): SeamQuality[] {
  const c = joins.get(words);
  if (c && c.env === env) return c.q;
  const q: SeamQuality[] = [];
  const grid = { origin: 0, step: 1 / 30 };
  for (let i = 0; i + 1 < words.length; i++) {
    if (!envelopeUseful(env)) {
      q.push("unknown");
      continue;
    }
    const a = words[i]!;
    const b = words[i + 1]!;
    const wanted = Math.max(a.end, Math.min(b.start, (a.end + b.start) / 2));
    const out = refineEdge(env, { side: "out", wanted, ...edgeLimits("out", wanted, a, b), grid });
    const inn = refineEdge(env, { side: "in", wanted, ...edgeLimits("in", wanted, b, a), grid });
    q.push(worse(out.quality, inn.quality));
  }
  joins.set(words, { env, q });
  return q;
}

/**
 * The nearest range that contains [from, to] (indices of a list) and whose two
 * limits are good places to cut, looking at most `maxWords` items outward on
 * each side. `joinAfter(i)`: how a cut between item i and item i+1 sounds
 * (before the first item and after the last: always fine). Undefined when the
 * range is already good on both sides, or no such range is near.
 */
export function widenToClean(
  count: number,
  from: number,
  to: number,
  joinAfter: (i: number) => SeamQuality,
  maxWords = 4,
): { from: number; to: number } | undefined {
  const ok = (q: SeamQuality) => q === "clean" || q === "soft" || q === "unknown";
  const leftOk = (f: number) => f <= 0 || ok(joinAfter(f - 1));
  const rightOk = (e: number) => e >= count - 1 || ok(joinAfter(e));
  let left: number | undefined;
  for (let d = 0; d <= maxWords && from - d >= 0; d++) {
    if (leftOk(from - d)) {
      left = from - d;
      break;
    }
  }
  let right: number | undefined;
  for (let d = 0; d <= maxWords && to + d <= count - 1; d++) {
    if (rightOk(to + d)) {
      right = to + d;
      break;
    }
  }
  if (left === undefined || right === undefined || (left === from && right === to)) return undefined;
  return { from: left, to: right };
}

/** A clip edge the change made: where its sound starts (in) or ends (out), and how it sounds. */
export interface AuditedSeam {
  clip: string;
  side: "in" | "out";
  /** Timeline seconds. */
  at: number;
  quality: SeamQuality;
}

/**
 * The seams a change created on clips that speak (their file has an envelope
 * in `envelopes`), with how each sounds: measured where it is, never moved.
 * An edge is (file, side, source time to the millisecond): one that already
 * existed before the change (on any clip id: splitting renames clips) is left
 * out, as are the two sides of a continuous join (a split with nothing
 * removed) and the file's own start and end. Muted clips and tracks are left out.
 */
export function auditSeams(prev: Project, next: Project, sources: Sources, envelopes: Map<string, AudioEnvelope | undefined>): AuditedSeam[] {
  type Edge = { clip: Clip; side: "in" | "out"; src: number; at: number; track: string };
  const edgesOf = (p: Project): Edge[] => {
    const muted = new Set(p.tracks.filter((tr) => tr.muted).map((tr) => tr.id));
    const out: Edge[] = [];
    for (const c of p.clips) {
      if (c.audio.muted || muted.has(c.track) || !envelopeUseful(envelopes.get(c.asset))) continue;
      const len = lengthOf(c, sources, p.assets);
      if (len <= 0) continue;
      const sp = clipSpeed(c);
      out.push({ clip: c, side: "in", src: c.in, at: c.start, track: c.track });
      out.push({ clip: c, side: "out", src: c.in + len * sp, at: c.start + len, track: c.track });
    }
    return out;
  };
  const key = (e: Edge) => `${e.clip.asset}|${e.side}|${Math.round(e.src * 1000)}`;
  const before = new Set(edgesOf(prev).map(key));
  const all = edgesOf(next);
  // Continuous joins: an out edge and an in edge of the same file, track, source time and timeline time.
  const joined = new Set<Edge>();
  for (const a of all) {
    if (a.side !== "out") continue;
    for (const b of all) {
      if (b.side === "in" && b.clip.asset === a.clip.asset && b.track === a.track && Math.abs(b.src - a.src) < 1e-3 && Math.abs(b.at - a.at) < 1e-3 && clipSpeed(b.clip) === clipSpeed(a.clip)) {
        joined.add(a);
        joined.add(b);
      }
    }
  }
  const out: AuditedSeam[] = [];
  for (const e of all) {
    if (joined.has(e) || before.has(key(e))) continue;
    const env = envelopes.get(e.clip.asset)!;
    const end = envelopeDuration(env);
    if (e.src <= 1e-3 || e.src >= end - 1e-3) continue;
    const level = heardAt(env, e.side, e.src);
    out.push({ clip: e.clip.id, side: e.side, at: Math.round(e.at * 1000) / 1000, quality: qualityOf(env, level) });
  }
  return out;
}
