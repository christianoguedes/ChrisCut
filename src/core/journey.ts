/**
 * The plan of one Edit with AI journey (docs/PLAN-AI-JOURNEY-MEMORY.md section 9, with
 * docs/AI-JOURNEY.md section 7): which steps the edit gets and every field filled, each value
 * with its source. The idea that keeps it simple: a step is a field (`<step>.on`), so the steps
 * and the controls are answered by the same resolver, learned and forgotten the same way.
 *
 *   - `JOURNEY_FIELDS`: the registry, the single list of what can be pre-filled and learned;
 *   - `resolvePlan(ctx, proposal)`: the plan (null proposal = the deterministic plan);
 *   - `validateProposal(ctx, answer)`: what is kept of the model's answer;
 *   - `journeyPlanBlock`: the `<journey-plan>` block the build sends the assistant;
 *   - `routineReady`, `observationsFor`, `fieldHow`, `journeyStats`, `journeyCheck`, `orderCheck`.
 *
 * Browser-safe: no Node imports.
 */
import { z } from "zod";
import { t } from "../i18n/index.js";
import { cleanLine } from "./clean-line.js";
import { hashString, stableJson } from "./content-key.js";
import type { EditFacts, EditKind, EditReuse, PrefillSource } from "./edit-digest.js";
import { isForgotten, noteAgain, setObs, styleKey, type Forgotten, type JourneyRun, type Learning, type LearnedEdit, type ObsHow, type StyleObs } from "./learning.js";
import { lastValue, styleDefault } from "./style-profile.js";
import { SubtitleStyleSchema, type Project, type SubtitleStyle } from "../schema/project.js";

export type { EditKind, PrefillSource } from "./edit-digest.js";
import type { StartChip } from "./journey-chips.js";
import { asksUsual, readRequest, type RequestField } from "./journey-request.js";

// ------------------------------------------------------------------ steps

export type StepId = "text" | "framing" | "narration" | "music" | "captions";
export const STEP_ORDER: readonly StepId[] = ["text", "framing", "narration", "music", "captions"];
export type ReasonCode = "no-speech" | "piece" | "same-shape" | "no-video" | "no-words";
/** Steps the person can leave to ChrisCut without giving the feature up (their `.review` field). */
export const REVIEW_STEPS: readonly StepId[] = ["text", "framing", "music"];
export type Scope = "video" | "stretch" | "piece";

/** A file shape differs from the frame's when the ratios differ by more than this. */
export const SHAPE_TOLERANCE = 0.02;
/** A file has speech when it is transcribed, or speech was detected on this share of it. */
export const SPEECH_SHARE = 0.3;
/** "The usual": this many clean built runs of the kind in a row. */
export const ROUTINE_RUNS = 3;
/** A clean run keeps at least this share of its fields. */
export const ROUTINE_KEPT = 0.9;
/** At most this many beats in a script. */
export const MAX_BEATS = 24;
/** A script whose stated length differs from the sum of its beats by more than this share takes the sum. */
export const SCRIPT_SECONDS_TOLERANCE = 0.1;
/** Alternatives offered per field. */
export const MAX_ALTERNATIVES = 2;

// ------------------------------------------------------------------ the script

export const BEAT_TYPES = ["camera", "animation", "broll", "overlay", "moment", "scene"] as const;
export const BEAT_USES = ["footage", "broll", "animation", "narration", "captions", "music", "zoom", "overlay"] as const;
export const BEAT_PLACES = ["top", "center", "bottom", "top-left", "top-right", "bottom-left", "bottom-right", "full"] as const;
export type BeatUse = (typeof BEAT_USES)[number];

export interface ScriptBeat {
  id: string;
  title: string;
  seconds: number;
  shows: string;
  how: string;
  says?: string;
  uses: BeatUse[];
  source?: string;
  type: (typeof BEAT_TYPES)[number];
  screen?: string;
  sound?: string;
  start?: number;
  place?: (typeof BEAT_PLACES)[number];
  words?: { asset: string; from: number; to: number };
  why?: string;
  basis?: "memory" | "material" | "request";
  alt?: string[];
}

export interface DirectorScript {
  title: string;
  seconds: number;
  beats: ScriptBeat[];
  idea?: string;
  layout: "sequence" | "layers" | "single";
  background?: { source?: string; seconds: number; shows: string };
}

/**
 * A line of a sequence that plays OVER the others instead of after them: an insert (`overlay`: a
 * logo in a corner, a lower third, the music). It adds nothing to the length and is no shot of
 * its own; it sits at its `start`, else where it is in the order.
 */
export const playsOver = (layout: DirectorScript["layout"], b: Pick<ScriptBeat, "type">): boolean => layout === "sequence" && b.type === "overlay";

/**
 * The length of a sequence: its lines one after the other. The inserts play over them (a logo
 * and the music of a 30 s edit, each written as a line of 30 s, made it read 1:30). A script of
 * inserts alone has nothing under them: it lasts as long as they would in a row, as before.
 */
export function sequenceSeconds(beats: readonly Pick<ScriptBeat, "type" | "seconds">[]): number {
  const row = beats.filter((b) => b.type !== "overlay");
  return Math.round((row.length ? row : beats).reduce((n, b) => n + b.seconds, 0) * 10) / 10;
}

/** The lines that are shots of the edit: all of them, less a sequence's inserts (while it has other lines). */
export function shotsOf(s: Pick<DirectorScript, "layout" | "beats">): ScriptBeat[] {
  if (s.layout !== "sequence") return s.beats;
  const row = s.beats.filter((b) => b.type !== "overlay");
  return row.length ? row : s.beats;
}

/**
 * A line the build has to animate: an animation, a scene or a moment, and an insert that shows
 * no file of the material (a title, a lower third). A logo or a music file put on top is no
 * animation to make.
 */
export const isAnimated = (b: Pick<ScriptBeat, "type" | "source">): boolean => b.type === "animation" || b.type === "scene" || b.type === "moment" || (b.type === "overlay" && !b.source);

/**
 * The start time of each line. A sequence: the running sum of its lines; an insert keeps its own
 * `start` (else the point of the order it is at), moved back when it would end after the edit.
 * Layers and single: `start`, else right after the line before.
 */
export function lineStarts(script: Pick<DirectorScript, "layout" | "beats">): number[] {
  const round = (x: number) => Math.round(x * 10) / 10;
  const inserts = script.layout === "sequence" && script.beats.some((b) => b.type !== "overlay");
  const total = inserts ? sequenceSeconds(script.beats) : 0;
  let run = 0;
  return script.beats.map((b) => {
    if (inserts && b.type === "overlay") return round(Math.max(0, Math.min(b.start ?? run, total - b.seconds)));
    const s = script.layout === "sequence" ? run : (b.start ?? run);
    run = s + b.seconds;
    return round(s);
  });
}

const txt = (max: number) => z.string().transform((s) => cleanLine(s, max));
const BeatSchema = z.object({
  id: z.string().regex(/^b\d{1,3}$/),
  title: txt(60),
  seconds: z.number().finite().positive().max(3600),
  shows: txt(200),
  how: txt(200).default(""),
  says: txt(600).optional(),
  uses: z.array(z.enum(BEAT_USES)).max(8).default([]),
  source: z.string().max(64).optional(),
  type: z.enum(BEAT_TYPES).optional(),
  screen: txt(80).optional(),
  sound: txt(60).optional(),
  start: z.number().finite().min(0).optional(),
  place: z.enum(BEAT_PLACES).optional(),
  words: z.object({ asset: z.string().max(64), from: z.number().finite().min(0), to: z.number().finite().min(0) }).optional(),
  why: txt(140).optional(),
  basis: z.enum(["memory", "material", "request"]).optional(),
  alt: z.array(txt(40)).optional(),
});

/** A director's script as the model writes it or the page sends it back (a missing `type`/`layout` is filled by `normaliseScript`). */
export const DirectorScriptSchema = z.object({
  title: txt(80),
  seconds: z.number().finite().min(0).max(7200),
  beats: z.array(BeatSchema).min(1).max(MAX_BEATS),
  idea: txt(160).optional(),
  layout: z.enum(["sequence", "layers", "single"]).optional(),
  background: z.object({ source: z.string().max(64).optional(), seconds: z.number().finite().positive(), shows: txt(200) }).optional(),
});
export type DirectorScriptInput = z.output<typeof DirectorScriptSchema>;

/** Fills what a script may lack (7.3 "Validation"): layout, types, overlay starts, the alt cap; `materialType` says what a source is. */
export function normaliseScript(s: DirectorScriptInput, materialType: (id: string) => string | undefined = () => undefined): DirectorScript {
  let layout = s.layout ?? "sequence";
  if (layout === "layers" && !s.background) layout = "sequence";
  let run = 0;
  const beats: ScriptBeat[] = s.beats.map((b) => {
    const type = b.type ?? (b.source && materialType(b.source) === "video" ? "camera" : "animation");
    const beat: ScriptBeat = { ...b, type, how: b.how ?? "", uses: b.uses ?? [], ...(b.alt ? { alt: b.alt.slice(0, 2) } : {}) } as ScriptBeat;
    if ((type === "overlay" || type === "moment") && beat.start === undefined) beat.start = run;
    // An insert of a sequence plays over the lines: what follows it starts where it is.
    if (!(layout === "sequence" && type === "overlay")) run += b.seconds;
    return beat;
  });
  const out: DirectorScript = { title: s.title, seconds: s.seconds, beats, layout, ...(s.idea ? { idea: s.idea } : {}), ...(layout === "layers" && s.background ? { background: s.background } : {}) };
  return out;
}

// ------------------------------------------------------------------ context

