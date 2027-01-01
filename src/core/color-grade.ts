/**
 * Colour of a clip (`clips[].color`), pure and shared by the preview and the
 * render: no Node here.
 *
 * Everything the person sets (a look, the four controls, a LUT file with its
 * strength) becomes ONE 3D table of colours, `bakeLut`: for each of
 * `LUT_SIZE`³ input colours, the colour that comes out. The render hands that
 * table to ffmpeg (`lut3d`, a `.cube` file written by `cubeText`) and the
 * preview to the graphics card (a 3D texture), both read with the same
 * trilinear interpolation, so the two show the same picture by construction:
 * there is no second implementation of the maths to keep in step.
 *
 * The maths works on the picture's own values (gamma-encoded BT.709 / sRGB,
 * 0 to 1, what both sides have in hand), in this order:
 *   1. the look (a fixed recipe of the steps below, plus a tint of shadows
 *      and highlights for "cinema");
 *   2. exposure      a gain (−1…1 → about ∓2 stops at mid tones);
 *   3. temperature   red up / blue down (or the other way), brightness kept;
 *   4. contrast      a slope around mid grey (−1…1 → ½× … 2×);
 *   5. saturation    away from or towards grey (−1 = black and white, 1 = 2×);
 *   6. the LUT file  (`.cube`), mixed in by its strength.
 * Alpha is never touched.
 *
 * A colour that changes over time (keyframes on the four controls,
 * `keyframes.exposure` etc.) is a ROW of such tables, `colorSamples`: one at
 * each keyframe and a few inside each stretch where a control moves (a table
 * is not a straight line of its control, nor is an eased stretch of time),
 * and between two of them the picture is their mix, `colorMixAt`: the weight
 * runs straight from one table to the next. That mix is the definition, on
 * both sides: the render mixes the two graded pictures and the preview the
 * two tables, which is the same thing (reading a table is linear), so the two
 * still show the same picture without a second implementation.
 */

import { COLOR_PROPS, type Clip, type Keyframe, type Project } from "../schema/project.js";
import { valueAt } from "./animation.js";

/** The built-in looks (`color.look`). Absent: none. */
export const COLOR_LOOKS = ["vivid", "warm", "cool", "cinema", "bw"] as const;
export type ColorLook = (typeof COLOR_LOOKS)[number];

/** The four controls, each −1 to 1 (0: untouched). The same that take keyframes. */
export const COLOR_CONTROLS = COLOR_PROPS;
export type ColorControl = (typeof COLOR_CONTROLS)[number];

/** `clips[].color` (the schema's shape; kept here so this file needs nothing else). */
export interface ColorSettings {
  look?: ColorLook;
  exposure?: number;
  contrast?: number;
  saturation?: number;
  temperature?: number;
  /** A `.cube` file, relative to the project's folder (or absolute). */
  lut?: string;
  /** How much of the LUT file shows, 0 to 1 (default 1). */
  lutStrength?: number;
}

/** Points per side of the table handed to the render and the preview. */
export const LUT_SIZE = 33;
/** The largest `.cube` accepted (points per side), and the longest text of one. */
export const MAX_CUBE_SIZE = 65;
export const MAX_CUBE_TEXT = 16 * 1024 * 1024;

/** A table of colours: `size`³ RGB triples (3D) or `size` triples (1D), red changing fastest. */
export interface Cube {
  size: number;
  /** A 1D table (one curve per channel) instead of a 3D one. */
  oneD?: boolean;
  data: Float32Array;
  /** Input range the table covers (default 0 to 1). */
  min?: [number, number, number];
  max?: [number, number, number];
}

type RGB = [number, number, number];
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

interface Recipe {
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
  /** "cinema": blacks lifted by this much, shadows towards teal and highlights towards orange by `tint`. */
  lift?: number;
  tint?: number;
}

