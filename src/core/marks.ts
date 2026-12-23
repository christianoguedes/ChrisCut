/**
 * The marked range (In and Out, `project.editor.in` / `.out`): the rules of its two marks.
 * Pure: no Node, no DOM. The timeline, the render dialog, Edit with AI and the server's
 * `<editor>` block share them.
 */

export interface Marks {
  in?: number;
  out?: number;
}

/** Milliseconds, the precision marks are stored with. */
const ms = (t: number): number => Math.round(t * 1000) / 1000;
/** On a frame, then milliseconds. */
const onFrame = (t: number, fps: number): number => ms(Math.round(t * fps) / fps);
const time = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? ms(v) : undefined);

/** Only the marks that are set (no `undefined` keys). */
const marksOf = (i: number | undefined, o: number | undefined): Marks => ({ ...(i !== undefined ? { in: i } : {}), ...(o !== undefined ? { out: o } : {}) });

/**
 * Marks as they may be stored or sent: finite numbers ≥ 0 (anything else is dropped), in
 * milliseconds, inside the edit when `duration` is given, and the In before the Out (else the
 * Out is dropped). Takes anything: the server gets them from the page.
 */
export function cleanMarks(m: unknown, duration?: number): Marks {
  const o = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
  let a = time(o.in);
  let b = time(o.out);
  if (duration !== undefined) {
    // An In at or past the end names nothing; an Out past it is the end.
    if (a !== undefined && a >= duration) a = undefined;
    if (b !== undefined) b = Math.min(b, ms(duration));
  }
  if (a !== undefined && b !== undefined && b <= a) b = undefined;
  return marksOf(a, b);
}

/** I or O pressed at `t`: that mark moves there; the other one is dropped when they would cross. */
export function markAt(m: Marks, which: "in" | "out", t: number): Marks {
  const at = ms(t);
  if (which === "in") return marksOf(at, m.out !== undefined && m.out > at ? m.out : undefined);
  return marksOf(m.in !== undefined && m.in < at ? m.in : undefined, at);
}

/**
 * An ear pulled from the playhead at `anchor` to `t`. The left ear ("in") makes [t, anchor], the
 * right ear ("out") makes [anchor, t]; `t` is put on a frame and inside [0, duration]. Null when
 * the pull went the wrong way or the range is shorter than one frame.
 */
export function earRange(side: "in" | "out", anchor: number, t: number, fps: number, duration: number): Marks | null {
  const at = Math.min(ms(duration), Math.max(0, onFrame(t, fps)));
  const a = ms(anchor);
  const [start, end] = side === "in" ? [at, a] : [a, at];
  return end - start < 1 / fps - 2e-3 ? null : { in: start, out: end };
}

/** A bracket dragged to `t`: only that mark moves, on a frame, never closer than one frame to the other one, inside [0, duration]. */
export function moveMark(m: Marks, which: "in" | "out", t: number, fps: number, duration: number): Marks {
  const frame = 1 / fps;
  let at = Math.min(ms(duration), Math.max(0, onFrame(t, fps)));
  if (which === "in" && m.out !== undefined) at = Math.max(0, Math.min(at, ms(m.out - frame)));
  if (which === "out" && m.in !== undefined) at = Math.min(ms(duration), Math.max(at, ms(m.in + frame)));
  return which === "in" ? marksOf(at, m.out) : marksOf(m.in, at);
}

/** The part these marks name (undefined: nothing marked). One mark alone: from the start, or to the end. */
export function marksRange(m: Marks, duration: number): { start: number; end: number } | undefined {
  if (m.in === undefined && m.out === undefined) return undefined;
  const start = m.in ?? 0;
  const end = m.out ?? duration;
  return end > start ? { start, end } : undefined;
}