export interface MaterialFile {
  id: string;
  type: "video" | "image" | "audio" | "animation";
  name: string;
  seconds?: number;
  width?: number;
  height?: number;
  speech: "yes" | "no" | "unknown";
  /** A sound file that is music, not someone speaking: never transcribed by the journey. */
  music?: boolean;
  transcript: boolean;
  people?: number;
  seen?: string;
  /** The language of its transcript ("pt", "en"), when there is one. */
  language?: string;
}

/** Something the person asked for that is not a field ("logo in the corner"). */
export interface PlanAsk {
  /** `learning.asks` (or the assistant's saved options); absent when it is new. */
  id?: string;
  label: string;
  meaning: string;
  /** The file it uses, as the assistant is told: a project asset, or a file still outside the project. */
  file?: { asset?: string; path?: string; name: string };
}

export interface JourneyContext {
  now: number;
  lang: string;
  scope: Scope;
  newVideo: boolean;
  /** "The usual" was asked for: the habits count as part of the request. */
  usual?: boolean;
  /** Only what was marked or written goes in: the kind's standards add nothing (the Request screen's chips). */
  only?: boolean;
  /** Requests marked on the Request screen that are not fields. */
  asks?: PlanAsk[];
  /** What the person said they do not want (labels). */
  not?: string[];
  request: string;
  chosen: Record<string, string>;
  material: MaterialFile[];
  range?: { start: number; end: number };
  frame: { aspect: string; width: number; height: number };
  facts: EditFacts | null;
  reuse: EditReuse | null;
  example: LearnedEdit | null;
  memories: { id: string; text: string }[];
  learning: { edits: LearnedEdit[]; obs: StyleObs[]; runs: JourneyRun[]; forgotten: Forgotten[] };
  ready: {
    assistant: boolean;
    reframeModel: boolean;
    elevenLabs: "paid" | "free" | "none";
    voices: { id: string; name: string; usable: boolean }[];
    ownMusic: boolean;
    catalog: boolean;
    /** `own:<path>` values of the music files of the resources folder. */
    ownTracks?: string[];
  };
  /** What the server worked out from the material (the Text screen's recommended level, the jump zoom preference). */
  hints?: { textLevel?: "light" | "standard" | "tight"; jumpZoom?: boolean };
}

/** The language spoken in the material ("pt"), from its first transcript; "" when unknown. */
export function spokenOf(ctx: Pick<JourneyContext, "material">): string {
  const tag = ctx.material.find((m) => m.language)?.language?.split("-")[0].toLowerCase() ?? "";
  // ElevenLabs answers ISO 639-3 ("por", "eng"): the canonical form is the two-letter code.
  try {
    return tag ? (Intl.getCanonicalLocales(tag)[0] ?? tag) : "";
  } catch {
    return tag;
  }
}

/** The kind the material suggests (9.3). */
export function kindGuess(ctx: JourneyContext): EditKind {
  if (ctx.scope === "piece") return ctx.facts?.kind ?? "animated";
  const av = ctx.material.filter((m) => m.type === "video" || m.type === "audio");
  if (!av.length) return ctx.material.some((m) => m.type === "image") ? "footage" : "animated";
  if (ctx.material.some((m) => m.speech === "yes")) return "talk";
  return "footage";
}

// ------------------------------------------------------------------ the registry

export type FieldType = { kind: "enum"; values: readonly string[] } | { kind: "yesno" } | { kind: "bucket"; values: readonly string[] } | { kind: "ref" } | { kind: "tag" } | { kind: "number"; min: number; max: number };

/** A product default: a plain value, or one read from the material with the reason. */
export type Fallback = { value: string; source: "material" | "default"; why: string };

export interface FieldDef {
  id: string;
  step: StepId | "request" | "script";
  type: FieldType;
  crossKind: boolean;
  fromFacts?(f: EditFacts): string | undefined;
  /** For `ref` fields: the value read from an edit's reusable parts. */
  fromReuse?(r: EditReuse): string | undefined;
  fallback(ctx: JourneyContext, kind: EditKind): Fallback | undefined;
  valid?(value: string, ctx: JourneyContext): boolean;
  covers?: string[];
  /** Learned from journeys only (no facts). */
  journeyOnly?: boolean;
  /** Only what the person asks: the request, a choice, a memory, else the default. Never carried from another edit, the project or a habit. */
  askedOnly?: boolean;
}

const yn = (b: boolean) => (b ? "yes" : "no");
const YESNO: FieldType = { kind: "yesno" };
const def = (value: string, why = "journey.why.default"): Fallback => ({ value, source: "default", why });
const mat = (value: string, why: string): Fallback => ({ value, source: "material", why });
const kindDefault = (want: EditKind) => (_ctx: JourneyContext, kind: EditKind) => def(yn(kind === want), kind === want ? `journey.why.kind.${kind}.yes` : `journey.why.kind.${kind}.no`);
const hasSpeech = (ctx: JourneyContext) => ctx.material.some((m) => m.speech === "yes" || m.transcript);

/** The Text step's cut kinds (`CutKind` of src/core/script.ts) and the field of each. */
export const CUT_KIND_FIELD = {
  pausa: "text.cut.pauses",
  hesitacao: "text.cut.fillers",
  som: "text.cut.sounds",
  repeticao: "text.cut.repeats",
  erro: "text.cut.mistakes",
  fora: "text.cut.offtopic",
} as const;
const CUT_KIND_FIELDS = Object.values(CUT_KIND_FIELD);

/** Where the captions sit, as a share of the frame's height (their baseline: `SubtitleStyle.y`). */
export const CAPTION_POSITIONS = { top: 0.22, middle: 0.55, bottom: 0.8 } as const;
export function captionPosition(yShare: number | null | undefined): "top" | "middle" | "bottom" | undefined {
  if (yShare === null || yShare === undefined || !Number.isFinite(yShare)) return undefined;
  return yShare < 0.4 ? "top" : yShare < 0.68 ? "middle" : "bottom";
}
const HEX = /^#[0-9A-Fa-f]{6}$/;

export const DURATION_BUCKETS = ["≤30", "31-60", "61-90", "91-180", ">180"] as const;
export function durationBucket(s: number): string {
  return s <= 30.5 ? "≤30" : s <= 60.5 ? "31-60" : s <= 90.5 ? "61-90" : s <= 180.5 ? "91-180" : ">180";
}
export const CAPTION_ANIMATIONS = ["none", "palavra", "subir", "maquina", "negrito", "karaoke", "caixa", "foco", "cor", "custom"] as const;
const SPEEDS = Array.from({ length: 11 }, (_, i) => (0.7 + i * 0.05).toFixed(2));

/** The key of a caption look (a stable hash of the style). */
export function lookKey(style: Partial<SubtitleStyle>): string {
  return hashString(stableJson(style));
}

