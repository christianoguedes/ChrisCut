/**
 * The assistant's memory tools, and the same operations for the chat cards'
 * buttons (undo, move).
 *
 * The assistant saves by itself, without asking: every save shows in the chat
 * as a card the person can undo or move to the other memory, and every use
 * shows as "Memory applied" (ChatItem kind "memory"). The rules for WHEN to
 * save and which memory to use are in the base skill
 * (assets/agent-skills/chriscut/SKILL.md, "Memories").
 *
 * Tools (a ChatExtension):
 *   remember({scope, text, kind, evidence?, replaces?, promotes?})   → { ok, id, scope } | { ok, id, already }
 *   forget({id})                                                     → { ok, id }
 *   memory_applied({ids})                                            → { ok, applied }
 *
 * Project or general: a project-scoped preference (kind style, workflow,
 * avoid, voice or brand) is also noted as a CANDIDATE in learning.json
 * (src/core/learning.ts) with the project it came from. The other projects'
 * prompts list the candidates (`<memory-candidates>`), and the assistant
 * confirms one with `promotes`. A candidate seen in three projects becomes
 * global by itself.
 *
 * HTTP API (registerMemoryItemRoutes), for the two buttons of a card:
 *   DELETE /api/memory/items/:id        the same as forget; the chat card is marked undone
 *   POST   /api/memory/items/:id/move   to the other memory (a new id there)
 */
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { allowAgain, CANDIDATE_KINDS, dropCandidates, forgetNote, isForgotten, MEMORY_EVIDENCE, MEMORY_KINDS, memoryKey, noteCandidate, PROMOTE_AT, type MemoryEvidence, type MemoryKind } from "../core/learning.js";
import { addItem, cleanItemText, MEMORY_ID_RE, parseMemory, removeItem, replaceItem, sameText, scopeOfId, type MemoryScope, type ParsedMemory } from "../core/memory.js";
import { t } from "../i18n/index.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";
import type { LearningStore } from "./learning.js";
import { editMemory, readMemory, type MemoryFiles } from "./memory.js";
import type { ChatItem } from "./types.js";

export type MemoryChatItem = Extract<ChatItem, { kind: "memory" }>;
export interface MemoryRef {
  scope: MemoryScope;
  id: string;
  text: string;
}

export interface MemoryToolsHost {
  files(): MemoryFiles;
  /** Absolute path of the project file: the key of a project's metadata and candidates. */
  projectFile(): string;
  learning: LearningStore;
  /** Adds an item to the open conversation. */
  show(item: MemoryChatItem): void;
  /** The chat card of an item changed (undone, moved). */
  mark?(id: string, scope: MemoryScope, patch: { undone?: boolean; scope?: MemoryScope; id?: string }): void;
  /** The memory files changed (the Settings panel reloads them). */
  changed(): void;
  /** `forget` with an id that is not a memory item's (the record of edits: an edit id, s:<kind>:<field>). */
  forgetOther?(id: string): Promise<{ ok: true; removed: string; label: string } | { error: string }>;
  /** The memories the assistant says it is following: the running auto edit's card shows them too. */
  applied?(items: MemoryRef[]): Promise<void> | void;
}

/** A refusal the model (or the interface) can read. */
export class MemoryError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface RememberInput {
  scope: MemoryScope;
  text: string;
  kind: MemoryKind;
  evidence?: MemoryEvidence;
  replaces?: string;
  promotes?: string;
}

export class Memories {
  /** One file change at a time (two tools of the same turn must not lose each other's write). */
  private chain: Promise<unknown> = Promise.resolve();
  /** `remember` or `forget` ran since `resetTouched()` (the reflection pass does not run after a turn that saved). */
  private touchedNow = false;

