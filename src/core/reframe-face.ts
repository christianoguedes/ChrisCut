/**
 * Auto reframe's "Who speaks": the mouth reader (Node only: ONNX Runtime).
 * For each person box of a frame it finds the face and returns how open the
 * mouth is (the inner lips' distance ÷ the face's height, forehead to chin).
 * The analysis (reframe-analyze.ts) calls it on the frames inside speech; the
 * pure part (reframe-speaker.ts) then compares how much each mouth changes
 * from frame to frame to tell who speaks.
 *
 * It does exactly what the measured prototype does
 * (docs/speaker-reframe/proto.py; numbers in docs/PLAN-SPEAKER-REFRAME.md, 3.4),
 * with Google's MediaPipe Face Landmarker as two ONNX files
 * (src/server/face-model.ts):
 *
 * 1. A face region (`{ cx, cy, side }`, frame px) is kept per person between
 *    frames. A person box reuses a kept region whose centre is inside it
 *    (±20 px) and that no other box took.
 * 2. No region: the face detector (BlazeFace short range) on a square crop of
 *    the top of the box (side 0.8 × box width, centred 0.42 × side below its
 *    top), 128×128, nearest pixel, black outside, values rgb / 127.5 - 1.
 *    896 anchors (16×16 × 2, then 8×8 × 6); the best one under 0.5 means no
 *    face. Region: the face's centre, side 1.6 × its larger size.
 * 3. Landmarks on a square crop of the region, 256×256, values rgb / 255:
 *    478 points (crop px) and a presence logit (under 0.5: no face, the
 *    region is forgotten). Opening = |p13 − p14| ÷ |p10 − p152|. Next region:
 *    the points' bounding box centre, side 1.5 × its longer side.
 */
import { existsSync } from "node:fs";
import { t } from "../i18n/index.js";
import { providers } from "./reframe-analyze.js";

/** Reads the mouth opening of the people of one frame. Keeps what it needs between frames of one analysis. */
export interface MouthReader {
  /** `boxes`: person boxes in fractions of the frame. Returns one value per box: opening ÷ face height, or null (no face). */
  read(rgb: Uint8Array, width: number, height: number, boxes: readonly number[][]): Promise<(number | null)[]>;
}

/** What the reader needs of an ONNX Runtime session (tests inject a fake one). */
export interface FaceSession {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: ArrayLike<number> | Float32Array; dims: readonly number[] }>>;
}

/** Sessions and the tensor constructor (tests: fakes, through the factory's third parameter). */
export interface FaceSessions {
  detector: FaceSession;
  landmarks: FaceSession;
  tensor(data: Float32Array, dims: number[]): unknown;
}

export type MouthReaderFactory = (models: { detector: string; landmarks: string }, opts: { gpu?: boolean }, sessions?: () => Promise<FaceSessions>) => MouthReader;

/** Face detector input side (px). */
export const DETECTOR_SIZE = 128;
/** Landmarks input side (px). */
export const LANDMARKS_SIZE = 256;
/** A face below this (sigmoid) is no face. */
export const FACE_SCORE = 0.5;
/** A kept region is reused when its centre is within the box plus this many px on each side. */
const REUSE_PX = 20;

export interface FaceRegion {
  /** Centre and side of the square, frame px. */
  cx: number;
  cy: number;
  side: number;
}

/**
 * The detector's anchors (x, y in 0..1), in the model's order: a 16×16 grid
 * with 2 anchors per cell, then an 8×8 grid with 6 per cell, rows first.
 */
export function faceAnchors(): Float32Array {
  const out: number[] = [];
  for (const [g, n] of [
    [16, 2],
    [8, 6],
  ] as const) {
    for (let y = 0; y < g; y++) for (let x = 0; x < g; x++) for (let k = 0; k < n; k++) out.push((x + 0.5) / g, (y + 0.5) / g);
  }
  return Float32Array.from(out);
}
let anchorCache: Float32Array | null = null;
const anchors = () => (anchorCache ??= faceAnchors());