export const JOURNEY_FIELDS: readonly FieldDef[] = [
  { id: "format.aspect", step: "request", type: { kind: "enum", values: ["9:16", "4:5", "1:1", "16:9"] }, crossKind: false, fromFacts: (f) => f.format.aspect, fallback: (ctx) => def(ctx.newVideo ? "9:16" : ctx.frame.aspect) },
  { id: "duration", step: "request", type: { kind: "bucket", values: DURATION_BUCKETS }, crossKind: false, fromFacts: (f) => durationBucket(f.duration), fallback: () => undefined },
  { id: "text.on", step: "text", type: YESNO, crossKind: false, fallback: kindDefault("talk") },
  { id: "text.review", step: "text", type: YESNO, crossKind: false, journeyOnly: true, fallback: kindDefault("talk") },
  {
    id: "text.level",
    step: "text",
    type: { kind: "enum", values: ["manual", "light", "standard", "tight", "summary"] },
    crossKind: true,
    fallback: (ctx) => (ctx.hints?.textLevel ? mat(ctx.hints.textLevel, `journey.why.level.${ctx.hints.textLevel}`) : def("standard")),
  },
  { id: "text.pause", step: "text", type: { kind: "number", min: 0.1, max: 60 }, crossKind: true, fallback: () => def("10") },
  /** The length the person wants for the edit, in seconds (the Text step's "Target"); "0": none ("Free"); unset: the duration bucket's top. */
  { id: "text.target", step: "text", type: { kind: "number", min: 0, max: 7200 }, crossKind: false, fallback: () => undefined },
  // What kinds of cut the Text step makes (its kind switches): "no" keeps every cut of that kind in the video.
  ...CUT_KIND_FIELDS.map((id): FieldDef => ({ id, step: "text", type: YESNO, crossKind: true, fallback: () => def("yes") })),
  { id: "text.jumpZoom", step: "text", type: YESNO, crossKind: true, fromFacts: (f) => yn(f.zooms.jump > 0), fallback: (ctx) => def(yn(ctx.hints?.jumpZoom ?? true)) },
  { id: "framing.on", step: "framing", type: YESNO, crossKind: false, fromFacts: (f) => yn(f.framing !== null), fallback: kindDefault("talk") },
  { id: "framing.review", step: "framing", type: YESNO, crossKind: false, journeyOnly: true, fallback: kindDefault("talk") },
  {
    id: "framing.follow",
    step: "framing",
    type: { kind: "enum", values: ["person", "speaker"] },
    crossKind: true,
    fromFacts: (f) => f.framing?.follow,
    fallback: (ctx) => (ctx.material.some((m) => (m.people ?? 0) >= 2) ? mat("speaker", "journey.why.twoPeople") : def("person")),
  },
  { id: "framing.framing", step: "framing", type: { kind: "enum", values: ["tight", "medium", "wide"] }, crossKind: true, fromFacts: (f) => f.framing?.framing, fallback: () => def("medium") },
  {
    id: "framing.smoothness",
    step: "framing",
    type: { kind: "bucket", values: ["low", "mid", "high"] },
    crossKind: true,
    fromFacts: (f) => (f.framing ? (f.framing.smoothness < 0.34 ? "low" : f.framing.smoothness < 0.67 ? "mid" : "high") : undefined),
    fallback: () => def("mid"),
  },
  { id: "framing.transition", step: "framing", type: { kind: "enum", values: ["cut", "smooth"] }, crossKind: true, fallback: () => def("cut") },
  { id: "framing.position", step: "framing", type: { kind: "enum", values: ["center", "left", "right"] }, crossKind: true, fallback: () => def("center") },
  { id: "narration.on", step: "narration", type: YESNO, crossKind: false, fromFacts: (f) => yn(f.narration !== null), fallback: kindDefault("animated") },
  {
    id: "narration.voice",
    step: "narration",
    type: { kind: "ref" },
    crossKind: true,
    fromReuse: (r) => r.voice?.id,
    fallback: (ctx) => {
      const v = ctx.ready.voices.find((x) => x.usable);
      return v ? def(v.id, "journey.why.voice") : undefined;
    },
    valid: (v, ctx) => ctx.ready.voices.some((x) => x.id === v && x.usable),
  },
  { id: "narration.model", step: "narration", type: { kind: "enum", values: ["expressive", "fast"] }, crossKind: true, fallback: () => def("expressive") },
  { id: "narration.speed", step: "narration", type: { kind: "enum", values: SPEEDS }, crossKind: true, fallback: () => def("1.00") },
  { id: "music.on", step: "music", type: YESNO, crossKind: false, fromFacts: (f) => yn(f.music !== null), fallback: kindDefault("footage") },
  { id: "music.review", step: "music", type: YESNO, crossKind: false, journeyOnly: true, fallback: kindDefault("footage") },
  { id: "music.mood", step: "music", type: { kind: "enum", values: ["calm", "upbeat"] }, crossKind: false, fallback: () => undefined },
  {
    id: "music.source",
    step: "music",
    type: { kind: "enum", values: ["own", "catalog"] },
    crossKind: true,
    fallback: (ctx) => (ctx.ready.ownMusic ? mat("own", "journey.why.ownMusic") : def("catalog")),
    valid: (v, ctx) => v !== "catalog" || ctx.ready.catalog,
  },
  {
    id: "music.track",
    step: "music",
    type: { kind: "ref" },
    crossKind: true,
    fallback: () => undefined,
    valid: (v, ctx) => (v.startsWith("own:") ? (ctx.ready.ownTracks ?? []).includes(v) : v.startsWith("catalog:") ? ctx.ready.catalog : false),
  },
  {
    id: "music.duck",
    step: "music",
    type: YESNO,
    crossKind: true,
    fromFacts: (f) => (f.music ? yn(f.music.ducked) : undefined),
    fallback: (ctx, kind) => def(yn(kind === "talk" || hasSpeech(ctx)), "journey.why.duck"),
  },
  {
    id: "music.level",
    step: "music",
    type: { kind: "bucket", values: ["low", "medium", "high"] },
    crossKind: false,
    fromFacts: (f) => (f.music ? musicLevelOf(f.music.volume) : undefined),
    fallback: (ctx, kind) => def(kind === "talk" || hasSpeech(ctx) ? "low" : "medium"),
  },
  { id: "music.beatCuts", step: "music", type: YESNO, crossKind: false, fallback: () => def("no") },
  { id: "music.fadeOut", step: "music", type: YESNO, crossKind: true, fallback: () => def("yes") },
  { id: "captions.on", step: "captions", type: YESNO, crossKind: false, fromFacts: (f) => yn(f.captions !== null), fallback: kindDefault("talk") },
  { id: "captions.what", step: "captions", type: { kind: "enum", values: ["all", "keywords"] }, crossKind: true, fallback: () => def("all") },
  {
    id: "captions.look",
    step: "captions",
    type: { kind: "ref" },
    crossKind: true,
    fromReuse: (r) => (r.captions ? lookKey(r.captions) : undefined),
    fallback: () => undefined,
    covers: ["captions.lines", "captions.animation", "captions.uppercase", "captions.color", "captions.highlight", "captions.font"],
  },
  { id: "captions.lines", step: "captions", type: { kind: "enum", values: ["one", "two", "word"] }, crossKind: true, fromFacts: (f) => f.captions?.lines, fallback: () => undefined },
  { id: "captions.animation", step: "captions", type: { kind: "enum", values: CAPTION_ANIMATIONS }, crossKind: true, fromFacts: (f) => f.captions?.animation, fallback: () => undefined },
  { id: "captions.uppercase", step: "captions", type: YESNO, crossKind: true, fromFacts: (f) => (f.captions ? yn(f.captions.uppercase) : undefined), fallback: () => undefined },
  { id: "captions.position", step: "captions", type: { kind: "enum", values: ["top", "middle", "bottom"] }, crossKind: true, fromFacts: (f) => captionPosition(f.captions?.y), fallback: () => undefined },
  { id: "captions.color", step: "captions", type: { kind: "tag" }, crossKind: true, fromFacts: (f) => f.captions?.color?.toUpperCase(), fallback: () => undefined, valid: (v) => HEX.test(v) },
  { id: "captions.highlight", step: "captions", type: { kind: "tag" }, crossKind: true, fromFacts: (f) => f.captions?.highlight?.toUpperCase(), fallback: () => undefined, valid: (v) => HEX.test(v) },
  { id: "captions.font", step: "captions", type: { kind: "tag" }, crossKind: true, fromFacts: (f) => f.captions?.font, fallback: () => undefined, valid: (v) => v.length >= 2 && v.length <= 40 && /^[\p{L}\p{N} ._-]+$/u.test(v) },
  {
    id: "captions.language",
    step: "captions",
    type: { kind: "tag" },
    crossKind: false,
    // A translation is asked each time: a summary that names no language keeps the one spoken.
    askedOnly: true,
    fromFacts: (f) => (f.captions ? (f.captions.language ?? "spoken") : undefined),
    fallback: () => def("spoken"),
    valid: (v) => v === "spoken" || /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8}){0,2}$/.test(v),
  },
  {
    id: "cuts.pace",
    step: "script",
    type: { kind: "bucket", values: ["slow", "medium", "fast"] },
    crossKind: false,
    fromFacts: (f) => (f.cuts.clips ? (f.cuts.perMinute < 6 ? "slow" : f.cuts.perMinute <= 15 ? "medium" : "fast") : undefined),
    fallback: () => undefined,
  },
  { id: "animations.on", step: "script", type: YESNO, crossKind: false, fromFacts: (f) => yn(f.animations.clips > 0), fallback: () => undefined },
  { id: "animations.style", step: "script", type: { kind: "tag" }, crossKind: true, fallback: () => undefined, valid: (v) => v.length >= 1 && v.length <= 40 },
  { id: "animations.lowerThird", step: "script", type: YESNO, crossKind: false, fromFacts: (f) => yn(f.animations.lowerThirds > 0), fallback: () => undefined },
  { id: "broll.on", step: "script", type: YESNO, crossKind: false, fromFacts: (f) => yn(f.overlays.video + f.overlays.image > 0), fallback: () => undefined },
  { id: "voice.improve", step: "script", type: YESNO, crossKind: true, fromFacts: (f) => yn(f.voice !== null), fallback: () => undefined },
  { id: "sounds.on", step: "script", type: YESNO, crossKind: false, fallback: () => undefined },
];

const FIELDS = new Map(JOURNEY_FIELDS.map((f) => [f.id, f]));
export const fieldDef = (id: string): FieldDef | undefined => FIELDS.get(id);
export const onField = (s: StepId) => `${s}.on`;
export const reviewField = (s: StepId) => `${s}.review`;
export const hasReview = (s: StepId) => REVIEW_STEPS.includes(s);

/** Is a value one the field's type accepts? */
export function allowedValue(f: FieldDef, value: string): boolean {
  if (typeof value !== "string" || !value || value.length > 400) return false;
  switch (f.type.kind) {
    case "enum":
    case "bucket":
      return f.type.values.includes(value);
    case "yesno":
      return value === "yes" || value === "no";
    case "number": {
      const n = Number(value);
      return Number.isFinite(n) && n >= f.type.min && n <= f.type.max;
    }
    case "ref":
      return value.length <= 300;
    case "tag":
      return value === cleanLine(value, 40) && value.length >= 1;
  }
}

/** Allowed by the type and `valid` in this context. */
export function usableValue(id: string, value: string, ctx: JourneyContext): boolean {
  const f = FIELDS.get(id);
  return !!f && allowedValue(f, value) && (f.valid ? f.valid(value, ctx) : true);
}

// ------------------------------------------------------------------ applicability

/** The shape of a file differs from the frame's (more than 2 %). */
function otherShape(m: MaterialFile, frame: JourneyContext["frame"]): boolean {
  if (!m.width || !m.height || !frame.width || !frame.height) return false;
  const a = m.width / m.height;
  const b = frame.width / frame.height;
  return Math.abs(a - b) / b > SHAPE_TOLERANCE;
}

export function stepApplies(step: StepId, ctx: JourneyContext, on: Partial<Record<StepId, boolean>>, kind: EditKind = kindGuess(ctx)): { ok: true } | { ok: false; why: ReasonCode } {
  switch (step) {
    case "text":
      return hasSpeech(ctx) ? { ok: true } : { ok: false, why: "no-speech" };
    case "framing": {
      if (ctx.scope === "piece") return { ok: false, why: "piece" };
      const videos = ctx.material.filter((m) => m.type === "video");
      if (kind === "animated" || !videos.length) return { ok: false, why: "no-video" };
      return videos.some((m) => otherShape(m, ctx.frame)) ? { ok: true } : { ok: false, why: "same-shape" };
    }
    case "narration":
      return { ok: true };
    case "music":
      return ctx.scope === "piece" ? { ok: false, why: "piece" } : { ok: true };
    case "captions":
      return hasSpeech(ctx) || on.narration ? { ok: true } : { ok: false, why: "no-words" };
  }
}