  constructor(private readonly h: MemoryToolsHost) {}

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.catch(() => {});
    return run;
  }

  private file(scope: MemoryScope): string {
    const f = this.h.files();
    return scope === "global" ? f.global : f.project;
  }
  private async parsed(scope: MemoryScope): Promise<ParsedMemory> {
    return parseMemory(await readMemory(this.file(scope)), scope);
  }
  private key(scope: MemoryScope, id: string): string {
    return memoryKey(scope, id, this.h.projectFile());
  }

  get touched(): boolean {
    return this.touchedNow;
  }
  resetTouched(): void {
    this.touchedNow = false;
  }

  /**
   * Saves (or updates) an item. `quiet`: nothing shows in the chat. `learned`: the app found it
   * (the reflection pass, the edit digest), so a text the person forgot is not saved again;
   * the assistant's own `remember` is the person's to say again, and it lifts the tombstone.
   */
  remember(o: RememberInput, opts: { quiet?: boolean; learned?: boolean } = {}): Promise<{ id: string; scope: MemoryScope; already?: boolean; forgotten?: boolean }> {
    return this.serial(async () => {
      const text = cleanItemText(o.text);
      if (text.length < 3) throw new MemoryError("text: write one self-contained sentence");
      if (opts.learned && isForgotten(await this.h.learning.read(), "memory", text)) return { id: "", scope: o.scope, already: true, forgotten: true };
      const evidence = o.evidence ?? "inferred";
      const project = this.h.projectFile();
      if (o.promotes && o.scope !== "global") throw new MemoryError('promotes confirms a preference seen in other projects: use it with scope "global"');
      let id: string;
      let action: "saved" | "updated" = "saved";
      if (o.replaces) {
        if (scopeOfId(o.replaces) !== o.scope) {
          const other = scopeOfId(o.replaces);
          throw new MemoryError(`replaces names a ${other} memory: forget it there and remember here, or use the same scope`);
        }
        id = o.replaces;
        await editMemory(this.file(o.scope), o.scope, (m) => replaceItem(m, id, text));
        action = "updated";
      } else {
        const same = (await this.parsed(o.scope)).items.find((i) => sameText(i.text, text));
        if (same) {
          // Already there: nothing to write. A confirmed candidate is settled all the same.
          if (o.scope === "global" && o.promotes) await this.h.learning.update((l) => dropCandidates(l, { id: o.promotes }));
          // The assistant looked after the memory in this turn: no second look is needed.
          this.touchedNow = true;
          return { id: same.id, scope: o.scope, already: true };
        }
        let made = "";
        await editMemory(this.file(o.scope), o.scope, (m) => {
          const r = addItem(m, o.scope, text);
          made = r.id;
          return r.memory;
        });
        id = made;
      }
      this.touchedNow = true;
      let promote: { text: string; kind: MemoryKind } | null = null;
      await this.h.learning.update((l) => {
        if (!opts.learned) allowAgain(l, "memory", text);
        const key = this.key(o.scope, id);
        l.memory[key] = { kind: o.kind, evidence, at: Date.now(), applied: action === "updated" ? (l.memory[key]?.applied ?? 0) : 0, ...(action === "updated" && l.memory[key]?.lastApplied ? { lastApplied: l.memory[key].lastApplied } : {}) };
        if (o.scope === "project" && CANDIDATE_KINDS.includes(o.kind)) {
          const c = noteCandidate(l, { text, kind: o.kind, project });
          // Seen in enough projects: certain enough to be general.
          if (c.projects.length >= PROMOTE_AT) {
            promote = { text: c.text, kind: c.kind };
            dropCandidates(l, { id: c.id });
          }
        } else if (o.scope === "global") dropCandidates(l, { ...(o.promotes ? { id: o.promotes } : {}), text });
      });
      if (!opts.quiet) this.h.show({ kind: "memory", action, scope: o.scope, id, text, memoryKind: o.kind });
      if (promote) await this.promote(promote, opts);
      this.h.changed();
      return { id, scope: o.scope };
    });
  }

  /** A preference seen in several projects goes to the global memory (unless it is there already). */
  private async promote(c: { text: string; kind: MemoryKind }, opts: { quiet?: boolean }): Promise<void> {
    if ((await this.parsed("global")).items.some((i) => sameText(i.text, c.text))) return;
    let id = "";
    await editMemory(this.file("global"), "global", (m) => {
      const r = addItem(m, "global", c.text);
      id = r.id;
      return r.memory;
    });
    await this.h.learning.update((l) => {
      l.memory[this.key("global", id)] = { kind: c.kind, evidence: "repeated", at: Date.now(), applied: 0 };
    });
    if (!opts.quiet) this.h.show({ kind: "memory", action: "saved", scope: "global", id, text: c.text, memoryKind: c.kind });
  }

  /** Removes an item. `card`: a "removed" card in the chat (the tool), or the saved card marked undone (the button). */
  forget(id: string, opts: { card: "removed" | "undone" | "none" } = { card: "removed" }): Promise<MemoryRef> {
    return this.serial(async () => {
      if (!MEMORY_ID_RE.test(id)) throw new MemoryError(`"${id}" is not a memory id (g4, p2…)`, 404);
      const scope = scopeOfId(id);
      const before = await this.parsed(scope);
      const item = before.items.find((i) => i.id === id);
      if (!item) {
        const all = [...(await this.parsed("global")).items, ...(await this.parsed("project")).items].map((i) => i.id);
        throw new MemoryError(`No memory item "${id}". The ids that exist: ${all.join(", ") || "none"}.`, 404);
      }
      await editMemory(this.file(scope), scope, (m) => removeItem(m, id));
      this.touchedNow = true;
      await this.h.learning.update((l) => {
        delete l.memory[this.key(scope, id)];
        // F1: not saved again by the app (the reflection pass, the edit digest).
        forgetNote(l, { what: "memory", key: item.text, at: Date.now() });
        if (scope === "project") {
          // This project no longer holds the preference: its candidate loses it.
          const project = this.h.projectFile();
          for (const c of l.candidates) if (sameText(c.text, item.text)) c.projects = c.projects.filter((p) => p !== project);
          l.candidates = l.candidates.filter((c) => c.projects.length > 0);
        }
      });
      if (opts.card === "removed") this.h.show({ kind: "memory", action: "removed", scope, id, text: item.text });
      else if (opts.card === "undone") this.h.mark?.(id, scope, { undone: true });
      this.h.changed();
      return { scope, id, text: item.text };
    });
  }

  /** The assistant says which memories shape this turn. Unknown ids are dropped; none left: an error. */
  applied(ids: string[]): Promise<MemoryRef[]> {
    return this.serial(async () => {
      const lists = { global: (await this.parsed("global")).items, project: (await this.parsed("project")).items };
      const items: MemoryRef[] = [];
      for (const id of [...new Set(ids)]) {
        if (!MEMORY_ID_RE.test(id)) continue;
        const scope = scopeOfId(id);
        const it = lists[scope].find((i) => i.id === id);
        if (it) items.push({ scope, id, text: it.text });
      }
      if (!items.length) {
        const all = [...lists.global, ...lists.project].map((i) => i.id);
        throw new MemoryError(`None of these ids is a memory item. The ids that exist: ${all.join(", ") || "none"}.`, 404);
      }
      const now = Date.now();
      await this.h.learning.update((l) => {
        for (const it of items) {
          const key = this.key(it.scope, it.id);
          const m = l.memory[key] ?? { kind: "decision" as const, evidence: "stated" as const, at: now, applied: 0 };
          l.memory[key] = { ...m, applied: m.applied + 1, lastApplied: now };
        }
      });
      this.h.show({ kind: "memory", action: "applied", items });
      await this.h.applied?.(items);
      return items;
    });
  }

  /** Moves an item to the other memory (a new id there); its chat card follows. */
  move(id: string): Promise<MemoryRef> {
    return this.serial(async () => {
      if (!MEMORY_ID_RE.test(id)) throw new MemoryError(`"${id}" is not a memory id`, 404);
      const from = scopeOfId(id);
      const to: MemoryScope = from === "global" ? "project" : "global";
      const item = (await this.parsed(from)).items.find((i) => i.id === id);
      if (!item) throw new MemoryError(t("memory.gone"), 404);
      const there = (await this.parsed(to)).items.find((i) => sameText(i.text, item.text));
      let next = there?.id ?? "";
      if (!there)
        await editMemory(this.file(to), to, (m) => {
          const r = addItem(m, to, item.text);
          next = r.id;
          return r.memory;
        });
      await editMemory(this.file(from), from, (m) => removeItem(m, id));
      await this.h.learning.update((l) => {
        const meta = l.memory[this.key(from, id)];
        delete l.memory[this.key(from, id)];
        if (meta && !there) l.memory[this.key(to, next)] = meta;
        if (to === "global") dropCandidates(l, { text: item.text });
      });
      this.h.mark?.(id, from, { scope: to, id: next });
      this.h.changed();
      return { scope: to, id: next, text: item.text };
    });
  }

  extension(): ChatExtension {
    const refuse = (e: unknown) => {
      if (e instanceof MemoryError || e instanceof Error) return errorResult(e.message);
      throw e;
    };
    return {
      tools: {
        remember: {
          description:
            'Saves something lasting about how the person works or about this video, by yourself and without asking: the person sees a card in the chat and can undo it or move it. scope "global": true for their next video too, whatever its subject (how they like to cut, what they always or never want, who they are). scope "project": belongs to this video\'s subject, brand, people or material (palette, names and roles, the voice or music chosen, a settled decision). Not sure: "project". text: one self-contained sentence with the value in it (the hex colour, the font, the seconds, the name), at most 300 characters. kind: style, workflow, people, brand, voice, avoid (something they rejected) or decision. evidence: stated (they said it), corrected (they changed your work), repeated (seen twice) or inferred. replaces: the id of an item this one updates. promotes: the id of a line of <memory-candidates> this confirms (then scope must be "global"). Do not save one-off instructions, what the project file already holds, or the state of your work.',
          shape: {
            scope: z.enum(["global", "project"]),
            text: z.string().min(3).max(300),
            kind: z.enum(MEMORY_KINDS),
            evidence: z.enum(MEMORY_EVIDENCE).optional(),
            replaces: z.string().regex(MEMORY_ID_RE).optional(),
            promotes: z
              .string()
              .regex(/^c[a-z0-9]{6}$/)
              .optional(),
          },
          run: async (i) => {
            try {
              const r = await this.remember(i as unknown as RememberInput);
              return textResult(r.already ? { ok: true, id: r.id, already: true } : { ok: true, id: r.id, scope: r.scope });
            } catch (e) {
              return refuse(e);
            }
          },
        },
        forget: {
          description: this.h.forgetOther
            ? 'Removes a memory item that is wrong or that the person contradicted. id: as written in your instructions ([g4], [p2]: pass "g4"). Also forgets what ChrisCut learned: an edit id (e3k9x2ab, from <recent-edits> or list_edits) forgets that edit\'s record; "s:<kind>:<field>" (e.g. "s:talk:captions.lines") stops the value <style-profile> shows for that field from being proposed. Only when the person asks to forget it.'
            : 'Removes a memory item that is wrong or that the person contradicted. id: as written in your instructions ([g4], [p2]: pass "g4").',
          shape: { id: this.h.forgetOther ? z.string().min(2).max(80) : z.string().regex(MEMORY_ID_RE) },
          run: async (i) => {
            const other = this.h.forgetOther;
            if (other && !MEMORY_ID_RE.test(String(i.id))) {
              const r = await other(String(i.id));
              if ("error" in r) return errorResult(r.error);
              this.touchedNow = true;
              return textResult({ ok: true, removed: r.removed });
            }
            try {
              const r = await this.forget(String(i.id));
              return textResult({ ok: true, id: r.id });
            } catch (e) {
              return refuse(e);
            }
          },
        },
        memory_applied: {
          description:
            'Tells the editor which memories are shaping what you do in this turn, so the person sees their preferences at work. ids: the ids from your instructions (["g4","p2"]). Call it once per turn, as soon as you know which ones you are following; not for memories you merely read.',
          shape: { ids: z.array(z.string().regex(MEMORY_ID_RE)).min(1).max(12) },
          run: async (i) => {
            try {
              const items = await this.applied(i.ids as string[]);
              return textResult({ ok: true, applied: items.length });
            } catch (e) {
              return refuse(e);
            }
          },
        },
      },
      label: (name) => (name === "remember" ? t("memory.toolRemember") : name === "forget" ? t("memory.toolForget") : name === "memory_applied" ? t("memory.toolApplied") : undefined),
    };
  }
}

/** The routes behind the two buttons of a memory card in the chat. */
export function registerMemoryItemRoutes(app: Express, memories: Memories): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e: unknown) => {
      if (e instanceof MemoryError) res.status(e.status).json({ error: e.status === 404 ? t("memory.gone") : e.message });
      else next(e);
    });
  app.delete(
    "/api/memory/items/:id",
    wrap(async (req, res) => {
      res.json({ ok: true, item: await memories.forget(String(req.params.id), { card: "undone" }) });
    }),
  );
  app.post(
    "/api/memory/items/:id/move",
    wrap(async (req, res) => {
      res.json({ ok: true, item: await memories.move(String(req.params.id)) });
    }),
  );
}
