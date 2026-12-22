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
 *   - Edits (docs/PLAN-AI-JOURNEY-MEMORY.md): an index of the edit digests (`edits`, the
 *     newest EDITS_FULL whole), the style observations per kind and field (`style`), the
 *     journey runs (`journey`) and the tombstones of what the person forgot (`forgotten`).
 *
 * `version` stays 1: the edit fields were only added, each falling back to its default. An
 * OLDER app writing the file drops them; that is accepted (the digests are still in the `.chris`
 * files and are indexed again when each project opens).
 *
 * Pure (no Node): the interface reads the same shape from `GET /api/learning`.
 */
import { z } from "zod";
import { sameText } from "./memory.js";
import { cleanLine } from "./clean-line.js";
import { EditDigestSchema, EditReuseSchema, type EditDigest } from "../schema/project.js";
import type { EditKind, EditReuse, PrefillSource } from "./edit-digest.js";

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
  /** Builds in a row in which the person changed a value this memory had filled (10.4). */
  contradicted?: number;
}

export const MAX_EDITS = 30;
export const EDITS_FULL = 3;
export const MAX_OBS_PER_FIELD = 12;
export const MAX_JOURNEY_RUNS = 40;
export const MAX_FORGOTTEN = 200;
export const FORGOTTEN_DAYS = 365;
export const OBS_DAYS = 365;
/** A style tombstone goes after the person chose its value by hand this many times. */
export const RELEARN_AT = 2;
const DAY = 86_400_000;

/** One entry of the index of edits. */
export interface LearnedEdit {
  /** The digest's id. */
  id: string;
  /** Absolute path of the project file. */
  file: string;
  title: string;
  kind: EditKind;
  /** ms; for a provisional digest, its `at`. */
  rendered: number;
  renders: number;
  aspect: string;
  duration: number;
  line: string;
  reuse: EditReuse;
  /** The whole digest: only on the EDITS_FULL newest. */
  digest?: EditDigest;
}

export type ObsHow = "asked" | "chose" | "kept" | "result";
export interface StyleObs {
  edit: string;
  kind: EditKind;
  field: string;
  value: string;
  how: ObsHow;
  at: number;
}

/** What a request of the person is about: the icon of its chip (docs/AI-JOURNEY.md 9.3b). */
export const ASK_TYPES = ["logo", "opening", "ending", "name", "title", "code", "link", "image", "video", "animation", "effect", "zoom", "color", "music", "sound", "voice", "caption", "cut", "speed", "person", "other"] as const;
export type AskType = (typeof ASK_TYPES)[number];
export const MAX_ASKS = 60;
export const MAX_ASK_USES = 12;
/** Longest label of a request's chip. */
export const ASK_LABEL_MAX = 32;

/**
 * Something the person asked for in an exported edit that is not one of the editor's own
 * settings ("logo in the corner"), whatever the screen it was asked in: a chip of the Request
 * screen. It lives while one of its edits is in `edits`.
 */
export interface LearnedAsk {
  /** "a" + 6 base36 characters. */
  id: string;
  label: string;
  /** What it asks of the assistant. */
  meaning: string;
  type: AskType;
  /** The file it used the last time (absolute path): which logo. */
  file?: string;
  /** The edits that used it, oldest first (one entry per edit). */
  uses: { edit: string; kind: EditKind; title: string; at: number }[];
}

export interface JourneyRun {
  /** "j" + 8 base36. */
  id: string;
  at: number;
  /** Absolute project file path. */
  project: string;
  /** Digest id, once there is one. */
  edit?: string;
  kind: EditKind;
  scope: "video" | "stretch" | "piece";
  /** What the person typed, ≤ 300. */
  text: string;
  /** The plan came from the model (false: the deterministic plan). */
  model: boolean;
  steps: { id: string; proposed: boolean; final: boolean; visited: boolean; applicable?: boolean }[];
  /** Learnable fields only, ≤ 60. */
  fields: { id: string; proposed?: string; source?: PrefillSource; ref?: string; final?: string; /** The person's usual, offered and not applied. */ usual?: string; how: "asked" | "chose" | "kept" }[];
  /** Requests marked on the Request screen (ids of `asks`, or of the custom options). */
  asks?: string[];
  state: "planned" | "built" | "left" | "undone";
}

