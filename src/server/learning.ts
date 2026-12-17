/**
 * `learning.json`: what ChrisCut learns about how the person works
 * (src/core/learning.ts has the shape), one file per user next to
 * settings.json. Only what the person did inside the app is in it.
 *
 * HTTP API (registerLearningRoutes):
 *   GET    /api/learning                 the whole Learning
 *   PATCH  /api/learning/auto-edit       { creativity?, style?, last? } → Learning (400: a wrong value)
 *   POST   /api/learning/chips           { label, meaning, scope } → Learning (an option the person created; 409 when there are MAX_CHIPS)
 *   DELETE /api/learning/chips/:id       → Learning
 * Every write is followed by ServerEvent { type: "learning" }.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AUTO_EDIT_STYLES } from "../core/auto-edit.js";
import { addChip, findChip, LastOptionsSchema, learningDefault, MAX_CHIPS, parseLearning, type Learning } from "../core/learning.js";
import { t } from "../i18n/index.js";
import type { ServerEvent } from "./types.js";

/** Where the learning file of a settings file lives. */
export function learningFile(settingsFile: string): string {
  return path.join(path.dirname(settingsFile), "learning.json");
}

export class LearningStore {
  /** One chain: two tools of the same turn must not lose each other's write. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: () => string,
    /** Told after every write. */
    private readonly changed: () => void = () => {},
  ) {}

  /** Missing or invalid: the default (never throws). */
  async read(): Promise<Learning> {
    try {
      return parseLearning(JSON.parse(await readFile(this.file(), "utf8")));
    } catch {
      return learningDefault();
    }
  }

  /**
   * Read, change, write, one at a time. `fn` changes the learning in place or returns a new one;
   * when it throws nothing is written and the error reaches the caller. The write is atomic
   * (a temporary file renamed over the real one).
   */
  update(fn: (l: Learning) => Learning | void): Promise<Learning> {
    const run = this.chain.then(async () => {
      const before = await this.read();
      const next = parseLearning(fn(before) ?? before);
      const file = this.file();
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(next, null, 1), "utf8");
      await rename(tmp, file);
      this.changed();
      return next;
    });
    this.chain = run.catch(() => {});
    return run;
  }
}

const PrefsShape = z
  .object({
    creativity: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
    style: z.enum(["auto", ...AUTO_EDIT_STYLES]).optional(),
    last: LastOptionsSchema.optional(),
  })
  .strict();

const ChipShape = z.object({ label: z.string().trim().min(2).max(40), meaning: z.string().trim().min(10).max(300), scope: z.enum(["global", "project"]) });

const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");

export function registerLearningRoutes(app: Express, o: { store: LearningStore; projectFile(): string; emit(ev: ServerEvent): void }): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
  app.get(
    "/api/learning",
    wrap(async (_req, res) => {
      res.json(await o.store.read());
    }),
  );
  app.patch(
    "/api/learning/auto-edit",
    wrap(async (req, res) => {
      const p = PrefsShape.safeParse(req.body ?? {});
      if (!p.success) return void res.status(400).json({ error: issues(p.error) });
      res.json(
        await o.store.update((l) => {
          if (p.data.creativity !== undefined) l.autoEdit.creativity = p.data.creativity;
          if (p.data.style !== undefined) l.autoEdit.style = p.data.style;
          if (p.data.last !== undefined) l.autoEdit.last = p.data.last;
        }),
      );
    }),
  );
  app.post(
    "/api/learning/chips",
    wrap(async (req, res) => {
      const p = ChipShape.safeParse(req.body ?? {});
      if (!p.success) return void res.status(400).json({ error: issues(p.error) });
      // Full: said in the person's language (the core's own message is for the assistant's tool).
      class Full extends Error {}
      try {
        res.status(201).json(
          await o.store.update((l) => {
            if (findChip(l, p.data.label, p.data.scope, o.projectFile())) return;
            if (l.autoEdit.chips.length >= MAX_CHIPS) throw new Full();
            addChip(l, { ...p.data, project: o.projectFile(), by: "person" });
          }),
        );
      } catch (e) {
        if (!(e instanceof Full)) throw e;
        res.status(409).json({ error: t("autoEdit.chipsFull", { max: MAX_CHIPS }) });
      }
    }),
  );
  app.delete(
    "/api/learning/chips/:id",
    wrap(async (req, res) => {
      res.json(
        await o.store.update((l) => {
          l.autoEdit.chips = l.autoEdit.chips.filter((c) => c.id !== req.params.id);
        }),
      );
    }),
  );
}