const NONE: Recipe = { exposure: 0, contrast: 0, saturation: 0, temperature: 0 };
/** What each look does, in the same units as the controls. */
export const LOOK_RECIPES: Record<ColorLook, Recipe> = {
  vivid: { ...NONE, contrast: 0.15, saturation: 0.35 },
  warm: { ...NONE, temperature: 0.45, saturation: 0.08 },
  cool: { ...NONE, temperature: -0.45 },
  cinema: { ...NONE, contrast: 0.22, saturation: -0.18, lift: 0.035, tint: 0.07 },
  bw: { ...NONE, contrast: 0.15, saturation: -1 },
};

function applyRecipe(p: Recipe, r: number, g: number, b: number): RGB {
  // Exposure: a gain. On gamma-encoded values, ×2^(e·0.9) is about ±2 stops of light at e = ±1.
  if (p.exposure) {
    const k = 2 ** (p.exposure * 0.9);
    r *= k;
    g *= k;
    b *= k;
  }
  // Temperature: red against blue, then the brightness put back.
  if (p.temperature) {
    const y0 = luma(r, g, b);
    r *= 1 + 0.16 * p.temperature;
    b *= 1 - 0.16 * p.temperature;
    const y1 = luma(r, g, b);
    if (y1 > 1e-6) {
      const k = y0 / y1;
      r *= k;
      g *= k;
      b *= k;
    }
  }
  if (p.lift || p.tint) {
    const lift = p.lift ?? 0;
    r = lift + (1 - lift) * r;
    g = lift + (1 - lift) * g;
    b = lift + (1 - lift) * b;
    // Shadows towards teal, highlights towards orange, nothing at mid grey.
    const w = (luma(r, g, b) - 0.5) * 2 * (p.tint ?? 0);
    r += w;
    b -= w;
  }
  if (p.contrast) {
    const k = 2 ** p.contrast;
    r = 0.5 + (r - 0.5) * k;
    g = 0.5 + (g - 0.5) * k;
    b = 0.5 + (b - 0.5) * k;
  }
  if (p.saturation) {
    const y = luma(r, g, b);
    const k = 1 + p.saturation;
    r = y + (r - y) * k;
    g = y + (g - y) * k;
    b = y + (b - y) * k;
  }
  return [clamp01(r), clamp01(g), clamp01(b)];
}

const controlsOf = (c: ColorSettings): Recipe => ({ exposure: c.exposure ?? 0, contrast: c.contrast ?? 0, saturation: c.saturation ?? 0, temperature: c.temperature ?? 0 });

/** The colour a table gives for an input colour (trilinear between its points; a 1D table: each channel through its curve). */
export function sampleCube(cube: Cube, r: number, g: number, b: number): RGB {
  const n = cube.size;
  const d = cube.data;
  const lo = cube.min ?? [0, 0, 0];
  const hi = cube.max ?? [1, 1, 1];
  const at = (v: number, i: number) => clamp01((v - lo[i]) / (hi[i] - lo[i] || 1)) * (n - 1);
  const x = at(r, 0);
  const y = at(g, 1);
  const z = at(b, 2);
  if (cube.oneD) {
    const one = (v: number, ch: number) => {
      const i = Math.min(n - 2, Math.floor(v));
      const f = v - i;
      return n < 2 ? d[ch] : d[i * 3 + ch] * (1 - f) + d[(i + 1) * 3 + ch] * f;
    };
    return [one(x, 0), one(y, 1), one(z, 2)];
  }
  const x0 = Math.min(n - 2, Math.floor(x));
  const y0 = Math.min(n - 2, Math.floor(y));
  const z0 = Math.min(n - 2, Math.floor(z));
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const out: RGB = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const p = (i: number, j: number, k: number) => d[((z0 + k) * n * n + (y0 + j) * n + (x0 + i)) * 3 + ch];
    const c00 = p(0, 0, 0) * (1 - fx) + p(1, 0, 0) * fx;
    const c10 = p(0, 1, 0) * (1 - fx) + p(1, 1, 0) * fx;
    const c01 = p(0, 0, 1) * (1 - fx) + p(1, 0, 1) * fx;
    const c11 = p(0, 1, 1) * (1 - fx) + p(1, 1, 1) * fx;
    out[ch] = (c00 * (1 - fy) + c10 * fy) * (1 - fz) + (c01 * (1 - fy) + c11 * fy) * fz;
  }
  return out;
}

