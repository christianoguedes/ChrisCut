/**
 * The only renderer of frame marks (docs/PLAN-FRAME-MARKUP.md): on a 2D canvas,
 * the same code on screen (scale = shown width / natural width) and for the
 * picture that is sent (scale = 1), so what goes out is what was on screen.
 * Never draw marks with SVG or DOM.
 */
import { HIGHLIGHT_ALPHA, HIGHLIGHT_SCALE, arrowHead, type Mark, type Size } from "../../../../src/core/markup.js";

export const MARK_FONT = "Inter, system-ui, sans-serif";

export function markFont(size: number): string {
  return `700 ${size}px ${MARK_FONT}`;
}

let measureCtx: CanvasRenderingContext2D | null = null;
/** Width of a text mark in picture pixels (the font the renderer uses). */
export function measureText(text: string, size: number): number {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * size * 0.56;
  measureCtx.font = markFont(size);
  return measureCtx.measureText(text).width;
}

/** Draws the marks on `ctx`, already holding the picture, at `scale` screen px per picture px. */
export function drawMarks(ctx: CanvasRenderingContext2D, marks: Mark[], scale: number, picture: Size, opts: { hide?: number } = {}): void {
  marks.forEach((m, i) => {
    if (i === opts.hide) return;
    ctx.save();
    ctx.scale(scale, scale);
    ctx.strokeStyle = m.color;
    ctx.fillStyle = m.color;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.lineWidth = m.width;
    switch (m.kind) {
      case "line":
      case "arrow": {
        ctx.beginPath();
        ctx.moveTo(m.x1, m.y1);
        ctx.lineTo(m.x2, m.y2);
        if (m.kind === "arrow") {
          const [a, b] = arrowHead(m, picture);
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(m.x2, m.y2);
          ctx.lineTo(b[0], b[1]);
        }
        ctx.stroke();
        break;
      }
      case "rect":
        ctx.beginPath();
        ctx.rect(Math.min(m.x1, m.x2), Math.min(m.y1, m.y2), Math.abs(m.x2 - m.x1), Math.abs(m.y2 - m.y1));
        ctx.stroke();
        break;
      case "ellipse":
        ctx.beginPath();
        ctx.ellipse((m.x1 + m.x2) / 2, (m.y1 + m.y2) / 2, Math.abs(m.x2 - m.x1) / 2, Math.abs(m.y2 - m.y1) / 2, 0, 0, Math.PI * 2);
        ctx.stroke();
        break;
      case "pen":
      case "highlight": {
        if (m.kind === "highlight") {
          ctx.globalAlpha = HIGHLIGHT_ALPHA;
          ctx.lineWidth = m.width * HIGHLIGHT_SCALE;
          ctx.lineCap = "butt";
        }
        ctx.beginPath();
        m.points.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        if (m.points.length === 1) ctx.lineTo(m.points[0][0] + 0.01, m.points[0][1]);
        ctx.stroke();
        break;
      }
      case "text":
        ctx.font = markFont(m.size);
        ctx.textBaseline = "alphabetic";
        ctx.lineWidth = m.size / 7;
        ctx.strokeStyle = "#000000";
        ctx.strokeText(m.text, m.x, m.y);
        ctx.fillText(m.text, m.x, m.y);
        break;
    }
    ctx.restore();
  });
}

/** The picture with its marks, at its natural size, as a PNG. */
export async function flatten(img: CanvasImageSource, size: Size, marks: Mark[]): Promise<Blob> {
  const c = document.createElement("canvas");
  c.width = size.width;
  c.height = size.height;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, 0, 0, size.width, size.height);
  drawMarks(ctx, marks, 1, size);
  return await new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob"))), "image/png"));
}