export interface Forgotten {
  what: "memory" | "edit" | "style" | "ask";
  /** memory: the item's text; edit: the digest id; style: `<kind>|<field>|<value>`. */
  key: string;
  at: number;
  /** style only: times the person chose this value by hand since (relearned at RELEARN_AT). */
  again?: number;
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
  /** Newest first by `rendered`, at most MAX_EDITS. */
  edits: LearnedEdit[];
  style: {
    obs: StyleObs[];
    /** The general summary of the person's style, in words. null until a digest writes it, and after anything is forgotten. */
    summary: { text: string; at: number; lang: string } | null;
  };
  /** Newest last. */
  journey: { runs: JourneyRun[] };
  /** The person's requests, as chips of the Request screen. */
  asks: LearnedAsk[];
  forgotten: Forgotten[];
  /** "Forget everything learned" was pressed at this time: a digest rendered before it is never indexed again. */
  resetAt?: number;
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
  contradicted: z.number().int().min(0).optional(),
});

const KindSchema = z.enum(["talk", "footage", "animated"]);
const text = (max: number) => z.string().transform((v) => cleanLine(v, max));
const SOURCES = ["request", "example", "project", "project-memory", "global-memory", "profile", "last-edit", "suggested", "material", "default"] as const;

const LearnedEditSchema = z.object({
  id: z.string().regex(/^e[a-z0-9]{8}$/),
  file: z.string().max(2000),
  title: text(80),
  kind: KindSchema,
  rendered: z.number().finite(),
  renders: z.number().int().min(0),
  aspect: z.string().max(10),
  duration: z.number().finite(),
  line: text(120),
  reuse: EditReuseSchema.catch({}),
  digest: EditDigestSchema.optional().catch(undefined),
});

const ObsSchema = z.object({
  edit: z.string().max(20),
  kind: KindSchema,
  field: z.string().max(60),
  value: z.string().max(400),
  how: z.enum(["asked", "chose", "kept", "result"]),
  at: z.number().finite(),
});

const JourneyRunSchema = z.object({
  id: z.string().regex(/^j[a-z0-9]{8}$/),
  at: z.number().finite(),
  project: z.string().max(2000),
  edit: z.string().max(20).optional(),
  kind: KindSchema,
  scope: z.enum(["video", "stretch", "piece"]),
  text: text(300),
  model: z.boolean(),
  steps: z.array(z.object({ id: z.string().max(20), proposed: z.boolean(), final: z.boolean(), visited: z.boolean(), applicable: z.boolean().optional() })).max(10),
  fields: z
    .array(
      z.object({
        id: z.string().max(60),
        proposed: z.string().max(400).optional(),
        source: z.enum(SOURCES).optional(),
        ref: z.string().max(300).optional(),
        final: z.string().max(400).optional(),
        usual: z.string().max(400).optional(),
        how: z.enum(["asked", "chose", "kept"]),
      }),
    )
    .max(60),
  asks: z.array(z.string().max(12)).max(20).optional().catch(undefined),
  state: z.enum(["planned", "built", "left", "undone"]),
});

const ForgottenSchema = z.object({
  what: z.enum(["memory", "edit", "style", "ask"]),
  key: z.string().max(400),
  at: z.number().finite(),
  again: z.number().int().min(0).optional(),
});

const AskSchema = z.object({
  id: z.string().regex(/^a[a-z0-9]{6}$/),
  label: text(ASK_LABEL_MAX).refine((v) => v.length > 1),
  meaning: text(300).refine((v) => v.length > 1),
  type: z.enum(ASK_TYPES).catch("other"),
  file: z.string().max(2000).optional().catch(undefined),
  uses: z.array(z.object({ edit: z.string().max(20), kind: KindSchema, title: text(80), at: z.number().finite() })).max(MAX_ASK_USES),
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
  edits: z.array(LearnedEditSchema).max(MAX_EDITS).catch([]),
  style: z
    .object({
      obs: z.array(ObsSchema).max(5000).catch([]),
      summary: z.object({ text: text(500), at: z.number().finite(), lang: z.string().max(20) }).nullable().catch(null),
    })
    .catch({ obs: [], summary: null }),
  journey: z.object({ runs: z.array(JourneyRunSchema).max(MAX_JOURNEY_RUNS).catch([]) }).catch({ runs: [] }),
  asks: z.array(AskSchema).max(MAX_ASKS).catch([]),
  forgotten: z.array(ForgottenSchema).max(MAX_FORGOTTEN).catch([]),
  resetAt: z.number().finite().optional().catch(undefined),
}) as unknown as z.ZodType<Learning, unknown>;