// ------------------------------------------------------------------ the plan

export interface PlanField {
  id: string;
  value?: string;
  source?: PrefillSource;
  ref?: string;
  because?: string;
  confidence?: "sure" | "likely" | "guess" | "default";
  note?: "custom-animation";
  alternatives?: { value: string; source: PrefillSource; because: string }[];
  /** For `ref` fields: the thing itself (a look, a voice, a track). Never sent back by the page. */
  data?: unknown;
}

export interface PlanStep {
  id: StepId;
  on: boolean;
  applicable: boolean;
  why?: ReasonCode;
  /** In the trail: applies, on, and its `.review` is yes (or it has none). */
  shown: boolean;
}

export interface JourneyPlan {
  id: string;
  at: number;
  kind: EditKind;
  scope: Scope;
  steps: PlanStep[];
  fields: Record<string, PlanField>;
  script: DirectorScript;
  cannot: { step: StepId; because: string }[];
  ask?: { question: string; options: string[]; field?: string };
  model: boolean;
  routine: boolean;
  /** The requests that are not fields, and what to leave out (labels). */
  asks?: PlanAsk[];
  not?: string[];
  /** Where a piece lands (7.5): the range's start, else the playhead when the journey opened. */
  pieceAt?: number;
}

/** The model's answer after `validateProposal`. */
export interface ValidProposal {
  kind?: EditKind;
  asked: { field: string; value: string; quote: string }[];
  memory: { id: string; field: string; value: string }[];
  suggested: { field: string; value: string; because: string }[];
  script?: DirectorScript;
  ask?: { question: string; options: string[]; field?: string } | null;
  piece?: boolean;
}

/** The answer the model is asked for (9.5 + 7.3 + 7.5). */
export const ProposalSchema = z.object({
  kind: z.enum(["talk", "footage", "animated"]),
  asked: z.array(z.object({ field: z.string(), value: z.string(), quote: z.string().min(2).max(200) })).max(30),
  memory: z.array(z.object({ id: z.string(), field: z.string(), value: z.string() })).max(20),
  suggested: z.array(z.object({ field: z.string(), value: z.string(), because: z.string().min(3).max(140) })).max(30),
  script: DirectorScriptSchema,
  ask: z.object({ question: z.string().max(200), options: z.array(z.string().max(60)).min(2).max(4), field: z.string().optional() }).nullable(),
  piece: z.boolean().optional(),
  /** Asked for when the SPEECH given was only a sample and the request needs all of it: the plan is asked again with everything read. */
  wholeSpeech: z.boolean().nullable().optional(),
});
export type Proposal = z.output<typeof ProposalSchema>;

