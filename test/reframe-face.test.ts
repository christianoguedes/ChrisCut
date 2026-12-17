/**
 * The mouth reader of "Who speaks" (src/core/reframe-face.ts): the face
 * detector's anchors and decoding, the square crop, the mouth opening from
 * the landmarks, and the reader itself over FAKE sessions (scripted outputs:
 * never the real model), which keeps each face's region from one frame to the
 * next and runs the detector again only when a person moved away from it.
 * With CHRIS_FACE (a folder with the two real files) one more block runs the
 * real model on a picture with no face.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { decodeFace, DETECTOR_SIZE, faceAnchors, faceMouthReader, LANDMARKS_SIZE, mouthOpening, squareCrop, type FaceSession, type FaceSessions } from "../src/core/reframe-face.js";

describe("face detector anchors and decoding", () => {
  it("896 anchors: a 16×16 grid with 2 per cell, then an 8×8 grid with 6 per cell, rows first", () => {
    const a = faceAnchors();
    expect(a.length).toBe(896 * 2);
    expect([a[0], a[1], a[2], a[3]]).toEqual([1 / 32, 1 / 32, 1 / 32, 1 / 32]);
    // The second cell of the first row.
    expect([a[4], a[5]]).toEqual([3 / 32, 1 / 32]);
    // The 8×8 grid starts at anchor 512.
    expect([a[1024], a[1025]]).toEqual([1 / 16, 1 / 16]);
    expect([a[1790], a[1791]]).toEqual([15 / 16, 15 / 16]);
  });

  it("the best score above 0.5 gives the face: offset from its anchor, size, in fractions of the crop", () => {
    const anchors = faceAnchors();
    const scores = new Float32Array(896).fill(-10);
    const regs = new Float32Array(896 * 16);
    const i = 700;
    scores[i] = 4;
    regs.set([12.8, -6.4, 64, 32], i * 16);
    const f = decodeFace(regs, scores)!;
    expect(f.x).toBeCloseTo(anchors[i * 2] + 0.1, 6);
    expect(f.y).toBeCloseTo(anchors[i * 2 + 1] - 0.05, 6);
    expect(f.w).toBeCloseTo(0.5, 6);
    expect(f.h).toBeCloseTo(0.25, 6);
    expect(f.score).toBeCloseTo(1 / (1 + Math.exp(-4)), 6);
    // Nothing sure enough: no face.
    scores[i] = -0.5;
    expect(decodeFace(regs, scores)).toBeNull();
  });
});

describe("the square crop", () => {
  it("nearest pixel, black outside the frame, RGB in 0–255", () => {
    // 4×2 frame: pixel (x, y) = (10x + y, 100 + x, 200 + y).
    const w = 4;
    const h = 2;
    const rgb = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb.set([10 * x + y, 100 + x, 200 + y], (y * w + x) * 3);
    // A 2 px square at the centre of pixel (2, 1)'s top-left corner, sampled 2×2: pixels (1,0), (2,0), (1,1), (2,1).
    const c = squareCrop(rgb, w, h, 2, 1, 2, 2);
    expect(Array.from(c)).toEqual([10, 101, 200, 20, 102, 200, 11, 101, 201, 21, 102, 201]);
    // Mostly outside on the left and the top: black there (positions are truncated toward zero, as the prototype did).
    const out = squareCrop(rgb, w, h, -1, -1, 2, 2);
    expect(Array.from(out.slice(0, 9))).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(Array.from(out.slice(9))).toEqual([0, 100, 200]);
  });
});

describe("the mouth opening", () => {
  /** 478 points, stride 3, all at (128, 128) but the forehead (10), chin (152) and lips (13, 14). */
  const face = (open: number, stride = 3): Float32Array => {
    const p = new Float32Array(478 * stride);
    for (let i = 0; i < 478; i++) p.set([128, 128], i * stride);
    p.set([128, 64], 10 * stride);
    p.set([128, 192], 152 * stride);
    p.set([128, 120], 13 * stride);
    p.set([128, 120 + open * 128], 14 * stride);
    return p;
  };

  it("the gap between the lips over the face's height", () => {
    expect(mouthOpening(face(0.1))).toBeCloseTo(0.1, 6);
    expect(mouthOpening(face(0))).toBe(0);
    expect(mouthOpening(face(0.25, 2), 2)).toBeCloseTo(0.25, 6);
  });

  it("no face height: null", () => {
    const p = new Float32Array(478 * 3);
    expect(mouthOpening(p)).toBeNull();
  });
});