/** A new, empty learning (a copy each time: the store changes it in place). */
export function learningDefault(): Learning {
  return { version: 1, autoEdit: { creativity: 2, style: "auto", runs: [], chips: [] }, memory: {}, candidates: [], edits: [], style: { obs: [], summary: null }, journey: { runs: [] }, asks: [], forgotten: [] };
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

// ------------------------------------------------------------------ edits, observations, journey runs, tombstones

/** The key of a style tombstone. */
export const styleKey = (kind: EditKind, field: string, value: string) => `${kind}|${field}|${value}`;

/** Is something forgotten? A memory compares by its text (`sameText`). */
export function isForgotten(l: Learning, what: Forgotten["what"], key: string): boolean {
  return l.forgotten.some((f) => f.what === what && (what === "memory" ? sameText(f.key, key) : f.key === key));
}

/** Drops tombstones older than FORGOTTEN_DAYS, then the oldest beyond MAX_FORGOTTEN. */
export function pruneForgotten(l: Learning, now: number): void {
  l.forgotten = l.forgotten.filter((f) => now - f.at <= FORGOTTEN_DAYS * DAY).sort((a, b) => a.at - b.at);
  if (l.forgotten.length > MAX_FORGOTTEN) l.forgotten.splice(0, l.forgotten.length - MAX_FORGOTTEN);
}

/** Notes a tombstone (replacing one with the same key). */
export function forgetNote(l: Learning, f: Forgotten): void {
  l.forgotten = l.forgotten.filter((x) => !(x.what === f.what && (f.what === "memory" ? sameText(x.key, f.key) : x.key === f.key)));
  l.forgotten.push(f.what === "style" ? { ...f, again: f.again ?? 0 } : f);
  pruneForgotten(l, f.at);
}

/** Removes a tombstone ("allow again"). */
export function allowAgain(l: Learning, what: Forgotten["what"], key: string): boolean {
  const n = l.forgotten.length;
  l.forgotten = l.forgotten.filter((x) => !(x.what === what && (what === "memory" ? sameText(x.key, key) : x.key === key)));
  return l.forgotten.length !== n;
}

/** A hand choice of a forgotten style value: `again += 1`; at RELEARN_AT the tombstone goes (returns true). */
export function noteAgain(l: Learning, kind: EditKind, field: string, value: string): boolean {
  const key = styleKey(kind, field, value);
  const f = l.forgotten.find((x) => x.what === "style" && x.key === key);
  if (!f) return false;
  f.again = (f.again ?? 0) + 1;
  if (f.again >= RELEARN_AT) {
    allowAgain(l, "style", key);
    return true;
  }
  return false;
}

/** Applies the per-kind-and-field cap and the age limit to the observations. */
function capObs(l: Learning, now: number): void {
  const kept = l.style.obs.filter((o) => now - o.at <= OBS_DAYS * DAY);
  // Newest first within each kind and field.
  const groups = new Map<string, StyleObs[]>();
  for (const o of kept) {
    const k = `${o.kind}|${o.field}`;
    const g = groups.get(k) ?? [];
    g.push(o);
    groups.set(k, g);
  }
  const out: StyleObs[] = [];
  for (const g of groups.values()) out.push(...g.sort((a, b) => b.at - a.at).slice(0, MAX_OBS_PER_FIELD));
  l.style.obs = out.sort((a, b) => a.at - b.at);
}

/** Replaces every observation of one edit with the given ones, then applies the cap and the age limit. */
export function setObs(l: Learning, edit: string, kind: EditKind, values: { field: string; value: string; how: ObsHow }[], at: number): void {
  l.style.obs = l.style.obs.filter((o) => o.edit !== edit);
  for (const v of values) l.style.obs.push({ edit, kind, field: v.field, value: cleanLine(v.value, 400), how: v.how, at });
  capObs(l, at);
  pruneForgotten(l, at);
}

/** Removes an edit: its entry, its observations and its journey runs' link. */
export function dropEdit(l: Learning, id: string): void {
  l.edits = l.edits.filter((e) => e.id !== id);
  l.style.obs = l.style.obs.filter((o) => o.edit !== id);
  for (const r of l.journey.runs) if (r.edit === id) delete r.edit;
  dropAskUses(l, id);
}

/** An edit left the index: its uses go, and a request no edit uses any more goes with them. */
function dropAskUses(l: Learning, edit: string): void {
  for (const a of l.asks) a.uses = a.uses.filter((u) => u.edit !== edit);
  l.asks = l.asks.filter((a) => a.uses.length);
}

/** Words that say nothing about WHAT is asked: they do not tell two requests apart. */
const ASK_STOP = new Set(
  "a o as os um uma uns umas de da do das dos no na nos nas em e com para por pra meu minha meus minhas nosso nossa sempre the an of in on at to my our with and for always el la los las un una del al en y con mi mis nuestro nuestra siempre coloque coloca colocar poe ponha por bota bote adicione adiciona adicionar insira insere inclua inclui use usa quero add put insert include place use want pon poner agrega agregar anade anadir incluye usar quiero video edicao edit edicion".split(" "),
);

/** The words of a request that count, folded; Chinese text by pairs of characters. */
export function askWords(s: string): Set<string> {
  const f = s.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
  const out = new Set<string>();
  for (const w of f.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/\p{Script=Han}/u.test(w)) {
      if (w.length < 3) out.add(w);
      else for (let i = 0; i + 1 < w.length; i++) out.add(w.slice(i, i + 2));
    } else if (!ASK_STOP.has(w)) out.add(w.length > 4 ? w.replace(/s$/, "") : w);
  }
  return out;
}

