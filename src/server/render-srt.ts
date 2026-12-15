/**
 * Translated captions next to the rendered video (docs/TEXT-JOURNEY.md 6.4 and
 * 9.3 X18/X19): `POST /api/jobs/:id/srt { language, srt } → { file }` writes
 * `<folder of the video>/<video name>.<language>.srt`.
 *
 * Only for a render job that finished and is not a draft. The file name comes
 * from the job's own output and the language tag, which must be a BCP 47 tag
 * (stored in its canonical form, "pt-br" → "pt-BR"): nothing the browser sends
 * is used as a path. A file of the same name is replaced, as the video is.
 */
import type { Express, Request, Response } from "express";
import { existsSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { t } from "../i18n/index.js";
import type { JobQueue } from "./jobs.js";

/** Longest SRT accepted (the JSON body limit is larger). */
export const MAX_SRT_CHARS = 5_000_000;

export class RenderSrtError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The canonical BCP 47 tag ("en", "pt-BR", "zh-Hans"), or null when `v` is not one. */
export function languageTag(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 35 || !/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(v)) return null;
  try {
    const [tag] = Intl.getCanonicalLocales(v);
    return tag && /^[A-Za-z0-9-]+$/.test(tag) ? tag : null;
  } catch {
    return null;
  }
}

/** `<folder>/<name>.<language>.srt` for the video `output`. */
export function srtFileFor(output: string, language: string): string {
  const { dir, name } = path.parse(output);
  return path.join(dir, `${name}.${language}.srt`);
}

/** Writes the SRT next to `output` (temp file + rename) and returns its path. */
export async function writeSrtNextTo(output: string, language: unknown, srt: unknown): Promise<string> {
  const tag = languageTag(language);
  if (!tag) throw new RenderSrtError(400, t("server.srtBadLanguage", { language: String(language ?? "").slice(0, 40) }));
  if (typeof srt !== "string" || srt.length > MAX_SRT_CHARS) throw new RenderSrtError(400, t("server.srtBadText"));
  const file = srtFileFor(output, tag);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, srt, "utf8");
    await rename(tmp, file);
  } catch (e) {
    throw new RenderSrtError(500, t("server.srtFailed", { file: path.basename(file), reason: (e as Error).message }));
  }
  return file;
}

export function registerRenderSrtRoute(app: Express, host: { jobs: JobQueue; isDraft(jobId: string): boolean }): void {
  app.post("/api/jobs/:id/srt", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const job = host.jobs.get(id);
    const output = (job?.result as { output?: unknown } | undefined)?.output;
    const fail = (e: RenderSrtError) => res.status(e.status).json({ error: e.message });
    if (!job || job.type !== "render" || job.status !== "done" || typeof output !== "string" || !output || !existsSync(output))
      return void fail(new RenderSrtError(404, t("server.srtNoOutput")));
    if (host.isDraft(id)) return void fail(new RenderSrtError(409, t("server.srtDraft")));
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    writeSrtNextTo(output, b.language, b.srt).then(
      (file) => res.json({ file }),
      (e: unknown) => fail(e instanceof RenderSrtError ? e : new RenderSrtError(500, (e as Error).message)),
    );
  });
}
