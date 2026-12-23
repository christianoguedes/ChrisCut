/**
 * The steps of the preview's J / K / L (pure: no DOM, no imports).
 * The speeds are the preview's only: never saved, and every stop goes back to 1×.
 */

/** The speeds the preview plays forward at (L steps through them). */
export const PREVIEW_RATES: readonly number[] = [1, 1.5, 2, 2.5, 3, 4];
export const MAX_PREVIEW_RATE = 4;
/**
 * J … K … L as one ladder. Negative: backwards (played by seeking, silent). 0: paused.
 * L goes one step right, J one step left, and both stop at the ends.
 */
export const SHUTTLE_LADDER: readonly number[] = [-4, -2, -1, 0, 1, 1.5, 2, 2.5, 3, 4];

/** The step after `cur` in direction `dir`. A value that is not on the ladder starts from the nearest step. */
export function shuttleStep(cur: number, dir: 1 | -1): number {
  let i = SHUTTLE_LADDER.indexOf(cur);
  if (i < 0) i = SHUTTLE_LADDER.reduce((best, v, k) => (Math.abs(v - cur) < Math.abs(SHUTTLE_LADDER[best]! - cur) ? k : best), 0);
  return SHUTTLE_LADDER[Math.min(SHUTTLE_LADDER.length - 1, Math.max(0, i + dir))]!;
}
