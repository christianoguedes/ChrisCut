/**
 * What ChrisCut learns about how the person works: one small file per user,
 * `learning.json` next to settings.json (src/server/learning.ts reads and
 * writes it). It is neither the project file nor the settings:
 *
 *   - Auto edit: the last creativity level and style, the options as the
 *     person left them the last time (the card opens on them, whatever the
 *     project), one entry per auto edit sent from the card (which options were
 *     on, what was typed) and the options created by the assistant or the
 *     person ("custom chips");
 *   - Memory: what is known about each memory item (kind, evidence, how often
 *     it was applied) and the CANDIDATES: preferences saved in one project that
 *     may be general, shown to the assistant in the other projects.
 *
 * Pure (no Node): the interface reads the same shape from `GET /api/learning`.
 */
import { z } from "zod";
import { sameText } from "./memory.js";

export type Creativity = 1 | 2 | 3 | 4;
export type MemoryKind = "style" | "workflow" | "people" | "brand" | "voice" | "avoid" | "decision";
export const MEMORY_KINDS = ["style", "workflow", "people", "brand", "voice", "avoid", "decision"] as const satisfies readonly MemoryKind[];
export type MemoryEvidence = "stated" | "corrected" | "repeated" | "inferred";
export const MEMORY_EVIDENCE = ["stated", "corrected", "repeated", "inferred"] as const satisfies readonly MemoryEvidence[];
/** Kinds of a project-scoped memory that may turn out to be general (the candidates). */
export const CANDIDATE_KINDS: readonly MemoryKind[] = ["style", "workflow", "avoid", "voice", "brand"];

export const MAX_RUNS = 30;
export const MAX_CHIPS = 24;
export const MAX_CANDIDATES = 40;
/** A project-scoped preference seen in this many projects becomes global by itself. */
export const PROMOTE_AT = 3;

/** The options of the Auto edit card as the person left them the last time, in any project. */
export interface LastOptions {
  /** Ids of the options that are on: built-in toggle ids and custom chip ids ("duration" is not here). */
  on: string[];
  /** The target length when the Duration chip is on. */
  duration: number | null;
  /** The last length typed, kept while the chip is off. */
  seconds: number;
  /** The format the "reframe" option pointed at when it was marked: it is only marked again in a project with the same target. */
  reframeTarget?: "9:16" | "16:9";
  /** The "more…" row was open. */
  more: boolean;
}

export interface LearnedRun {
  /** ms */
  at: number;
  /** Absolute path of the project file. */
  project: string;
  /** Ids of the options that were on (built-in ids, "duration" and custom chip ids). */
  on: string[];
  /** Ids of the options the card showed (after hiding the ones that could not apply). */
  shown: string[];
  /** What the person typed, at most 300 characters ("" when nothing). */
  text: string;
  creativity: Creativity;
  style: string;
  /** Labels of the refinement buttons pressed after it, at most 10. */
  refinements: string[];
  /** "Undo auto edit" was pressed. */
  undone?: boolean;
}

/** An option of the Auto edit card created by the assistant or the person. */
export interface CustomChip {
  /** "x" + 6 base36 characters. */
  id: string;
  /** Interface language, 2–40 characters. */
  label: string;
  /** For the <auto-edit> block, 10–300 characters. */
  meaning: string;
  scope: "global" | "project";
  /** Absolute project file path, when scope is "project". */
  project?: string;
  by: "assistant" | "person";
  at: number;
}

export interface MemoryMeta {
  kind: MemoryKind;
  evidence: MemoryEvidence;
  /** Created (ms). */
  at: number;
  /** Times memory_applied named it. */
  applied: number;
  lastApplied?: number;
}

/** A preference saved in one project that may be general. */
export interface MemoryCandidate {
  /** "c" + 6 base36 characters. */
  id: string;
  text: string;
  kind: MemoryKind;
  /** Project files it was saved in (1 or more). */
  projects: string[];
  at: number;
}

