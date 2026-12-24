/**
 * A render made in pieces (pure: no Node modules).
 *
 * One ffmpeg run opens every clip of its range at once, each with a decoder and its frames,
 * so the memory of a render grows with the number of clips: 150 short cuts of a 1080p file
 * held 11 GB, 300 never finished (docs/PLAN-PERFORMANCE.md). A long timeline is therefore
 * rendered as pieces, each a range that holds a bounded number of inputs, several at once
 * when the processor has room, and the pieces are joined by stream copy.
 *
 * This file decides where the pieces are cut and when one more may start; the runs
 * themselves are in render.ts.
 */
import { canHaveBackdrop } from "../core/layout.js";
import type { ResolvedClip } from "../core/timeline.js";

const MB = 1024 * 1024;
/**
 * Memory one run holds for an input, whatever its picture (demuxer, decoder threads, queues),
 * and for each pixel of it. From the peaks measured per clip with x264 at CRF 17: 1080p
 * H.264 75 to 95 MB, 4K H.264 170 MB, 4K HDR (tone mapped in 32-bit float) 760 MB.
 */
const INPUT_BYTES = 60 * MB;
const PIXEL_BYTES = 13;
const HDR_PIXEL_BYTES = 85;
/** The short side of a proxy (drafts read proxies, already SDR). */
const PROXY_SHORT_SIDE = 720;

/** Bytes one ffmpeg run is expected to hold for the picture of a clip (0: it opens no picture input). */
export function clipWeight(c: ResolvedClip, o: { proxy?: boolean; cutout?: boolean } = {}): number {
  if (!c.visible || c.source.kind === "audio") return 0;
  let px = Math.max(1, c.source.width * c.source.height);
  if (o.proxy && c.source.kind === "video") {
    const short = Math.min(c.source.width, c.source.height);
    if (short > PROXY_SHORT_SIDE) px *= (PROXY_SHORT_SIDE / short) ** 2;
  }
  const hdr = !o.proxy && !!c.source.hdr;
  const one = INPUT_BYTES + px * (hdr ? HDR_PIXEL_BYTES : PIXEL_BYTES);
  // The blurred backdrop is a second input of the same file; the cutout's mask a grey one.
  const backdrop = c.clip.backdrop && canHaveBackdrop(c.source.kind, c.source.alpha) ? one : 0;
  const matte = o.cutout && c.source.kind === "video" ? INPUT_BYTES + px * 4 : 0;
  return one + backdrop + matte;
}

/** A clip on the piece planner's ruler: frames from the start of the render (fractions allowed). */
export interface PieceClip {
  from: number;
  to: number;
  weight: number;
}

/** Less than this of a frame inside a piece does not count as playing in it. */
const EDGE = 1e-3;

/** The weight of what plays between two frames. */
export function weightBetween(clips: PieceClip[], from: number, to: number): number {
  let sum = 0;
  for (const c of clips) if (c.weight > 0 && c.to > from + EDGE && c.from < to - EDGE) sum += c.weight;
  return sum;
}

export interface PieceLimits {
  /** Bytes a piece may hold (a single moment that needs more still makes a piece). */
  budget: number;
  /** A piece is never shorter than this many frames (the last one aside, which joins its neighbour). */
  min: number;
  /** A piece is not longer than this many frames (pieces run side by side); none: as long as the budget allows. */
  max?: number;
}

/**
 * Where the piece that starts at frame `from` ends (a frame, at most `total`). The longest that
 * fits the budget and `max`, cut where a clip starts or ends when one is near (a clip cut by a
 * piece is opened by both), and never leaving a rest shorter than `min`.
 */
export function nextPieceEnd(clips: PieceClip[], from: number, total: number, o: PieceLimits): number {
  const min = Math.max(1, Math.round(o.min));
  const max = o.max ? Math.max(min, Math.round(o.max)) : undefined;
  // The rest, when it is not much longer than a piece: no short last piece.
  const far = max === undefined || total - from <= max * 1.5 ? total : from + max;
  const ok = (e: number) => e - from >= min && (e === total || total - e >= min) && e <= far;
  const edges = new Set<number>();
  for (const c of clips) {
    if (c.weight <= 0) continue;
    for (const e of [Math.round(c.from), Math.round(c.to)]) if (e > from && e < total && ok(e)) edges.add(e);
  }
  if (ok(far)) edges.add(far);
  const sorted = [...edges].sort((a, b) => a - b);
  if (!sorted.length) return total;
  let best = -1;
  for (const e of sorted) {
    if (weightBetween(clips, from, e) > o.budget) break;
    best = e;
  }
  // Nothing fits: the shortest piece there is (one moment with too many layers cannot be split in time).
  if (best < 0) return sorted[0]!;
  // `far` in the middle of a clip: the last clip edge before it, when that does not make the piece much shorter.
  if (best === far && far !== total) {
    const edge = sorted.filter((e) => e < far).pop();
    if (edge !== undefined && edge - from >= (far - from) / 2) return edge;
  }
  return best;
}

/** Idle cores it takes to start one more piece (every core is the render's: "max"). */
export const FREE_CORES = 0.75;

/**
 * Whether one more piece may start, from the cores every program kept busy in the last
 * readings (the busiest counts) while `running` pieces ran. `limit`: cores the render may
 * use. Strict ("balanced": the computer stays usable): a piece like the ones running has to
 * fit whole under the limit. Otherwise it is enough that most of a core is idle: two pieces
 * sharing 4 cores, one of which alone kept 3 busy, rendered 23% faster than one after the
 * other, and a third added almost nothing.
 */
export function roomForAnother(o: { busy: number[]; running: number; limit: number; strict?: boolean }): boolean {
  if (!o.busy.length || o.running < 1) return false;
  const busy = Math.max(...o.busy);
  if (o.strict) return busy + busy / o.running <= o.limit + 0.25;
  return o.limit - busy >= FREE_CORES;
}

/** Pieces started at once, before anything was measured: one for every four cores the render may use. */
export function piecesToStart(limit: number): number {
  return Math.max(1, Math.floor(limit / 4));
}
