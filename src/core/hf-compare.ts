/**
 * Does a composition still play the same? "Make editable" (unrollTween in
 * src/core/hf-edit.ts) rewrites tweens; before the editor keeps the result it
 * loads both versions and compares what every element looks like at every
 * frame, seeking forward and then backward (GSAP renders differently
 * depending on where it comes from).
 *
 * `sampleFrames` runs inside the composition's page (the editor calls it with
 * an iframe's window; tests pass its source to a browser page), so it is
 * self-contained: no imports, no outer names. No Node modules here.
 */

/** What is drawn of each element at each time: one string per element, per time. */
export type FrameSamples = string[][];

/** Visual CSS of each element at each time (the composition's timelines are sought, as the runtime does). */
export function sampleFrames(w: Window, times: number[]): FrameSamples {
  type Tl = { seek(t: number, suppress?: boolean): unknown };
  const win = w as Window & { __player?: { seek?(t: number): void }; __timelines?: Record<string, Tl | undefined> };
  const PROPS = ["transform", "opacity", "visibility", "display", "width", "height", "left", "top", "clip-path", "filter", "background-color", "color", "mask-image"];
  const els = Array.from(win.document.body.querySelectorAll("*")).filter((e) => !/^(script|style|template)$/i.test(e.tagName));
  // The registered timelines themselves (GSAP renders at once); the runtime's player only when there are none.
  const tls = Object.values(win.__timelines ?? {}).filter((x): x is Tl => !!x && typeof x.seek === "function");
  // CSS animations and transitions run on the clock, not on the timeline: paused and set to the
  // sampled time, so both versions are compared at the same instant however long each took to load.
  const anims = (win.document as Document & { getAnimations?(): Animation[] }).getAnimations?.() ?? [];
  for (const a of anims) a.pause();
  const seek = (t: number) => {
    if (tls.length) for (const tl of tls) tl.seek(t, false);
    else win.__player?.seek?.(t);
    for (const a of anims) a.currentTime = t * 1000;
  };
  return times.map((t) => {
    seek(t);
    return els.map((e) => {
      const cs = win.getComputedStyle(e);
      const own = (e as HTMLElement).style;
      const vars: string[] = [];
      if (own) for (let i = 0; i < own.length; i++) if (own[i].startsWith("--")) vars.push(`${own[i]}=${own.getPropertyValue(own[i]).trim()}`);
      return [...PROPS.map((p) => cs.getPropertyValue(p)), ...vars.sort()].join("|");
    });
  });
}

/** Times to sample: every frame forward, then every frame backward. */
export function sampleTimes(duration: number, fps: number): number[] {
  const n = Math.max(1, Math.round(duration * fps));
  const forward = Array.from({ length: n + 1 }, (_, i) => Math.min(duration, i / fps));
  return [...forward, ...[...forward].reverse()];
}

const NUM = /-?\d*\.?\d+(?:e[-+]?\d+)?/gi;

/** Two samples drawn the same: same text around the numbers, numbers within a hair (rounding). */
function sameSample(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.replace(NUM, "#") !== b.replace(NUM, "#")) return false;
  const na = a.match(NUM) ?? [];
  const nb = b.match(NUM) ?? [];
  return na.every((x, i) => {
    const p = Number(x);
    const q = Number(nb[i]);
    return Math.abs(p - q) <= 0.01 + 1e-4 * Math.max(Math.abs(p), Math.abs(q));
  });
}

export interface FrameDifference {
  /** Index of the sampled time. */
  index: number;
  time: number;
  /** Index of the element (document order). */
  element: number;
  before: string;
  after: string;
}

/** The first frame where the two versions differ, or null when they play the same. */
export function compareFrames(before: FrameSamples, after: FrameSamples, times: number[]): FrameDifference | null {
  for (let i = 0; i < times.length; i++) {
    const a = before[i] ?? [];
    const b = after[i] ?? [];
    if (a.length !== b.length) return { index: i, time: times[i], element: -1, before: String(a.length), after: String(b.length) };
    for (let j = 0; j < a.length; j++) if (!sameSample(a[j], b[j])) return { index: i, time: times[i], element: j, before: a[j], after: b[j] };
  }
  return null;
}