/** Do two requests ask for the same thing? "Logo" and "Coloque a logo no canto" do; "logo no fim" and "vinheta no fim" do not. */
export function sameAsk(a: string, b: string): boolean {
  const x = askWords(a);
  const y = askWords(b);
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase();
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both === Math.min(x.size, y.size) || both / (x.size + y.size - both) >= 0.6;
}

/** A request by its id: one of `asks`, or an option the assistant saved (`autoEdit.chips`). */
export function askById(l: Learning, id: string): Pick<LearnedAsk, "id" | "label" | "meaning"> & Partial<Pick<LearnedAsk, "type" | "file">> | undefined {
  return l.asks.find((a) => a.id === id) ?? l.autoEdit.chips.find((c) => c.id === id);
}

/** A request found in a finished edit. */
export interface FoundAsk {
  /** The one it is, when it was already known. */
  id?: string;
  label: string;
  meaning: string;
  type: AskType;
  file?: string;
}

/**
 * Counts the requests of a finished edit: one use per edit, similar ones joined, one the person
 * took off the list left out until they ask for it RELEARN_AT times more. `marked`: the chips
 * that were on in the journey that built it.
 */
export function recordAsks(l: Learning, edit: { id: string; kind: EditKind; title: string; at: number }, found: readonly FoundAsk[], marked: readonly string[] = []): void {
  const all: FoundAsk[] = [...found];
  for (const id of marked) {
    const a = askById(l, id);
    if (a && !all.some((f) => f.id === id || sameAsk(f.label, a.label))) all.push({ id: a.id, label: a.label, meaning: a.meaning, type: a.type ?? "other" });
  }
  for (const f of all) {
    const label = cleanLine(f.label, ASK_LABEL_MAX);
    const meaning = cleanLine(f.meaning, 300) || label;
    if (label.length < 2) continue;
    let a = (f.id && l.asks.find((x) => x.id === f.id)) || l.asks.find((x) => sameAsk(x.label, label));
    if (!a) {
      const gone = l.forgotten.find((x) => x.what === "ask" && sameAsk(x.key, label));
      if (gone) {
        gone.again = (gone.again ?? 0) + 1;
        if (gone.again < RELEARN_AT) continue;
        l.forgotten = l.forgotten.filter((x) => x !== gone);
      }
      a = { id: shortId("a", l.asks.map((x) => x.id)), label, meaning, type: f.type, uses: [] };
      l.asks.push(a);
    }
    if (f.file) a.file = f.file;
    a.uses = [...a.uses.filter((u) => u.edit !== edit.id), { edit: edit.id, kind: edit.kind, title: cleanLine(edit.title, 80), at: edit.at }].sort((x, y) => x.at - y.at).slice(-MAX_ASK_USES);
  }
  if (l.asks.length > MAX_ASKS) l.asks = [...l.asks].sort((x, y) => y.uses.at(-1)!.at - x.uses.at(-1)!.at).slice(0, MAX_ASKS);
}