/** Lower case, accents removed, whitespace collapsed. */
export function normalise(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const CONFIDENCE: Record<PrefillSource, PlanField["confidence"]> = {
  request: "sure",
  example: "sure",
  project: "sure",
  "project-memory": "sure",
  "global-memory": "sure",
  profile: "likely",
  "last-edit": "likely",
  suggested: "guess",
  material: "guess",
  default: "default",
};
/** What a step or an extra the person did not ask for has as its value: it stays out until they add it. */
const ADDS: ReadonlySet<string> = new Set([...STEP_ORDER.map((s) => `${s}.on`), "animations.on", "animations.lowerThird", "broll.on", "voice.improve", "sounds.on"]);
/** How long the video ends up. */
const LENGTHS: ReadonlySet<string> = new Set(["duration", "text.target"]);
/** Does this value put something in the video, or take part of it out, that the person has to ask for? */
const mustAsk = (id: string, value: string) => (ADDS.has(id) && value === "yes") || LENGTHS.has(id) || (id === "text.level" && value === "summary");

/** Sources 1 to 5: the person's words, an example, this project, a memory. */
const STRONG_SOURCES: readonly PrefillSource[] = ["request", "example", "project", "project-memory", "global-memory"];

const kindName = (k: EditKind) => t(`journey.kindName.${k}` as "journey.kindName.talk");

/** "e" id → the edit's title (for the tooltips). */
const editTitle = (ctx: JourneyContext, id: string) => ctx.learning.edits.find((e) => e.id === id)?.title || id;

/** Finds the caption look of a key among the edits the plan knows. */
export function findLook(ctx: Pick<JourneyContext, "example" | "reuse" | "learning">, key: string): SubtitleStyle | undefined {
  const all: (EditReuse | null | undefined)[] = [ctx.example?.reuse, ctx.reuse, ...ctx.learning.edits.map((e) => e.reuse)];
  for (const r of all) if (r?.captions && lookKey(r.captions) === key) return r.captions;
  return undefined;
}

function refData(ctx: JourneyContext, id: string, value: string, source: PrefillSource | undefined): { data?: unknown; note?: "custom-animation" } {
  if (id === "captions.look") {
    const look = findLook(ctx, value);
    if (!look) return {};
    if (look.animation === "custom" && source !== "project") return { data: { ...look, animation: "none", custom: undefined }, note: "custom-animation" };
    return { data: look };
  }
  if (id === "narration.voice") {
    const v = ctx.ready.voices.find((x) => x.id === value);
    return v ? { data: { name: v.name } } : {};
  }
  if (id === "music.track") {
    const [from, ...rest] = value.split(":");
    const ref = rest.join(":");
    return { data: { from, id: ref, title: from === "own" ? ref.split(/[\\/]/).pop() : ref } };
  }
  return {};
}

interface Candidate {
  value: string;
  source: PrefillSource;
  ref?: string;
  because: string;
}

/** The value a finished edit has for a field (its facts, or its reusable parts). */
function fromEdit(f: FieldDef, facts: EditFacts | null | undefined, reuse: EditReuse | null | undefined): string | undefined {
  if (f.fromReuse && reuse) {
    const v = f.fromReuse(reuse);
    if (v !== undefined) return v;
  }
  return facts && f.fromFacts ? f.fromFacts(facts) : undefined;
}

/** The candidates of sources 1 to 9 for one field, in order. */
function candidates(f: FieldDef, ctx: JourneyContext, kind: EditKind, p: ValidProposal | null, read: readonly RequestField[] = []): Candidate[] {
  const out: Candidate[] = [];
  const chosen = ctx.chosen[f.id];
  if (chosen !== undefined) out.push({ value: chosen, source: "request", because: t("journey.because.chosen") });
  for (const a of p?.asked ?? []) if (a.field === f.id) out.push({ value: a.value, source: "request", ref: a.quote, because: t("journey.because.request", { quote: a.quote }) });
  // The words of the request read without the model (journey-request.ts): an option the
  // person wrote is kept even when the model missed it, failed or is not there.
  for (const a of read) if (a.field === f.id) out.push({ value: a.value, source: "request", ref: a.quote, because: t("journey.because.request", { quote: a.quote }) });
  if (ctx.example && !f.askedOnly) {
    const v = fromEdit(f, ctx.example.digest?.facts, ctx.example.reuse);
    if (v !== undefined) out.push({ value: v, source: "example", ref: ctx.example.id, because: t("journey.because.example", { title: ctx.example.title }) });
  }
  if (ctx.facts && !f.askedOnly) {
    const v = fromEdit(f, ctx.facts, ctx.reuse);
    const isOn = f.id.endsWith(".on");
    if (v !== undefined && (!isOn || ((ctx.scope === "stretch" || ctx.scope === "piece") && v === "yes"))) out.push({ value: v, source: "project", because: t("journey.because.project") });
  }
  for (const m of p?.memory ?? []) {
    if (m.field !== f.id) continue;
    const item = ctx.memories.find((x) => x.id === m.id);
    if (!item) continue;
    const proj = m.id.startsWith("p");
    out.push({ value: m.value, source: proj ? "project-memory" : "global-memory", ref: m.id, because: t(proj ? "journey.because.projectMemory" : "journey.because.globalMemory", { text: item.text }) });
  }
  // Memories come in the order project, then global (4 before 5).
  out.sort((a, b) => order(a.source) - order(b.source));
  const po = { crossKind: f.crossKind, now: ctx.now, forgotten: ctx.learning.forgotten };
  const d = f.askedOnly ? null : styleDefault(ctx.learning.obs, kind, f.id, po);
  const last = f.askedOnly ? null : lastValue(ctx.learning.obs, kind, f.id, po);
  const lastC: Candidate | null = last && { value: last.value, source: "last-edit", ref: last.edit, because: t("journey.because.lastEdit", { kind: kindName(kind), title: editTitle(ctx, last.edit) }) };
  // A change of mind: the last edit's value was changed by hand against the habit, so the
  // last edit leads until the new value becomes the habit (or the old one comes back).
  if (lastC && last!.how === "chose" && d && d.value !== last!.value) out.push(lastC);
  if (d) out.push({ value: d.value, source: "profile", ref: d.edit, because: t("journey.because.profile", { support: d.support, of: d.of, kind: kindName(kind) }) });
  if (lastC) out.push(lastC);
  for (const s of p?.suggested ?? []) if (s.field === f.id && !f.askedOnly) out.push({ value: s.value, source: "suggested", because: s.because });
  const fb = f.fallback(ctx, kind);
  if (fb) out.push({ value: fb.value, source: fb.source, because: t(fb.why as "journey.why.default") });
  return out;
}
const ORDER: PrefillSource[] = ["request", "example", "project", "project-memory", "global-memory", "profile", "last-edit", "suggested", "material", "default"];
const order = (s: PrefillSource) => ORDER.indexOf(s);

function winner(f: FieldDef, ctx: JourneyContext, kind: EditKind, cands: Candidate[], o: { only?: readonly PrefillSource[] } = {}): Candidate | undefined {
  const l = { forgotten: ctx.learning.forgotten } as Learning;
  return cands.find((c) => (!o.only || o.only.includes(c.source)) && allowedValue(f, c.value) && (f.valid ? f.valid(c.value, ctx) : true) && !(c.source === "suggested" && isForgotten(l, "style", styleKey(kind, f.id, c.value))));
}

function newPlanId(): string {
  let s = "";
  while (s.length < 8) s += Math.floor(Math.random() * 36).toString(36);
  return "j" + s;
}

/**
 * The resolver (9.4): for every field of the registry, the first source that gives a usable
 * value wins; then applicability, covered fields, asked fields pulling their step in, and the
 * alternatives. `proposal` null = the deterministic plan.
 *
 * Habits say HOW a thing is done, never THAT it is done: a habit (or the model) does not add
 * music, a summary or a length nobody asked for. It is kept in `alternatives`, one click away.
 * And a request that names what it wants ("captions and framing") gets that and nothing else;
 * one that names nothing ("edit this video") gets what is usual for its kind. "The usual"
 * (`ctx.usual`, or the request's own words) is asking for the habits.
 */
export function resolvePlan(ctx: JourneyContext, proposal: ValidProposal | null, o: { id?: string; model?: boolean } = {}): JourneyPlan {
  const kind = ctx.scope === "piece" ? kindGuess(ctx) : (proposal?.kind ?? kindGuess(ctx));
  const fields: Record<string, PlanField> = {};
  const set = (id: string, c: Candidate | undefined) => {
    if (!c) {
      fields[id] = { id };
      return;
    }
    fields[id] = { id, value: c.value, source: c.source, ...(c.ref ? { ref: c.ref } : {}), because: cleanLine(c.because, 300), confidence: CONFIDENCE[c.source] };
  };
  const allCands = new Map<string, Candidate[]>();
  const read = readRequest(ctx.request, { voices: ctx.ready.voices.filter((v) => v.usable) });
  const usual = !!ctx.usual || asksUsual(ctx.request);
  /** Per field, the habit that was not applied because nobody asked for it. */
  const habits = new Map<string, Candidate>();
  for (const f of JOURNEY_FIELDS) {
    const all = candidates(f, ctx, kind, proposal, read);
    const standard = f.fallback(ctx, kind)?.value;
    const isHabit = (c: Candidate) => c.source === "profile" || c.source === "last-edit";
    const habit = all.find((c) => isHabit(c) && usableValue(f.id, c.value, ctx));
    if (habit) habits.set(f.id, habit);
    const unasked = (c: Candidate) => !usual && c.value !== standard && mustAsk(f.id, c.value);
    const cands = all.filter((c) => (isHabit(c) ? !habit || !unasked(habit) : c.source !== "suggested" || ADDS.has(f.id) || !unasked(c)));
    allCands.set(f.id, cands);
    let w = winner(f, ctx, kind, cands);
    // A suggestion never turns narration on by itself (only sources 1 to 7 may).
    if (f.id === "narration.on" && w?.source === "suggested" && w.value === "yes") w = winner(f, ctx, kind, cands.filter((c) => c.source !== "suggested"));
    set(f.id, w);
  }

  // Covered fields: from the person's own sources only; otherwise from the resolved look.
  for (const f of JOURNEY_FIELDS) {
    if (!f.covers) continue;
    const look = fields[f.id].value ? findLook(ctx, fields[f.id].value!) : undefined;
    for (const cid of f.covers) {
      const cf = FIELDS.get(cid)!;
      const own = winner(cf, ctx, kind, allCands.get(cid)!, { only: STRONG_SOURCES });
      if (own) set(cid, own);
      else if (look) {
        const v = lookFields(look)[cid];
        if (v === undefined) continue;
        const src = fields[f.id];
        fields[cid] = { id: cid, value: v, source: src.source, ...(src.ref ? { ref: src.ref } : {}), because: src.because, confidence: src.confidence };
      }
    }
  }

  // Captions "in Portuguese" of a speech in Portuguese are the spoken language: nothing to translate.
  const lang = fields["captions.language"];
  const spoken = spokenOf(ctx);
  if (lang?.value && lang.value !== "spoken" && spoken && lang.value.split("-")[0].toLowerCase() === spoken) lang.value = "spoken";

  // Asked fields pull their step in.
  const on: Partial<Record<StepId, boolean>> = {};
  for (const s of STEP_ORDER) on[s] = fields[onField(s)].value === "yes";
  for (const f of JOURNEY_FIELDS) {
    const pf = fields[f.id];
    if (pf.source !== "request" || f.step === "request" || f.step === "script" || f.id === onField(f.step)) continue;
    const s = f.step;
    if (f.id === reviewField(s) && pf.value === "no") continue;
    // A length also fits a video with no speech: there is no text to cut for it.
    if (LENGTHS.has(f.id) && !stepApplies(s, ctx, {}, kind).ok) continue;
    if (!on[s] && fields[onField(s)].source !== "request") {
      on[s] = true;
      fields[onField(s)] = { id: onField(s), value: "yes", source: "request", ...(pf.ref ? { ref: pf.ref } : {}), because: pf.because, confidence: "sure" };
    }
    if (f.id === reviewField(s) && pf.value === "yes" && !on[s]) {
      on[s] = true;
      fields[onField(s)] = { id: onField(s), value: "yes", source: "request", ...(pf.ref ? { ref: pf.ref } : {}), because: pf.because, confidence: "sure" };
    }
  }

  // A request that names what it wants gets that, and nothing else by itself.
  const named = (f: FieldDef) => fields[f.id].source === "request" && fields[f.id].value !== "no" && (STEP_ORDER.includes(f.step as StepId) || ADDS.has(f.id)) && !LENGTHS.has(f.id);
  const namedSteps = new Set(JOURNEY_FIELDS.filter(named).map((f) => f.step));
  if (!usual && (namedSteps.size || ctx.only)) {
    const asks = (id: string) => fields[id].source === "request";
    for (const id of ADDS) {
      const pf = fields[id];
      if (pf.value !== "yes" || (pf.source && STRONG_SOURCES.includes(pf.source))) continue;
      if (STEP_ORDER.some((s) => onField(s) === id && namedSteps.has(s))) continue;
      // What the request needs to be possible stays: cuts for a length, framing for a new shape.
      if (id === "text.on" && (asks("duration") || asks("text.target"))) continue;
      if (id === "framing.on" && (ctx.newVideo || asks("format.aspect"))) continue;
      const tip = habits.get(id)?.value === "yes" ? habits.get(id)!.because : pf.source === "suggested" ? pf.because : undefined;
      fields[id] = { id, value: "no", source: "default", because: [t("journey.why.notAsked"), tip].filter(Boolean).join(" · "), confidence: "default" };
      const s = STEP_ORDER.find((x) => onField(x) === id);
      if (s) on[s] = false;
    }
  }

  // Applicability (in order: captions depends on narration).
  const steps: PlanStep[] = [];
  const cannot: JourneyPlan["cannot"] = [];
  for (const s of STEP_ORDER) {
    const a = stepApplies(s, ctx, on, kind);
    const pf = fields[onField(s)];
    if (!a.ok) {
      if (pf.source === "request" && pf.value === "yes") cannot.push({ step: s, because: t(`journey.cannot.${a.why}` as "journey.cannot.piece") });
      on[s] = false;
      fields[onField(s)] = { ...pf, value: "no" };
    }
    const review = hasReview(s) ? fields[reviewField(s)].value !== "no" : true;
    steps.push({ id: s, on: !!on[s], applicable: a.ok, ...(a.ok ? {} : { why: a.why }), shown: a.ok && !!on[s] && review });
  }

  // Alternatives: "your usual" when a strong source chose something else, or when it was not asked for.
  for (const f of JOURNEY_FIELDS) {
    const pf = fields[f.id];
    const habit = habits.get(f.id);
    if (habit && habit.value !== pf.value && mustAsk(f.id, habit.value)) {
      const s = STEP_ORDER.find((x) => onField(x) === f.id);
      if (s && !steps.find((x) => x.id === s)!.applicable) continue;
      pf.alternatives = [{ value: habit.value, source: habit.source, because: cleanLine(habit.because, 300) }];
      // Why the step is not there says that it is the person's usual (the "+" menu shows it).
      if (pf.source === "default" && ADDS.has(f.id) && !pf.because?.includes(habit.because)) pf.because = `${t("journey.why.notAsked")} · ${habit.because}`;
      continue;
    }
    if (!pf.source || !STRONG_SOURCES.includes(pf.source)) continue;
    const d = styleDefault(ctx.learning.obs, kind, f.id, { crossKind: f.crossKind, now: ctx.now, forgotten: ctx.learning.forgotten });
    if (d && d.value !== pf.value && usableValue(f.id, d.value, ctx)) pf.alternatives = [{ value: d.value, source: "profile" as PrefillSource, because: t("journey.because.profile", { support: d.support, of: d.of, kind: kindName(kind) }) }].slice(0, MAX_ALTERNATIVES);
  }

  // Ref data.
  for (const f of JOURNEY_FIELDS) {
    if (f.type.kind !== "ref") continue;
    const pf = fields[f.id];
    if (pf.value) Object.assign(pf, refData(ctx, f.id, pf.value, pf.source));
  }

  const scope: Scope = proposal?.piece && ctx.facts ? "piece" : ctx.scope;
  const script = proposal?.script ?? fallbackScript(ctx);
  // A `uses` of a step that ended off goes.
  const offUses = new Set<BeatUse>((["narration", "captions", "music"] as const).filter((s) => !on[s]));
  const cleaned: DirectorScript = { ...script, beats: script.beats.map((b) => ({ ...b, uses: b.uses.filter((u) => !offUses.has(u)) })) };
  const plan: JourneyPlan = {
    id: o.id ?? newPlanId(),
    at: ctx.now,
    kind,
    scope,
    steps,
    fields,
    script: cleaned,
    cannot,
    model: o.model ?? proposal !== null,
    routine: routineReady(ctx.learning.runs, kind, ctx.now),
    ...(ctx.asks?.length ? { asks: ctx.asks } : {}),
    ...(ctx.not?.length ? { not: ctx.not } : {}),
  };
  const ask = proposal?.ask;
  if (ask && !(ask.field && fields[ask.field]?.source && ORDER.indexOf(fields[ask.field].source!) <= ORDER.indexOf("last-edit"))) plan.ask = ask;
  return plan;
}

/** The deterministic script: one line per file in the order marked, or one animation of 10 s. */
export function fallbackScript(ctx: JourneyContext): DirectorScript {
  const files = ctx.material.filter((m) => m.type !== "audio" || m.speech === "yes");
  if (!files.length) return { title: t("journey.script.untitled"), seconds: 10, layout: "single", beats: [{ id: "b1", title: t("journey.script.animation"), seconds: 10, shows: "", how: "", uses: ["animation"], type: "animation" }] };
  const beats: ScriptBeat[] = files.map((m, i) => ({
    id: `b${i + 1}`,
    title: cleanLine(m.name, 60),
    seconds: Math.max(0.1, Math.round((m.type === "image" ? 5 : (m.seconds ?? 5)) * 10) / 10),
    shows: cleanLine(m.name, 200),
    how: "",
    uses: ["footage"],
    source: m.id,
    type: m.type === "animation" ? "animation" : "camera",
    ...(m.transcript && m.seconds ? { words: { asset: m.id, from: 0, to: m.seconds } } : {}),
  }));
  return { title: t("journey.script.untitled"), seconds: Math.round(beats.reduce((n, b) => n + b.seconds, 0) * 10) / 10, layout: "sequence", beats };
}

/**
 * What is kept of the model's answer (9.6, 7.3). `answer` already passed `ProposalSchema`.
 * The words of each line are checked here against the material; moving them to pauses needs
 * the transcripts and is done by the server afterwards.
 */
export function validateProposal(ctx: JourneyContext, answer: Proposal): ValidProposal {
  const kind = ctx.scope === "piece" ? kindGuess(ctx) : answer.kind;
  const req = normalise(ctx.request);
  const asked = answer.asked.filter((a) => FIELDS.has(a.field) && usableValue(a.field, a.value, ctx) && normalise(a.quote).length >= 2 && req.includes(normalise(a.quote)));
  const memory = answer.memory.filter((m) => ctx.memories.some((x) => x.id === m.id) && FIELDS.has(m.field) && usableValue(m.field, m.value, ctx));
  const l = { forgotten: ctx.learning.forgotten } as Learning;
  const suggested = answer.suggested
    .filter((s) => FIELDS.has(s.field) && usableValue(s.field, s.value, ctx) && !isForgotten(l, "style", styleKey(kind, s.field, s.value)))
    .map((s) => ({ ...s, because: cleanLine(s.because, 140) }))
    .filter((s) => s.because.length >= 3);
  const mat = new Map(ctx.material.map((m) => [m.id, m]));
  const script = normaliseScript(answer.script, (id) => mat.get(id)?.type);
  script.beats = script.beats
    .map((b) => {
      const out = { ...b };
      if (out.source && !mat.has(out.source)) delete out.source;
      if (out.words) {
        const m = mat.get(out.words.asset);
        const len = m?.seconds ?? 0;
        if (!m || !m.transcript || !(out.words.from >= 0 && out.words.from < out.words.to && out.words.to <= len + 0.05)) delete out.words;
      }
      return out;
    })
    .filter((b) => b.seconds > 0);
  const valid = script.beats.length ? script : null;
  if (valid) {
    const sum = sequenceSeconds(valid.beats);
    if (valid.layout === "sequence" && Math.abs(sum - valid.seconds) > SCRIPT_SECONDS_TOLERANCE * Math.max(sum, 1)) valid.seconds = sum;
    // Ids unique, in order.
    const seen = new Set<string>();
    valid.beats.forEach((b, i) => {
      if (seen.has(b.id)) b.id = `b${i + 1}`;
      seen.add(b.id);
    });
  }
  return { kind, asked, memory, suggested, ...(valid ? { script: valid } : {}), ask: answer.ask, ...(answer.piece ? { piece: true } : {}) };
}

/** A plan changed with words (9.7): each field becomes `request` with the instruction as its quote. */
export function applyRevision(ctx: JourneyContext, plan: JourneyPlan, changes: { field: string; value: string }[], instruction: string, script?: DirectorScript): JourneyPlan {
  const next: JourneyPlan = { ...plan, fields: { ...plan.fields }, ...(script ? { script } : {}) };
  const spoken = spokenOf(ctx);
  for (const c0 of changes) {
    const c = c0.field === "captions.language" && spoken && c0.value.split("-")[0].toLowerCase() === spoken ? { ...c0, value: "spoken" } : c0;
    if (!usableValue(c.field, c.value, ctx)) continue;
    const quote = cleanLine(instruction, 140);
    next.fields[c.field] = { id: c.field, value: c.value, source: "request", ref: quote, because: t("journey.because.request", { quote }), confidence: "sure", ...refData(ctx, c.field, c.value, "request") };
  }
  // Steps follow their fields.
  next.steps = plan.steps.map((s) => {
    const on = next.fields[onField(s.id)]?.value === "yes" && s.applicable;
    const review = hasReview(s.id) ? next.fields[reviewField(s.id)]?.value !== "no" : true;
    return { ...s, on, shown: s.applicable && on && review };
  });
  return next;
}

// ------------------------------------------------------------------ the build's block

export interface FinalField {
  id: string;
  final: string;
  how: "kept" | "chose" | "asked";
  /** Where a kept value came from (the plan's source of it): says whether it was the person's wish or the plan's own idea. */
  source?: PrefillSource;
}

export interface BuildDecisions {
  framing: { beat: string; target?: { t: number; box: [number, number, number, number] }; offset?: { x: number; y: number }; center?: boolean; framing?: string; smoothness?: string; position?: string }[];
  narration: { beat: string; text: string; tone?: string }[];
  music?: { from: "own" | "catalog"; id: string };
  captions: {
    what: "all" | "keywords";
    /** The speech translated in the Text step (one entry per phrase that is not cut), checked by the person. */
    translation?: { language: string; lines: { said: string; text: string }[] };
  };
}

/** Most translated phrases one build carries. */
export const MAX_TRANSLATED_LINES = 600;

const SOURCE_LABEL: Record<PrefillSource, string> = {
  request: "asked",
  example: "example",
  project: "this edit",
  "project-memory": "memory",
  "global-memory": "memory",
  profile: "habit",
  "last-edit": "last edit",
  suggested: "suggested",
  material: "material",
  default: "default",
};

const fmtT = (s: number) => (Math.round(s * 10) / 10).toString();

/**
 * The steps a build reports, in the order the chriscut-auto-edit skill builds (17.2): what the
 * screen shows while the assistant works. The Text step's cuts are done in code, and without
 * that step nothing is cut: "cuts" is a step only to put the speech in the order the person set.
 */
export function buildProgress(steps: { id: StepId; on: boolean }[], script: DirectorScript, fields: FinalField[] = [], ordered = false): string[] {
  const on = (s: StepId) => !!steps.find((x) => x.id === s)?.on;
  const yes = (id: string) => fields.find((f) => f.id === id)?.final === "yes";
  const out: string[] = [];
  if (!on("text") && ordered && script.beats.some((b) => b.words)) out.push("cuts");
  if (yes("broll.on") || script.beats.some((b) => b.type === "broll" || b.uses.includes("broll"))) out.push("broll");
  for (const s of ["framing", "narration", "captions"] as const) if (on(s)) out.push(s);
  if (script.beats.some(isAnimated)) out.push("animations");
  if (on("music")) out.push("music");
  out.push("check");
  return out;
}

/** Which file a request uses, for the models. */
export function askFileText(a: PlanAsk): string {
  if (!a.file) return "";
  return a.file.asset ? ` · file: [${a.file.asset}] ${cleanLine(a.file.name, 80)}` : a.file.path ? ` · file: ${cleanLine(a.file.path, 400)} (add it with import_media)` : "";
}

/**
 * The music's base volume each level stands for, and the level a volume reads as: one table, so the
 * build is told the number and the result's check (`fromFacts`) reads the same level back.
 */
export const MUSIC_LEVEL_VOLUME: Record<string, number> = { low: 0.1, medium: 0.25, high: 0.5 };
export function musicLevelOf(volume: number): "low" | "medium" | "high" {
  return volume < 0.15 ? "low" : volume <= 0.35 ? "medium" : "high";
}

/** The `<journey-plan>` block (9.9, 7.4). Never carries `because`, `why` or `alt`: they are for the person. */
export function journeyPlanBlock(
  plan: JourneyPlan,
  b: {
    fields: FinalField[];
    steps: { id: StepId; on: boolean; visited: boolean }[];
    script: DirectorScript;
    ordered?: boolean;
    decisions?: BuildDecisions;
    /** What code applied before the turn (7.4 "done in code"). */
    done?: string[];
    /** Data of the ref fields as the assistant needs them. */
    refs?: { look?: Partial<SubtitleStyle>; voice?: { id: string; name: string }; track?: string };
  },
): string {
  const out: string[] = [];
  out.push(`<journey-plan id="${plan.id}" kind="${plan.kind}" scope="${plan.scope}">`);
  out.push("The person reviewed and approved this plan step by step. Build exactly it. Where it is silent, follow the chriscut-auto-edit skill's defaults for this kind. Do not add what is off. A value marked (asked) is the person's own words; never trade it for a default.");
  const stepOn = new Map(b.steps.map((s) => [s.id, s]));
  out.push("steps: " + STEP_ORDER.map((s) => `${s} ${stepOn.get(s)?.on ? "on" : "off"}`).join(" · "));
  out.push("fields:");
  for (const f of b.fields) {
    const def = FIELDS.get(f.id);
    if (!def) continue;
    const pf = plan.fields[f.id];
    const label = f.how === "asked" ? "asked" : f.how === "chose" ? "chosen" : pf?.source ? SOURCE_LABEL[pf.source] : "default";
    let value = cleanLine(f.final, 200);
    if (f.id === "captions.look") {
      const ref = pf?.source === "last-edit" || pf?.source === "profile" || pf?.source === "example" ? ` of [${cleanLine(pf.ref ?? "", 20)}]` : "";
      value = `reuse${ref}`;
      if (b.refs?.look) value += `  → subtitles.style: ${JSON.stringify(b.refs.look).replace(/[<>`]/g, "")}`;
    } else if (f.id === "narration.voice" && b.refs?.voice) value = `${cleanLine(b.refs.voice.id, 80)} ("${cleanLine(b.refs.voice.name, 80)}")`;
    else if (f.id === "music.level" && MUSIC_LEVEL_VOLUME[f.final] !== undefined) value += `  → the music's audio.volume: ${MUSIC_LEVEL_VOLUME[f.final]}`;
    out.push(`- ${f.id} = ${value} (${label})`);
  }
  if (plan.asks?.length) {
    out.push("asked too (the person's own requests; each one is in the video when you finish):");
    for (const a of plan.asks) out.push(`- ${cleanLine(a.label, 60)}${a.meaning && a.meaning !== a.label ? `: ${cleanLine(a.meaning, 300)}` : ""}${askFileText(a)}`);
  }
  if (plan.not?.length) out.push(`not wanted: ${plan.not.map((x) => cleanLine(x, 60)).join(" · ")}`);
  if (b.done?.length) out.push(`done in code before your turn (do not redo, do not undo): ${b.done.map((x) => cleanLine(x, 120)).join(" · ")}`);
  const left: string[] = [];
  for (const s of STEP_ORDER) {
    const st = stepOn.get(s);
    if (!st?.on) continue;
    if (s === "text") continue; // its cuts are on the timeline: done in code
    if (s === "framing") left.push(b.decisions?.framing.length ? "framing: decided by the person" : "framing: follow the fields");
    else if (s === "narration") left.push("narration: generate the lines below");
    else if (s === "music") left.push(b.decisions?.music ? "music: the track below" : "music: yours to choose within the fields");
    else if (s === "captions") left.push("captions: create the items");
  }
  if (!stepOn.get("text")?.on && b.script.beats.some((x) => x.words)) out.push("text off: cut nothing out of the speech. The `words` of a line say where it is, not what to keep.");
  if (left.length) out.push(`left to you: ${left.join(" · ")}`);
  const progress = buildProgress(b.steps, b.script, b.fields, b.ordered);
  out.push(`progress: report these steps with auto_edit_progress, in this order (short labels in the interface language): ${progress.join(" · ")}. Mark a step running when you start it and done when it is finished, before you start the next one; no step for what was done in code.`);
  const d = b.decisions;
  if (d && (d.framing.length || d.narration.length || d.music || d.captions)) {
    out.push("decisions:");
    const r2 = (x: number) => Math.round(x * 100) / 100;
    for (const f of d.framing) {
      // Where the frame was put by hand: the same words auto_reframe takes.
      const aim = [f.center ? "center: true" : f.offset ? `offset: {x: ${r2(f.offset.x)}, y: ${r2(f.offset.y)}}` : "", f.framing ? `framing: ${f.framing}` : "", f.smoothness ? `smoothness: ${f.smoothness}` : "", f.position ? `position: ${f.position}` : ""].filter(Boolean).map((x) => ` · ${x}`).join("");
      out.push(`- framing [${f.beat}]: ${f.target ? `follow the person at t=${fmtT(f.target.t)} box=[${f.target.box.map(r2).join(",")}]` : "the person the camera finds"}${aim ? `${aim} (set by the person for this line only; pass it to auto_reframe)` : ""}`);
    }
    for (const n of d.narration) out.push(`- narration [${n.beat}]${n.tone ? ` (tone: ${cleanLine(n.tone, 40)})` : ""}: "${cleanLine(n.text, 600)}"`);
    if (d.music) out.push(d.music.from === "own" ? `- music: own track "${cleanLine(d.music.id, 260)}"` : `- music: catalog track id "${cleanLine(d.music.id, 120)}" (download it first)`);
    if (stepOn.get("captions")?.on) {
      const lines = b.fields.find((f) => f.id === "captions.lines")?.final;
      const lang = b.fields.find((f) => f.id === "captions.language")?.final;
      const tr = lang && lang !== "spoken" && d.captions.translation?.language === lang ? d.captions.translation : undefined;
      out.push(`- captions: ${d.captions.what === "keywords" ? "key words only" : "all the speech"}${lines ? ` · lines: ${lines}` : ""}${lang && lang !== "spoken" ? ` · language: ${lang} (${tr ? "use the translation below" : "translate after creating"})` : ""}`);
      if (tr?.lines.length) {
        out.push(`  translation the person checked in the Text step (said → caption text, in the order spoken; write the captions in ${lang} from these texts, split by time like any caption; set /subtitles/language):`);
        for (const l of tr.lines.slice(0, MAX_TRANSLATED_LINES)) out.push(`  - "${cleanLine(l.said, 400)}" → "${cleanLine(l.text, 400)}"`);
      }
    }
  }
  if (b.ordered) out.push("order: set by the person by hand. Keep the lines in exactly this order, also where it is not the order of the recording.");
  const s = b.script;
  out.push(`script (${fmtT(s.seconds)} s, ${s.layout}):`);
  if (s.idea) out.push(`idea: ${s.idea}`);
  if (s.layout === "layers" && s.background) out.push(`background: ${s.background.source ? `[${s.background.source}] ` : ""}${fmtT(s.background.seconds)} s · ${s.background.shows}`);
  const starts = lineStarts(s);
  s.beats.forEach((beat, i) => {
    const start = starts[i]!;
    // An insert of a sequence plays over the lines: it is said so, and it ends with the edit at the latest.
    const over = playsOver(s.layout, beat) && shotsOf(s).length < s.beats.length;
    const end = over ? Math.min(start + beat.seconds, Math.max(s.seconds, start)) : start + beat.seconds;
    const parts = [`${i + 1}. [${beat.id}] ${beat.type}${over ? " (over the lines: adds no length)" : ""}`, `${fmtT(start)}–${fmtT(end)} s`, beat.title];
    if (beat.source) parts.push(`file: [${beat.source}]`);
    if (beat.shows) parts.push(`shows: ${beat.shows}`);
    if (beat.how) parts.push(`how: ${beat.how}`);
    if (beat.place) parts.push(`place: ${beat.place}`);
    if (beat.screen) parts.push(`on screen: "${beat.screen}"`);
    if (beat.sound) parts.push(`sound: ${beat.sound}`);
    if (beat.words) parts.push(`words: [${beat.words.asset}] ${fmtT(beat.words.from)}–${fmtT(beat.words.to)}`);
    if (beat.says) parts.push(`says: "${beat.says}"`);
    if (beat.uses.length) parts.push(`uses: ${beat.uses.join(", ")}`);
    out.push(parts.join(" · "));
  });
  out.push("</journey-plan>");
  return out.join("\n");
}

