/**
 * Reading the text on screen, the pure part (no Node: it is plain arithmetic
 * over arrays): what goes into the two PP-OCRv6 networks and what is read out
 * of them. The networks themselves run on the server (src/server/screen-text-index.ts).
 *
 * The pipeline is PaddleOCR's, as RapidOCR runs it (checked line by line against
 * rapidocr 3.10.1 on the frames of five real videos, docs/PLAN-SCREEN-TEXT.md):
 *
 *   1. Detection. The frame, its shorter side brought to `DET_SIDE` and both
 *      sides to multiples of 32 (`frameSize`), in BGR order, normalised with the ImageNet
 *      mean and deviation, gives a map of how likely each pixel is text.
 *   2. `textBoxes` (DB post-process): the map over `DET_THRESH`, dilated by a
 *      2×2 square, split into 8-connected regions; each region's rotated box of
 *      least area, kept when the map's mean inside it is at least
 *      `DET_BOX_THRESH`, then grown on every side by area × `UNCLIP` / perimeter.
 *   3. Each box is straightened and squashed to 48 px high (`cropInput`; a box
 *      at least 1.5 times as tall as wide is a vertical line, turned a quarter),
 *      normalised to [-1, 1] in BGR order, padded to at least 320 px wide.
 *   4. Recognition gives, for each column step, the likelihood of every
 *      character; `ctcDecode` keeps the best one per step, drops repeats and the
 *      blank, and the line's score is the mean likelihood of what it kept. A
 *      line under `REC_MIN_SCORE` is dropped.
 */

/** The shorter side of the picture the detector reads (px). */
export const DET_SIDE = 736;
export const DET_THRESH = 0.2;
export const DET_BOX_THRESH = 0.45;
export const UNCLIP = 1.4;
export const MAX_CANDIDATES = 3000;
/** The recogniser's input height and its least width (px). */
export const REC_HEIGHT = 48;
export const REC_MIN_WIDTH = 320;
/** Lines read with less confidence than this are not kept. */
export const REC_MIN_SCORE = 0.5;
/** Crops per run of the recogniser (sorted by width, as PaddleOCR does). */
export const REC_BATCH = 6;

const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];

/**
 * The size a frame is read at: its shorter side brought to `DET_SIDE` (up or
 * down: a 720p proxy and a 4K original give the same picture), both sides
 * rounded to multiples of 32. The detector reads it as it is and the boxes
 * are cropped from it.
 */
export function frameSize(width: number, height: number): { width: number; height: number } {
  const ratio = DET_SIDE / Math.max(1, Math.min(width, height));
  const round32 = (v: number) => Math.max(32, Math.round((v * ratio) / 32) * 32);
  return { width: round32(width), height: round32(height) };
}

/** RGB24 bytes scaled (bilinear) to another size: a frame not given at `frameSize` is brought to it. */
export function resizeRgb(rgb: Uint8Array, width: number, height: number, toWidth: number, toHeight: number): Uint8Array {
  const out = new Uint8Array(toWidth * toHeight * 3);
  const fx = width / toWidth;
  const fy = height / toHeight;
  for (let y = 0; y < toHeight; y++) {
    const sy = Math.min(height - 1, Math.max(0, (y + 0.5) * fy - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(height - 1, y0 + 1);
    const ay = sy - y0;
    for (let x = 0; x < toWidth; x++) {
      const sx = Math.min(width - 1, Math.max(0, (x + 0.5) * fx - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(width - 1, x0 + 1);
      const ax = sx - x0;
      for (let c = 0; c < 3; c++) {
        const v =
          (1 - ay) * ((1 - ax) * rgb[(y0 * width + x0) * 3 + c] + ax * rgb[(y0 * width + x1) * 3 + c]) +
          ay * ((1 - ax) * rgb[(y1 * width + x0) * 3 + c] + ax * rgb[(y1 * width + x1) * 3 + c]);
        out[(y * toWidth + x) * 3 + c] = Math.round(v);
      }
    }
  }
  return out;
}

/** A frame's coarse picture: the mean brightness of each cell of a `SIGNATURE_COLS × SIGNATURE_ROWS` grid. */
export const SIGNATURE_COLS = 48;
export const SIGNATURE_ROWS = 27;
/** Two frames whose cells all differ by less than this (0..255) show the same thing: the second is not read again. */
export const SAME_FRAME = 3;

export function frameSignature(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const sum = new Float64Array(SIGNATURE_COLS * SIGNATURE_ROWS);
  const n = new Uint32Array(SIGNATURE_COLS * SIGNATURE_ROWS);
  for (let y = 0; y < height; y++) {
    const cy = Math.min(SIGNATURE_ROWS - 1, Math.floor((y * SIGNATURE_ROWS) / height));
    for (let x = 0; x < width; x++) {
      const cx = Math.min(SIGNATURE_COLS - 1, Math.floor((x * SIGNATURE_COLS) / width));
      const i = (y * width + x) * 3;
      sum[cy * SIGNATURE_COLS + cx] += 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2];
      n[cy * SIGNATURE_COLS + cx]++;
    }
  }
  return Uint8Array.from(sum, (v, i) => Math.round(v / Math.max(1, n[i])));
}

export function sameFrame(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) >= SAME_FRAME) return false;
  return true;
}

/** RGB24 bytes (width × height) → the detector's input, CHW float, BGR order. */
export function detInput(rgb: Uint8Array, width: number, height: number): Float32Array {
  const n = width * height;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      // Channel c of the network is B, G, R: the picture's 2 - c.
      out[c * n + i] = (rgb[i * 3 + (2 - c)] / 255 - DET_MEAN[c]) / DET_STD[c];
    }
  }
  return out;
}

