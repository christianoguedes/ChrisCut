import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run, ffmpegPath } from "../src/core/ffmpeg.js";
import { spawn } from "node:child_process";
import type { Page } from "playwright";
import { ENVELOPE_HOP, makeEnvelope, type AudioEnvelope } from "../src/core/audio-envelope.js";

export const TMP = path.join(path.dirname(fileURLToPath(import.meta.url)), ".tmp");

export async function freshDir(name: string): Promise<string> {
  const dir = path.join(TMP, name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  return dir;
}

/** RGB of pixel (x, y) of the frame at time t, decoded as BT.709 (like players and the browser). */
export function pixelAt(file: string, t: number, x: number, y: number): Promise<[number, number, number]> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), [
      "-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1",
      "-vf", `crop=2:2:${x - (x % 2)}:${y - (y % 2)},scale=1:1:flags=area:in_color_matrix=bt709:in_range=tv,format=rgb24`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => {
      const b = Buffer.concat(chunks);
      if (code !== 0 || b.length < 3) reject(new Error(`pixelAt failed (${code})`));
      else resolve([b[0], b[1], b[2]]);
    });
  });
}

export const near = (a: number[], b: number[], tol = 40) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

export { run };

/** Enters Text mode with the top bar's switch (Timeline | Text) and waits for its layout. */
export async function openTextMode(page: Page): Promise<void> {
  if (!(await page.locator("#textMode").isVisible())) await page.locator('[data-act="mode-text"]').click();
  await page.locator("#textMode").waitFor({ state: "visible" });
}

/** Leaves Text mode with its green "Finish and go to the timeline" button (nothing happens when it is closed). */
export async function closeTextMode(page: Page): Promise<void> {
  if (await page.locator("#textMode").isVisible()) await page.locator('[data-act="text-finish"]').click();
  // Captions whose look was not shown yet: the look comes first, as the last step; its button finishes.
  // (Clicked in the page: a test's own fixed panels may cover the footer.)
  if (await page.locator('#textMode [data-act="journey-next"]').isVisible()) await page.locator('#textMode [data-act="journey-next"]').evaluate((b: HTMLElement) => b.click());
  await page.locator("#textMode").waitFor({ state: "hidden" });
}

/**
 * Opens a clip's sequence editor with a double click on the clip in the main timeline.
 * A loaded machine may take the two clicks too far apart, or open the editor late: it
 * clicks again only while the editor is still closed (a late one hides the clip, and a
 * click on it would wait for nothing).
 */
export async function openSequence(page: Page, clipId: string): Promise<void> {
  const isOpen = () => page.evaluate(() => window.chrisCut.sequence.isOpen);
  for (let i = 0; i < 5 && !(await isOpen()); i++) {
    await page
      .locator(`[data-clip="${clipId}"]`)
      .dblclick({ position: { x: 12, y: 10 }, timeout: 5000 })
      .catch(() => {});
    await page.waitForFunction(() => window.chrisCut.sequence.isOpen, null, { timeout: 6000 }).catch(() => {});
  }
  await page.waitForFunction(() => window.chrisCut.sequence.isOpen);
  await page.waitForSelector(".tl.seq .seq-el");
}

/**
 * Bounding box of the first match, with a width. The timeline and the panels draw again
 * (a save's echo, a resize) between two frames, so a match may be gone or empty for a
 * moment: it asks again until `timeout` ms have passed (a loaded machine needs more than a few tries).
 */
export async function boxOf(page: Page, selector: string, timeout = 15_000): Promise<{ x: number; y: number; width: number; height: number }> {
  const end = Date.now() + timeout;
  do {
    const b = await page.locator(selector).first().boundingBox({ timeout: 1000 }).catch(() => null);
    if (b && b.width > 0) return b;
    await page.waitForTimeout(50);
  } while (Date.now() < end);
  throw new Error(`no box for ${selector}`);
}

