/**
 * The text on screen, pure parts: the OCR's geometry and decoding
 * (src/core/ocr.ts), the lines that stay on screen, their search and what the
 * assistant reads (src/core/screen-text.ts), the visual log's "written" lines
 * (src/core/visual-log.ts) and the one relevance scale with the screen hits
 * (`mergeHits` in src/core/footage-search.ts). No model: the real one is
 * checked against rapidocr in docs/screen-text/compare.
 */
import { describe, expect, it } from "vitest";
import { joinRelevance, mergeHits, pictureRelevance, SCREEN_PARTIAL, screenRelevance, WEAK_SIMILARITY, type TextHit, type VisualHit } from "../src/core/footage-search.js";
import { ctcDecode, cropWidth, frameSignature, frameSize, minAreaRect, readCharacters, resizeRgb, sameFrame, textBoxes, type Quad } from "../src/core/ocr.js";
import {
  decodeScreenIndex, emptyScreenIndex, encodeScreenIndex, placeWords, screenSegments, screenTextForModel, searchScreen, shownSegments, textLikeness,
  type ScreenLine, type ScreenSegment,
} from "../src/core/screen-text.js";
import { sceneTable, visualLogForModel, writtenDuring, type VisualLog } from "../src/core/visual-log.js";

const line = (text: string, box: ScreenLine["box"] = [0.1, 0.1, 0.5, 0.06], score = 0.95): ScreenLine => ({ text, score, box });
const seg = (start: number, end: number, text: string, o: Partial<ScreenSegment> = {}): ScreenSegment => ({ start, end, text, readings: [text], score: 0.95, box: [0.1, 0.1, 0.5, 0.06], ...o });

describe("the OCR's pieces", () => {
  it("reads a frame with its short side at 736 and both sides multiples of 32", () => {
    expect(frameSize(1920, 1080)).toEqual({ width: 1312, height: 736 });
    expect(frameSize(1280, 720)).toEqual({ width: 1312, height: 736 });
    expect(frameSize(1080, 1920)).toEqual({ width: 736, height: 1312 });
    expect(frameSize(3840, 2160)).toEqual(frameSize(1920, 1080));
  });

  it("scales a frame given at another size", () => {
    const rgb = new Uint8Array(4 * 2 * 3);
    for (let i = 0; i < 8; i++) rgb.set(i % 4 < 2 ? [0, 0, 0] : [200, 100, 50], i * 3);
    const out = resizeRgb(rgb, 4, 2, 8, 4);
    expect(out).toHaveLength(8 * 4 * 3);
    expect([...out.subarray(0, 3)]).toEqual([0, 0, 0]);
    expect([...out.subarray(7 * 3, 8 * 3)]).toEqual([200, 100, 50]);
    expect(resizeRgb(rgb, 4, 2, 4, 2)).toEqual(rgb);
  });

  it("knows a frame it has just read (a still title) and not one that changed", () => {
    const w = 96;
    const h = 54;
    const a = new Uint8Array(w * h * 3).fill(100);
    const b = Uint8Array.from(a, (v, i) => v + (i % 7 === 0 ? 1 : 0));
    const c = Uint8Array.from(a, (v, i) => (i < (w * h * 3) / 4 ? 200 : v));
    const sa = frameSignature(a, w, h);
    expect(sameFrame(sa, frameSignature(b, w, h))).toBe(true);
    expect(sameFrame(sa, frameSignature(c, w, h))).toBe(false);
    expect(sameFrame(null, sa)).toBe(false);
  });

  it("finds the rotated rectangle of least area", () => {
    const r = minAreaRect([[0, 0], [10, 0], [10, 4], [0, 4], [5, 2]]);
    expect(r.w * r.h).toBeCloseTo(40, 6);
    expect(r.cx).toBeCloseTo(5);
    expect(r.cy).toBeCloseTo(2);
    // A diamond: the square turned 45°.
    const d = minAreaRect([[5, 0], [10, 5], [5, 10], [0, 5]]);
    expect(d.w * d.h).toBeCloseTo(50, 6);
  });

  it("turns the detector's map into text boxes, top to bottom then left to right", () => {
    const w = 200;
    const h = 100;
    const map = new Float32Array(w * h);
    const fill = (x0: number, y0: number, x1: number, y1: number, v = 0.9) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) map[y * w + x] = v;
    };
    fill(120, 20, 180, 32); // top right
    fill(20, 22, 90, 34); // top left (same row: tops within 10 px)
    fill(30, 70, 170, 84); // bottom
    fill(5, 50, 7, 52); // a speck: too small
    fill(60, 50, 100, 60, 0.3); // over the threshold but a weak box
    const boxes = textBoxes(map, w, h);
    expect(boxes).toHaveLength(3);
    const lefts = boxes.map((b) => Math.min(...b.quad.map((p) => p[0])));
    const tops = boxes.map((b) => Math.min(...b.quad.map((p) => p[1])));
    expect(lefts[0]).toBeLessThan(lefts[1]);
    expect(tops[2]).toBeGreaterThan(60);
    // Unclipped: a little larger than the region on every side.
    const first = boxes[0].quad;
    expect(Math.min(...first.map((p) => p[0]))).toBeLessThan(20);
    expect(Math.max(...first.map((p) => p[0]))).toBeGreaterThan(90);
    expect(boxes[0].score).toBeGreaterThan(0.8);
  });

  it("crops each box at 48 px high, turning a tall one", () => {
    const wide: Quad = [[0, 0], [200, 0], [200, 20], [0, 20]];
    expect(cropWidth(wide)).toEqual({ width: 480, turned: false });
    const tall: Quad = [[0, 0], [20, 0], [20, 200], [0, 200]];
    expect(cropWidth(tall)).toEqual({ width: 480, turned: true });
  });

  it("reads the recogniser's characters from its configuration, quoted or not", () => {
    const yml = ["PostProcess:", "  name: CTCLabelDecode", "  character_dict:", "  - a", "  - 'b'", "  - ''''", "  - ' '", "  - ção", "  foo: 1"].join("\n");
    expect(readCharacters(yml)).toEqual(["", "a", "b", "'", " ", "ção", " "]);
    expect(() => readCharacters("x: 1")).toThrow();
  });

  it("decodes CTC: repeats and blanks dropped, the score is the mean of the kept steps", () => {
    const chars = ["", "o", "l", "a"];
    const steps = [1, 1, 0, 2, 0, 2, 3];
    const probs = new Float32Array(steps.length * 4);
    steps.forEach((k, t) => {
      probs.fill(0.05, t * 4, t * 4 + 4);
      probs[t * 4 + k] = k === 3 ? 0.6 : 0.9;
    });
    const r = ctcDecode(probs, 0, steps.length, 4, chars);
    expect(r.text).toBe("olla");
    expect(r.score).toBeCloseTo((0.9 * 3 + 0.6) / 4, 5);
  });
});

