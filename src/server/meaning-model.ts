/**
 * The speech meaning model of the search by meaning: gte-multilingual-base
 * (Alibaba-NLP, Apache-2.0), int8 ONNX, plus the XLM-RoBERTa tokenizer file
 * (FacebookAI/xlm-roberta-base, MIT), about 345 MB, downloaded on demand into
 * `<settings folder>/meaning/` (Settings, the search field's offer, or the
 * first-run setup's `downloadMeaningModel` choice): with progress,
 * resumable, cancellable, each file checked against its SHA-256, removable
 * (model-download.ts, one file after the other, the tokenizer first). Never
 * shipped with the installers.
 *
 * Two repositories, each pinned at a commit: the ONNX repository has only
 * `tokenizer.json`, and ChrisCut reads the original SentencePiece file with
 * its own pure code (src/core/xlmr-tokenizer.ts); the model's vocabulary is
 * XLM-RoBERTa's (250,002 entries, checked equal).
 *
 * The model file, checked with onnxruntime-node 1.31.1:
 *   - inputs `input_ids` and `attention_mask`, int64 [1, n]; no `token_type_ids`;
 *   - outputs `token_embeddings` [1, n, 768] and `sentence_embedding` [1, 768]:
 *     the first token's vector at unit length (used, and normalised again);
 *   - no prefixes: query and passage go in as they are;
 *   - at most 512 tokens: `[0, …ids, 2]`;
 *   - quantized per channel with `reduce_range` (safe without VNNI).
 *
 * CHRIS_MEANING = a folder with the two files (`sentencepiece.bpe.model`,
 * `model_quantized.onnx`): used instead of the downloaded ones (development,
 * the real-model tests); never downloaded over, never removed.
 *
 * HTTP API (registerMeaningModelRoutes):
 *   GET    /api/settings/meaning-model            MeaningModelStatus
 *   POST   /api/settings/meaning-model/download   starts (or resumes) the download → 202 MeaningModelStatus
 *   DELETE /api/settings/meaning-model/download   pauses it (the parts are kept) → MeaningModelStatus
 *   DELETE /api/settings/meaning-model            removes the model (and any part) → MeaningModelStatus
 *
 * Tests use a fake model server and small fake files: never the real ones.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type { Express, NextFunction, Request as HttpRequest, Response as HttpResponse } from "express";
import { t } from "../i18n/index.js";
import { ModelDownload, type ModelFetch } from "./model-download.js";
import type { MeaningModelStatus } from "./types.js";

export type MeaningModelPart = "tokenizer" | "model";

export interface MeaningModelSpec {
  /** Model name shown in the status. */
  name: string;
  /** Each file with its full address (two repositories) and its name on disk. */
  files: { part: MeaningModelPart; name: string; url: string; size: number; sha256: string }[];
}

/** The two files, pinned (sizes and SHA-256 of those commits' files). The tokenizer first: small. */
export const MEANING_MODEL: MeaningModelSpec = {
  name: "gte-multilingual-base",
  files: [
    {
      part: "tokenizer",
      name: "sentencepiece.bpe.model",
      url: "https://huggingface.co/FacebookAI/xlm-roberta-base/resolve/e73636d4f797dec63c3081bb6ed5c7b0bb3f2089/sentencepiece.bpe.model",
      size: 5069051,
      sha256: "cfc8146abe2a0488e9e2a0c56de7952f7c11ab059eca145a0a727afce0db2865",
    },
    {
      part: "model",
      name: "model_quantized.onnx",
      url: "https://huggingface.co/onnx-community/gte-multilingual-base/resolve/2edbf5e672aab465f9ed4c154a8b61791c082c69/onnx/model_quantized.onnx",
      size: 340318797,
      sha256: "ab2bd164ebd8ca9003dc49a981b611e849b5d326f504c8873ba76e07fa6c0082",
    },
  ],
};

/** The model's files on disk. */
export type MeaningModelFiles = Record<MeaningModelPart, string>;

/** `<settings folder>/meaning`, from the settings file's path. */
export const meaningModelDir = (settingsFile: string): string => path.join(path.dirname(settingsFile), "meaning");

/** CHRIS_MEANING, when it names an existing folder. */
export function meaningOverride(): string | null {
  const env = process.env.CHRIS_MEANING;
  return env && existsSync(env) ? path.resolve(env) : null;
}

export interface MeaningModelOptions {
  /** <settings folder>/meaning */
  dir: string;
  /** Tests: a fake model server. */
  fetch?: ModelFetch;
  /** Tests: small fake files. */
  spec?: MeaningModelSpec;
  /** A folder with the two files, used instead of the downloaded ones (default: CHRIS_MEANING). */
  override?: () => string | null;
}

/** The downloadable model. `files()` are the files to load (null: not all downloaded). */
export class MeaningModel {
  readonly spec: MeaningModelSpec;
  private readonly parts: { part: MeaningModelPart; dl: ModelDownload }[];
  private readonly override: () => string | null;
  private job: Promise<void> | null = null;
  private stop = false;
  private listeners = new Set<() => void>();

