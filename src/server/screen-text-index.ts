/**
 * The text on screen of one file (Node only: ffmpeg, the reader).
 *
 * The file is read at one frame per second, as the footage index reads it
 * (`fps=1:round=up`: sample n is the frame shown at second n; from the proxy
 * when it exists, keyframes only), each frame at `frameSize` (its shorter side
 * at 736 px). A frame that looks the same as the last one read (`sameFrame`: a
 * slide, a still shot) keeps its lines without being read again. The task
 * gives way between frames (`turn`): the reader runs on the server's thread.
 *
 * The index (src/core/screen-text.ts) is written to
 * `.chris-cache/<screen text>/<file fingerprint>.json`, also while it is being
 * made (every few frames, and when the work is interrupted): a closed app, a
 * paused lane or a canceled task goes on from the last second.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { frameSignature, frameSize, sameFrame } from "../core/ocr.js";
import type { MediaInfo } from "../core/probe.js";
import { CACHE_DIR } from "../core/proxy.js";
import { decodeScreenIndex, emptyScreenIndex, encodeScreenIndex, SCREEN_TEXT_MODEL_VERSION, type ScreenLine, type ScreenTextIndex } from "../core/screen-text.js";
import { t } from "../i18n/index.js";
import { expectedSamples, FrameReader, type FrameSource } from "./footage-index.js";
import { localizedPath } from "./localized-paths.js";
import type { ScreenTextReader } from "./screen-text-reader.js";

/** A partial index is written every this many frames. */
export const SCREEN_TEXT_SAVE_EVERY = 30;
/** A lane that holds longer than this (ms) gets its frame reader closed. */
const HOLD_MS = 1500;

/** `.chris-cache/<screen text>` of a project, in whatever language it was made. */
export function screenTextFolder(projectDir: string): string {
  return localizedPath(path.join(projectDir, CACHE_DIR), "screenText");
}

export function screenTextFile(projectDir: string, fingerprint: string): string {
  return path.join(screenTextFolder(projectDir), `${fingerprint}.json`);
}

/** The stored index (complete or partial) made with today's model; null when there is none. */
export async function readScreenIndex(file: string): Promise<ScreenTextIndex | null> {
  const text = await readFile(file, "utf8").catch(() => null);
  const index = text ? decodeScreenIndex(text) : null;
  return index && index.model === SCREEN_TEXT_MODEL_VERSION ? index : null;
}

async function writeScreenIndex(file: string, index: ScreenTextIndex): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeFile(tmp, encodeScreenIndex(index));
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/** The frame shape of a file for the reader. */
export function readerShape(info: Pick<MediaInfo, "width" | "height">): { width: number; height: number; picture: string; bytes: number } {
  const { width, height } = frameSize(info.width, info.height);
  return { width, height, picture: `format=rgb24,scale=${width}:${height}:flags=bilinear`, bytes: width * height * 3 };
}

/** Makes (or finishes) the text on screen of a file; what is already in the index file is kept. */
export async function readScreenText(o: {
  file: string;
  source: FrameSource;
  info: Pick<MediaInfo, "width" | "height">;
  reader: ScreenTextReader;
  signal?: AbortSignal;
  turn?: () => Promise<void>;
  onProgress?: (fraction: number) => void;
  saveEvery?: number;
}): Promise<ScreenTextIndex> {
  const { source } = o;
  const shape = readerShape(o.info);
  const expected = expectedSamples(source.duration);
  const saveEvery = Math.max(1, o.saveEvery ?? SCREEN_TEXT_SAVE_EVERY);
  let index = await readScreenIndex(o.file);
  if (index && Math.abs(index.duration - source.duration) > 0.5) index = null;
  if (index?.complete) return index;
  index ??= emptyScreenIndex(source.duration);
  let dirty = 0;
  const save = async () => {
    if (!dirty) return;
    dirty = 0;
    await writeScreenIndex(o.file, index!);
  };
  let reader: FrameReader | null = null;
  let last: { sig: Uint8Array; lines: ScreenLine[] } | null = null;
  try {
    o.onProgress?.(Math.min(1, index.frames.length / expected));
    for (;;) {
      if (o.turn) {
        const turn = o.turn();
        let waited: NodeJS.Timeout | undefined;
        const held = await Promise.race([turn.then(() => false), new Promise<boolean>((r) => (waited = setTimeout(() => r(true), HOLD_MS)))]);
        clearTimeout(waited);
        if (held) {
          reader?.close();
          reader = null;
          await save();
          await turn;
        }
      }
      o.signal?.throwIfAborted();
      reader ??= new FrameReader(source, index.frames.length, o.signal, shape);
      const frame = await reader.next();
      if (!frame) break;
      o.signal?.throwIfAborted();
      const sig = frameSignature(frame, shape.width, shape.height);
      const lines: ScreenLine[] = last && sameFrame(last.sig, sig) ? last.lines : await o.reader.read(frame, shape.width, shape.height);
      o.signal?.throwIfAborted();
      last = { sig, lines };
      index.frames.push(lines);
      dirty++;
      o.onProgress?.(Math.min(1, index.frames.length / expected));
      if (source.image) break;
      if (dirty >= saveEvery) await save();
    }
    if (!index.frames.length) throw new Error(t("screenText.noFrames"));
    index = { ...index, complete: true };
    dirty++;
    await save();
    return index;
  } catch (e) {
    await save().catch(() => {});
    throw e;
  } finally {
    reader?.close();
  }
}