/** The clip inspector shows one tab at a time: open the one a control lives in. */
export async function inspTab(page: Page, tab: "image" | "effects" | "audio"): Promise<void> {
  const b = page.locator(`.insp-tabs button[data-tab="${tab}"]`);
  await b.click();
  await page.locator(`.insp-tab[data-tab="${tab}"]`).waitFor();
}

/** An envelope from spans of sound (source seconds): `spans` at `loud` dB, the rest at `quiet` dB. */
export function fakeEnvelope(duration: number, spans: [number, number][], loud = -20, quiet = -60, o: { voice?: boolean } = {}): AudioEnvelope {
  const n = Math.round(duration / ENVELOPE_HOP);
  const levels = new Float64Array(n).fill(quiet);
  for (const [a, b] of spans) for (let i = Math.max(0, Math.floor(a / ENVELOPE_HOP)); i < Math.min(n, Math.ceil(b / ENVELOPE_HOP)); i++) levels[i] = loud;
  const e = makeEnvelope(levels);
  // The floor and speech levels as the spans say (the percentiles of a short fake can miss one of them).
  return { ...e, floor: quiet, speech: loud, ...(o.voice ? { voice: true as const } : {}) };
}

// ---------------------------------------------------------------------------
// The search by meaning (src/server/meaning.ts): a fake model and a fake embedder, never the real ones.

/**
 * Two small files where the speech meaning model's are: the `meaningModel` server option whose
 * `override` points at them (the model counts as downloaded). `box.dir = null` takes it away.
 */
export async function fakeMeaningModel(dir: string): Promise<{ box: { dir: string | null }; options: { override: () => string | null } }> {
  await mkdir(dir, { recursive: true });
  const { writeFile } = await import("node:fs/promises");
  for (const name of ["sentencepiece.bpe.model", "model_quantized.onnx"]) await writeFile(path.join(dir, name), "not a model");
  const box: { dir: string | null } = { dir };
  return { box, options: { override: () => box.dir } };
}

/** Subjects of the fake embedder: one dimension each, counted by these words. */
export const MEANING_SUBJECTS: Record<string, string[]> = {
  price: ["preço", "preco", "custa", "custo", "reais", "valor", "price", "cost", "costs", "cuesta", "quatrocentos"],
  light: ["luz", "iluminação", "softbox", "light", "lighting", "lights"],
  deadline: ["prazo", "domingo", "deadline", "matrículas", "until"],
  dog: ["cachorro", "dog", "perro", "cão"],
};

export interface MeaningEmbedderLog {
  /** Every text it was given, in order. */
  texts: string[];
  /** Embedders made (one per model). */
  made: number;
  released: number;
  /** Throw on every call. */
  fail?: boolean;
  /** Wait this long on every call. */
  slowMs?: number;
  /** Every call waits for this first (a test lets it go). */
  hold?: Promise<void>;
}

/**
 * A deterministic embedder of dimension 8: one dimension per subject of MEANING_SUBJECTS, the count
 * of that subject's words in the text, and a small constant on the last one so no vector is zero.
 * So "quanto custa" and "sai por quatrocentos reais" are close without sharing a word.
 */
export function fakeMeaningEmbedder(log: MeaningEmbedderLog): () => { dim: number; embed(text: string): Promise<Float32Array>; release(): Promise<void> } {
  const subjects = Object.values(MEANING_SUBJECTS);
  return () => {
    log.made++;
    return {
      dim: 8,
      async embed(text: string) {
        log.texts.push(text);
        if (log.hold) await log.hold;
        if (log.slowMs) await new Promise((r) => setTimeout(r, log.slowMs));
        if (log.fail) throw new Error("the fake meaning embedder broke");
        const v = new Float32Array(8);
        for (const token of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) subjects.forEach((words, i) => (v[i] += words.includes(token) ? 1 : 0));
        v[7] = 0.05;
        return v;
      },
      async release() {
        log.released++;
      },
    };
  };
}
