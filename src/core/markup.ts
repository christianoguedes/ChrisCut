/**
 * Frame markup: the marks a person draws on a picture for the assistant
 * (docs/PLAN-FRAME-MARKUP.md). Marks are objects, not paint: each one can be
 * selected, moved, resized, recoloured and deleted until the picture is sent.
 *
 * All coordinates are pixels of the picture (its natural size), origin
 * top-left. Pure: no Node, no DOM. Shared by the page (the editor window) and
 * the server (validation, the `<frame-marks>` block).
 */
import { z } from "zod";
import { folderName } from "./folder-names.js";
import type { Locale } from "../i18n/index.js";

export type MarkKind = "arrow" | "line" | "rect" | "ellipse" | "pen" | "highlight" | "text";

interface MarkBase {
  id: string;
  kind: MarkKind;
  color: string;
  /** Stroke width in picture pixels. */
  width: number;
}
export interface BoxMark extends MarkBase {
  kind: "arrow" | "line" | "rect" | "ellipse";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}
export interface PathMark extends MarkBase {
  kind: "pen" | "highlight";
  points: [number, number][];
}
/** `x`,`y` = the start of the text's baseline; `size` = font size in picture pixels. */
export interface TextMark extends MarkBase {
  kind: "text";
  x: number;
  y: number;
  size: number;
  text: string;
}
export type Mark = BoxMark | PathMark | TextMark;

export interface Size {
  width: number;
  height: number;
}
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export type HandleId = "p1" | "p2" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type Point = [number, number];
/** Width of a text in pixels at a font size (the page measures with a canvas; without it, an estimate). */
export type Measure = (text: string, size: number) => number;

export const MARK_COLORS = ["#ff4d4d", "#ffd23f", "#3ddc84", "#4da3ff", "#ffffff"] as const;
/** English names of the palette, for the model. */
export const MARK_COLOR_NAMES: Record<string, string> = {
  "#ff4d4d": "red",
  "#ffd23f": "yellow",
  "#3ddc84": "green",
  "#4da3ff": "blue",
  "#ffffff": "white",
};
/** Stroke widths: fractions of the picture's shorter side. */
export const MARK_WIDTHS = [0.004, 0.008, 0.016] as const;
/** A highlighter draws at this many times its width, at this opacity, with flat ends. */
export const HIGHLIGHT_SCALE = 5;
export const HIGHLIGHT_ALPHA = 0.4;
/** Text size: default, step and limits as fractions of the shorter side. */
export const TEXT_SIZE = 0.04;
export const TEXT_STEP = 0.005;
export const TEXT_MIN = 0.015;
export const TEXT_MAX = 0.15;
export const MAX_MARKS = 200;
export const MAX_TEXT = 200;
export const MAX_POINTS = 2000;

const short = (size: Size) => Math.max(1, Math.min(size.width, size.height));

/** Stroke width in pixels of palette entry `i` on a picture of `size`. */
export function strokeFor(size: Size, i: number): number {
  const f = MARK_WIDTHS[Math.max(0, Math.min(MARK_WIDTHS.length - 1, i))];
  return Math.max(1, Math.round(short(size) * f * 10) / 10);
}

/** The palette entry closest to a stroke width (for the toolbar). */
export function widthIndexOf(size: Size, width: number): number {
  let best = 0;
  for (let i = 1; i < MARK_WIDTHS.length; i++) if (Math.abs(strokeFor(size, i) - width) < Math.abs(strokeFor(size, best) - width)) best = i;
  return best;
}

export function defaultTextSize(size: Size): number {
  return Math.round(short(size) * TEXT_SIZE);
}

/** A text size clamped to the limits, in pixels. */
export function clampTextSize(size: Size, px: number): number {
  const s = short(size);
  return Math.round(Math.max(s * TEXT_MIN, Math.min(s * TEXT_MAX, px)) * 10) / 10;
}

/** One A− / A+ step (`dir` = −1 or +1). */
export function stepTextSize(size: Size, px: number, dir: number): number {
  return clampTextSize(size, px + dir * short(size) * TEXT_STEP);
}

const estimate: Measure = (text, size) => text.length * size * 0.56;

export const isLineKind = (k: MarkKind): boolean => k === "arrow" || k === "line";
export const isPathMark = (m: Mark): m is PathMark => m.kind === "pen" || m.kind === "highlight";
export const isBoxMark = (m: Mark): m is BoxMark => m.kind === "arrow" || m.kind === "line" || m.kind === "rect" || m.kind === "ellipse";

