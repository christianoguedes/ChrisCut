/** The steps of J / K / L in the preview (web/src/engine/shuttle.ts). */
import { describe, expect, it } from "vitest";
import { MAX_PREVIEW_RATE, PREVIEW_RATES, SHUTTLE_LADDER, shuttleStep } from "../web/src/engine/shuttle.js";

/** `n` presses of L (1) or J (−1) from `from`: the steps gone through. */
const press = (from: number, dir: 1 | -1, n: number): number[] => {
  const out: number[] = [];
  for (let i = 0, v = from; i < n; i++) out.push((v = shuttleStep(v, dir)));
  return out;
};

describe("the shuttle's ladder", () => {
  it("L from pause plays at 1×", () => expect(shuttleStep(0, 1)).toBe(1));
  it("L climbs to 4× and stays there", () => expect(press(0, 1, 7)).toEqual([1, 1.5, 2, 2.5, 3, 4, 4]));
  it("J goes one step slower, through pause, then backwards", () => expect(press(4, -1, 10)).toEqual([3, 2.5, 2, 1.5, 1, 0, -1, -2, -4, -4]));
  it("L from backwards comes back through pause", () => expect(press(-2, 1, 2)).toEqual([-1, 0]));
  it("a speed off the ladder steps from the nearest one", () => expect(shuttleStep(1.2, 1)).toBe(1.5));
  it("the menu's speeds are the ladder's forward steps", () => {
    expect(PREVIEW_RATES).toEqual(SHUTTLE_LADDER.filter((v) => v > 0));
    expect(MAX_PREVIEW_RATE).toBe(Math.max(...PREVIEW_RATES));
  });
});