export type Point = [number, number];
/** A text box: its four corners, top left, top right, bottom right, bottom left (picture pixels). */
export type Quad = [Point, Point, Point, Point];

interface Rect {
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** Radians. */
  angle: number;
}

/** The convex hull of points (monotone chain), counter-clockwise. */
function convexHull(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Point[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Point[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** The rotated rectangle of least area around points (one edge lies on a hull edge). */
export function minAreaRect(points: Point[]): Rect {
  const hull = convexHull(points);
  if (hull.length === 1) return { cx: hull[0][0], cy: hull[0][1], w: 0, h: 0, angle: 0 };
  let best: Rect | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const q of hull) {
      const u = q[0] * ux + q[1] * uy;
      const v = -q[0] * uy + q[1] * ux;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea - 1e-9) {
      bestArea = area;
      const mu = (minU + maxU) / 2;
      const mv = (minV + maxV) / 2;
      best = { cx: mu * ux - mv * uy, cy: mu * uy + mv * ux, w: maxU - minU, h: maxV - minV, angle: Math.atan2(uy, ux) };
    }
  }
  return best!;
}

function rectCorners(r: Rect): Point[] {
  const c = Math.cos(r.angle);
  const s = Math.sin(r.angle);
  const hw = r.w / 2;
  const hh = r.h / 2;
  return [
    [r.cx - hw * c + hh * s, r.cy - hw * s - hh * c],
    [r.cx + hw * c + hh * s, r.cy + hw * s - hh * c],
    [r.cx + hw * c - hh * s, r.cy + hw * s + hh * c],
    [r.cx - hw * c - hh * s, r.cy - hw * s + hh * c],
  ];
}

/** PaddleOCR's `get_mini_boxes` order: the two leftmost corners, upper one first, then the two rightmost, upper one first; returned as tl, tr, br, bl. */
function miniBox(r: Rect): Quad {
  const p = rectCorners(r).sort((a, b) => a[0] - b[0]);
  const [tl, bl] = p[1][1] > p[0][1] ? [p[0], p[1]] : [p[1], p[0]];
  const [tr, br] = p[3][1] > p[2][1] ? [p[2], p[3]] : [p[3], p[2]];
  return [tl, tr, br, bl];
}

/** Is a pixel centre inside a convex polygon (edges included)? */
function insideConvex(poly: Point[], x: number, y: number): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const c = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (Math.abs(c) < 1e-9) continue;
    const s = c > 0 ? 1 : -1;
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/** The mean of the map inside a box (its corners truncated to whole pixels, as the reference fills it). */
function boxScore(map: Float32Array, width: number, height: number, box: Point[]): number {
  const poly = box.map(([x, y]) => [Math.trunc(x), Math.trunc(y)] as Point);
  const clamp = (v: number, hi: number) => Math.min(hi, Math.max(0, v));
  const xmin = clamp(Math.floor(Math.min(...box.map((p) => p[0]))), width - 1);
  const xmax = clamp(Math.ceil(Math.max(...box.map((p) => p[0]))), width - 1);
  const ymin = clamp(Math.floor(Math.min(...box.map((p) => p[1]))), height - 1);
  const ymax = clamp(Math.ceil(Math.max(...box.map((p) => p[1]))), height - 1);
  let sum = 0;
  let n = 0;
  for (let y = ymin; y <= ymax; y++) {
    for (let x = xmin; x <= xmax; x++) {
      if (!insideConvex(poly, x, y)) continue;
      sum += map[y * width + x];
      n++;
    }
  }
  return n ? sum / n : 0;
}

export interface TextBox {
  quad: Quad;
  /** The detector's mean likelihood inside the box. */
  score: number;
}

/**
 * The text boxes of a detector map (`width × height`, the size of the picture
 * it read), top to bottom and left to right (boxes whose tops are within 10 px
 * are one row).
 */
export function textBoxes(map: Float32Array, width: number, height: number): TextBox[] {
  const n = width * height;
  // Over the threshold, then dilated by a 2×2 square (a pixel is set when it or its left, upper or upper-left neighbour is).
  const over = new Uint8Array(n);
  for (let i = 0; i < n; i++) over[i] = map[i] > DET_THRESH ? 1 : 0;
  const mask = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      mask[i] = over[i] | (x > 0 ? over[i - 1] : 0) | (y > 0 ? over[i - width] : 0) | (x > 0 && y > 0 ? over[i - width - 1] : 0);
    }
  }
  // 8-connected regions, each kept as its leftmost and rightmost pixel per row (enough for the hull).
  const label = new Int32Array(n);
  const boxes: TextBox[] = [];
  const stack: number[] = [];
  let regions = 0;
  for (let start = 0; start < n && regions < MAX_CANDIDATES; start++) {
    if (!mask[start] || label[start]) continue;
    regions++;
    label[start] = regions;
    stack.push(start);
    const rows = new Map<number, [number, number]>();
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % width;
      const y = (i - x) / width;
      const r = rows.get(y);
      if (!r) rows.set(y, [x, x]);
      else {
        if (x < r[0]) r[0] = x;
        if (x > r[1]) r[1] = x;
      }
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const j = yy * width + xx;
          if (mask[j] && !label[j]) {
            label[j] = regions;
            stack.push(j);
          }
        }
      }
    }
    const points: Point[] = [];
    for (const [y, [a, b]] of rows) {
      points.push([a, y]);
      if (b !== a) points.push([b, y]);
    }
    const rect = minAreaRect(points);
    if (Math.min(rect.w, rect.h) < 3) continue;
    const score = boxScore(map, width, height, miniBox(rect));
    if (score < DET_BOX_THRESH) continue;
    const d = (rect.w * rect.h * UNCLIP) / (2 * (rect.w + rect.h));
    const grown: Rect = { ...rect, w: rect.w + 2 * d, h: rect.h + 2 * d };
    if (Math.min(grown.w, grown.h) < 5) continue;
    const q = miniBox(grown).map(([x, y]) => [Math.min(width, Math.max(0, Math.round(x))), Math.min(height, Math.max(0, Math.round(y)))] as Point);
    const quad = clockwise(q).map(([x, y]) => [Math.min(width - 1, Math.max(0, x)), Math.min(height - 1, Math.max(0, y))] as Point) as Quad;
    if (Math.trunc(dist(quad[0], quad[1])) <= 3 || Math.trunc(dist(quad[0], quad[3])) <= 3) continue;
    boxes.push({ quad, score });
  }
  return sortBoxes(boxes);
}

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** tl, tr, br, bl: the two leftmost points by height, then the two rightmost. */
function clockwise(p: Point[]): Quad {
  const xs = p.map((q, i) => ({ q, i })).sort((a, b) => a.q[0] - b.q[0] || a.i - b.i).map((e) => e.q);
  const left = xs.slice(0, 2).sort((a, b) => a[1] - b[1]);
  const right = xs.slice(2).sort((a, b) => a[1] - b[1]);
  return [left[0], right[0], right[1], left[1]];
}