/** Bounding box of a mark (its geometry, without the stroke). */
export function markBox(m: Mark, measure: Measure = estimate): Box {
  if (m.kind === "text") {
    return { left: m.x, top: m.y - m.size, right: m.x + Math.max(m.size, measure(m.text, m.size)), bottom: m.y + 0.25 * m.size };
  }
  if (isPathMark(m)) {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const [x, y] of m.points) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
    if (!m.points.length) return { left: 0, top: 0, right: 0, bottom: 0 };
    return { left, top, right, bottom };
  }
  return { left: Math.min(m.x1, m.x2), top: Math.min(m.y1, m.y2), right: Math.max(m.x1, m.x2), bottom: Math.max(m.y1, m.y2) };
}

export function boxCenter(b: Box): Point {
  return [(b.left + b.right) / 2, (b.top + b.bottom) / 2];
}

/** The handles of a mark: both ends of an arrow or line, one corner of a text, eight for the rest. */
export function handlesOf(m: Mark, measure?: Measure): { id: HandleId; x: number; y: number }[] {
  if (m.kind === "arrow" || m.kind === "line") {
    return [
      { id: "p1", x: m.x1, y: m.y1 },
      { id: "p2", x: m.x2, y: m.y2 },
    ];
  }
  const b = markBox(m, measure);
  if (m.kind === "text") return [{ id: "se", x: b.right, y: b.bottom }];
  const mx = (b.left + b.right) / 2;
  const my = (b.top + b.bottom) / 2;
  return [
    { id: "nw", x: b.left, y: b.top },
    { id: "n", x: mx, y: b.top },
    { id: "ne", x: b.right, y: b.top },
    { id: "e", x: b.right, y: my },
    { id: "se", x: b.right, y: b.bottom },
    { id: "s", x: mx, y: b.bottom },
    { id: "sw", x: b.left, y: b.bottom },
    { id: "w", x: b.left, y: my },
  ];
}

function segDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Is `p` on the mark (within `tol` pixels)? */
export function hitMark(m: Mark, p: Point, tol: number, measure?: Measure): boolean {
  if (m.kind === "arrow" || m.kind === "line") return segDistance(p, [m.x1, m.y1], [m.x2, m.y2]) <= tol + m.width / 2;
  const b = markBox(m, measure);
  return p[0] >= b.left - tol && p[0] <= b.right + tol && p[1] >= b.top - tol && p[1] <= b.bottom + tol;
}