describe("the lines that stay on screen", () => {
  it("joins a line read on following seconds (a letter misread, a second missed) and keeps every reading", () => {
    const frames: ScreenLine[][] = [
      [line("PREVENIR PARA PROGREDIR")],
      [line("PREVENIR PARA PROGREDIR"), line("Bruna Costa", [0.1, 0.8, 0.3, 0.05])],
      [line("PREVENIR PARA PR0GREDIR"), line("Bruna Costa", [0.1, 0.8, 0.3, 0.05])],
      [],
      [line("PREVENIR PARA PROGREDIR")],
      [],
      [],
      [line("Outra coisa")],
    ];
    const segs = screenSegments({ frames });
    expect(segs.map((s) => [s.start, s.end, s.text])).toEqual([
      [0, 5, "PREVENIR PARA PROGREDIR"],
      [1, 3, "Bruna Costa"],
      [7, 8, "Outra coisa"],
    ]);
    expect(segs[0].readings).toEqual(["PREVENIR PARA PROGREDIR", "PREVENIR PARA PR0GREDIR"]);
    expect(textLikeness("abc", "abc")).toBe(1);
    expect(textLikeness("abcd", "abxd")).toBe(0.75);
  });

  it("a different text in the same place is a new line", () => {
    const segs = screenSegments({ frames: [[line("Primeiro título")], [line("Segundo assunto")]] });
    expect(segs.map((s) => s.text)).toEqual(["Primeiro título", "Segundo assunto"]);
  });

  it("stores and reads back an index, and refuses a broken one", () => {
    const i = emptyScreenIndex(3);
    i.frames.push([line("A")], []);
    expect(decodeScreenIndex(encodeScreenIndex(i))).toEqual(i);
    expect(decodeScreenIndex("{")).toBeNull();
    expect(decodeScreenIndex(JSON.stringify({ ...i, version: 99 }))).toBeNull();
    expect(decodeScreenIndex(JSON.stringify({ ...i, frames: [[{ text: 1 }]] }))).toBeNull();
  });
});