// ------------------------------------------------------------------ stretches

/** At most this many stretches per project file (the oldest go first). */
export const MAX_STRETCHES = 20;

/**
 * What one build made (docs/AI-JOURNEY.md 5.5), so that the person can find it on the timeline
 * and reopen its review. Kept in `stretches.json` next to the Auto edit run; its place on the
 * timeline is computed when drawn (`stretchSpan`), never stored in the `.chris`.
 */
export interface Stretch {
  /** The Auto edit run's id. */
  run: string;
  /** The journey plan's id. */
  plan: string;
  /** 1, 2, 3… in the order built, never reused. */
  n: number;
  title: string;
  /** The person's words for this stretch (≤ 2,000), for "Redo this stretch". */
  request: string;
  at: number;
  /** Clips the build created or changed. */
  clips: string[];
  undone?: true;
  /** The build stopped before the assistant reported (the person stopped it, or an error). */
  stopped?: true;
  review: {
    stats: { from?: number; to: number; aspect: string; beats: number; animations: number };
    script: DirectorScript;
    fields: { id: string; final: string; how: string; source?: string }[];
    steps: { id: StepId; on: boolean }[];
    mismatch: { field: string; wanted: string; got: string }[];
    report?: string;
    /** Memories the person said themselves that two builds in a row went against (10.4): asked once in the Review. */
    stillValid?: { id: string; scope: "global" | "project"; text: string }[];
  };
}

