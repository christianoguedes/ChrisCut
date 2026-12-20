/**
 * The model that reads the text on screen: PaddleOCR's PP-OCRv6 small
 * (PaddlePaddle, Apache-2.0), its text detector and its recogniser as ONNX
 * plus the recogniser's configuration (its 18,708 characters), about 31 MB,
 * downloaded on demand into `<settings folder>/screen-text/` (Settings, the
 * search field's offer, or the first-run setup's `downloadScreenTextModel`
 * choice): with progress, resumable, cancellable, each file checked against
 * its SHA-256, removable (model-download.ts, one file after the other, the
 * smallest first). Never shipped with the installers.
 *
 * Two official repositories of PaddlePaddle on Hugging Face, each pinned at a
 * commit. The files, checked with onnxruntime-node:
 *   - detector: input `x` float [1, 3, h, w] (multiples of 32), output the
 *     text likelihood map [1, 1, h, w];
 *   - recogniser: input `x` float [n, 3, 48, w], output [n, w/8, 18710]
 *     (CTC: blank, the 18,708 characters of `inference.yml`, a space);
 *   - the small models read 50 languages, among them Portuguese, Spanish,
 *     English, Chinese and Japanese (the tiny ones do not list Portuguese).
 *
 * CHRIS_OCR = a folder with the three files (`det.onnx`, `rec.onnx`,
 * `rec.yml`): used instead of the downloaded ones (development, the
 * real-model tests); never downloaded over, never removed.
 *
 * HTTP API (registerScreenTextModelRoutes):
 *   GET    /api/settings/screen-text-model            ScreenTextModelStatus
 *   POST   /api/settings/screen-text-model/download   starts (or resumes) the download → 202 ScreenTextModelStatus
 *   DELETE /api/settings/screen-text-model/download   pauses it (the parts are kept) → ScreenTextModelStatus
 *   DELETE /api/settings/screen-text-model            removes the model (and any part) → ScreenTextModelStatus
 *
 * Tests use a fake model server and small fake files: never the real ones.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type { Express, NextFunction, Request as HttpRequest, Response as HttpResponse } from "express";
import { t } from "../i18n/index.js";
import { ModelDownload, type ModelFetch } from "./model-download.js";
import type { ScreenTextModelStatus } from "./types.js";

export type ScreenTextModelPart = "det" | "rec" | "dict";

export interface ScreenTextModelSpec {
  /** Model name shown in the status. */
  name: string;
  /** Each file with its full address (two repositories) and its name on disk. */
  files: { part: ScreenTextModelPart; name: string; url: string; size: number; sha256: string }[];
}

/** The three files, pinned (sizes and SHA-256 of those commits' files), the smallest first. */
export const SCREEN_TEXT_MODEL: ScreenTextModelSpec = {
  name: "PP-OCRv6 small",
  files: [
    {
      part: "dict",
      name: "rec.yml",
      url: "https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.yml",
      size: 150579,
      sha256: "ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1",
    },
    {
      part: "det",
      name: "det.onnx",
      url: "https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/28fe5895c24fd108c19eb3e8479f4ab385fbfc62/inference.onnx",
      size: 9880512,
      sha256: "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e",
    },
    {
      part: "rec",
      name: "rec.onnx",
      url: "https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.onnx",
      size: 21159378,
      sha256: "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634",
    },
  ],
};

/** The model's files on disk. */
export type ScreenTextModelFiles = Record<ScreenTextModelPart, string>;

/** `<settings folder>/screen-text`, from the settings file's path. */
export const screenTextModelDir = (settingsFile: string): string => path.join(path.dirname(settingsFile), "screen-text");

/** CHRIS_OCR, when it names an existing folder. */
export function screenTextOverride(): string | null {
  const env = process.env.CHRIS_OCR;
  return env && existsSync(env) ? path.resolve(env) : null;
}

export interface ScreenTextModelOptions {
  /** <settings folder>/screen-text */
  dir: string;
  /** Tests: a fake model server. */
  fetch?: ModelFetch;
  /** Tests: small fake files. */
  spec?: ScreenTextModelSpec;
  /** A folder with the three files, used instead of the downloaded ones (default: CHRIS_OCR). */
  override?: () => string | null;
}