describe("the search of the text on screen", () => {
  const src = (segments: ScreenSegment[], ranges?: [number, number][]) => [{ asset: "a", segments, ...(ranges ? { ranges } : {}) }];

  it("the whole query in a row scores 1, accents and case aside, and the peak is the middle second", () => {
    const hits = searchScreen(src([seg(10, 15, "Prevenir para PROGREDIR")]), "prevenir para progredir");
    expect(hits).toEqual([expect.objectContaining({ asset: "a", start: 10, end: 15, peak: 12, score: 1, source: "screen", text: "Prevenir para PROGREDIR" })]);
    expect(hits[0].box).toEqual([0.1, 0.1, 0.5, 0.06]);
    expect(searchScreen(src([seg(0, 4, "INSCRIÇÕES ABERTAS")]), "inscricoes abertas")[0].score).toBe(1);
  });

  it("a title over two lines is found, and so are words read glued together", () => {
    const two = [seg(5, 9, "PREVENIR PARA", { box: [0.1, 0.1, 0.4, 0.05] }), seg(5, 9, "PROGREDIR", { box: [0.1, 0.17, 0.3, 0.05] })];
    const h = searchScreen(src(two), "prevenir para progredir")[0];
    expect(h.score).toBe(1);
    expect(h.text).toBe("PREVENIR PARA / PROGREDIR");
    expect(h.box[3]).toBeCloseTo(0.12, 3);
    expect(searchScreen(src([seg(0, 3, "PREVENIRPARAPROGREDIR")]), "prevenir para progredir")[0].score).toBe(1);
  });

  it("part of the query, or a word one letter off, scores less; under half the words is no hit", () => {
    const part = searchScreen(src([seg(0, 3, "matrículas abertas")]), "matrículas abertas até domingo")[0];
    expect(part.score).toBeCloseTo((2 / 4) * 0.9, 3);
    const off = searchScreen(src([seg(0, 3, "PROMOCAQ de verão")]), "promoção")[0];
    expect(off.score).toBeCloseTo(0.8 * 0.9, 3);
    expect(searchScreen(src([seg(0, 3, "produção")]), "promoção")).toEqual([]);
    expect(searchScreen(src([seg(0, 3, "abertas")]), "matrículas abertas até domingo")).toEqual([]);
  });

  it("one line on screen is one hit, and only the searched ranges count", () => {
    const segs = [seg(0, 20, "Fique ligado"), seg(5, 8, "outra linha", { box: [0.1, 0.8, 0.3, 0.05] })];
    expect(searchScreen(src(segs), "fique ligado")).toHaveLength(1);
    const ranged = searchScreen(src(segs, [[12, 16]]), "fique ligado");
    expect(ranged).toHaveLength(1);
    expect(ranged[0].peak).toBeGreaterThanOrEqual(12);
    expect(ranged[0].peak).toBeLessThan(16);
    expect(searchScreen(src(segs, [[30, 40]]), "fique ligado")).toEqual([]);
  });
});

