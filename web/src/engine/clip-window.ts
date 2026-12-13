/**
 * The clips of a resolved timeline by time, so the work done on every frame
 * (video and sound elements, the draw list, hit tests) looks only at the
 * clips around the playhead instead of at the whole project.
 *
 * The timeline is cut in slices of equal length; each slice lists the clips
 * that touch it. Built once per resolved timeline (which is never changed
 * after it is made), read by `around`.
 */
import type { ResolvedClip, ResolvedTimeline } from "../../../src/core/timeline.js";

const MAX_SLICES = 512;
const MIN_SLICE = 2;

export class ClipWindow {
  private readonly slice: number;
  /** Indexes into `clips`, ascending, of the clips touching each slice. */
  private readonly slices: number[][] = [];
  private last: { from: number; to: number; list: ResolvedClip[] } | null = null;

  constructor(private readonly clips: ResolvedClip[]) {
    let end = 0;
    for (const c of clips) if (Number.isFinite(c.end)) end = Math.max(end, c.end);
    this.slice = Math.max(MIN_SLICE, end / MAX_SLICES);
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i]!;
      const a = this.at(c.start);
      const b = this.at(c.end);
      for (let s = a; s <= b; s++) (this.slices[s] ??= []).push(i);
    }
  }

  /** The slice of a time; everything past the last slice counts as the last one. */
  private at(t: number): number {
    return Math.min(MAX_SLICES, Math.max(0, Math.floor(t / this.slice)));
  }

  /**
   * Every clip that plays somewhere in [from, to], in the timeline's own order
   * (bottom layer first), and possibly a few neighbours that do not: callers
   * still check each clip's times. The same array is returned while the
   * playhead stays within the same slices: do not change it.
   */
  around(from: number, to: number): ResolvedClip[] {
    const a = this.at(from);
    const b = this.at(to);
    if (this.last && this.last.from === a && this.last.to === b) return this.last.list;
    let list: ResolvedClip[];
    if (a === b) list = (this.slices[a] ?? []).map((i) => this.clips[i]!);
    else {
      const seen = new Set<number>();
      for (let s = a; s <= b; s++) for (const i of this.slices[s] ?? []) seen.add(i);
      list = [...seen].sort((x, y) => x - y).map((i) => this.clips[i]!);
    }
    this.last = { from: a, to: b, list };
    return list;
  }
}

const windows = new WeakMap<ResolvedTimeline, ClipWindow>();

/** The window of a timeline (made on first use, kept while the timeline lives). */
export function clipWindow(tl: ResolvedTimeline): ClipWindow {
  let w = windows.get(tl);
  if (!w) windows.set(tl, (w = new ClipWindow(tl.clips)));
  return w;
}
