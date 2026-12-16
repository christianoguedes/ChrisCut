/**
 * The auto reframe's person detector: YOLOX-s (Apache-2.0, Megvii), ONNX,
 * ~36 MB, downloaded on demand from the official YOLOX release into
 * `<settings folder>/reframe/` (Settings, or the first-run setup's "download
 * the reframe model" choice): with progress, resumable, cancellable, checked
 * against its SHA-256 and removable (the machinery is model-download.ts,
 * shared with the Whisper model). It is never shipped with the installers.
 *
 * CHRIS_YOLOX = path to an existing yolox_s.onnx: used instead of the
 * downloaded one (development and manual checks); it is never removed.
 *
 * One instance per model folder in the process (reframeModelFor): the
 * desktop app may run the setup server and the editor's server at once, and
 * both must see (and never start twice) the same download.
 *
 * HTTP API (registerReframeModelRoutes):
 *   GET    /api/settings/reframe-model            ReframeModelStatus
 *   POST   /api/settings/reframe-model/download   starts (or resumes) the download → 202 ReframeModelStatus
 *   DELETE /api/settings/reframe-model/download   cancels it (the part is kept) → ReframeModelStatus
 *   DELETE /api/settings/reframe-model            removes the model (and any part) → ReframeModelStatus
 *
 * Tests use a fake model server and a small fake model: never the real one.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type { Express, NextFunction, Request as HttpRequest, Response as HttpResponse } from "express";
import { t } from "../i18n/index.js";
import { ModelDownload, type ModelFetch, type ModelSpec } from "./model-download.js";
import type { ReframeModelStatus } from "./types.js";

/** YOLOX-s from the YOLOX 0.1.1rc0 release (size and SHA-256 of that file). */
export const REFRAME_MODEL: ModelSpec = {
  name: "yolox_s",
  file: "yolox_s.onnx",
  url: "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.onnx",
  sha256: "c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063",
  size: 35858002,
};

/** `<settings folder>/reframe`, from the settings file's path. */
export const reframeModelDir = (settingsFile: string): string => path.join(path.dirname(settingsFile), "reframe");

/** CHRIS_YOLOX, when it names an existing file. */
export function yoloxOverride(): string | null {
  const env = process.env.CHRIS_YOLOX;
  return env && existsSync(env) ? path.resolve(env) : null;
}

export interface ReframeModelOptions {
  /** <settings folder>/reframe */
  dir: string;
  /** Tests: a fake model server. */
  fetch?: ModelFetch;
  /** Tests: a small fake model. */
  spec?: ModelSpec;
  /** A model file used instead of the downloaded one (default: CHRIS_YOLOX). */
  override?: () => string | null;
}

/** The downloadable detector. `file()` is the model to load (null: not downloaded). */
export class ReframeModel extends ModelDownload {
  constructor(o: ReframeModelOptions) {
    super({
      dir: o.dir,
      spec: o.spec ?? REFRAME_MODEL,
      fetch: o.fetch,
      override: o.override ?? yoloxOverride,
      messages: { downloadFailed: (status) => t("reframe.downloadFailed", { status }), badChecksum: () => t("reframe.badChecksum") },
    });
  }

  status(): ReframeModelStatus {
    return super.status();
  }
}

const shared = new Map<string, ReframeModel>();

/**
 * The model of a folder, shared by every server of the process. Options that
 * replace the download (tests: `fetch`, `spec`, `override`) make a new,
 * unshared instance.
 */
export function reframeModelFor(o: ReframeModelOptions): ReframeModel {
  if (o.fetch || o.spec || o.override) return new ReframeModel(o);
  const key = path.resolve(o.dir);
  let m = shared.get(key);
  if (!m) shared.set(key, (m = new ReframeModel({ dir: key })));
  return m;
}

export function registerReframeModelRoutes(app: Express, model: ReframeModel): void {
  const wrap = (fn: (req: HttpRequest, res: HttpResponse) => Promise<unknown>) => (req: HttpRequest, res: HttpResponse, next: NextFunction) => fn(req, res).catch(next);
  app.get("/api/settings/reframe-model", (_req, res) => {
    res.json(model.status());
  });
  app.post("/api/settings/reframe-model/download", (_req, res) => {
    void model.download();
    res.status(202).json(model.status());
  });
  app.delete(
    "/api/settings/reframe-model/download",
    wrap(async (_req, res) => {
      await model.cancel();
      res.json(model.status());
    }),
  );
  app.delete(
    "/api/settings/reframe-model",
    wrap(async (_req, res) => {
      await model.remove();
      res.json(model.status());
    }),
  );
}
