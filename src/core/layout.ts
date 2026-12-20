/**
 * Pure geometry shared by the render engine and (later) the browser preview,
 * so both place clips at exactly the same spot. No Node imports here.
 */
import type { Transform } from "../schema/project.js";

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ClipPlacement {
  /** Size of the whole (unclipped) source after fit + scale, in output px. */
  width: number;
  height: number;
  /** Center in output px. */
  cx: number;
  cy: number;
  rotation: number;
  opacity: number;
}

/** Where a clip sits in the frame: size after fit+scale, and its center. */
export function placeClip(source: Size, frame: Size, t: Transform): ClipPlacement {
  let w: number;
  let h: number;
  switch (t.fit) {
    case "fill":
      w = frame.width;
      h = frame.height;
      break;
    case "none":
      w = source.width;
      h = source.height;
      break;
    case "cover": {
      const k = Math.max(frame.width / source.width, frame.height / source.height);
      w = source.width * k;
      h = source.height * k;
      break;
    }
    case "contain":
    default: {
      const k = Math.min(frame.width / source.width, frame.height / source.height);
      w = source.width * k;
      h = source.height * k;
    }
  }
  return {
    width: w * t.scale,
    height: h * t.scale,
    cx: t.x ?? frame.width / 2,
    cy: t.y ?? frame.height / 2,
    rotation: t.rotation,
    opacity: t.opacity,
  };
}

export interface VisibleRegion {
  /** Part of the source to use, normalized 0..1 (fractions of source width/height). */
  src: Rect;
  /** Where that part lands in the frame, in output px. */
  dst: Rect;
}

/**
 * For an unrotated clip, the part of the source that is actually visible and
 * where it goes. Lets the renderer crop BEFORE scaling, so a 4K clip zoomed in
 * to 300% does not get scaled to a 11520px-wide frame. Returns null when the
 * clip is entirely outside the frame.
 */
export function visibleRegion(p: ClipPlacement, frame: Size): VisibleRegion | null {
  const left = p.cx - p.width / 2;
  const top = p.cy - p.height / 2;
  const x0 = Math.max(0, left);
  const y0 = Math.max(0, top);
  const x1 = Math.min(frame.width, left + p.width);
  const y1 = Math.min(frame.height, top + p.height);
  if (x1 - x0 < 1 || y1 - y0 < 1) return null;
  return {
    src: {
      x: (x0 - left) / p.width,
      y: (y0 - top) / p.height,
      width: (x1 - x0) / p.width,
      height: (y1 - y0) / p.height,
    },
    dst: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
  };
}

/** Bounding box size of a w×h rectangle rotated by `deg`. */
export function rotatedBounds(w: number, h: number, deg: number): Size {
  const r = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(r));
  const s = Math.abs(Math.sin(r));
  return { width: w * c + h * s, height: w * s + h * c };
}

/** Rounds to the nearest even integer >= 2 (yuv420 needs even sizes). */
export function even(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

/**
 * Blurred backdrop (`clip.backdrop`): the source scaled to cover the whole
 * frame, centered. The render and the preview both use this.
 */
export function backdropPlacement(source: Size, frame: Size): ClipPlacement {
  return placeClip(source, frame, { fit: "cover", scale: 1, rotation: 0, opacity: 1 });
}

/** Gaussian sigma of the backdrop blur, in output px (blur 0–1, relative to the frame's short side). */
export function backdropSigma(blur: number, frame: Size): number {
  return Math.max(0, Math.min(1, blur)) * 0.04 * Math.min(frame.width, frame.height);
}

/** Clips that can carry a backdrop: opaque pictures (not audio, not animations with transparency). */
export function canHaveBackdrop(kind: string, alpha?: boolean): boolean {
  return (kind === "video" || kind === "image") && !alpha;
}

export interface CropRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The crop of a clip as fractions of the source, clamped so at least 1% of
 * each axis is left; null when nothing is cropped.
 */
export function cropOf(c: { left?: number; top?: number; right?: number; bottom?: number } | undefined): CropRect | null {
  if (!c) return null;
  const cl = (v: number | undefined) => Math.max(0, Math.min(0.99, v ?? 0));
  let { left, top, right, bottom } = { left: cl(c.left), top: cl(c.top), right: cl(c.right), bottom: cl(c.bottom) };
  if (left + right > 0.99) right = 0.99 - left;
  if (top + bottom > 0.99) bottom = 0.99 - top;
  if (left + top + right + bottom < 1e-6) return null;
  return { left, top, right, bottom };
}

/**
 * Placement of what is left after a crop: smaller, and its center moved
 * (along the clip's own rotated axes) so the picture stays in place.
 */
export function croppedPlacement(p: ClipPlacement, crop: CropRect | null): ClipPlacement {
  if (!crop) return p;
  const dx = ((crop.left - crop.right) / 2) * p.width;
  const dy = ((crop.top - crop.bottom) / 2) * p.height;
  const r = (p.rotation * Math.PI) / 180;
  return {
    ...p,
    width: p.width * (1 - crop.left - crop.right),
    height: p.height * (1 - crop.top - crop.bottom),
    cx: p.cx + dx * Math.cos(r) - dy * Math.sin(r),
    cy: p.cy + dx * Math.sin(r) + dy * Math.cos(r),
  };
}

/** The whole picture's placement from what is left after a crop (inverse of croppedPlacement). */
export function uncroppedPlacement(p: ClipPlacement, crop: CropRect | null): ClipPlacement {
  if (!crop) return p;
  const width = p.width / (1 - crop.left - crop.right);
  const height = p.height / (1 - crop.top - crop.bottom);
  const dx = ((crop.left - crop.right) / 2) * width;
  const dy = ((crop.top - crop.bottom) / 2) * height;
  const r = (p.rotation * Math.PI) / 180;
  return { ...p, width, height, cx: p.cx - (dx * Math.cos(r) - dy * Math.sin(r)), cy: p.cy - (dx * Math.sin(r) + dy * Math.cos(r)) };
}

/**
 * The clip's flips (`transform.flipH`/`flipV`), or null when it has none. A
 * flip mirrors the source picture before anything else: crop, key, cutout,
 * soft edge, backdrop, placement and rotation all act on the mirrored picture.
 */
export function flipOf(t: { flipH?: boolean; flipV?: boolean }): { h: boolean; v: boolean } | null {
  return t.flipH || t.flipV ? { h: !!t.flipH, v: !!t.flipV } : null;
}