/** The clips of `after` that are new or different from `before` (by id, compared as stable JSON). */
export function changedClips(before: Project | null, after: Project): string[] {
  const old = new Map((before?.clips ?? []).map((c) => [c.id, stableJson(c)]));
  return after.clips.filter((c) => old.get(c.id) !== stableJson(c)).map((c) => c.id);
}

/** Where a stretch is on the timeline now: from the earliest start to the latest end of its clips that still exist; null when none is left or it was undone. */
export function stretchSpan(s: Stretch, clips: readonly { id: string; start: number; end: number }[]): { start: number; end: number } | null {
  if (s.undone) return null;
  const ids = new Set(s.clips);
  let a = Infinity;
  let b = -Infinity;
  for (const c of clips) {
    if (!ids.has(c.id)) continue;
    a = Math.min(a, c.start);
    b = Math.max(b, c.end);
  }
  return a < b ? { start: a, end: b } : null;
}

/** Everything the Request screen shows (docs/AI-JOURNEY.md 5.2). */
export interface JourneyStart {
  assistant: boolean;
  /** The latest edits of other projects; `chips`: what picking one as a model turns on (chip id → value). */
  edits: { id: string; title: string; at: number; kind: EditKind; seconds: number; aspect: string; summary: string; thumb: string; chips: Record<string, string> }[];
  /** The chips of the Request screen, by kind of video. */
  chips: Record<EditKind, StartChip[]>;
  memories: { id: string; text: string; scope: "project" | "global" }[];
  habits: { kind: EditKind; field: string; value: string; text: string; support: number; of: number }[];
  material: (MaterialFile & { onTimeline: boolean; thumb: string })[];
  routine: Partial<Record<EditKind, { steps: StepId[] }>>;
  stretches: Stretch[];
  ready: JourneyContext["ready"];
}