/** Index of the mark drawn on top under `p`, or −1. */
export function topMarkAt(marks: Mark[], p: Point, tol: number, measure?: Measure): number {
  for (let i = marks.length - 1; i >= 0; i--) if (hitMark(marks[i], p, tol, measure)) return i;
  return -1;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export function moveMark<M extends Mark>(m: M, dx: number, dy: number): M {
  if (m.kind === "text") return { ...m, x: r1(m.x + dx), y: r1(m.y + dy) };
  if (isPathMark(m)) return { ...m, points: m.points.map(([x, y]) => [r1(x + dx), r1(y + dy)] as Point) };
  const b = m as BoxMark;
  return { ...m, x1: r1(b.x1 + dx), y1: r1(b.y1 + dy), x2: r1(b.x2 + dx), y2: r1(b.y2 + dy) };
}

/**
 * The mark with one handle dragged to `p`. `limits` (the picture's size)
 * clamps a text's size; without it the size is only kept positive.
 */
export function resizeMark<M extends Mark>(m: M, handle: HandleId, p: Point, measure?: Measure, limits?: Size): M {
  if (m.kind === "arrow" || m.kind === "line") {
    if (handle === "p1") return { ...m, x1: r1(p[0]), y1: r1(p[1]) };
    if (handle === "p2") return { ...m, x2: r1(p[0]), y2: r1(p[1]) };
    return m;
  }
  const b = markBox(m, measure);
  if (m.kind === "text") {
    const k = Math.max(0.1, (p[1] - b.top) / Math.max(1e-6, b.bottom - b.top));
    const want = m.size * k;
    return { ...m, size: limits ? clampTextSize(limits, want) : Math.max(1, r1(want)) };
  }
  const nb = { ...b };
  if (handle.includes("w")) nb.left = p[0];
  if (handle.includes("e")) nb.right = p[0];
  if (handle.includes("n")) nb.top = p[1];
  if (handle.includes("s")) nb.bottom = p[1];
  if (isPathMark(m)) {
    const ow = b.right - b.left;
    const oh = b.bottom - b.top;
    // A side shorter than 1 px is moved with the dragged edge, not scaled.
    const shiftX = handle.includes("e") ? nb.right - b.right : nb.left - b.left;
    const shiftY = handle.includes("s") ? nb.bottom - b.bottom : nb.top - b.top;
    const mapX = (x: number) => (ow < 1 ? x + shiftX : nb.left + ((x - b.left) * (nb.right - nb.left)) / ow);
    const mapY = (y: number) => (oh < 1 ? y + shiftY : nb.top + ((y - b.top) * (nb.bottom - nb.top)) / oh);
    return { ...m, points: m.points.map(([x, y]) => [r1(mapX(x)), r1(mapY(y))] as Point) };
  }
  return { ...m, x1: r1(nb.left), y1: r1(nb.top), x2: r1(nb.right), y2: r1(nb.bottom) };
}

/** The two wing points of an arrow's head, at its tip (x2, y2). */
export function arrowHead(m: BoxMark, size: Size): [Point, Point] {
  const len = Math.max(3 * m.width, 0.015 * short(size));
  const a = Math.atan2(m.y2 - m.y1, m.x2 - m.x1);
  const wing = (d: number): Point => [m.x2 + len * Math.cos(a + d), m.y2 + len * Math.sin(a + d)];
  const w = (150 * Math.PI) / 180;
  return [wing(w), wing(-w)];
}

/** A pen stroke thinned (every second point dropped) until it fits `MAX_POINTS`. */
export function thinPoints(points: Point[]): Point[] {
  let out = points;
  while (out.length > MAX_POINTS) out = out.filter((_, i) => i % 2 === 0 || i === out.length - 1);
  return out;
}

// ------------------------------------------------------------ validation

const num = z.number().finite();
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const base = { id: z.string().min(1).max(64), color, width: num.positive().max(10000) };
const BoxMarkSchema = z.object({ ...base, kind: z.enum(["arrow", "line", "rect", "ellipse"]), x1: num, y1: num, x2: num, y2: num });
const PathMarkSchema = z.object({ ...base, kind: z.enum(["pen", "highlight"]), points: z.array(z.tuple([num, num])).min(1).max(MAX_POINTS) });
const TextMarkSchema = z.object({ ...base, kind: z.literal("text"), x: num, y: num, size: num.positive().max(10000), text: z.string().min(1).max(MAX_TEXT) });
export const MarkSchema = z.union([BoxMarkSchema, PathMarkSchema, TextMarkSchema]);
export const MarksSchema = z.array(MarkSchema).max(MAX_MARKS);
export const SizeSchema = z.object({ width: num.positive().max(100000), height: num.positive().max(100000) });

/** What the page sent, validated: the marks, or null when anything is wrong. */
export function clampMarks(input: unknown): Mark[] | null {
  const r = MarksSchema.safeParse(input);
  return r.success ? (r.data as Mark[]) : null;
}

// --------------------------------------------------------------- history

export interface MarkupDoc {
  marks: Mark[];
  past: Mark[][];
  future: Mark[][];
}

export function newDoc(marks: Mark[] = []): MarkupDoc {
  return { marks, past: [], future: [] };
}

/** One finished gesture: the new marks become current, the old ones one undo step. */
export function commit(doc: MarkupDoc, marks: Mark[]): MarkupDoc {
  if (marks === doc.marks) return doc;
  return { marks, past: [...doc.past, doc.marks].slice(-500), future: [] };
}

export function undo(doc: MarkupDoc): MarkupDoc {
  if (!doc.past.length) return doc;
  return { marks: doc.past[doc.past.length - 1], past: doc.past.slice(0, -1), future: [doc.marks, ...doc.future] };
}

export function redo(doc: MarkupDoc): MarkupDoc {
  if (!doc.future.length) return doc;
  return { marks: doc.future[0], past: [...doc.past, doc.marks], future: doc.future.slice(1) };
}

let seq = 0;
/** A new mark id (unique in one page's life). */
export function markId(): string {
  seq += 1;
  return `m${Date.now().toString(36)}${seq}`;
}

// ----------------------------------------------------------- file names

const pad = (n: number) => String(n).padStart(2, "0");

/** `HH-MM-SS-FF` of a time (the frame it falls in, at `fps`): for file names. */
export function frameTimecode(t: number, fps: number): string {
  const f = Math.max(1, Math.round(fps));
  const total = Math.max(0, Math.floor(t * f + 1e-6));
  const ff = total % f;
  const secs = Math.floor(total / f);
  return `${pad(Math.floor(secs / 3600))}-${pad(Math.floor(secs / 60) % 60)}-${pad(secs % 60)}-${pad(ff)}`;
}

/** `frame-HH-MM-SS-FF.png` (in the app's language); `marked` adds the suffix (`frame-…-marked.png`). */
export function frameShotName(t: number, fps: number, marked = false, locale?: Locale): string {
  const stem = `${folderName("frameShot", locale)}-${frameTimecode(t, fps)}`;
  return `${stem}${marked ? `-${folderName("frameShotMarked", locale)}` : ""}.png`;
}

/** The marked copy of a picture that is not a frame: `<stem>-marked.png`. */
export function markedPictureName(original: string, locale?: Locale): string {
  const base = original.split(/[\\/]/).pop() ?? "picture";
  const stem = base.replace(/\.[^.]*$/, "") || "picture";
  return `${stem}-${folderName("frameShotMarked", locale)}.png`;
}