  constructor(o: MeaningModelOptions) {
    this.spec = o.spec ?? MEANING_MODEL;
    this.override = o.override ?? meaningOverride;
    this.parts = this.spec.files.map((f) => {
      const dl = new ModelDownload({
        dir: o.dir,
        spec: { name: this.spec.name, file: f.name, url: f.url, sha256: f.sha256, size: f.size },
        fetch: o.fetch,
        override: () => this.overrideFiles()?.[f.part] ?? null,
        messages: { downloadFailed: (status) => t("meaning.downloadFailed", { status }), badChecksum: () => t("meaning.badChecksum") },
      });
      dl.onChange(() => this.changed());
      return { part: f.part, dl };
    });
  }

  /** The override folder's files, when both are there. */
  private overrideFiles(): MeaningModelFiles | null {
    const dir = this.override();
    if (!dir) return null;
    const files = Object.fromEntries(this.spec.files.map((f) => [f.part, path.join(dir, f.name)])) as MeaningModelFiles;
    return Object.values(files).every((f) => existsSync(f)) ? files : null;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed(): void {
    for (const l of this.listeners) l();
  }

  /** The two files, when all are downloaded (and were checked), or the override's. */
  files(): MeaningModelFiles | null {
    const out: Partial<MeaningModelFiles> = {};
    for (const { part, dl } of this.parts) {
      const f = dl.file();
      if (!f) return null;
      out[part] = f;
    }
    return out as MeaningModelFiles;
  }

  get ready(): boolean {
    return !!this.files();
  }

  status(): MeaningModelStatus {
    const each = this.parts.map((p) => p.dl.status());
    const installed = each.every((s) => s.installed);
    const size = each.reduce((n, s) => n + s.size, 0);
    // Bytes already here: whole files, the running download, a part to resume.
    const received = each.reduce((n, s) => n + (s.installed ? s.size : (s.downloading?.received ?? s.partial ?? 0)), 0);
    const error = each.find((s) => s.error)?.error;
    const downloading = !!this.job && !installed;
    const state: MeaningModelStatus["state"] = installed ? "ready" : downloading ? "downloading" : error ? "error" : received > 0 ? "paused" : "missing";
    return {
      model: this.spec.name,
      state,
      installed,
      size,
      ...(downloading ? { downloading: { received, total: size } } : {}),
      ...(!installed && !downloading && received > 0 ? { partial: received } : {}),
      ...(error && !downloading ? { error } : {}),
    };
  }

  /** Starts (or resumes) the download in the background; resolves when it is over (also on failure or a pause). */
  download(): Promise<void> {
    if (this.files()) return Promise.resolve();
    this.job ??= this.run().finally(() => {
      this.job = null;
      this.changed();
    });
    return this.job;
  }

  private async run(): Promise<void> {
    this.stop = false;
    this.changed();
    for (const { dl } of this.parts) {
      if (this.stop) return;
      await dl.download();
      // Paused or failed: the files after it wait for the next download.
      if (!dl.file()) return;
    }
  }

  /** Pauses a running download; what was received stays, for the next one to resume. */
  async cancel(): Promise<void> {
    this.stop = true;
    await Promise.all(this.parts.map((p) => p.dl.cancel()));
    await this.job;
  }

  /** Removes the downloaded files and any part (never the override's). */
  async remove(): Promise<void> {
    await this.cancel();
    for (const { dl } of this.parts) await dl.remove();
    this.changed();
  }
}

const shared = new Map<string, MeaningModel>();

/**
 * The model of a folder, shared by every server of the process. Options that
 * replace the download (tests: `fetch`, `spec`, `override`) make a new,
 * unshared instance.
 */
export function meaningModelFor(o: MeaningModelOptions): MeaningModel {
  if (o.fetch || o.spec || o.override) return new MeaningModel(o);
  const key = path.resolve(o.dir);
  let m = shared.get(key);
  if (!m) shared.set(key, (m = new MeaningModel({ dir: key })));
  return m;
}

export function registerMeaningModelRoutes(app: Express, model: MeaningModel): void {
  const wrap = (fn: (req: HttpRequest, res: HttpResponse) => Promise<unknown>) => (req: HttpRequest, res: HttpResponse, next: NextFunction) => fn(req, res).catch(next);
  app.get("/api/settings/meaning-model", (_req, res) => {
    res.json(model.status());
  });
  app.post("/api/settings/meaning-model/download", (_req, res) => {
    void model.download();
    res.status(202).json(model.status());
  });
  app.delete(
    "/api/settings/meaning-model/download",
    wrap(async (_req, res) => {
      await model.cancel();
      res.json(model.status());
    }),
  );
  app.delete(
    "/api/settings/meaning-model",
    wrap(async (_req, res) => {
      await model.remove();
      res.json(model.status());
    }),
  );
}
