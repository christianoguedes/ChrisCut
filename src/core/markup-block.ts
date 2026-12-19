/**
 * The `<frame-marks>` block: what the model is told about a picture the person
 * drew on (docs/PLAN-FRAME-MARKUP.md, 3.2). Each mark is described in project
 * pixels, with the clip it lies over when the picture is a frame of the edit.
 *
 * Pure: no Node, no DOM.
 */
import { cropAt, transformAt } from "./animation.js";
import { describeMoment } from "./describe-moment.js";
import { cropOf, croppedPlacement, placeClip, rotatedBounds } from "./layout.js";
import { MARK_COLOR_NAMES, boxCenter, isPathMark, markBox, type Box, type Mark, type Point, type Size } from "./markup.js";
import { activeClipsAt, type ResolvedTimeline } from "./timeline.js";
import { frameSize, type Project } from "../schema/project.js";

export interface FrameMarksInput {
  /** The picture with the marks (path relative to the project). */
  file: string;
  /** The same picture without the marks, when there is one. */
  original?: string;
  /** Timeline time of the frame; absent for a picture that is not a frame of the edit. */
  time?: number;
  /** Natural size of the picture the marks are drawn on. */
  size: Size;
  marks: Mark[];
}

export interface ClipBox {
  clip: string;
  name: string;
  kind: string;
  box: Box;
}

/** Visible clips at `t`, top first, with the box each covers in project pixels (the engine's own geometry). */
export function clipBoxesAt(project: Project, tl: ResolvedTimeline, t: number): ClipBox[] {
  const frame = { width: tl.width, height: tl.height };
  const visual = activeClipsAt(tl, t)
    .filter((c) => c.visible && c.source.kind !== "audio")
    .reverse();
  return visual.map((c) => {
    const local = t - c.clip.start;
    const p = croppedPlacement(placeClip({ width: c.source.width, height: c.source.height }, frame, transformAt(c.clip, local)), cropOf(cropAt(c.clip, local)));
    const rb = p.rotation ? rotatedBounds(p.width, p.height, p.rotation) : { width: p.width, height: p.height };
    const kind = c.asset.type === "hyperframes" || c.asset.type === "remotion" ? "animation" : c.source.kind === "image" ? "image" : "video";
    return {
      clip: c.clip.id,
      name: c.asset.name ?? c.asset.id,
      kind,
      box: { left: p.cx - rb.width / 2, top: p.cy - rb.height / 2, right: p.cx + rb.width / 2, bottom: p.cy + rb.height / 2 },
    };
  });
}

const inside = (b: Box, [x, y]: Point) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
const n0 = (x: number) => String(Math.round(x));
const pt = ([x, y]: Point) => `${n0(x)},${n0(y)}`;
const KIND_WORD: Record<Mark["kind"], string> = {
  arrow: "arrow",
  line: "line",
  rect: "rectangle",
  ellipse: "ellipse",
  pen: "pen stroke",
  highlight: "highlighter",
  text: "text",
};

function colorName(c: string): string {
  return MARK_COLOR_NAMES[c.toLowerCase()] ?? c.toLowerCase();
}

/** Mark scaled from picture pixels to project pixels. */
function scaled(m: Mark, k: number): Mark {
  if (k === 1) return m;
  if (m.kind === "text") return { ...m, x: m.x * k, y: m.y * k, size: m.size * k };
  if (isPathMark(m)) return { ...m, points: m.points.map(([x, y]) => [x * k, y * k] as Point) };
  return { ...m, x1: m.x1 * k, y1: m.y1 * k, x2: m.x2 * k, y2: m.y2 * k };
}

function over(boxes: ClipBox[] | null, p: Point): string | null {
  if (!boxes) return null;
  const c = boxes.find((b) => inside(b.box, p));
  return c ? `clip "${c.clip}" (${c.kind} "${c.name}")` : null;
}

function markLine(i: number, m: Mark, boxes: ClipBox[] | null, sub: string | null): string {
  const bits = [`${i}. ${KIND_WORD[m.kind]}`];
  if (m.kind === "text") bits[0] += ` "${m.text.replace(/"/g, "'")}"`;
  bits.push(colorName(m.color));
  if (m.kind === "arrow") {
    const a = over(boxes, [m.x1, m.y1]);
    const b = over(boxes, [m.x2, m.y2]);
    bits.push(`from ${pt([m.x1, m.y1])}${a ? ` (over ${a})` : ""} to ${pt([m.x2, m.y2])}${b ? ` (over ${b})` : ""}`);
  } else if (m.kind === "text") {
    let s = `at ${pt([m.x, m.y])}`;
    const o = over(boxes, boxCenter(markBox(m)));
    if (o) s += `; over ${o}`;
    bits.push(s);
  } else {
    const b = markBox(m);
    let s = `${pt([b.left, b.top])} to ${pt([b.right, b.bottom])}`;
    const o = over(boxes, boxCenter(b));
    if (o) s += `; over ${o}`;
    bits.push(s);
  }
  let line = bits.join(", ");
  if (sub && m.kind === "highlight") line += `; a subtitle is on screen: "${sub}"`;
  return line;
}

/** The `<frame-marks>` block for the pictures of one message (empty string when there is none). */
export function frameMarksBlock(inputs: FrameMarksInput[], project: Project, tl: ResolvedTimeline | null): string {
  if (!inputs.length) return "";
  const { width: W, height: H } = tl ? { width: tl.width, height: tl.height } : frameSize(project);
  const out = [
    "<frame-marks>",
    "The person drew on a picture to show what they mean. The marks are instructions for you, not content: never add them to the video.",
  ];
  inputs.forEach((inp, idx) => {
    const n = idx + 1;
    out.push(`picture ${n}: "${inp.file}" (with the marks)${inp.original ? `; without marks: "${inp.original}"` : ""}`);
    const isFrame = typeof inp.time === "number" && Number.isFinite(inp.time);
    if (isFrame) {
      const t = inp.time as number;
      out.push(...describeMoment(project, tl, t));
      const k = W / inp.size.width;
      const boxes = tl ? clipBoxesAt(project, tl, t) : null;
      const subItem = project.subtitles.hidden ? undefined : project.subtitles.items.find((s) => t >= s.start && t < s.end);
      out.push(`marks (pixels of the ${W}x${H} frame, origin top-left):`);
      inp.marks.forEach((m, i) => out.push(markLine(i + 1, scaled(m, k), boxes, subItem?.text ?? null)));
    } else {
      out.push(`marks (pixels of the ${Math.round(inp.size.width)}x${Math.round(inp.size.height)} picture, origin top-left):`);
      inp.marks.forEach((m, i) => out.push(markLine(i + 1, m, null, null)));
    }
    if (!inp.marks.length) out.push("(no marks)");
  });
  out.push("</frame-marks>");
  return out.join("\n");
}