/** The colour that comes out for one input colour (all values 0 to 1). `file`: the parsed LUT file, when the clip has one. */
export function gradeColor(c: ColorSettings, rgb: RGB, file?: Cube): RGB {
  let [r, g, b] = rgb;
  if (c.look) [r, g, b] = applyRecipe(LOOK_RECIPES[c.look], r, g, b);
  [r, g, b] = applyRecipe(controlsOf(c), r, g, b);
  const s = file ? clamp01(c.lutStrength ?? 1) : 0;
  if (file && s > 0) {
    const m = sampleCube(file, r, g, b);
    r = clamp01(r + (m[0] - r) * s);
    g = clamp01(g + (m[1] - g) * s);
    b = clamp01(b + (m[2] - b) * s);
  }
  return [r, g, b];
}

/** True when the settings change nothing (the clip is drawn as without them). */
export function colorIsNeutral(c: ColorSettings | undefined, file?: Cube): boolean {
  if (!c) return true;
  if (c.look) return false;
  if (COLOR_CONTROLS.some((k) => Math.abs(c[k] ?? 0) > 1e-4)) return false;
  return !(file && (c.lutStrength ?? 1) > 1e-4);
}

/** The whole table of a clip's colour: what the render and the preview read. */
export function bakeLut(c: ColorSettings, file?: Cube, size = LUT_SIZE): Cube {
  const data = new Float32Array(size * size * size * 3);
  let o = 0;
  for (let bi = 0; bi < size; bi++) {
    for (let gi = 0; gi < size; gi++) {
      for (let ri = 0; ri < size; ri++) {
        const out = gradeColor(c, [ri / (size - 1), gi / (size - 1), bi / (size - 1)], file);
        data[o++] = out[0];
        data[o++] = out[1];
        data[o++] = out[2];
      }
    }
  }
  return { size, data };
}

/** What makes two clips share a table: the settings that matter, and which LUT file was read (`fileId`). */
export function colorKey(c: ColorSettings, fileId = ""): string {
  const n = (v: number | undefined) => Math.round((v ?? 0) * 1000);
  return [c.look ?? "", n(c.exposure), n(c.contrast), n(c.saturation), n(c.temperature), fileId ? `${fileId}@${n(c.lutStrength ?? 1)}` : ""].join("|");
}

/** A table as the text of a `.cube` file (what ffmpeg's lut3d reads). */
export function cubeText(cube: Cube): string {
  const lines = [`LUT_3D_SIZE ${cube.size}`];
  const d = cube.data;
  for (let i = 0; i < d.length; i += 3) lines.push(`${d[i].toFixed(6)} ${d[i + 1].toFixed(6)} ${d[i + 2].toFixed(6)}`);
  return lines.join("\n") + "\n";
}

/** Why a `.cube` text could not be read. `reason` is a message key suffix (`color.cube.<reason>`). */
export class CubeError extends Error {
  constructor(readonly reason: "empty" | "size" | "tooLarge" | "count" | "number") {
    super(`cube: ${reason}`);
    this.name = "CubeError";
  }
}

/**
 * Reads a `.cube` file (the Adobe / Resolve text format): `LUT_3D_SIZE n` or
 * `LUT_1D_SIZE n`, optional `DOMAIN_MIN` / `DOMAIN_MAX`, then one "r g b" line
 * per point, red changing fastest. `TITLE`, comments (#) and unknown keywords
 * are skipped.
 */
