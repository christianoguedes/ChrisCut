/**
 * The face model of auto reframe's "Who speaks" (docs/PLAN-SPEAKER-REFRAME.md,
 * section 3.4): Google's MediaPipe Face Landmarker (Apache-2.0) as two ONNX
 * files, the face detector (BlazeFace short range, 128×128) and the face
 * landmarks detector (478 points, 256×256), about 5.3 MB together, downloaded
 * on demand into `<settings folder>/face/` (Settings, the "Who speaks" window,
 * or the first-run setup: the same `downloadReframeModel` choice as the person
 * detector): with progress, resumable, cancellable, each file checked against
 * its SHA-256, removable (the machinery is model-download.ts, one download per
 * file, one after the other). It is never shipped with the installers.
 *
 * Source: the public Hugging Face repository
 * `t9749/mediapipe-face-landmarker-onnx`, pinned at commit
 * 5c3cc92b90fee044d05504404ed52983b3fd8eab (its third file,
 * `face_blendshapes.onnx`, is not used). Checked against Google's official
 * `face_landmarker.task` (repository `litert-community/MediaPipe-FaceLandmarker`,
 * commit cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1) with the LiteRT interpreter
 * on 40 face crops of a real recording: landmarks differ by at most 0.0014 px
 * (of 256), the face detector's regressors by at most 0.0002.
 *
 * CHRIS_FACE = a folder with the two files (named as in the constant): used
 * instead of the downloaded ones (development, the real-model tests); never
 * removed.
 *
 * One instance per model folder in the process (faceModelFor).
 *
 * HTTP API (registerFaceModelRoutes):
 *   GET    /api/settings/face-model            FaceModelStatus
 *   POST   /api/settings/face-model/download   starts (or resumes) the download → 202 FaceModelStatus
 *   DELETE /api/settings/face-model/download   pauses it (the parts are kept) → FaceModelStatus
 *   DELETE /api/settings/face-model            removes the model (and any part) → FaceModelStatus
 *
 * Tests use a fake model server and small fake files: never the real ones.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type { Express, NextFunction, Request as HttpRequest, Response as HttpResponse } from "express";
import { t } from "../i18n/index.js";
import { ModelDownload, type ModelFetch } from "./model-download.js";
import type { FaceModelStatus } from "./types.js";

export type FaceModelPart = "detector" | "landmarks";

export interface FaceModelSpec {
  /** Model name shown in the status. */
  name: string;
  /** Where the files are: `base + path`. */
  base: string;
  files: { part: FaceModelPart; path: string; size: number; sha256: string }[];
}

/** The two files, pinned (sizes and SHA-256 of that commit's files). */
export const FACE_MODEL_FILES: FaceModelSpec = {
  name: "mediapipe-face-landmarker",
  base: "https://huggingface.co/t9749/mediapipe-face-landmarker-onnx/resolve/5c3cc92b90fee044d05504404ed52983b3fd8eab/",
  files: [
    { part: "detector", path: "face_detector.onnx", size: 418475, sha256: "c0a93c2f5bbe0fafeb24c0ae3443f9f941f0e3e9019e0ac69453a2e638cb3242" },
    { part: "landmarks", path: "face_landmarks_detector.onnx", size: 4921016, sha256: "3cdfb2d9d9b3cfea1420e399e4a580b020083f91440ca68d3682bd0f2626a2e3" },
  ],
};

/** The model's files on disk. */
export type FaceModelFiles = Record<FaceModelPart, string>;

/** A file's name on disk: the last segment of its path in the repository. */
const fileName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** `<settings folder>/face`, from the settings file's path. */
export const faceModelDir = (settingsFile: string): string => path.join(path.dirname(settingsFile), "face");

/** CHRIS_FACE, when it names an existing folder. */
export function faceOverride(): string | null {
  const env = process.env.CHRIS_FACE;
  return env && existsSync(env) ? path.resolve(env) : null;
}

export interface FaceModelOptions {
  /** <settings folder>/face */
  dir: string;
  /** Tests: a fake model server. */
  fetch?: ModelFetch;
  /** Tests: small fake files. */
  spec?: FaceModelSpec;
  /** A folder with the two files, used instead of the downloaded ones (default: CHRIS_FACE). */
  override?: () => string | null;
}