function sortBoxes(boxes: TextBox[]): TextBox[] {
  const byY = boxes.map((b, i) => ({ b, i })).sort((a, b) => a.b.quad[0][1] - b.b.quad[0][1] || a.i - b.i);
  let line = 0;
  const lines = byY.map((e, k) => {
    if (k > 0 && e.b.quad[0][1] - byY[k - 1].b.quad[0][1] >= 10) line++;
    return { ...e, line };
  });
  return lines.sort((a, b) => a.line - b.line || a.b.quad[0][0] - b.b.quad[0][0]).map((e) => e.b);
}

// ---------------------------------------------------------------------------
// Recognition

/** A box's crop as the recogniser sees it: its width at 48 px high. */
export function cropWidth(quad: Quad): { width: number; turned: boolean } {
  const w = Math.trunc(Math.max(dist(quad[0], quad[1]), dist(quad[2], quad[3])));
  const h = Math.trunc(Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2])));
  const turned = h >= 1.5 * w;
  const [cw, ch] = turned ? [h, w] : [w, h];
  return { width: Math.max(1, Math.ceil((REC_HEIGHT * cw) / Math.max(1, ch))), turned };
}

/**
 * Writes a box's crop into a recogniser batch: `out` is CHW float of
 * `3 × 48 × batchWidth` (already zero, which is mid grey once normalised),
 * filled from column 0 to the crop's width. Sampled straight from the picture
 * (bilinear, edges repeated).
 */