export function parseCube(text: string): Cube {
  if (text.length > MAX_CUBE_TEXT) throw new CubeError("tooLarge");
  let size = 0;
  let oneD = false;
  let min: [number, number, number] | undefined;
  let max: [number, number, number] | undefined;
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const first = line.charCodeAt(0);
    // A data line starts with a digit, a sign or a dot.
    if ((first >= 48 && first <= 57) || first === 45 || first === 43 || first === 46) {
      const p = line.split(/\s+/);
      if (p.length < 3) throw new CubeError("number");
      for (let i = 0; i < 3; i++) {
        const v = Number(p[i]);
        if (!Number.isFinite(v)) throw new CubeError("number");
        values.push(v);
      }
      continue;
    }
    const [word, ...rest] = line.split(/\s+/);
    const key = word.toUpperCase();
    if (key === "LUT_3D_SIZE" || key === "LUT_1D_SIZE") {
      size = Math.round(Number(rest[0]));
      oneD = key === "LUT_1D_SIZE";
      if (!Number.isFinite(size) || size < 2) throw new CubeError("size");
      if (size > (oneD ? 65536 : MAX_CUBE_SIZE)) throw new CubeError("tooLarge");
    } else if (key === "DOMAIN_MIN" || key === "DOMAIN_MAX") {
      const v = rest.slice(0, 3).map(Number);
      if (v.length < 3 || v.some((x) => !Number.isFinite(x))) throw new CubeError("number");
      if (key === "DOMAIN_MIN") min = v as [number, number, number];
      else max = v as [number, number, number];
    }
  }
  if (!size) throw new CubeError(values.length ? "size" : "empty");
  if (values.length !== (oneD ? size : size * size * size) * 3) throw new CubeError("count");
  return { size, ...(oneD ? { oneD: true } : {}), data: Float32Array.from(values), ...(min ? { min } : {}), ...(max ? { max } : {}) };
}

// ---------------------------------------------------------------- on clips


// ------------------------------------------------------------ over time

type Keyed = Pick<Clip, "color" | "keyframes">;

const keysOf = (c: Keyed, k: ColorControl): readonly Keyframe[] | undefined => {
  const list = c.keyframes?.[k];
  return list && list.length ? list : undefined;
};
const limit = (v: number) => Math.max(-1, Math.min(1, v));

/** True when a control has keyframes (its value comes from them, not from `color`). */
export function hasColorKeys(c: Pick<Clip, "keyframes">): boolean {
  return COLOR_CONTROLS.some((k) => !!c.keyframes?.[k]?.length);
}

/** True when the colour changes over time: it is on and a control has keyframes with different values. */
export function hasAnimatedColor(c: Keyed): boolean {
  return !!c.color && COLOR_CONTROLS.some((k) => keysOf(c, k)?.some((x, _i, all) => x.v !== all[0].v));
}

/** The clip's colour at local time `t` (seconds from its start): keyframes over the static controls. Undefined: colour is off. */
export function colorAt(c: Keyed, t: number): ColorSettings | undefined {
  if (!c.color) return undefined;
  if (!hasColorKeys(c)) return c.color;
  const out: ColorSettings = { ...c.color };
  for (const k of COLOR_CONTROLS) {
    const list = keysOf(c, k);
    if (list) out[k] = limit(valueAt(list, t));
  }
  return out;
}

/** The value a control comes from when time reaches `t`: at a keyframe a "hold" jumps to, the value held until then. */
function valueBefore(list: readonly Keyframe[], t: number): number {
  const j = list.findIndex((x) => Math.abs(x.t - t) < 1e-9);
  return j > 0 && list[j - 1].ease === "hold" ? list[j - 1].v : valueAt(list, t);
}

/** One table of a colour that changes: the colour at `t` (seconds from the clip's start). */
export interface ColorSample {
  t: number;
  color: ColorSettings;
}