/** The downloadable model. `files()` are the files to load (null: not all downloaded). */
export class FaceModel {
  readonly spec: FaceModelSpec;
  private readonly parts: { part: FaceModelPart; dl: ModelDownload }[];
  private readonly override: () => string | null;
  private job: Promise<void> | null = null;
  private stop = false;
  private listeners = new Set<() => void>();

  constructor(o: FaceModelOptions) {
    this.spec = o.spec ?? FACE_MODEL_FILES;
    this.override = o.override ?? faceOverride;
    this.parts = this.spec.files.map((f) => {
      const dl = new ModelDownload({
        dir: o.dir,
        spec: { name: this.spec.name, file: fileName(f.path), url: this.spec.base + f.path, sha256: f.sha256, size: f.size },
        fetch: o.fetch,
        override: () => this.overrideFiles()?.[f.part] ?? null,
        messages: { downloadFailed: (status) => t("reframe.faceDownloadFailed", { status }), badChecksum: () => t("reframe.faceBadChecksum") },
      });
      dl.onChange(() => this.changed());
      return { part: f.part, dl };
    });
  }

  /** The override folder's files, when both are there. */
  private overrideFiles(): FaceModelFiles | null {
    const dir = this.override();
    if (!dir) return null;
    const files = Object.fromEntries(this.spec.files.map((f) => [f.part, path.join(dir, fileName(f.path))])) as FaceModelFiles;
    return Object.values(files).every((f) => existsSync(f)) ? files : null;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed(): void {
    for (const l of this.listeners) l();
  }

  /** The two files, when both are downloaded (and were checked), or the override's. */
  files(): FaceModelFiles | null {
    const out: Partial<FaceModelFiles> = {};
    for (const { part, dl } of this.parts) {
      const f = dl.file();
      if (!f) return null;
      out[part] = f;
    }
    return out as FaceModelFiles;
  }

  get ready(): boolean {
    return !!this.files();
  }

  status(): FaceModelStatus {
    const each = this.parts.map((p) => p.dl.status());
    const installed = each.every((s) => s.installed);
    const size = each.reduce((n, s) => n + s.size, 0);
    // Bytes already here: whole files, the running download, a part to resume.
    const received = each.reduce((n, s) => n + (s.installed ? s.size : (s.downloading?.received ?? s.partial ?? 0)), 0);
    const error = each.find((s) => s.error)?.error;
    const downloading = !!this.job && !installed;
    const state: FaceModelStatus["state"] = installed ? "ready" : downloading ? "downloading" : error ? "error" : received > 0 ? "paused" : "missing";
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

const shared = new Map<string, FaceModel>();

/**
 * The model of a folder, shared by every server of the process. Options that
 * replace the download (tests: `fetch`, `spec`, `override`) make a new,
 * unshared instance.
 */
export function faceModelFor(o: FaceModelOptions): FaceModel {
  if (o.fetch || o.spec || o.override) return new FaceModel(o);
  const key = path.resolve(o.dir);
  let m = shared.get(key);
  if (!m) shared.set(key, (m = new FaceModel({ dir: key })));
  return m;
}

export function registerFaceModelRoutes(app: Express, model: FaceModel): void {
  const wrap = (fn: (req: HttpRequest, res: HttpResponse) => Promise<unknown>) => (req: HttpRequest, res: HttpResponse, next: NextFunction) => fn(req, res).catch(next);
  app.get("/api/settings/face-model", (_req, res) => {
    res.json(model.status());
  });
  app.post("/api/settings/face-model/download", (_req, res) => {
    void model.download();
    res.status(202).json(model.status());
  });
  app.delete(
    "/api/settings/face-model/download",
    wrap(async (_req, res) => {
      await model.cancel();
      res.json(model.status());
    }),
  );
  app.delete(
    "/api/settings/face-model",
    wrap(async (_req, res) => {
      await model.remove();
      res.json(model.status());
    }),
  );
}
