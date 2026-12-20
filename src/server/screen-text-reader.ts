/**
 * The text on screen, the reader (Node only: ONNX Runtime): PP-OCRv6 small's
 * detector and recogniser (screen-text-model.ts) over one frame at a time.
 * The arithmetic around the two networks is pure (src/core/ocr.ts).
 *
 * Runs are chained on one promise (a frame never overlaps another, nor a
 * query), on the processor with at most half the cores, like the footage index.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { cropInput, cropWidth, ctcDecode, detInput, frameSize, readCharacters, resizeRgb, REC_BATCH, REC_HEIGHT, REC_MIN_SCORE, REC_MIN_WIDTH, textBoxes } from "../core/ocr.js";
import type { ScreenLine } from "../core/screen-text.js";
import { t } from "../i18n/index.js";
import { footageThreads, loadOrt, type Ort } from "./footage-index.js";
import type { ScreenTextModelFiles } from "./screen-text-model.js";

export interface ScreenTextReader {
  /** The lines of one frame, RGB24 `width × height` (best at `frameSize`: another size is scaled to it), top to bottom. Calls never overlap. */
  read(rgb: Uint8Array, width: number, height: number): Promise<ScreenLine[]>;
  /** Frees the model (it loads again at the next call). */
  release?(): Promise<void>;
}

type Session = import("onnxruntime-node").InferenceSession;

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The real reader of the downloaded model's files. */
export function ppocrReader(files: ScreenTextModelFiles, opts: { threads?: number } = {}): ScreenTextReader {
  const threads = opts.threads ?? footageThreads();
  let loaded: Promise<{ ort: Ort; det: Session; rec: Session; chars: string[] }> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const load = async () => {
    if (!existsSync(files.det) || !existsSync(files.rec) || !existsSync(files.dict)) throw new Error(t("screenText.modelMissing"));
    const chars = readCharacters(await readFile(files.dict, "utf8"));
    let ort: Ort;
    try {
      ort = await loadOrt();
      const o = { executionProviders: ["cpu"], intraOpNumThreads: threads, interOpNumThreads: 1 };
      return { ort, chars, det: await ort.InferenceSession.create(files.det, o), rec: await ort.InferenceSession.create(files.rec, o) };
    } catch (e) {
      throw new Error(t("screenText.noRuntime", { message: String((e as Error).message).slice(0, 300) }));
    }
  };
  const run = async (given: Uint8Array, givenWidth: number, givenHeight: number): Promise<ScreenLine[]> => {
    // The detector needs both sides in multiples of 32: the service's frames already are (FrameReader at frameSize).
    const { width, height } = frameSize(givenWidth, givenHeight);
    const rgb = width === givenWidth && height === givenHeight ? given : resizeRgb(given, givenWidth, givenHeight, width, height);
    loaded ??= load();
    loaded.catch(() => (loaded = null));
    const { ort, det, rec, chars } = await loaded;
    const detOut = await det.run({ [det.inputNames[0]]: new ort.Tensor("float32", detInput(rgb, width, height), [1, 3, height, width]) });
    const map = detOut[det.outputNames[0]];
    const [mh, mw] = map.dims.slice(-2) as number[];
    const boxes = textBoxes(map.data as Float32Array, mw, mh);
    if (!boxes.length) return [];
    // Map pixels → picture pixels (the same size for this detector; kept general).
    const sx = width / mw;
    const sy = height / mh;
    const quads = boxes.map((b) => b.quad.map(([x, y]) => [x * sx, y * sy]) as typeof b.quad);
    const order = quads.map((q, i) => ({ i, w: cropWidth(q).width })).sort((a, b) => a.w - b.w);
    const read: { text: string; score: number }[] = new Array(quads.length);
    for (let k = 0; k < order.length; k += REC_BATCH) {
      const group = order.slice(k, k + REC_BATCH);
      const batchWidth = Math.max(REC_MIN_WIDTH, ...group.map((g) => g.w));
      const each = 3 * REC_HEIGHT * batchWidth;
      const input = new Float32Array(each * group.length);
      group.forEach((g, j) => cropInput(rgb, width, height, quads[g.i], input.subarray(j * each, (j + 1) * each), batchWidth));
      const out = await rec.run({ [rec.inputNames[0]]: new ort.Tensor("float32", input, [group.length, 3, REC_HEIGHT, batchWidth]) });
      const probs = out[rec.outputNames[0]];
      const [, steps, classes] = probs.dims as number[];
      group.forEach((g, j) => (read[g.i] = ctcDecode(probs.data as Float32Array, j * steps * classes, steps, classes, chars)));
    }
    const lines: ScreenLine[] = [];
    quads.forEach((q, i) => {
      const { text, score } = read[i];
      if (!text.trim() || score < REC_MIN_SCORE) return;
      const xs = q.map((p) => p[0]);
      const ys = q.map((p) => p[1]);
      const x = Math.min(...xs) / width;
      const y = Math.min(...ys) / height;
      lines.push({ text: text.trim(), score: r3(score), box: [r3(x), r3(y), r3(Math.max(...xs) / width - x), r3(Math.max(...ys) / height - y)] });
    });
    return lines;
  };
  return {
    read(rgb, width, height) {
      const p = chain.then(() => run(rgb, width, height));
      chain = p.catch(() => {});
      return p;
    },
    async release() {
      await chain;
      const p = loaded;
      loaded = null;
      await p?.then((s) => Promise.all([s.det.release(), s.rec.release()])).catch(() => {});
    },
  };
}