// ------------------------------------------------------------------ learning from runs

const DAY = 86_400_000;

/** `how` as the server accepts it: "kept" exactly when the value is the proposed one. */
export function fieldHow(proposed: string | undefined, final: string, how: "kept" | "chose" | "asked"): "kept" | "chose" | "asked" {
  if (proposed !== undefined && final === proposed) return "kept";
  return how === "kept" ? "chose" : how;
}

/** Built runs only (a planned run older than a day counts as left). */
const built = (runs: readonly JourneyRun[]) => runs.filter((r) => r.state === "built");

/** "The usual" (9.11): the last ROUTINE_RUNS built runs of the kind are clean. */
export function routineReady(runs: readonly JourneyRun[], kind: EditKind, _now = Date.now()): boolean {
  const last = built(runs)
    .filter((r) => r.kind === kind)
    .slice(-ROUTINE_RUNS);
  if (last.length < ROUTINE_RUNS) return false;
  return last.every((r) => {
    // Taking up the habit that was offered is the usual too: only a change against both counts.
    const habit = (id: string, final: string | undefined) => final !== undefined && r.fields.some((f) => f.id === id && f.usual === final);
    if (r.steps.some((s) => s.final !== s.proposed && !habit(`${s.id}.on`, s.final ? "yes" : "no"))) return false;
    if (r.fields.some((f) => (f.id.endsWith(".review") || f.id.endsWith(".on")) && f.final !== undefined && f.proposed !== undefined && f.final !== f.proposed && f.final !== f.usual)) return false;
    const n = r.fields.length;
    return n === 0 || r.fields.filter((f) => f.how === "kept" || (f.usual !== undefined && f.final === f.usual)).length / n >= ROUTINE_KEPT;
  });
}

/** A planned run older than a day is a run that was left. */
export function staleRun(r: JourneyRun, now: number): boolean {
  return r.state === "planned" && now - r.at > DAY;
}

/** The observations of one edit (10.3). */
export function observationsFor(facts: EditFacts, reuse: EditReuse | null, run: JourneyRun | null): { field: string; value: string; how: ObsHow }[] {
  const out: { field: string; value: string; how: ObsHow }[] = [];
  const runField = new Map((run?.fields ?? []).map((f) => [f.id, f]));
  const runStep = new Map((run?.steps ?? []).map((s) => [s.id, s]));
  for (const f of JOURNEY_FIELDS) {
    const v = f.fromReuse && reuse ? (f.fromReuse(reuse) ?? (f.fromFacts ? f.fromFacts(facts) : undefined)) : f.fromFacts ? f.fromFacts(facts) : undefined;
    const rf = runField.get(f.id);
    if (v !== undefined) {
      let how: ObsHow = "result";
      if (rf && rf.final !== undefined) how = v === rf.final ? rf.how : "chose";
      out.push({ field: f.id, value: v, how });
    } else if (rf && rf.final !== undefined && !f.fromFacts) out.push({ field: f.id, value: rf.final, how: rf.how });
  }
  // A ".on = no" is kept only when the feature could have been there.
  return out.filter((o) => {
    if (!o.field.endsWith(".on") || o.value !== "no") return true;
    const step = o.field.slice(0, -3) as StepId;
    if (!STEP_ORDER.includes(step)) return true;
    if (run) return runStep.get(step)?.applicable !== false;
    if (step === "captions") return facts.kind === "talk" || facts.narration !== null;
    if (step === "music") return true;
    if (step === "narration") return facts.kind !== "talk";
    return false;
  });
}

/** Writes one edit's observations and lets a hand choice of a forgotten value count towards learning it again. */
export function applyObservations(l: Learning, edit: string, kind: EditKind, obs: { field: string; value: string; how: ObsHow }[], at: number): void {
  for (const o of obs) if (o.how === "chose" || o.how === "asked") noteAgain(l, kind, o.field, o.value);
  setObs(l, edit, kind, obs, at);
}

/** The numbers of 10.5. */
export function journeyStats(runs: readonly JourneyRun[]): {
  keptBySource: Partial<Record<PrefillSource, { kept: number; chose: number; rate: number }>>;
  stepsKept: number;
  stepsProposed: number;
  modelShare: number;
  runs: number;
} {
  const b = built(runs);
  const by: Partial<Record<PrefillSource, { kept: number; chose: number; rate: number }>> = {};
  let proposedSteps = 0;
  let keptSteps = 0;
  let finalSteps = 0;
  let finalProposed = 0;
  for (const r of b) {
    for (const f of r.fields) {
      if (!f.source || f.how === "asked") continue;
      const s = (by[f.source] ??= { kept: 0, chose: 0, rate: 0 });
      if (f.how === "kept") s.kept++;
      else s.chose++;
    }
    for (const s of r.steps) {
      if (s.proposed) proposedSteps++;
      if (s.proposed && s.final) keptSteps++;
      if (s.final) finalSteps++;
      if (s.final && s.proposed) finalProposed++;
    }
  }
  for (const s of Object.values(by)) s!.rate = s!.kept + s!.chose ? s!.kept / (s!.kept + s!.chose) : 0;
  return { keptBySource: by, stepsKept: proposedSteps ? keptSteps / proposedSteps : 1, stepsProposed: finalSteps ? finalProposed / finalSteps : 1, modelShare: b.length ? b.filter((r) => r.model).length / b.length : 0, runs: b.length };
}

// ------------------------------------------------------------------ checks after a build

/**
 * The final fields that the built result's facts contradict (shown in the Review as "asked X, got
 * Y"). Only what the person wanted: a value they chose or asked for, or one the plan took from
 * their words, an example, this project or a memory. A value that was the plan's own idea (a
 * suggestion, a default, a habit read from other edits) and came out otherwise was never asked
 * for: "asked Slow, got Medium" about a pace nobody asked was noise.
 */
export function journeyCheck(finals: readonly FinalField[], facts: EditFacts | null): { field: string; wanted: string; got: string }[] {
  if (!facts) return [];
  const out: { field: string; wanted: string; got: string }[] = [];
  const on = new Map(finals.filter((f) => f.id.endsWith(".on")).map((f) => [f.id, f.final]));
  for (const f of finals) {
    const def = FIELDS.get(f.id);
    if (!def?.fromFacts || f.id === "text.jumpZoom") continue;
    if (f.how === "kept" && f.source !== undefined && !STRONG_SOURCES.includes(f.source)) continue;
    // A field of a feature that is off is not checked.
    const step = def.step;
    if (step !== "request" && step !== "script" && f.id !== onField(step) && on.get(onField(step)) === "no") continue;
    const got = def.fromFacts(facts);
    if (got === undefined) continue;
    if (got !== f.final) out.push({ field: f.id, wanted: f.final, got });
  }
  return out;
}

/**
 * Do the shots play in the script's order (9.12 point 7)? Each camera line with `words` is found
 * on the timeline (the first clip of its file whose source range overlaps its words); the lines
 * found must be in the same order by time as in the script. Null when they are (or nothing to check).
 */
export function orderCheck(script: DirectorScript, project: Project): { field: "script.order"; wanted: string; got: string } | null {
  if (script.layout !== "sequence") return null;
  const placed: { id: string; at: number }[] = [];
  for (const b of script.beats) {
    if (b.type !== "camera" || !b.words) continue;
    const w = b.words;
    let best = Infinity;
    for (const c of project.clips) {
      if (c.asset !== w.asset) continue;
      const len = c.duration ?? (c.out !== undefined ? (c.out - c.in) / (c.speed ?? 1) : Infinity);
      const srcEnd = c.in + len * (c.speed ?? 1);
      const overlap = Math.min(srcEnd, w.to) - Math.max(c.in, w.from);
      if (overlap > 0.2) best = Math.min(best, c.start + Math.max(0, w.from - c.in) / (c.speed ?? 1));
    }
    if (best !== Infinity) placed.push({ id: b.id, at: best });
  }
  if (placed.length < 2) return null;
  const wanted = placed.map((p) => p.id);
  const got = [...placed].sort((a, b) => a.at - b.at).map((p) => p.id);
  return wanted.join(" · ") === got.join(" · ") ? null : { field: "script.order", wanted: wanted.join(" · "), got: got.join(" · ") };
}

/** The style a covered look gives (used by the draft when the person picks a look). */
export function lookFields(look: Partial<SubtitleStyle>): Record<string, string> {
  const s = SubtitleStyleSchema.parse(look);
  return {
    "captions.lines": s.lines,
    "captions.animation": s.animation,
    "captions.uppercase": s.uppercase ? "yes" : "no",
    "captions.color": s.color.toUpperCase(),
    "captions.highlight": s.highlightColor.toUpperCase(),
    "captions.font": s.fontFamily,
  };
}

/** The i18n key of a value's label: "one" and "other" would read as plural forms, so they take "Value". */
export function valueKey(field: string, value: string): string {
  return `journey.value.${field}.${value === "one" || value === "other" ? `${value}Value` : value}`;
}