export interface Learning {
  version: 1;
  autoEdit: {
    /** The last creativity level used. */
    creativity: Creativity;
    /** The last style used: "auto" or an id of AUTO_EDIT_STYLES. */
    style: string;
    /** Absent until the person touches the card. */
    last?: LastOptions;
    /** Newest last, at most MAX_RUNS. */
    runs: LearnedRun[];
    /** At most MAX_CHIPS. */
    chips: CustomChip[];
  };
  /** Key: `global:<id>` for a global item, `<project file>:<id>` for a project's. */
  memory: Record<string, MemoryMeta>;
  /** At most MAX_CANDIDATES. */
  candidates: MemoryCandidate[];
}

const CreativitySchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
const ChipId = z.string().min(1).max(40);

/** `last` as the card sends it (PATCH /api/learning/auto-edit): strict, a wrong value is refused. */
export const LastOptionsSchema: z.ZodType<LastOptions, unknown> = z.object({
  on: z.array(ChipId).max(60),
  duration: z.number().finite().min(3).max(3600).nullable(),
  seconds: z.number().finite().min(3).max(3600),
  reframeTarget: z.enum(["9:16", "16:9"]).optional(),
  more: z.boolean(),
});

const RunSchema = z.object({
  at: z.number().finite(),
  project: z.string().max(2000),
  on: z.array(ChipId).max(60),
  shown: z.array(ChipId).max(60),
  text: z.string().max(300),
  creativity: CreativitySchema,
  style: z.string().min(1).max(40),
  refinements: z.array(z.string().max(60)).max(10),
  undone: z.boolean().optional(),
});

export const CustomChipSchema = z.object({
  id: z.string().regex(/^x[a-z0-9]{6}$/),
  label: z.string().min(2).max(40),
  meaning: z.string().min(10).max(300),
  scope: z.enum(["global", "project"]),
  project: z.string().max(2000).optional(),
  by: z.enum(["assistant", "person"]),
  at: z.number().finite(),
});

const MetaSchema = z.object({
  kind: z.enum(MEMORY_KINDS),
  evidence: z.enum(MEMORY_EVIDENCE),
  at: z.number().finite(),
  applied: z.number().int().min(0),
  lastApplied: z.number().finite().optional(),
});

const CandidateSchema = z.object({
  id: z.string().regex(/^c[a-z0-9]{6}$/),
  text: z.string().min(1).max(300),
  kind: z.enum(MEMORY_KINDS),
  projects: z.array(z.string().max(2000)).min(1).max(20),
  at: z.number().finite(),
});

/** The file's shape. A broken field starts over by itself (the rest of the file is kept). */
export const LearningSchema: z.ZodType<Learning, unknown> = z.object({
  version: z.literal(1).catch(1),
  autoEdit: z
    .object({
      creativity: CreativitySchema.catch(2),
      style: z.string().min(1).max(40).catch("auto"),
      last: LastOptionsSchema.optional().catch(undefined),
      runs: z.array(RunSchema).max(MAX_RUNS).catch([]),
      chips: z.array(CustomChipSchema).max(MAX_CHIPS).catch([]),
    })
    .catch({ creativity: 2, style: "auto", runs: [], chips: [] }),
  memory: z.record(z.string(), MetaSchema).catch({}),
  candidates: z.array(CandidateSchema).max(MAX_CANDIDATES).catch([]),
});

/** A new, empty learning (a copy each time: the store changes it in place). */
export function learningDefault(): Learning {
  return { version: 1, autoEdit: { creativity: 2, style: "auto", runs: [], chips: [] }, memory: {}, candidates: [] };
}
export const LEARNING_DEFAULT: Learning = Object.freeze(learningDefault()) as Learning;

/** The learning from what the file holds; anything that is not an object gives the default. */
export function parseLearning(raw: unknown): Learning {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return learningDefault();
  const r = LearningSchema.safeParse(raw);
  return r.success ? r.data : learningDefault();
}

/** An id of `prefix` + 6 base36 characters, not in `taken`. */
export function shortId(prefix: string, taken: Iterable<string> = []): string {
  const used = new Set(taken);
  for (;;) {
    let s = "";
    while (s.length < 6) s += Math.floor(Math.random() * 36).toString(36);
    if (!used.has(prefix + s)) return prefix + s;
  }
}