/**
 * A square crop of an RGB24 frame centred at (cx, cy), `side` px, resized to
 * `size`×`size` by the nearest pixel (the prototype's: index = trunc of the
 * pixel centre's position), black outside the frame. Values 0–255, HWC.
 */
export function squareCrop(rgb: ArrayLike<number>, width: number, height: number, cx: number, cy: number, side: number, size: number): Float32Array {
  const out = new Float32Array(size * size * 3);
  const step = side / size;
  const x0 = cx - side / 2;
  const y0 = cy - side / 2;
  const xs = new Int32Array(size);
  for (let i = 0; i < size; i++) xs[i] = Math.trunc(x0 + (i + 0.5) * step);
  for (let j = 0; j < size; j++) {
    const y = Math.trunc(y0 + (j + 0.5) * step);
    if (y < 0 || y >= height) continue;
    for (let i = 0; i < size; i++) {
      const x = xs[i];
      if (x < 0 || x >= width) continue;
      const s = (y * width + x) * 3;
      const d = (j * size + i) * 3;
      out[d] = rgb[s];
      out[d + 1] = rgb[s + 1];
      out[d + 2] = rgb[s + 2];
    }
  }
  return out;
}

const sigmoid = (v: number) => 1 / (1 + Math.exp(-Math.max(-50, Math.min(50, v))));

/** Mouth opening from the 478 points (`[x, y, …]` per point, any stride ≥ 2): |p13 − p14| ÷ |p10 − p152|; null when the face has no height. */
export function mouthOpening(points: ArrayLike<number>, stride = 3): number | null {
  const p = (i: number) => [points[i * stride], points[i * stride + 1]];
  const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const face = d(p(10), p(152));
  return face > 0 ? d(p(13), p(14)) / face : null;
}

/** The face in the detector's output: centre and size in fractions of the crop, or null (no face). */
export function decodeFace(regressors: ArrayLike<number>, scores: ArrayLike<number>): { x: number; y: number; w: number; h: number; score: number } | null {
  const a = anchors();
  const n = Math.min(scores.length, a.length / 2);
  let best = -1;
  let bestS = -Infinity;
  for (let i = 0; i < n; i++) {
    const s = scores[i];
    if (s > bestS) [best, bestS] = [i, s];
  }
  if (best < 0) return null;
  const score = sigmoid(bestS);
  if (score < FACE_SCORE) return null;
  const r = best * 16;
  return { x: regressors[r] / DETECTOR_SIZE + a[best * 2], y: regressors[r + 1] / DETECTOR_SIZE + a[best * 2 + 1], w: regressors[r + 2] / DETECTOR_SIZE, h: regressors[r + 3] / DETECTOR_SIZE, score };
}

type Ort = typeof import("onnxruntime-node");
const loaded = new Map<string, Promise<FaceSessions>>();

/** Both sessions of the model files, loaded once per pair of files and choice of processor. */
function ortSessions(models: { detector: string; landmarks: string }, gpu: boolean): Promise<FaceSessions> {
  const key = `${models.detector}|${models.landmarks}|${gpu}`;
  let s = loaded.get(key);
  if (!s) {
    s = (async () => {
      if (!existsSync(models.detector) || !existsSync(models.landmarks)) throw new Error(t("reframe.faceModelMissing"));
      let ort: Ort;
      try {
        const mod = (await import("onnxruntime-node")) as Ort & { default?: Ort };
        ort = mod.InferenceSession ? mod : mod.default!;
      } catch (e) {
        throw new Error(t("reframe.noRuntime", { message: String((e as Error).message).slice(0, 300) }));
      }
      const open = async (file: string) => {
        try {
          return await ort.InferenceSession.create(file, { executionProviders: providers(gpu) });
        } catch (e) {
          if (!gpu) throw new Error(t("reframe.noRuntime", { message: String((e as Error).message).slice(0, 300) }));
          return ort.InferenceSession.create(file, { executionProviders: ["cpu"] });
        }
      };
      const [detector, landmarks] = await Promise.all([open(models.detector), open(models.landmarks)]);
      return {
        detector: detector as unknown as FaceSession,
        landmarks: landmarks as unknown as FaceSession,
        tensor: (data, dims) => new ort.Tensor("float32", data, dims),
      };
    })();
    s.catch(() => loaded.delete(key));
    loaded.set(key, s);
  }
  return s;
}