describe("what the assistant reads", () => {
  it("one line per line that stays, with its time and place, the other reading, and no noise", () => {
    const segs = [
      seg(12, 15, "PREVENIR PARA PROGREDIR", { readings: ["PREVENIR PARA PROGREDIR", "PREVENIR PARA PR0GREDIR"] }),
      seg(13, 14, "ok", { box: [0.8, 0.85, 0.1, 0.04] }),
      seg(16, 17, "talvez", { score: 0.6 }),
      seg(20, 30, "Bruna Costa", { box: [0.05, 0.8, 0.3, 0.05] }),
    ];
    expect(shownSegments(segs).map((s) => s.text)).toEqual(["PREVENIR PARA PROGREDIR", "Bruna Costa"]);
    expect(screenTextForModel(segs)).toEqual(['[12.0-15.0 s, top] PREVENIR PARA PROGREDIR (also read "PREVENIR PARA PR0GREDIR")', "[20.0-30.0 s, bottom left] Bruna Costa"]);
    expect(screenTextForModel(segs, { from: 16 })).toEqual(["[20.0-30.0 s, bottom left] Bruna Costa"]);
    expect(screenTextForModel(segs, { max: 1 })).toHaveLength(1);
    expect(placeWords([0.4, 0.45, 0.2, 0.1])).toBe("center");
    expect(placeWords([0.75, 0.05, 0.2, 0.05])).toBe("top right");
    expect(placeWords([0.1, 0.9, 0.8, 0.05])).toBe("bottom");
  });

  it("the visual log puts what is written next to what is said in each scene", () => {
    const written = [
      { start: 0, end: 4, text: "INSCRIÇÕES ABERTAS" },
      { start: 2, end: 9, text: "ufcat.edu.br" },
      { start: 3, end: 4, text: "inscrições abertas" },
    ];
    expect(writtenDuring(written, 0, 3)).toBe("INSCRIÇÕES ABERTAS / ufcat.edu.br");
    expect(writtenDuring(written, 5, 6)).toBe("ufcat.edu.br");
    expect(writtenDuring(written, 10, 12)).toBe("");
    expect(writtenDuring([{ start: 0, end: 2, text: "x".repeat(300) }], 0, 1, 50)).toHaveLength(50);
    const table = sceneTable([{ index: 0, start: 0, end: 3, frames: [1] }, { index: 1, start: 3, end: 12, frames: [7] }] as never, null, written);
    expect(table.split("\n")).toEqual(['0: 0.0–3.0 s — written: "INSCRIÇÕES ABERTAS / ufcat.edu.br"', '1: 3.0–12.0 s — written: "INSCRIÇÕES ABERTAS / ufcat.edu.br"']);
    const log = {
      version: 1,
      fingerprint: "f",
      duration: 12,
      by: "claude",
      at: "2026-12-01T00:00:00Z",
      summary: "Uma chamada.",
      scenes: [
        { index: 0, start: 0, end: 3, caption: "Cartela de título", tags: [] },
        { index: 1, start: 3, end: 12, caption: "Campus visto de cima" },
      ],
    } as unknown as VisualLog;
    const text = visualLogForModel(log, { asset: "a", name: "v.mp4", screen: written });
    expect(text).toContain('0: 0.0–3.0: Cartela de título — written: "INSCRIÇÕES ABERTAS / ufcat.edu.br"');
    expect(text).toContain("written: \"…\" (read on the frames");
    expect(visualLogForModel(log, { asset: "a", name: "v.mp4" })).not.toContain("written");
  });
});

describe("one scale with the text on screen", () => {
  const speech = (start: number, end: number, score: number, asset = "a"): TextHit => ({ asset, start, end, peak: start, score, source: "speech", text: "…" });
  const screen = (start: number, end: number, score: number, asset = "a"): TextHit =>
    ({ asset, start, end, peak: Math.floor((start + end - 1) / 2), score, source: "screen", text: "TÍTULO", box: [0.1, 0.1, 0.5, 0.06], read: 0.9, size: 0.06 }) as TextHit;
  const pic = (peak: number, similarity: number, asset = "a"): VisualHit => ({ asset, start: peak, end: peak + 1, peak, similarity, score: 1 });

  it("a whole match on screen counts 1, a partial one × SCREEN_PARTIAL", () => {
    expect(SCREEN_PARTIAL).toBe(0.8);
    expect(screenRelevance(1)).toBe(1);
    expect(screenRelevance(0.45)).toBeCloseTo(0.36);
    const out = mergeHits([], [screen(30, 34, 0.45), speech(2, 4, 0.5)]);
    expect(out.map((h) => [h.source, h.score])).toEqual([
      ["speech", 0.5],
      ["screen", 0.36],
    ]);
    expect(out[1].box).toEqual([0.1, 0.1, 0.5, 0.06]);
    expect(out[1]).not.toHaveProperty("read");
  });

  it("written where it is said: one row, the speech's, stronger than either", () => {
    const out = mergeHits([], [speech(10, 12, 0.6), screen(12, 15, 1), speech(40, 41, 0.6)]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ source: "speech", start: 10, also: ["screen"], score: 1 });
    const partial = mergeHits([], [speech(10, 12, 0.6), screen(9, 11, 0.5)]);
    expect(partial[0].score).toBeCloseTo(joinRelevance(0.6, 0.4), 3);
    // Another file, or too far: two rows.
    expect(mergeHits([], [speech(10, 12, 0.6), screen(10, 12, 1, "b")])).toHaveLength(2);
    expect(mergeHits([], [speech(10, 12, 0.6), screen(14, 16, 1)])).toHaveLength(2);
  });

  it("a picture inside a screen row joins it, and the row keeps the frame where the text is", () => {
    const sim = WEAK_SIMILARITY + 0.04;
    const out = mergeHits([pic(31, sim)], [screen(30, 34, 0.45)]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ source: "screen", peak: 31, also: ["visual"], similarity: sim });
    expect(out[0].score).toBeCloseTo(joinRelevance(0.36, pictureRelevance(sim)), 3);
    const outside = mergeHits([pic(40, sim)], [screen(30, 34, 0.45)]);
    expect(outside.map((h) => h.source)).toEqual(expect.arrayContaining(["screen", "visual"]));
  });
});