describe("the reader (fake sessions)", () => {
  /** Detector: one face at the centre of its crop, half its width. Landmarks: the face above with a given opening, or none. */
  function fakeSessions(o: { open: () => number; present?: () => boolean }) {
    const calls = { detector: 0, landmarks: 0 };
    const centre = 896 - 6 * (8 * 4 + 4); // an 8×8 anchor near the middle
    const detector: FaceSession = {
      inputNames: ["input"],
      outputNames: ["regressors", "classificators"],
      async run(feeds) {
        calls.detector++;
        expect((feeds.input as { dims: number[] }).dims).toEqual([1, DETECTOR_SIZE, DETECTOR_SIZE, 3]);
        const a = faceAnchors();
        const scores = new Float32Array(896).fill(-10);
        const regs = new Float32Array(896 * 16);
        scores[centre] = 5;
        regs.set([(0.5 - a[centre * 2]) * DETECTOR_SIZE, (0.5 - a[centre * 2 + 1]) * DETECTOR_SIZE, 64, 64], centre * 16);
        return { regressors: { data: regs, dims: [1, 896, 16] }, classificators: { data: scores, dims: [1, 896, 1] } };
      },
    };
    const landmarks: FaceSession = {
      inputNames: ["input_12"],
      outputNames: ["Identity", "Identity_1"],
      async run(feeds) {
        calls.landmarks++;
        expect((feeds.input_12 as { dims: number[] }).dims).toEqual([1, LANDMARKS_SIZE, LANDMARKS_SIZE, 3]);
        const p = new Float32Array(478 * 3);
        for (let i = 0; i < 478; i++) p.set([128, 128], i * 3);
        p.set([96, 64], 10 * 3);
        p.set([160, 192], 152 * 3);
        p.set([128, 120], 13 * 3);
        p.set([128, 120 + o.open() * Math.hypot(64, 128)], 14 * 3);
        return { Identity: { data: p, dims: [1, 1434] }, Identity_1: { data: [o.present?.() === false ? -5 : 5], dims: [1, 1] } };
      },
    };
    const sessions: FaceSessions = { detector, landmarks, tensor: (data, dims) => ({ data, dims }) };
    return { calls, sessions: async () => sessions };
  }
  const W = 640;
  const H = 360;
  const frame = new Uint8Array(W * H * 3);
  const LEFT = [0.1, 0.2, 0.3, 0.95];
  const RIGHT = [0.6, 0.2, 0.8, 0.95];
  const models = { detector: path.join("no", "detector.onnx"), landmarks: path.join("no", "landmarks.onnx") };

  it("one value per person; the faces found once are followed from frame to frame", async () => {
    let open = 0.2;
    const fake = fakeSessions({ open: () => open });
    const reader = faceMouthReader(models, {}, fake.sessions);
    const first = await reader.read(frame, W, H, [LEFT, RIGHT]);
    expect(first.map((v) => Math.round(v! * 1000) / 1000)).toEqual([0.2, 0.2]);
    expect(fake.calls).toEqual({ detector: 2, landmarks: 2 });
    // The same people a frame later: the landmarks only.
    open = 0.05;
    const second = await reader.read(frame, W, H, [LEFT, RIGHT]);
    expect(second.map((v) => Math.round(v! * 1000) / 1000)).toEqual([0.05, 0.05]);
    expect(fake.calls).toEqual({ detector: 2, landmarks: 4 });
    // One of them far from where their face was: found again.
    await reader.read(frame, W, H, [LEFT, [0.85, 0.2, 0.99, 0.95]]);
    expect(fake.calls.detector).toBe(3);
  });

  it("no face in the landmarks crop: null for that person, and found again on the next frame", async () => {
    let present = true;
    const fake = fakeSessions({ open: () => 0.1, present: () => present });
    const reader = faceMouthReader(models, {}, fake.sessions);
    await reader.read(frame, W, H, [LEFT]);
    present = false;
    expect(await reader.read(frame, W, H, [LEFT])).toEqual([null]);
    present = true;
    const detections = fake.calls.detector;
    expect((await reader.read(frame, W, H, [LEFT]))[0]).toBeCloseTo(0.1, 3);
    expect(fake.calls.detector).toBe(detections + 1);
  });
});

describe.skipIf(!process.env.CHRIS_FACE)("the real face model (CHRIS_FACE)", () => {
  it("runs on a frame with no face and says so", async () => {
    const dir = process.env.CHRIS_FACE!;
    const reader = faceMouthReader({ detector: path.join(dir, "face_detector.onnx"), landmarks: path.join(dir, "face_landmarks_detector.onnx") }, {});
    const W = 320;
    const H = 180;
    const grey = new Uint8Array(W * H * 3).fill(128);
    expect(await reader.read(grey, W, H, [[0.3, 0.1, 0.7, 0.95]])).toEqual([null]);
  });
});