/** Takes a request off the list, with its tombstone; the label it had, or null when there is none. */
export function forgetAsk(l: Learning, id: string, at: number): string | null {
  const a = askById(l, id);
  if (!a) return null;
  l.asks = l.asks.filter((x) => x.id !== id);
  l.autoEdit.chips = l.autoEdit.chips.filter((c) => c.id !== id);
  if (id.startsWith("a")) forgetNote(l, { what: "ask", key: a.label, at });
  return a.label;
}

/** The compact index entry of a digest. */
export function editEntry(d: EditDigest, file: string): LearnedEdit {
  return {
    id: d.id,
    file,
    title: cleanLine(d.title ?? "", 80),
    kind: d.kind ?? d.facts?.kind ?? "footage",
    rendered: d.rendered || d.at,
    renders: d.renders,
    aspect: d.facts?.format.aspect ?? "",
    duration: d.facts?.duration ?? 0,
    line: cleanLine(d.line ?? "", 120),
    reuse: d.reuse ?? {},
    digest: d,
  };
}

/**
 * Indexes a digest (7.1). Returns the id the edit ended with: a new id when the open file is a
 * COPY of an indexed one (the caller writes the digest again with it), null when it was not
 * indexed (off, forgotten, before a reset).
 */
export function registerEdit(l: Learning, d: EditDigest, file: string, o: { fileExists(f: string): boolean; newId?: () => string }): string | null {
  if (d.off) {
    dropEdit(l, d.id);
    return null;
  }
  if (isForgotten(l, "edit", d.id)) return null;
  if (l.resetAt !== undefined && (d.rendered || d.at) <= l.resetAt) return null;
  let id = d.id;
  const same = l.edits.find((e) => e.id === d.id);
  if (same && same.file === file) l.edits = l.edits.filter((e) => e !== same);
  else if (same) {
    if (o.fileExists(same.file)) {
      // A copy of another project: a new edit (its observations are not copied).
      const taken = new Set(l.edits.map((e) => e.id));
      do id = o.newId ? o.newId() : "e" + Array.from({ length: 8 }, () => Math.floor(Math.random() * 36).toString(36)).join("");
      while (taken.has(id));
    } else l.edits = l.edits.filter((e) => e !== same); // moved: the entry follows the file
  }
  l.edits.push(editEntry({ ...d, id }, file));
  l.edits.sort((a, b) => b.rendered - a.rendered);
  l.edits.forEach((e, i) => {
    if (i >= EDITS_FULL) delete e.digest;
  });
  for (const gone of l.edits.splice(MAX_EDITS)) {
    l.style.obs = l.style.obs.filter((x) => x.edit !== gone.id);
    dropAskUses(l, gone.id);
  }
  return id;
}

/** Records a journey run (newest last, capped). */
export function addJourneyRun(l: Learning, run: JourneyRun): void {
  l.journey.runs = l.journey.runs.filter((r) => r.id !== run.id);
  l.journey.runs.push({ ...run, text: cleanLine(run.text, 300), fields: run.fields.slice(0, 60) });
  if (l.journey.runs.length > MAX_JOURNEY_RUNS) l.journey.runs.splice(0, l.journey.runs.length - MAX_JOURNEY_RUNS);
}

/** Changes a journey run; false when it is not there. */
export function updateJourneyRun(l: Learning, id: string, patch: Partial<JourneyRun>): boolean {
  const r = l.journey.runs.find((x) => x.id === id);
  if (!r) return false;
  Object.assign(r, patch);
  if (patch.fields) r.fields = r.fields.slice(0, 60);
  return true;
}

/** The newest built run of a project file. */
export function lastBuiltRun(l: Learning, project: string): JourneyRun | undefined {
  for (let i = l.journey.runs.length - 1; i >= 0; i--) {
    const r = l.journey.runs[i];
    if (r.project === project && r.state === "built") return r;
  }
  return undefined;
}

/** "Forget everything learned" (F5): edits, style, runs and candidates go; the memory sentences and the card's marks stay. */
export function resetLearning(l: Learning, now: number): void {
  l.edits = [];
  l.style = { obs: [], summary: null };
  l.journey = { runs: [] };
  l.asks = [];
  l.candidates = [];
  l.resetAt = now;
}
