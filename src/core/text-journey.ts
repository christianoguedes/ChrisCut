/**
 * Pure logic of the Text workspace's journey (docs/TEXT-JOURNEY.md, section 6.1):
 * which files go into the edit and in which order (Sources), the cuts each level
 * proposes and their review, "hide the jumps" (alternating zoom) and the per-step
 * suggestions of the AI pass. No Node imports: it runs in the browser.
 *
 * Scaffold: the types and constants are final; the functions throw until the
 * journey logic package fills them in.
 */
import type { Project } from "../schema/project.js";
import type { Sources } from "./edit.js";
import type { ScriptDoc, ScriptSources } from "./script.js";
import type { StepSuggestion } from "./transcript.js";

export type { StepSuggestion } from "./transcript.js";

export type CutLevel = "manual" | "light" | "standard" | "tight" | "summary";
export type CutKind = "pausa" | "hesitacao" | "som" | "repeticao" | "erro" | "fora"; // "outro" counts as "fora"

/** Reasons each level cuts (3.8). */
export const LEVEL_KINDS: Record<Exclude<CutLevel, "manual">, CutKind[]> = {
  light: ["pausa", "hesitacao", "som"],
  standard: ["pausa", "hesitacao", "som", "repeticao", "erro"],
  tight: ["pausa", "hesitacao", "som", "repeticao", "erro", "fora"],
  summary: ["pausa", "hesitacao", "som", "repeticao", "erro", "fora"],
};

/** Default shortest pause the automatic pause cut removes (s). One place to change it. */
export const PAUSE_CUT_DEFAULT = 10; // owner's instruction; see section 9, assumption A1
/** Zoom factor of "Hide the jumps". */
export const JUMP_ZOOM = 1.08;

/** The screens of Text mode (6.6). Shared by the shell (web/src/ui/text-mode.ts) and the chat context (src/server/types.ts). */
export type TextScreenId = "start" | "auto" | "sources" | "passages" | "transcribing" | "cuts" | "finding" | "review" | "captions" | "editor";

export interface SourceRow {
  assetId: string;
  checked: boolean;
  onTimeline: boolean;
  transcribed: boolean;
  hasAudio: boolean;
  kind: "video" | "audio";
  duration: number;
  movable: boolean;
  picks?: { from: number; to: number }[];
}
export function sourceRows(p: Project, sources: Sources, transcribed: Set<string>): SourceRow[] {
  throw new Error("not implemented: sourceRows");
}
/** The Sources step as one edit (S1 rules). Returns `p` itself when the draft equals the timeline. */
export function applySources(p: Project, sources: Sources, rows: SourceRow[]): Project {
  throw new Error("not implemented: applySources");
}

/** A script doc of one whole file, as if it were alone on the timeline (S1b). */
export function assetDoc(p: Project, sources: Sources, scripts: ScriptSources, assetId: string): ScriptDoc {
  throw new Error("not implemented: assetDoc");
}

export interface ReviewCut {
  id: string;
  kind: CutKind;
  keys: string[];
  seconds: number;
  note?: string;
  confident: boolean;
  enabled: boolean;
}
/** Every cut the level proposes on what is played now: pauses (local) + the analysis' cuts. */
export function reviewCuts(doc: ScriptDoc, scripts: ScriptSources, o: { level: Exclude<CutLevel, "manual">; pauseMin: number }): ReviewCut[] {
  throw new Error("not implemented: reviewCuts");
}
export function levelSavings(doc: ScriptDoc, scripts: ScriptSources, level: Exclude<CutLevel, "manual">, pauseMin: number): number {
  throw new Error("not implemented: levelSavings");
}
export function recommendLevel(doc: ScriptDoc, scripts: ScriptSources, pauseMin: number): { level: "light" | "standard" | "tight"; why: { kind: CutKind; count: number }[] } {
  throw new Error("not implemented: recommendLevel");
}
/** Applies the enabled cuts (and the zoom) as one edit. */
export function applyReview(p: Project, sources: Sources, doc: ScriptDoc, cuts: ReviewCut[], o: { jumpZoom: boolean }): Project {
  throw new Error("not implemented: applyReview");
}

export function applyJumpZoom(p: Project, sources: Sources): Project {
  throw new Error("not implemented: applyJumpZoom");
}
export function removeJumpZoom(p: Project): Project {
  throw new Error("not implemented: removeJumpZoom");
}

/** The chips of one step: AI suggestions of every file (in file order, no repeats), at most `max`. */
export function stepSuggestions(scripts: ScriptSources, step: StepSuggestion["step"], max?: number): StepSuggestion[] {
  throw new Error("not implemented: stepSuggestions");
}

/**
 * The journey's state (6.3): in memory, one per project, lost on reload on purpose.
 * The shell (web/src/ui/text-mode.ts) keeps it and hands it to every screen as
 * `ctx.journey`; screens read and write it. Nothing here is saved in the project.
 */
export interface JourneyState {
  /** Where the journey was left in this session (reopened there); null = not started. */
  screen: TextScreenId | null;
  /** Parameters the screen was opened with (reopened with them). */
  params?: Record<string, unknown>;
  /** Automatic or Step by step; null before S0's choice. */
  mode: "auto" | "steps" | null;
  /** The Sources draft (S1, S1b): null until S1 builds it from the timeline. */
  sources: SourceRow[] | null;
  /** The level chosen in S2 (S2 always opens on "manual"). */
  level: CutLevel;
  /** Instructions for the AI (S2). */
  instructions: string;
  /** Summary target length (s), S2's "In" field. */
  targetSeconds: number;
  /** Shortest pause cut in the review (s). */
  pauseMin: number;
  /** "Hide the jumps" (S2). */
  jumpZoom: boolean;
  /** The review's cuts with their enabled state (S2c); null = not built yet. */
  review: ReviewCut[] | null;
  /** What the journey added in this visit of Text mode (the E4 toast); reset on every entry. */
  added: { cuts: number; captions: number; jumpZoom: boolean };
}

/** A fresh journey state (before S0). */
export function newJourney(o: { pauseMin?: number; jumpZoom?: boolean; targetSeconds?: number } = {}): JourneyState {
  return {
    screen: null,
    mode: null,
    sources: null,
    level: "manual",
    instructions: "",
    targetSeconds: o.targetSeconds ?? 60,
    pauseMin: o.pauseMin ?? PAUSE_CUT_DEFAULT,
    jumpZoom: o.jumpZoom ?? true,
    review: null,
    added: { cuts: 0, captions: 0, jumpZoom: false },
  };
}
