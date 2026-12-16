/**
 * The footage search's model: SigLIP 2 base patch16-256 (Google, Apache 2.0),
 * fp16 ONNX, three files (the vision tower that indexes, the text tower that
 * reads a query, the tokenizer), about 750 MB, downloaded on demand into
 * `<settings folder>/footage/` (Settings, the first search, or the first-run
 * setup's `downloadFootageModel` choice): with progress, resumable,
 * cancellable, each file checked against its SHA-256, removable (the
 * machinery is model-download.ts, one download per file, one after the
 * other). It is never shipped with the installers.
 *
 * Source: the public Hugging Face repository
 * `onnx-community/siglip2-base-patch16-256-ONNX`, pinned at a commit. Checked
 * against our own export of Google's checkpoint (the one the study in
 * docs/PLAN-SEMANTIC-SEARCH.md measured) with onnxruntime-node:
 *   - vision: input `pixel_values` float32 [n, 3, 256, 256]; outputs
 *     `last_hidden_state`, `pooler_output` [n, 768]. The embedding is
 *     `pooler_output`, NOT normalised (norms 10–14): we normalise it.
 *     Cosine against our export: 0.9999999 on the reference pixels (and
 *     0.9999993 against the PyTorch reference), 1.00000 on 8 real frames.
 *   - text: input `input_ids` int64 [n, 64] only (no attention mask); outputs
 *     `last_hidden_state`, `pooler_output` [n, 768], not normalised (norms
 *     17–27). Cosine against our export on 7 queries (English, Portuguese,
 *     Spanish, Chinese): 1.000000 each; against the PyTorch reference 1.000000.
 *   - tokenizer.model: the Gemma SentencePiece vocabulary; differs from
 *     Google's `gemma_tokenizer.model` in one of 256 000 pieces (id 255999,
 *     an unused special symbol: `<unused99>` here, `<start_of_image>` there)
 *     and in the trainer's notes: same ids for every text
 *     (src/core/siglip-tokenizer.ts).
 *   - preprocessing (the repository's preprocessor_config.json): 256×256,
 *     squashed, `resample: 2` (PIL's bilinear), x/127.5 - 1.
 *
 * CHRIS_SIGLIP = a folder with the three files (named as in the constant:
 * `vision_model_fp16.onnx`, `text_model_fp16.onnx`, `tokenizer.model`): used
 * instead of the downloaded ones (development, the real-model tests); never
 * removed.
 *
 * One instance per model folder in the process (footageModelFor), as the
 * auto reframe model.
 *
 * HTTP API (registerFootageModelRoutes):
 *   GET    /api/settings/footage-model            FootageModelStatus
 *   POST   /api/settings/footage-model/download   starts (or resumes) the download → 202 FootageModelStatus
 *   DELETE /api/settings/footage-model/download   pauses it (the parts are kept) → FootageModelStatus
 *   DELETE /api/settings/footage-model            removes the model (and any part) → FootageModelStatus
 *
 * Tests use a fake model server and small fake files: never the real ones.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type { Express, NextFunction, Request as HttpRequest, Response as HttpResponse } from "express";
import { t } from "../i18n/index.js";
import { ModelDownload, type ModelFetch } from "./model-download.js";
import type { FootageModelStatus } from "./types.js";

export type FootageModelPart = "vision" | "text" | "tokenizer";

export interface FootageModelSpec {
  /** Model name shown in the status. */
  name: string;
  /** Where the files are: `base + path`. */
  base: string;
  files: { part: FootageModelPart; path: string; size: number; sha256: string }[];
}

/** The three files, pinned (sizes and SHA-256 of that commit's files). */
export const FOOTAGE_MODEL: FootageModelSpec = {
  name: "siglip2-base-patch16-256",
  base: "https://huggingface.co/onnx-community/siglip2-base-patch16-256-ONNX/resolve/d1114256522a37ffa257a0a58017348ab0058db2/",
  files: [
    { part: "tokenizer", path: "tokenizer.model", size: 4241003, sha256: "61a7b147390c64585d6c3543dd6fc636906c9af3865a5548f27f31aee1d4c8e2" },
    { part: "vision", path: "onnx/vision_model_fp16.onnx", size: 186131676, sha256: "fe9ad8020a6d3d98d394c9be8f07064066135fc2f87ec11692de0b677c0ac4db" },
    { part: "text", path: "onnx/text_model_fp16.onnx", size: 564862230, sha256: "80954edffdc689599e5d5bc6a1738380bc9e8139a18e5c8892485f248b6b4890" },
  ],
};

/** The model's files on disk. */
export type FootageModelFiles = Record<FootageModelPart, string>;