// ------------------------------------------------------------------ auto edit: runs and options

/** Records an auto edit (the oldest goes when there are more than MAX_RUNS). */
export function addRun(l: Learning, run: LearnedRun): void {
  l.autoEdit.runs.push({ ...run, text: run.text.slice(0, 300), on: run.on.slice(0, 60), shown: run.shown.slice(0, 60), refinements: run.refinements.slice(0, 10) });
  if (l.autoEdit.runs.length > MAX_RUNS) l.autoEdit.runs.splice(0, l.autoEdit.runs.length - MAX_RUNS);
}

/** The newest run of a project (the one a refinement or an undo belongs to). */
export function lastRunOf(l: Learning, project: string): LearnedRun | undefined {
  for (let i = l.autoEdit.runs.length - 1; i >= 0; i--) if (l.autoEdit.runs[i].project === project) return l.autoEdit.runs[i];
  return undefined;
}

/** What the person typed in earlier auto edits, newest first: the `recent requests` of the `<auto-edit>` block. */
export function recentRequests(l: Learning, n = 5): string[] {
  const out: string[] = [];
  for (const r of [...l.autoEdit.runs].reverse()) {
    const text = r.text.replace(/\s+/g, " ").trim();
    if (!text || out.includes(text.slice(0, 160))) continue;
    out.push(text.slice(0, 160));
    if (out.length >= n) break;
  }
  return out;
}

/** The custom chips that show in a project: the global ones and its own. */
export function chipsFor(l: Learning, project: string): CustomChip[] {
  return l.autoEdit.chips.filter((c) => c.scope === "global" || c.project === project);
}

/** Does a custom chip with this label exist in that scope? (Case and surrounding spaces do not count.) */
export function findChip(l: Learning, label: string, scope: "global" | "project", project: string): CustomChip | undefined {
  const k = label.trim().toLowerCase();
  return l.autoEdit.chips.find((c) => c.scope === scope && (scope === "global" || c.project === project) && c.label.trim().toLowerCase() === k);
}

/** Adds a custom chip; throws when there are MAX_CHIPS already. */
export function addChip(l: Learning, o: { label: string; meaning: string; scope: "global" | "project"; project: string; by: "assistant" | "person"; at?: number }): CustomChip {
  if (l.autoEdit.chips.length >= MAX_CHIPS) throw new Error(`the Auto edit card already has ${MAX_CHIPS} custom options: remove one first (the ✕ on the option)`);
  const chip: CustomChip = {
    id: shortId("x", l.autoEdit.chips.map((c) => c.id)),
    label: o.label.trim(),
    meaning: o.meaning.replace(/\s+/g, " ").trim(),
    scope: o.scope,
    ...(o.scope === "project" ? { project: o.project } : {}),
    by: o.by,
    at: o.at ?? Date.now(),
  };
  l.autoEdit.chips.push(chip);
  return chip;
}

export interface ChipRank {
  id: string;
  /** Runs, of the last 10 that showed it, in which it was on. */
  uses: number;
  /** How many of the last 10 runs that showed it there are. */
  shown: number;
  rate: number;
}

/** For each option id: how often it was on in the last 10 runs that showed it. */
export function chipStats(runs: LearnedRun[]): Map<string, ChipRank> {
  const out = new Map<string, ChipRank>();
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i];
    for (const id of r.shown) {
      const s = out.get(id) ?? { id, uses: 0, shown: 0, rate: 0 };
      if (s.shown >= 10) continue;
      s.shown++;
      if (r.on.includes(id)) s.uses++;
      out.set(id, s);
    }
  }
  for (const s of out.values()) s.rate = s.shown ? s.uses / s.shown : 0;
  return out;
}

/** Options that never leave the main row. */
const ALWAYS_MAIN = new Set(["captions", "duration", "music"]);