/** The downloadable model. `files()` are the files to load (null: not all downloaded). */
export class ScreenTextModel {
  readonly spec: ScreenTextModelSpec;
  private readonly parts: { part: ScreenTextModelPart; dl: ModelDownload }[];
  private readonly override: () => string | null;
  private job: Promise<void> | null = null;
  private stop = false;
  private listeners = new Set<() => void>();

  constructor(o: ScreenTextModelOptions) {
    this.spec = o.spec ?? SCREEN_TEXT_MODEL;
    this.override = o.override ?? screenTextOverride;
    this.parts = this.spec.files.map((f) => {
      const dl = new ModelDownload({
        dir: o.dir,
        spec: { name: this.spec.name, file: f.name, url: f.url, sha256: f.sha256, size: f.size },
        fetch: o.fetch,
        override: () => this.overrideFiles()?.[f.part] ?? null,
        messages: { downloadFailed: (status) => t("screenText.downloadFailed", { status }), badChecksum: () => t("screenText.badChecksum") },
      });
      dl.onChange(() => this.changed());
      return { part: f.part, dl };
    });
  }

  /** The override folder's files, when all are there. */
  private overrideFiles(): ScreenTextModelFiles | null {
    const dir = this.override();
    if (!dir) return null;
    const files = Object.fromEntries(this.spec.files.map((f) => [f.part, path.join(dir, f.name)])) as ScreenTextModelFiles;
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
  files(): ScreenTextModelFiles | null {
    const out: Partial<ScreenTextModelFiles> = {};
    for (const { part, dl } of this.parts) {
      const f = dl.file();
      if (!f) return null;
      out[part] = f;
    }
    return out as ScreenTextModelFiles;
  }

  get ready(): boolean {
    return !!this.files();
  }

  status(): ScreenTextModelStatus {
    const each = this.parts.map((p) => p.dl.status());
    const installed = each.every((s) => s.installed);
    const size = each.reduce((n, s) => n + s.size, 0);
    // Bytes already here: whole files, the running download, a part to resume.
    const received = each.reduce((n, s) => n + (s.installed ? s.size : (s.downloading?.received ?? s.partial ?? 0)), 0);
    const error = each.find((s) => s.error)?.error;
    const downloading = !!this.job && !installed;
    const state: ScreenTextModelStatus["state"] = installed ? "ready" : downloading ? "downloading" : error ? "error" : received > 0 ? "paused" : "missing";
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

const shared = new Map<string, ScreenTextModel>();

/**
 * The model of a folder, shared by every server of the process. Options that
 * replace the download (tests: `fetch`, `spec`, `override`) make a new,
 * unshared instance.
 */
export function screenTextModelFor(o: ScreenTextModelOptions): ScreenTextModel {
  if (o.fetch || o.spec || o.override) return new ScreenTextModel(o);
  const key = path.resolve(o.dir);
  let m = shared.get(key);
  if (!m) shared.set(key, (m = new ScreenTextModel({ dir: key })));
  return m;
}

export function registerScreenTextModelRoutes(app: Express, model: ScreenTextModel): void {
  const wrap = (fn: (req: HttpRequest, res: HttpResponse) => Promise<unknown>) => (req: HttpRequest, res: HttpResponse, next: NextFunction) => fn(req, res).catch(next);
  app.get("/api/settings/screen-text-model", (_req, res) => {
    res.json(model.status());
  });
  app.post("/api/settings/screen-text-model/download", (_req, res) => {
    void model.download();
    res.status(202).json(model.status());
  });
  app.delete(
    "/api/settings/screen-text-model/download",
    wrap(async (_req, res) => {
      await model.cancel();
      res.json(model.status());
    }),
  );
  app.delete(
    "/api/settings/screen-text-model",
    wrap(async (_req, res) => {
      await model.remove();
      res.json(model.status());
    }),
  );
}
