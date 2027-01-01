import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run, ffmpegPath } from "../src/core/ffmpeg.js";
import { spawn } from "node:child_process";
import type { Locator, Page } from "playwright";
import { t } from "../src/i18n/index.js";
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

/**
 * Text mode's button that goes on or ends: the footer's, or the top bar's green Finish on a
 * screen whose footer would be only that button (the editor: one Finish on screen).
 */
export async function textNext(page: Page): Promise<Locator> {
  return (await page.locator("#textMode .tm-foot").isVisible()) ? page.locator("[data-act=journey-next]") : page.locator("[data-act=text-finish]");
}

/** What that button is called: the footer's big line, or the top Finish's name. */
export async function textNextStep(page: Page): Promise<string> {
  const b = await textNext(page);
  return (await b.locator(".tm-next-step, .tm-finish-step").textContent()) ?? "";
}

/** Its small line, without the shell's "Next step · " in front ("" when it says nothing more). */
export async function textNextWhat(page: Page): Promise<string> {
  const what = (await textNext(page)).locator(".tm-next-what, .tm-finish-what");
  if (!(await what.count())) return "";
  return ((await what.textContent()) ?? "").replace(t("textShell.nextStep"), "").replace(/^ · /, "");
}

/** Leaves Text mode with its green "Finish and go to the timeline" button (nothing happens when it is closed). */
export async function closeTextMode(page: Page): Promise<void> {
  if (await page.locator("#textMode").isVisible()) await page.locator('[data-act="text-finish"]').click();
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
 * Waits until every small picture on screen (the library's and the timeline's clips', loaded
 * two at a time: web/src/ui/thumbs.ts) is there. Two screenshots of the editor are the same
 * picture only after this: a thumbnail that arrives between them is a difference that stays.
 */
export async function thumbsLoaded(page: Page, timeout = 60_000): Promise<void> {
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll<HTMLImageElement>("img.tl-thumb, img.lib-thumb")].every((img) => {
        const r = img.getBoundingClientRect();
        const seen = r.width > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
        return !seen || (img.complete && img.naturalWidth > 0);
      }),
    null,
    { timeout },
  );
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

// ---------------------------------------------------------------------------
// The text on screen (src/server/screen-text.ts): a fake model and a fake reader, never the real ones.

/**
 * Three small files where the screen text model's are: the `screenTextModel` server option whose
 * `override` points at them (the model counts as downloaded). `box.dir = null` takes it away.
 */
export async function fakeScreenTextModel(dir: string): Promise<{ box: { dir: string | null }; options: { override: () => string | null } }> {
  await mkdir(dir, { recursive: true });
  const { writeFile } = await import("node:fs/promises");
  for (const name of ["det.onnx", "rec.onnx", "rec.yml"]) await writeFile(path.join(dir, name), "not a model");
  const box: { dir: string | null } = { dir };
  return { box, options: { override: () => box.dir } };
}

export interface ScreenReaderLog {
  /** The second of each frame it read (from the frame's brightness: see fakeScreenReader). */
  seconds: number[];
  made: number;
  released: number;
  /** Throw on every frame. */
  fail?: boolean;
  /** Every frame waits for this first (a test lets it go). */
  hold?: Promise<void>;
}

/**
 * A reader that knows a frame's second by its brightness: the test videos are grey at
 * `SCREEN_STEP × second` (see `screenTextVideo`), and `script` says what is written on each second.
 */
export const SCREEN_STEP = 20;
export function fakeScreenReader(
  log: ScreenReaderLog,
  script: (second: number) => { text: string; box?: [number, number, number, number]; score?: number }[],
): () => { read(rgb: Uint8Array, width: number, height: number): Promise<{ text: string; score: number; box: [number, number, number, number] }[]>; release(): Promise<void> } {
  return () => {
    log.made++;
    return {
      async read(rgb) {
        if (log.hold) await log.hold;
        if (log.fail) throw new Error("the fake screen reader broke");
        let sum = 0;
        let n = 0;
        for (let i = 0; i < rgb.length; i += 3 * 97) {
          sum += rgb[i];
          n++;
        }
        const second = Math.round(sum / n / SCREEN_STEP);
        log.seconds.push(second);
        return script(second).map((l) => ({ text: l.text, score: l.score ?? 0.95, box: l.box ?? [0.1, 0.1, 0.5, 0.06] }));
      },
      async release() {
        log.released++;
      },
    };
  };
}

/** ffmpeg arguments of a grey video whose brightness is `SCREEN_STEP × second` (the second rounded), with sound. */
export function screenTextVideo(file: string, seconds: number): string[] {
  return [
    "-f", "lavfi", "-i", `color=c=black:s=320x180:r=30:d=${seconds},format=gray,geq=lum='${SCREEN_STEP}*floor(T+0.5)'`,
    "-f", "lavfi", "-i", `sine=f=330:d=${seconds}:sample_rate=48000`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file,
  ];
}

// ---------------------------------------------------------------------------
// Multicam (src/core/multicam.ts): the sound of a "conversation" two recorders can be lined up by.

/** A mono 16 kHz WAV of `seconds` of "talk": noise in syllables of 80 to 400 ms, pauses between. */
export function talkWav(seconds: number, seed: number): Buffer {
  let s = seed >>> 0;
  const rnd = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const rate = 16000;
  const n = Math.round(seconds * rate);
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; ) {
    const on = Math.round((0.08 + rnd() * 0.32) * rate);
    const amp = 2500 + rnd() * 9000;
    for (let k = 0; k < on && i + k < n; k++) pcm.writeInt16LE(Math.round((rnd() * 2 - 1) * amp), (i + k) * 2);
    i += on + Math.round((0.04 + rnd() * (rnd() < 0.2 ? 0.6 : 0.12)) * rate);
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}
