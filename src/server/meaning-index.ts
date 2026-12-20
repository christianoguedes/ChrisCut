/**
 * The search by meaning on disk: the embedder over ONNX Runtime and the index
 * file of each transcript (`.chris-cache/<meaning index>/<source hash>.ccmi`).
 *
 * The embedder is gte-multilingual-base (meaning-model.ts), one text per run,
 * no batching, no padding; its output `sentence_embedding` is the passage's
 * vector. Runs are chained on one promise: an index task and a query never run
 * in the session at the same time.
 *
 * `indexTranscript` reads a transcript's passages (`chunkWords`) one at a time,
 * calling `turn()` between them (the background lane: the model runs on the
 * server's thread), and writes the file atomically every `saveEvery` passages
 * and at the end, so a stopped index goes on where it was.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  appendPassages,
  chunkWords,
  decodeMeaningIndex,
  emptyMeaningIndex,
  encodeMeaningIndex,
  MEANING_DIM,
  MEANING_MODEL_VERSION,
  sourceText,
  type MeaningIndex,
  type SpokenWord,
} from "../core/meaning-search.js";
import { CACHE_DIR } from "../core/proxy.js";
import { XlmrTokenizer } from "../core/xlmr-tokenizer.js";
import { t } from "../i18n/index.js";
import { footageThreads, loadOrt, type Ort } from "./footage-index.js";
import { localizedPath } from "./localized-paths.js";
import type { MeaningModelFiles } from "./meaning-model.js";

export interface MeaningEmbedder {
  readonly dim: number;
  /** A text → its vector (any length; the caller makes it unit length). Calls never run at the same time. */
  embed(text: string): Promise<Float32Array>;
  /** Frees the model (it loads again at the next call). */
  release?(): Promise<void>;
}

type Session = import("onnxruntime-node").InferenceSession;

/** The real embedder of the downloaded model's two files. */
export function gteEmbedder(files: MeaningModelFiles, opts: { threads?: number } = {}): MeaningEmbedder {
  const threads = opts.threads ?? footageThreads();
  let loaded: Promise<{ ort: Ort; session: Session; tokenizer: XlmrTokenizer }> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const load = async () => {
    if (!existsSync(files.model) || !existsSync(files.tokenizer)) throw new Error(t("meaning.modelMissing"));
    const tokenizer = new XlmrTokenizer(await readFile(files.tokenizer));
    let ort: Ort;
    try {
      ort = await loadOrt();
      return { ort, tokenizer, session: await ort.InferenceSession.create(files.model, { executionProviders: ["cpu"], intraOpNumThreads: threads, interOpNumThreads: 1 }) };
    } catch (e) {
      throw new Error(t("meaning.noRuntime", { message: String((e as Error).message).slice(0, 300) }));
    }
  };
  const run = async (text: string): Promise<Float32Array> => {
    loaded ??= load();
    loaded.catch(() => (loaded = null));
    const { ort, session, tokenizer } = await loaded;
    const ids = tokenizer.input(text);
    const n = ids.length;
    const out = await session.run({
      input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, (v) => BigInt(v)), [1, n]),
      attention_mask: new ort.Tensor("int64", new BigInt64Array(n).fill(1n), [1, n]),
    });
    const res = out.sentence_embedding ?? out[session.outputNames[session.outputNames.length - 1]];
    return Float32Array.from(res.data as Float32Array);
  };
  return {
    dim: MEANING_DIM,
    embed(text) {
      const p = chain.then(() => run(text));
      chain = p.catch(() => {});
      return p;
    },
    async release() {
      await chain;
      const p = loaded;
      loaded = null;
      await p?.then((s) => s.session.release()).catch(() => {});
    },
  };
}

// ---------------------------------------------------------------------------
// The cache

/** `.chris-cache/<meaning index>` of a project, in whatever language it was made. */
export function meaningFolder(projectDir: string): string {
  return localizedPath(path.join(projectDir, CACHE_DIR), "meaningIndex");
}

/** What identifies a transcript's text (and the model) for its index. */
export const sourceHash = (words: SpokenWord[]) => createHash("sha256").update(sourceText(words)).digest("hex");

export const indexFileName = (source: string) => `${source.slice(0, 32)}.ccmi`;

/** The stored index (complete or partial) made with today's model; null when there is none. */
export async function readMeaningIndex(file: string): Promise<MeaningIndex | null> {
  const bytes = await readFile(file).catch(() => null);
  const index = bytes && decodeMeaningIndex(bytes);
  return index && index.model === MEANING_MODEL_VERSION ? index : null;
}

async function writeMeaningIndex(file: string, index: MeaningIndex): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeFile(tmp, encodeMeaningIndex(index));
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/** Makes (or finishes) the index of a transcript. */
export async function indexTranscript(o: {
  file: string;
  words: SpokenWord[];
  source: string;
  embedder: MeaningEmbedder;
  signal: AbortSignal;
  turn(): Promise<void>;
  saveEvery?: number;
  onProgress?(fraction: number): void;
}): Promise<MeaningIndex> {
  const passages = chunkWords(o.words);
  const dim = o.embedder.dim;
  const have = await readMeaningIndex(o.file);
  let index = have && have.source === o.source && have.dim === dim && have.words === o.words.length && have.total === passages.length ? have : emptyMeaningIndex(o.source, o.words.length, passages.length, dim);
  if (index.complete) return index;
  if (!passages.length) {
    await writeMeaningIndex(o.file, index);
    return index;
  }
  const saveEvery = Math.max(1, o.saveEvery ?? 64);
  let unsaved = 0;
  let done = index.spans.length / 2;
  try {
    while (done < passages.length) {
      await o.turn();
      o.signal.throwIfAborted();
      const p = passages[done];
      const vector = await o.embedder.embed(p.text);
      o.signal.throwIfAborted();
      index = appendPassages(index, [[p.first, p.last]], [vector]);
      done++;
      unsaved++;
      o.onProgress?.(done / passages.length);
      if (unsaved >= saveEvery && done < passages.length) {
        await writeMeaningIndex(o.file, index);
        unsaved = 0;
      }
    }
  } catch (e) {
    // Stopped (the lane canceled it, the app closes) or failed half way: what was done is kept.
    if (unsaved) await writeMeaningIndex(o.file, index).catch(() => {});
    throw e;
  }
  index = { ...index, complete: true };
  await writeMeaningIndex(o.file, index);
  return index;
}