/**
 * Which row each option sits in, by use. An option behind "more…" goes to the main row when it
 * was on in at least 3 of the last 10 runs; one of the main row goes behind "more…" when it was
 * shown 8 times or more and never on. `captions`, `duration` and `music` never leave the main
 * row. An option that is on right now is always in the main row, whatever its statistics, so a
 * remembered mark is never hidden. The order inside each row is the order of `chips`.
 */
export function chipPlacement(runs: LearnedRun[], chips: readonly { id: string; more?: boolean }[], on: readonly string[]): { main: string[]; more: string[] } {
  const stats = chipStats(runs);
  const main: string[] = [];
  const more: string[] = [];
  for (const c of chips) {
    const s = stats.get(c.id);
    const inMain = on.includes(c.id) || ALWAYS_MAIN.has(c.id) ? true : c.more ? (s?.uses ?? 0) >= 3 : !(s && s.shown >= 8 && s.uses === 0);
    (inMain ? main : more).push(c.id);
  }
  return { main, more };
}

// ------------------------------------------------------------------ memory: metadata and candidates

/** The key of a memory item's metadata. */
export function memoryKey(scope: "global" | "project", id: string, projectFile: string): string {
  return `${scope === "global" ? "global" : projectFile}:${id}`;
}

/**
 * A project-scoped preference was saved: its candidate is created, or this project joins the
 * one that says the same. Returns it (with every project it was seen in).
 */
export function noteCandidate(l: Learning, o: { text: string; kind: MemoryKind; project: string; at?: number }): MemoryCandidate {
  const found = l.candidates.find((c) => sameText(c.text, o.text));
  if (found) {
    if (!found.projects.includes(o.project)) found.projects.push(o.project);
    return found;
  }
  const c: MemoryCandidate = { id: shortId("c", l.candidates.map((x) => x.id)), text: o.text, kind: o.kind, projects: [o.project], at: o.at ?? Date.now() };
  l.candidates.push(c);
  // The oldest give way.
  if (l.candidates.length > MAX_CANDIDATES) l.candidates.splice(0, l.candidates.length - MAX_CANDIDATES);
  return c;
}

/** Removes candidates by id or by what they say (a preference that became global). */
export function dropCandidates(l: Learning, o: { id?: string; text?: string }): void {
  l.candidates = l.candidates.filter((c) => !(o.id !== undefined && c.id === o.id) && !(o.text !== undefined && sameText(c.text, o.text)));
}

/** The lines of the `<memory-candidates>` block: what the person preferred in OTHER projects, newest first, at most 12. */
export function candidateLines(l: Learning, currentProject: string, max = 12): string[] {
  return l.candidates
    .filter((c) => !c.projects.includes(currentProject))
    .sort((a, b) => b.at - a.at)
    .slice(0, max)
    .map((c) => `- [${c.id}] ${c.text} (${c.kind}; ${c.projects.length} ${c.projects.length === 1 ? "project" : "projects"})`);
}

/**
 * Words that mark a lasting preference in what the person writes, in the interface's four
 * languages. `…` stands for a few words in between ("don't do that again").
 */
export const PREFERENCE_MARKERS: readonly string[] = [
  // en
  "always", "never", "from now on", "i prefer", "i like", "don't … again", "do not … again", "every time",
  // pt
  "sempre", "nunca", "de agora em diante", "daqui pra frente", "daqui para frente", "prefiro", "gosto de", "não … de novo", "toda vez",
  // es
  "siempre", "de ahora en adelante", "prefiero", "me gusta", "cada vez",
  // zh
  "总是", "永远", "从现在起", "以后都", "我喜欢", "我更喜欢", "每次",
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MARKER_RES = PREFERENCE_MARKERS.map((m) => {
  const body = m.split(" … ").map(escapeRe).join("[^.!?\\n]{0,60}?");
  // Latin words match whole; CJK has no word boundaries.
  return /^[\p{Script=Han}]+$/u.test(m) ? new RegExp(body, "u") : new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "iu");
});

/** Does the text carry one of the lasting-preference markers? */
export function hasPreferenceMarker(text: string): boolean {
  return MARKER_RES.some((re) => re.test(text));
}
