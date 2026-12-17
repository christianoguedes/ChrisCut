/**
 * Measuring the key colour of a picture on a solid background, without AI:
 * one small frame in YUV (64×64, yuv444p: the Y plane, then U, then V), the
 * four corner patches. A colour is found when at least three corners are flat
 * and agree, and the colour is saturated enough to be keyed by chroma.
 *
 * The key compares U and V (src/core/chroma.ts), so the colour is measured in
 * U and V and turned into the RGB colour that ffmpeg's `chromakey` would turn
 * into the same numbers (`hexForUV`): the same blue reads differently in a
 * BT.601 and a BT.709 file, and this gives the right key for both.
 *
 * Pure: no Node imports.
 */
import { keyColorUV } from "./chroma.js";
import { CHROMA_PRESETS, type ChromaPreset } from "../schema/project.js";

export interface KeyMeasure {
  u: number;
  v: number;
  /** "#RRGGBB" (upper case), or a preset's hex when it is that close. */
  hex: string;
  /** The preset whose colour this is (within 3 in U and V), if any. */
  preset?: ChromaPreset;
}

const PATCH = 8;
const FLAT = 6;
const AGREE = 6;
const MIN_SATURATION = 40;

interface Patch {
  u: number;
  v: number;
}

function patchAt(yuv: Uint8Array, width: number, height: number, x0: number, y0: number): Patch | null {
  const plane = width * height;
  let su = 0;
  let sv = 0;
  const pts: [number, number][] = [];
  for (let y = y0; y < y0 + PATCH; y++)
    for (let x = x0; x < x0 + PATCH; x++) {
      const i = y * width + x;
      const u = yuv[plane + i];
      const v = yuv[2 * plane + i];
      su += u;
      sv += v;
      pts.push([u, v]);
    }
  const u = su / pts.length;
  const v = sv / pts.length;
  let far = 0;
  for (const [pu, pv] of pts) far = Math.max(far, Math.hypot(pu - u, pv - v));
  return far <= FLAT ? { u, v } : null;
}

/** The key colour of a frame's background, or null when there is no solid, saturated one. */
export function measureKey(yuv: Uint8Array, width = 64, height = 64): KeyMeasure | null {
  if (yuv.length < width * height * 3 || width < PATCH || height < PATCH) return null;
  const corners = [
    [0, 0],
    [width - PATCH, 0],
    [0, height - PATCH],
    [width - PATCH, height - PATCH],
  ].map(([x, y]) => patchAt(yuv, width, height, x, y));
  const flat = corners.filter((p): p is Patch => !!p);
  const agree = (g: Patch[]) => g.every((a) => g.every((b) => Math.hypot(a.u - b.u, a.v - b.v) <= AGREE));
  let group: Patch[] | null = null;
  if (flat.length === 4 && agree(flat)) group = flat;
  else if (flat.length >= 3) {
    for (let skip = 0; skip < flat.length && !group; skip++) {
      const g = flat.filter((_, i) => i !== skip);
      if (g.length >= 3 && agree(g)) group = g;
    }
  }
  if (!group) return null;
  const u = group.reduce((s, p) => s + p.u, 0) / group.length;
  const v = group.reduce((s, p) => s + p.v, 0) / group.length;
  if (Math.hypot(u - 128, v - 128) < MIN_SATURATION) return null;
  for (const name of Object.keys(CHROMA_PRESETS) as ChromaPreset[]) {
    const [pu, pv] = keyColorUV(CHROMA_PRESETS[name]);
    if (Math.hypot(pu - u, pv - v) <= 3) return { u, v, hex: CHROMA_PRESETS[name], preset: name };
  }
  return { u, v, hex: hexForUV(u, v) };
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0").toUpperCase();
const toHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** An RGB colour whose key chroma (`keyColorUV`, ffmpeg's own formula) is (u, v). */
export function hexForUV(u: number, v: number): string {
  // R, G and B are Y plus these; the Y in the middle of the range that keeps all three in 0..255
  // (or, for a colour at the edge of RGB, the one that clips the least).
  const add = [1.402 * (v - 128), -0.344136 * (u - 128) - 0.714136 * (v - 128), 1.772 * (u - 128)];
  const Y = (-Math.min(...add) + (255 - Math.max(...add))) / 2;
  const best = { rgb: add.map((x) => Y + x) as [number, number, number] };
  const [r0, g0, b0] = best!.rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))));
  const dist = (hex: string) => {
    const [ku, kv] = keyColorUV(hex);
    return Math.hypot(ku - u, kv - v);
  };
  let hex = toHex(r0, g0, b0);
  let d = dist(hex);
  if (d > 2) {
    for (const dr of [-1, 0, 1])
      for (const dg of [-1, 0, 1])
        for (const db of [-1, 0, 1]) {
          const h = toHex(r0 + dr, g0 + dg, b0 + db);
          const dh = dist(h);
          if (dh < d) {
            d = dh;
            hex = h;
          }
        }
  }
  return hex;
}