export function cropInput(rgb: Uint8Array, width: number, height: number, quad: Quad, out: Float32Array, batchWidth: number): void {
  const [tl, tr, , bl] = quad;
  const w = Math.trunc(Math.max(dist(quad[0], quad[1]), dist(quad[2], quad[3])));
  const h = Math.trunc(Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2])));
  const { width: want, turned } = cropWidth(quad);
  const rw = Math.min(want, batchWidth);
  // The straightened crop is w × h (turned: h × w, a quarter turn to the left).
  const [cw, ch] = turned ? [h, w] : [w, h];
  const plane = REC_HEIGHT * batchWidth;
  for (let v = 0; v < REC_HEIGHT; v++) {
    const yc = Math.min(ch - 1, Math.max(0, ((v + 0.5) * ch) / REC_HEIGHT - 0.5));
    for (let u = 0; u < rw; u++) {
      const xc = Math.min(cw - 1, Math.max(0, ((u + 0.5) * cw) / rw - 0.5));
      // Back to the unturned crop: np.rot90 puts column w-1-i of the crop in row i.
      const [cx, cy] = turned ? [w - 1 - yc, xc] : [xc, yc];
      // The straightening maps crop pixel (0, 0) to tl, (w, 0) to tr and (0, h) to bl.
      const fx = w > 0 ? cx / w : 0;
      const fy = h > 0 ? cy / h : 0;
      const px = tl[0] + fx * (tr[0] - tl[0]) + fy * (bl[0] - tl[0]);
      const py = tl[1] + fx * (tr[1] - tl[1]) + fy * (bl[1] - tl[1]);
      const x0 = Math.floor(px);
      const y0 = Math.floor(py);
      const ax = px - x0;
      const ay = py - y0;
      const xa = Math.min(width - 1, Math.max(0, x0));
      const xb = Math.min(width - 1, Math.max(0, x0 + 1));
      const ya = Math.min(height - 1, Math.max(0, y0));
      const yb = Math.min(height - 1, Math.max(0, y0 + 1));
      for (let c = 0; c < 3; c++) {
        const ch2 = 2 - c;
        const s =
          (1 - ay) * ((1 - ax) * rgb[(ya * width + xa) * 3 + ch2] + ax * rgb[(ya * width + xb) * 3 + ch2]) +
          ay * ((1 - ax) * rgb[(yb * width + xa) * 3 + ch2] + ax * rgb[(yb * width + xb) * 3 + ch2]);
        out[c * plane + v * batchWidth + u] = (s / 255 - 0.5) / 0.5;
      }
    }
  }
}

/**
 * The characters of the recogniser, from its `inference.yml` (`PostProcess.character_dict`,
 * one YAML list item per line, plain or single-quoted): index 0 is CTC's blank,
 * then the list, then a space.
 */
export function readCharacters(yml: string): string[] {
  const lines = yml.split(/\r?\n/);
  const at = lines.findIndex((l) => /^\s*character_dict:\s*$/.test(l));
  if (at < 0) throw new Error("no character_dict in the recogniser's configuration");
  const indent = lines[at + 1]?.match(/^(\s*)- /)?.[1] ?? "";
  const out: string[] = [""];
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.startsWith(`${indent}- `)) break;
    let v = l.slice(indent.length + 2);
    if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1).replace(/''/g, "'");
    else if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = JSON.parse(v) as string;
    out.push(v);
  }
  out.push(" ");
  return out;
}

/** One line of the recogniser's output (`steps × classes` likelihoods) → its text and mean likelihood. */
export function ctcDecode(probs: Float32Array, offset: number, steps: number, classes: number, chars: string[]): { text: string; score: number } {
  let text = "";
  let sum = 0;
  let kept = 0;
  let prev = -1;
  for (let t = 0; t < steps; t++) {
    const base = offset + t * classes;
    let best = 0;
    let p = probs[base];
    for (let k = 1; k < classes; k++) {
      if (probs[base + k] > p) {
        p = probs[base + k];
        best = k;
      }
    }
    if (best !== prev && best !== 0) {
      text += chars[best] ?? "";
      sum += p;
      kept++;
    }
    prev = best;
  }
  return { text, score: kept ? sum / kept : 0 };
}
