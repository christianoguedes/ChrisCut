import { describe, expect, it } from "vitest";
import {
  MAX_MARKS,
  MAX_TEXT,
  arrowHead,
  clampMarks,
  clampTextSize,
  commit,
  handlesOf,
  hitMark,
  markBox,
  moveMark,
  newDoc,
  redo,
  resizeMark,
  strokeFor,
  topMarkAt,
  undo,
  type BoxMark,
  type Mark,
  type PathMark,
  type TextMark,
} from "../src/core/markup.js";

const size = { width: 1920, height: 1080 };
const arrow: BoxMark = { id: "a", kind: "arrow", color: "#ff4d4d", width: 8, x1: 100, y1: 100, x2: 500, y2: 500 };
const rect: BoxMark = { id: "r", kind: "rect", color: "#ff4d4d", width: 8, x1: 300, y1: 200, x2: 100, y2: 50 };
const pen: PathMark = { id: "p", kind: "pen", color: "#3ddc84", width: 8, points: [[10, 10], [20, 40], [50, 30]] };
const flat: PathMark = { id: "h", kind: "highlight", color: "#ffd23f", width: 8, points: [[100, 300], [400, 300]] };
const text: TextMark = { id: "t", kind: "text", color: "#ffffff", width: 8, x: 100, y: 200, size: 40, text: "logo" };

describe("markup: geometry", () => {
  it("boxes of every kind", () => {
    expect(markBox(arrow)).toEqual({ left: 100, top: 100, right: 500, bottom: 500 });
    expect(markBox(rect)).toEqual({ left: 100, top: 50, right: 300, bottom: 200 });
    expect(markBox(pen)).toEqual({ left: 10, top: 10, right: 50, bottom: 40 });
    expect(markBox(flat)).toEqual({ left: 100, top: 300, right: 400, bottom: 300 });
    const tb = markBox(text);
    expect(tb.left).toBe(100);
    expect(tb.top).toBe(160);
    expect(tb.bottom).toBe(210);
    expect(tb.right).toBeCloseTo(100 + 4 * 40 * 0.56);
    expect(markBox(text, () => 300).right).toBe(400);
  });

  it("handle count per kind", () => {
    expect(handlesOf(arrow).map((h) => h.id)).toEqual(["p1", "p2"]);
    expect(handlesOf({ ...arrow, kind: "line" })).toHaveLength(2);
    expect(handlesOf(text).map((h) => h.id)).toEqual(["se"]);
    expect(handlesOf(rect)).toHaveLength(8);
    expect(handlesOf(pen)).toHaveLength(8);
    expect(handlesOf({ ...rect, kind: "ellipse" })).toHaveLength(8);
  });

  it("hit on a diagonal arrow: near yes, far no (even inside its box)", () => {
    expect(hitMark(arrow, [302, 298], 6)).toBe(true);
    expect(hitMark(arrow, [450, 150], 6)).toBe(false);
  });

  it("topMarkAt picks the later of two overlapping marks", () => {
    const a: Mark = { ...rect, id: "1" };
    const b: Mark = { ...rect, id: "2", x1: 150, y1: 100, x2: 400, y2: 300 };
    expect(topMarkAt([a, b], [200, 150], 4)).toBe(1);
    expect(topMarkAt([a, b], [110, 60], 4)).toBe(0);
    expect(topMarkAt([a, b], [1500, 900], 4)).toBe(-1);
  });

  it("moveMark keeps the size", () => {
    const m = moveMark(rect, 10, -20);
    const b0 = markBox(rect);
    const b1 = markBox(m);
    expect(b1.right - b1.left).toBe(b0.right - b0.left);
    expect(b1.bottom - b1.top).toBe(b0.bottom - b0.top);
    expect(b1.left).toBe(110);
    expect(moveMark(text, 5, 5)).toMatchObject({ x: 105, y: 205, size: 40 });
    expect(moveMark(pen, 1, 1).points[0]).toEqual([11, 11]);
  });

  it("resizeMark: p1 of an arrow, se of a rectangle", () => {
    expect(resizeMark(arrow, "p1", [0, 10])).toMatchObject({ x1: 0, y1: 10, x2: 500, y2: 500 });
    expect(markBox(resizeMark(rect, "se", [600, 400]))).toEqual({ left: 100, top: 50, right: 600, bottom: 400 });
  });

  it("resizeMark: w on a pen stroke scales the points", () => {
    const m = resizeMark(pen, "w", [-30, 0]);
    expect(markBox(m)).toMatchObject({ left: -30, right: 50, top: 10, bottom: 40 });
    expect(m.points[1]).toEqual([-30 + (10 * 80) / 40, 40]);
  });

  it("resizeMark: a flat highlighter does not divide by zero", () => {
    const m = resizeMark(flat, "s", [0, 360]);
    for (const [x, y] of m.points) {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
    }
    expect(m.points.map((p) => p[1])).toEqual([360, 360]);
  });

  it("resizeMark: se on text changes its size, clamped", () => {
    const bigger = resizeMark(text, "se", [0, 160 + 100]);
    expect(bigger.size).toBeCloseTo(80);
    const huge = resizeMark(text, "se", [0, 100000], undefined, size);
    expect(huge.size).toBe(clampTextSize(size, 1e9));
    expect(huge.size).toBeCloseTo(1080 * 0.15);
  });

  it("arrow head wings sit behind the tip", () => {
    const [a, b] = arrowHead(arrow, size);
    expect(a[0]).toBeLessThan(500);
    expect(b[1]).toBeLessThan(500);
    expect(strokeFor(size, 0)).toBeGreaterThanOrEqual(1);
  });
});

describe("markup: history", () => {
  it("commit, undo, redo round trip; a new commit clears redo", () => {
    let d = newDoc();
    d = commit(d, [arrow]);
    d = commit(d, [arrow, rect]);
    d = undo(d);
    expect(d.marks).toEqual([arrow]);
    d = undo(d);
    expect(d.marks).toEqual([]);
    expect(undo(d)).toBe(d);
    d = redo(d);
    expect(d.marks).toEqual([arrow]);
    d = commit(d, [arrow, text]);
    expect(d.future).toEqual([]);
    expect(redo(d)).toBe(d);
  });
});

describe("markup: validation", () => {
  it("accepts good marks", () => {
    expect(clampMarks([arrow, rect, pen, flat, text])).toHaveLength(5);
  });
  it("refuses a bad colour, a NaN, a long text, too many marks", () => {
    expect(clampMarks([{ ...arrow, color: "red" }])).toBeNull();
    expect(clampMarks([{ ...arrow, x1: Number.NaN }])).toBeNull();
    expect(clampMarks([{ ...text, text: "x".repeat(MAX_TEXT + 1) }])).toBeNull();
    expect(clampMarks(Array.from({ length: MAX_MARKS + 1 }, (_, i) => ({ ...arrow, id: `a${i}` })))).toBeNull();
    expect(clampMarks([{ ...arrow, kind: "star" }])).toBeNull();
  });
});