/**
 * Pieces a stretch between two keyframes is cut into, so the mix of tables follows the controls:
 * [a straight stretch, an eased one (ease, easeIn, easeOut)]. The first choice that fits `MAX_COLOR_SAMPLES` is used.
 */
export const COLOR_STEPS: readonly (readonly [number, number])[] = [[4, 8], [2, 4], [1, 2], [1, 1]];
/** The most tables of one clip (each is a file for the render and a texture for the preview). */
export const MAX_COLOR_SAMPLES = 40;

/**
 * A colour that changes over time as a row of tables, in time order;
 * undefined when it does not change (one table: `colorAt(c, 0)`).
 *
 * One sample at each keyframe of a control that changes; more, evenly spaced,
 * inside a stretch where a control moves (`COLOR_STEPS`); and where a "hold"
 * jumps, two samples at the same time (the colour held until there, then the
 * new one), so nothing is mixed across the jump.
 */
export function colorSamples(c: Keyed): ColorSample[] | undefined {
  if (!hasAnimatedColor(c)) return undefined;
  const lists = COLOR_CONTROLS.map((k) => keysOf(c, k)).filter((l): l is readonly Keyframe[] => !!l && l.some((x) => x.v !== l[0].v));
  const keyTimes = [...new Set(lists.flatMap((l) => l.map((x) => x.t)))].sort((a, b) => a - b);
  /** How the controls cross the stretch from `a` to `b`: on a curve, on a straight line, or not at all (held, or still). */
  const crossing = (a: number, b: number): "curve" | "line" | "none" => {
    let how: "curve" | "line" | "none" = "none";
    for (const l of lists) {
      const i = l.findIndex((x, n) => x.t <= a + 1e-9 && n + 1 < l.length && l[n + 1].t >= b - 1e-9);
      if (i < 0 || l[i].v === l[i + 1].v || l[i].ease === "hold") continue;
      if (l[i].ease !== "linear") return "curve";
      how = "line";
    }
    return how;
  };
  let times = keyTimes;
  for (const [line, curve] of COLOR_STEPS) {
    times = [];
    keyTimes.forEach((t, i) => {
      times.push(t);
      const next = keyTimes[i + 1];
      if (next === undefined) return;
      const how = crossing(t, next);
      const steps = how === "curve" ? curve : how === "line" ? line : 1;
      for (let j = 1; j < steps; j++) times.push(t + ((next - t) * j) / steps);
    });
    if (times.length <= MAX_COLOR_SAMPLES) break;
  }
  const out: ColorSample[] = [];
  for (const t of times) {
    const jump = lists.some((l) => valueBefore(l, t) !== valueAt(l, t));
    if (jump) {
      const before: ColorSettings = { ...c.color };
      for (const k of COLOR_CONTROLS) {
        const list = keysOf(c, k);
        if (list) before[k] = limit(valueBefore(list, t));
      }
      out.push({ t, color: before });
    }
    out.push({ t, color: colorAt(c, t)! });
  }
  return out;
}

/**
 * Where a local time falls in a row of tables: between `a` and `b`, `w` of the
 * way (0: all `a`; `a === b` when one table is the whole picture). `w` is
 * rounded to four decimals, so the render's command and the preview's shader
 * get the same number.
 */
export function colorMixAt(samples: readonly ColorSample[], t: number): { a: number; b: number; w: number } {
  let i = -1;
  for (let n = 0; n < samples.length && samples[n].t <= t; n++) i = n;
  if (i < 0) return { a: 0, b: 0, w: 0 };
  if (i === samples.length - 1) return { a: i, b: i, w: 0 };
  const w = Math.round(((t - samples[i].t) / (samples[i + 1].t - samples[i].t)) * 1e4) / 1e4;
  if (w <= 0) return { a: i, b: i, w: 0 };
  if (w >= 1) return { a: i + 1, b: i + 1, w: 0 };
  return { a: i, b: i + 1, w };
}