/** A file's name on disk: the last segment of its path in the repository. */
const fileName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** `<settings folder>/footage`, from the settings file's path. */
export const footageModelDir = (settingsFile: string): string => path.join(path.dirname(settingsFile), "footage");

/** CHRIS_SIGLIP, when it names an existing folder. */
export function siglipOverride(): string | null {
  const env = process.env.CHRIS_SIGLIP;
  return env && existsSync(env) ? path.resolve(env) : null;
}

export interface FootageModelOptions {
  /** <settings folder>/footage */
  dir: string;
  /** Tests: a fake model server. */
  fetch?: ModelFetch;
  /** Tests: small fake files. */
  spec?: FootageModelSpec;
  /** A folder with the three files, used instead of the downloaded ones (default: CHRIS_SIGLIP). */
  override?: () => string | null;
}

/** The downloadable model. `files()` are the files to load (null: not all downloaded). */
export class FootageModel {
  readonly spec: FootageModelSpec;
  private readonly parts: { part: FootageModelPart; dl: ModelDownload }[];
  private readonly override: () => string | null;
  private job: Promise<void> | null = null;
  private stop = false;
  private listeners = new Set<() => void>();

  constructor(o: FootageModelOptions) {
    this.spec = o.spec ?? FOOTAGE_MODEL;
    this.override = o.override ?? siglipOverride;
    this.parts = this.spec.files.map((f) => {
      const dl = new ModelDownload({
        dir: o.dir,
        spec: { name: this.spec.name, file: fileName(f.path), url: this.spec.base + f.path, sha256: f.sha256, size: f.size },
        fetch: o.fetch,
        override: () => this.overrideFiles()?.[f.part] ?? null,
        messages: { downloadFailed: (status) => t("footage.downloadFailed", { status }), badChecksum: () => t("footage.badChecksum") },
      });
      dl.onChange(() => this.changed());
      return { part: f.part, dl };
    });
  }

  /** The override folder's files, when all three are there. */
  private overrideFiles(): FootageModelFiles | null {
    const dir = this.override();
    if (!dir) return null;
    const files = Object.fromEntries(this.spec.files.map((f) => [f.part, path.join(dir, fileName(f.path))])) as FootageModelFiles;
    return Object.values(files).every((f) => existsSync(f)) ? files : null;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed(): void {
    for (const l of this.listeners) l();
  }

  /** The three files, when all are downloaded (and were checked), or the override's. */
  files(): FootageModelFiles | null {
    const out: Partial<FootageModelFiles> = {};
    for (const { part, dl } of this.parts) {
      const f = dl.file();
      if (!f) return null;
      out[part] = f;
    }
    return out as FootageModelFiles;
  }

  get ready(): boolean {
    return !!this.files();
  }

  status(): FootageModelStatus {
    const each = this.parts.map((p) => p.dl.status());
    const installed = each.every((s) => s.installed);
    const size = each.reduce((n, s) => n + s.size, 0);
    // Bytes already here: whole files, the running download, a part to resume.
    const received = each.reduce((n, s) => n + (s.installed ? s.size : (s.downloading?.received ?? s.partial ?? 0)), 0);
    const error = each.find((s) => s.error)?.error;
    const downloading = !!this.job && !installed;
    const state: FootageModelStatus["state"] = installed ? "ready" : downloading ? "downloading" : error ? "error" : received > 0 ? "paused" : "missing";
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

const shared = new Map<string, FootageModel>();

/**
 * The model of a folder, shared by every server of the process. Options that
 * replace the download (tests: `fetch`, `spec`, `override`) make a new,
 * unshared instance.
 */
export function footageModelFor(o: FootageModelOptions): FootageModel {
  if (o.fetch || o.spec || o.override) return new FootageModel(o);
  const key = path.resolve(o.dir);
  let m = shared.get(key);
  if (!m) shared.set(key, (m = new FootageModel({ dir: key })));
  return m;
}

export function registerFootageModelRoutes(app: Express, model: FootageModel): void {
  const wrap = (fn: (req: HttpRequest, res: HttpResponse) => Promise<unknown>) => (req: HttpRequest, res: HttpResponse, next: NextFunction) => fn(req, res).catch(next);
  app.get("/api/settings/footage-model", (_req, res) => {
    res.json(model.status());
  });
  app.post("/api/settings/footage-model/download", (_req, res) => {
    void model.download();
    res.status(202).json(model.status());
  });
  app.delete(
    "/api/settings/footage-model/download",
    wrap(async (_req, res) => {
      await model.cancel();
      res.json(model.status());
    }),
  );
  app.delete(
    "/api/settings/footage-model",
    wrap(async (_req, res) => {
      await model.remove();
      res.json(model.status());
    }),
  );
}