/** Forgets the loaded face model (it was removed or downloaded again). */
export function forgetFaceModel(): void {
  loaded.clear();
}

/** The mouth reader of the face model's two files (one per analysis: it keeps the face regions between frames). */
export const faceMouthReader: MouthReaderFactory = (models, opts, sessions) => {
  const get = sessions ?? (() => ortSessions(models, !!opts.gpu));
  let regions: FaceRegion[] = [];

  const detect = async (s: FaceSessions, rgb: Uint8Array, w: number, h: number, box: number[]): Promise<FaceRegion | null> => {
    const [x1, y1, x2] = box;
    const side = 0.8 * (x2 - x1);
    if (!(side > 0)) return null;
    const cx = (x1 + x2) / 2;
    const cy = y1 + 0.42 * side;
    const c = squareCrop(rgb, w, h, cx, cy, side, DETECTOR_SIZE);
    for (let i = 0; i < c.length; i++) c[i] = c[i] / 127.5 - 1;
    const out = await s.detector.run({ [s.detector.inputNames[0] ?? "input"]: s.tensor(c, [1, DETECTOR_SIZE, DETECTOR_SIZE, 3]) });
    const names = s.detector.outputNames;
    const regName = names.includes("regressors") ? "regressors" : names[0];
    const clsName = names.includes("classificators") ? "classificators" : names.find((n) => n !== regName)!;
    const f = decodeFace(out[regName].data, out[clsName].data);
    if (!f) return null;
    return { cx: cx - side / 2 + f.x * side, cy: cy - side / 2 + f.y * side, side: 1.6 * Math.max(f.w, f.h) * side };
  };

  const landmarks = async (s: FaceSessions, rgb: Uint8Array, w: number, h: number, r: FaceRegion): Promise<{ opening: number | null; next: FaceRegion } | null> => {
    const c = squareCrop(rgb, w, h, r.cx, r.cy, r.side, LANDMARKS_SIZE);
    for (let i = 0; i < c.length; i++) c[i] /= 255;
    const out = await s.landmarks.run({ [s.landmarks.inputNames[0]]: s.tensor(c, [1, LANDMARKS_SIZE, LANDMARKS_SIZE, 3]) });
    const [ptsName, presName] = s.landmarks.outputNames;
    const pres = out[presName].data[0];
    if (sigmoid(pres) < FACE_SCORE) return null;
    const raw = out[ptsName].data;
    const k = r.side / LANDMARKS_SIZE;
    const x0 = r.cx - r.side / 2;
    const y0 = r.cy - r.side / 2;
    const pts = new Float64Array(478 * 2);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < 478; i++) {
      const x = x0 + raw[i * 3] * k;
      const y = y0 + raw[i * 3 + 1] * k;
      pts[i * 2] = x;
      pts[i * 2 + 1] = y;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    return { opening: mouthOpening(pts, 2), next: { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, side: 1.5 * Math.max(maxX - minX, maxY - minY) } };
  };

  return {
    async read(rgb, width, height, boxes) {
      const s = await get();
      const px = boxes.map((b) => [b[0] * width, b[1] * height, b[2] * width, b[3] * height]);
      const taken = new Set<FaceRegion>();
      const next: FaceRegion[] = [];
      const out: (number | null)[] = [];
      for (const b of px) {
        let r = regions.find((g) => !taken.has(g) && g.cx >= b[0] - REUSE_PX && g.cx <= b[2] + REUSE_PX) ?? null;
        if (r) taken.add(r);
        else r = await detect(s, rgb, width, height, b);
        if (!r) {
          out.push(null);
          continue;
        }
        const l = await landmarks(s, rgb, width, height, r);
        if (!l) {
          out.push(null);
          continue;
        }
        next.push(l.next);
        out.push(l.opening);
      }
      regions = next;
      return out;
    },
  };
};
