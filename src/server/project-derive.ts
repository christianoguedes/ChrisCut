/**
 * A new project file next to the open one (docs/TEXT-JOURNEY.md, E3 "New project"
 * of a highlight): `POST /api/project/derive { name, project } → { file }`.
 *
 * The project sent is validated (`parseProject`) and written as
 * `<name>.chris` in the open project's folder (`lp.dir`), so its relative media
 * paths stay valid. The name is made safe for every system (`projectFileName`)
 * and never takes the place of a file that exists: " 2", " 3"… are added
 * (the file is created exclusively, so two requests at once never share one).
 * The open project does not change: opening the new one is the interface's job.
 * Errors answer `{ error }` in the interface's language.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { PROJECT_EXT, projectFileName } from "../core/project-io.js";
import { t } from "../i18n/index.js";
import { parseProject, ProjectValidationError, type Project } from "../schema/project.js";

/** Most " N" suffixes tried before giving up. */
const MAX_TRIES = 999;

export class DeriveError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The file name for try `n` (1: the name itself; then "name 2", "name 3"…). */
function nthName(name: string, n: number): string {
  const base = projectFileName(name).slice(0, -PROJECT_EXT.length);
  return `${n > 1 ? `${base} ${n}` : base}${PROJECT_EXT}`;
}

/**
 * Validates `project` and writes it as a new project file in `dir`, named after
 * `name` (else the project's own name), never over an existing file. Returns its path.
 */
export async function deriveProjectFile(dir: string, name: unknown, project: unknown): Promise<{ file: string; project: Project }> {
  if (!project || typeof project !== "object" || Array.isArray(project)) throw new DeriveError(400, t("server.deriveNoProject"));
  let parsed: Project;
  try {
    parsed = parseProject(project);
  } catch (e) {
    const reason = e instanceof ProjectValidationError ? e.issues.map((i) => `${i.path || "(root)"}: ${i.message}`).join("; ") : (e as Error).message;
    throw new DeriveError(422, t("server.deriveInvalid", { reason }));
  }
  const wanted = typeof name === "string" && name.trim() ? name.trim() : (parsed.name ?? "");
  const text = JSON.stringify(parsed, null, 2) + "\n";
  for (let n = 1; n <= MAX_TRIES; n++) {
    const file = path.join(dir, nthName(wanted, n));
    try {
      // "wx": created here or not at all (an existing file, whatever its case on Windows/macOS, is never replaced).
      await writeFile(file, text, { encoding: "utf8", flag: "wx" });
      return { file, project: parsed };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw new DeriveError(500, t("server.deriveFailed", { reason: (e as Error).message }));
    }
  }
  throw new DeriveError(409, t("server.deriveFailed", { reason: nthName(wanted, MAX_TRIES) }));
}

export function registerDeriveRoute(app: Express, host: { dir(): string }): void {
  app.post("/api/project/derive", (req: Request, res: Response, next: NextFunction) => {
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    deriveProjectFile(host.dir(), b.name, b.project).then(
      ({ file }) => res.status(201).json({ file }),
      (e: unknown) => (e instanceof DeriveError ? res.status(e.status).json({ error: e.message }) : next(e)),
    );
  });
}