/** Takes the colour keyframes off a clip (in place). */
function dropColorKeys(c: Clip): void {
  if (!c.keyframes) return;
  for (const k of COLOR_CONTROLS) delete c.keyframes[k];
  if (!Object.keys(c.keyframes).length) delete c.keyframes;
}

/** The static colour a clip shows at local time `t`: its keyframes turned into plain values (a freeze frame, a copy). */
export function colorFrozenAt(c: Keyed, t: number): ColorSettings | undefined {
  const at = colorAt(c, t);
  return at ? cleanColor(at) : undefined;
}

/** A clip with a picture (colour applies to it): anything but a sound file. */
export function colorApplies(p: Pick<Project, "assets">, c: Pick<Clip, "asset">): boolean {
  const a = p.assets.find((x) => x.id === c.asset);
  return !!a && a.type !== "audio";
}

/**
 * Sets or clears (`undefined`) a clip's colour. The same project when nothing changes.
 * Turning it off takes its keyframes too (they would come back, unseen, with the next look);
 * `keys: "drop"` does the same while it stays on (the reset button).
 */
export function setClipColor(p: Project, clipId: string, color: ColorSettings | undefined, opts: { keys?: "keep" | "drop" } = {}): Project {
  const c = p.clips.find((x) => x.id === clipId);
  if (!c) return p;
  const drop = (!color || opts.keys === "drop") && hasColorKeys(c);
  if (!drop && JSON.stringify(c.color) === JSON.stringify(color)) return p;
  return {
    ...p,
    clips: p.clips.map((x) => {
      if (x !== c) return x;
      const { color: _old, ...rest } = x;
      const next: Clip = color ? { ...rest, color: cleanColor(color) } : (rest as Clip);
      if (drop && next.keyframes) {
        next.keyframes = structuredClone(next.keyframes);
        dropColorKeys(next);
      }
      return next;
    }),
  };
}

/** The settings without what says nothing (a control at 0, a strength of 1, a strength with no file). */
export function cleanColor(c: ColorSettings): ColorSettings {
  const out: ColorSettings = {};
  if (c.look) out.look = c.look;
  for (const k of COLOR_CONTROLS) if (Math.abs(c[k] ?? 0) > 1e-4) out[k] = Math.max(-1, Math.min(1, Math.round((c[k] as number) * 1000) / 1000));
  if (c.lut) {
    out.lut = c.lut;
    if (c.lutStrength !== undefined && c.lutStrength < 0.9995) out.lutStrength = clamp01(Math.round(c.lutStrength * 1000) / 1000);
  }
  return out;
}

/** What a clip's colour is made of, keyframes included: two clips with the same text look the same over their time. */
export function colorSignature(c: Keyed): string {
  return JSON.stringify([c.color ?? null, COLOR_CONTROLS.map((k) => c.keyframes?.[k] ?? null)]);
}

/**
 * Gives the colour of `clipId` to every other clip of the same file, its keyframes too (at the same
 * times from each clip's start). Returns the project and how many clips changed.
 */
export function copyColorToFile(p: Project, clipId: string): { project: Project; changed: number } {
  const from = p.clips.find((x) => x.id === clipId);
  if (!from) return { project: p, changed: 0 };
  const want = colorSignature(from);
  let changed = 0;
  const clips = p.clips.map((x) => {
    if (x === from || x.asset !== from.asset || colorSignature(x) === want) return x;
    changed++;
    const { color: _old, ...rest } = x;
    const next: Clip = from.color ? { ...rest, color: { ...from.color } } : (rest as Clip);
    if (next.keyframes) {
      next.keyframes = structuredClone(next.keyframes);
      dropColorKeys(next);
    }
    if (from.color) {
      for (const k of COLOR_CONTROLS) {
        const list = from.keyframes?.[k];
        if (list?.length) next.keyframes = { ...next.keyframes, [k]: structuredClone(list) };
      }
    }
    return next;
  });
  return { project: changed ? { ...p, clips } : p, changed };
}
