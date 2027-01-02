/**
 * The page's state of one Edit with AI journey (docs/AI-JOURNEY.md sections 4 and 7): the
 * draft the screens read and change, and the pure functions over it. Nothing here touches
 * the project: `draftProject` is what the preview shows while the person decides and
 * `prebuild` is what code applies at the build (one undo step on the server).
 *
 * Browser-safe: no Node imports.
 */
import type { ChipChoice } from "./journey-chips.js";
import { contentKey } from "./content-key.js";
import { t } from "../i18n/index.js";
import { lengthOf, type Sources } from "./edit.js";
import {
  CAPTION_POSITIONS,
  CUT_KIND_FIELD,
  captionPosition,
  STEP_ORDER,
  fieldDef,
  hasReview,
  lineStarts,
  lookFields,
  onField,
  reviewField,
  sequenceSeconds,
  type DirectorScript,
  type FinalField,
  type JourneyPlan,
  type PlanField,
  type ReasonCode,
  type ScriptBeat,
  type StepId,
} from "./journey.js";
import { cleanMarks, marksRange } from "./marks.js";
import { buildScript, correctWords, deleteTokens, setCaptionBreak, type ScriptDoc, type ScriptSources, type ScriptToken } from "./script.js";
import { applyJumpZoom, applySources, PAUSE_CUT_DEFAULT, reviewCuts, sourceRows, type CutKind, type CutLevel, type ReviewCut, type SourceRow } from "./text-journey.js";
import { frameSize, type Project, type SubtitleStyle } from "../schema/project.js";

export type JourneyScreenId = "request" | "waiting" | StepId | "script" | "summary" | "building" | "review";

export interface FieldState {
  final: string;
  how: "kept" | "chose" | "asked";
  /** Set by a caption look's `covers`: the next look may change it again. */
  byLook?: true;
}

export interface MusicTrack {
  from: "own" | "catalog";
  id: string;
  title: string;
  seconds: number;
  bpm?: number;
  credit?: string;
}

/** What the person decided about the frame of one camera line. */
export interface ShotFraming {
  target?: { t: number; box: [number, number, number, number] };
  /** The frame moved by hand, in fractions of the frame (`ReframeAim`). */
  offset?: { x: number; y: number };
  /** The person whole and centred. */
  center?: true;
  /** How close, how still and which side, only for this shot (else the step's fields, which count for every shot). */
  framing?: "tight" | "medium" | "wide";
  smoothness?: "low" | "mid" | "high";
  position?: "center" | "left" | "right";
  checked?: true;
}

export interface JourneyDraft {
  v: 1;
  file: string;
  at: number;
  screen: JourneyScreenId;
  baseKey: string | null;
  newVideo: boolean;
  request: {
    text: string;
    scope: "video" | "stretch";
    range?: { start: number; end: number };
    /** The range is the timeline's marked range (I / O), not the selection's. */
    rangeFrom?: "marks";
    at: number;
    material: string[];
    example?: string;
    chosen: Record<string, string>;
    /** The chips set by hand (journey-chips.ts); the plan gets them through `chipsRequest`. */
    chips?: ChipChoice;
    answered?: string;
    /** "The usual" (S1 control 17): build at once when the plan is routine. */
    routine?: true;
  };
  plan: JourneyPlan | null;
  fields: Record<string, FieldState>;
  /** The stations opened since the plan was made: they stay reachable from the trail. */
  visited: Partial<Record<StepId | "script" | "summary", true>>;
  script: DirectorScript | null;
  removedBeats: ScriptBeat[];
  removedAfter: Record<string, string | null>;
  ordered?: true;
  text: {
    keep: string[];
    cut: string[];
    fixes: [string, string][];
    kinds: Partial<Record<CutKind, boolean>>;
    /** The speech translated in the Text step (11.4): per phrase (`textPhrases`, keyed by its first token). */
    translation?: TextTranslation;
    /** How the Text step shows the speech when translated. */
    view?: "original" | "both" | "translation";
    /** The text was edited in the Text editor (11.5): its cuts and order are on the timeline already. */
    edited?: true;
  };
  framing: { shots: Record<string, ShotFraming> };
  narration: { lines: Record<string, { text: string; tone?: string }> };
  music: { track?: MusicTrack };
  captions: { style: Partial<SubtitleStyle>; breaks: [string, boolean][]; what: "all" | "keywords" };
  build?: { run: string; state: "running" | "done" | "stopped" | "failed"; builtKey?: string; conversation?: string; basic?: true };
}

export const MAX_REQUEST = 2000;
const EPS = 1e-6;
const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;

// ------------------------------------------------------------------ creating and reading

/** Was anything asked yet (words, a chip, a past edit) or planned? An untouched draft is not kept. */
export function draftBegun(d: JourneyDraft): boolean {
  const c = d.request.chips;
  return !!d.plan || !!d.request.text.trim() || !!d.request.example || c?.usual !== undefined || !!c?.added?.length || Object.keys(c?.marks ?? {}).length > 0;
}

export function newDraft(file: string, o: { newVideo?: boolean; at?: number; scope?: "video" | "stretch"; material?: string[]; range?: { start: number; end: number }; rangeFrom?: "marks"; now?: number } = {}): JourneyDraft {
  return {
    v: 1,
    file,
    at: o.now ?? Date.now(),
    screen: "request",
    baseKey: null,
    newVideo: !!o.newVideo,
    request: { text: "", scope: o.scope ?? "video", ...(o.range ? { range: o.range, ...(o.rangeFrom ? { rangeFrom: o.rangeFrom } : {}) } : {}), at: o.at ?? 0, material: [...(o.material ?? [])], chosen: {} },
    plan: null,
    fields: {},
    visited: {},
    script: null,
    removedBeats: [],
    removedAfter: {},
    text: { keep: [], cut: [], fixes: [], kinds: {} },
    framing: { shots: {} },
    narration: { lines: {} },
    music: {},
    captions: { style: {}, breaks: [], what: "all" },
  };
}

/**
 * The marked range as a journey works on it: its times, and the files of the clips it crosses
 * (video, audio and images, in timeline order). Null when nothing is marked or no such clip
 * crosses it: there is nothing to work on.
 */
export function markedStretch(p: Project, sources: Sources, marks: unknown): { range: { start: number; end: number }; material: string[] } | null {
  const spans = p.clips.map((c) => ({ asset: c.asset, start: c.start, end: c.start + lengthOf(c, sources, p.assets) }));
  const end = Math.max(0, ...spans.map((s) => s.end));
  const range = marksRange(cleanMarks(marks, end), end);
  if (!range) return null;
  const media = new Set(p.assets.filter((a) => a.type === "video" || a.type === "audio" || a.type === "image").map((a) => a.id));
  const crossed = spans.filter((s) => media.has(s.asset) && s.start < range.end - EPS && s.end > range.start + EPS).sort((a, b) => a.start - b.start);
  return crossed.length ? { range, material: [...new Set(crossed.map((s) => s.asset))] } : null;
}

export const value = (d: JourneyDraft, id: string): string | undefined => d.fields[id]?.final;
const yes = (d: JourneyDraft, id: string) => value(d, id) === "yes";

/** Stores a plan; never overwrites what the person chose or asked. `baseKey`: the project's content key when it was made. */
export function withPlan(d: JourneyDraft, plan: JourneyPlan, baseKey: string | null = d.baseKey): JourneyDraft {
  const fields: Record<string, FieldState> = {};
  for (const [id, f] of Object.entries(plan.fields)) if (f.value !== undefined) fields[id] = { final: f.value, how: "kept" };
  for (const [id, f] of Object.entries(d.fields)) if (f.how !== "kept") fields[id] = f;
  let music = d.music;
  const track = plan.fields["music.track"];
  if (!music.track && track?.value && track.data && typeof track.data === "object") music = { track: track.data as MusicTrack };
  const next: JourneyDraft = { ...d, plan, fields, visited: {}, script: plan.script, music, baseKey, at: Date.now() };
  const t = trail(next);
  const first = t.find((s) => s.id !== "request");
  return { ...next, screen: first?.id ?? "review" };
}

/** A plan changed with words: the changed fields become `asked`; the answer's script replaces the working copy. */
export function withRevision(d: JourneyDraft, plan: JourneyPlan, changed: readonly string[]): JourneyDraft {
  const fields = { ...d.fields };
  for (const id of changed) {
    const v = plan.fields[id]?.value;
    if (v !== undefined) fields[id] = { final: v, how: "asked" };
  }
  const scriptChanged = JSON.stringify(plan.script) !== JSON.stringify(d.plan?.script ?? null);
  return { ...d, plan, fields, ...(scriptChanged ? { script: plan.script } : {}), at: Date.now() };
}

/** Sets a value the person chose or asked; back to the proposal it is `kept` again. A caption look sets the fields it covers. */
export function setField(d: JourneyDraft, id: string, final: string, how: "chose" | "asked", o: { look?: Partial<SubtitleStyle> } = {}): JourneyDraft {
  const proposed = d.plan?.fields[id]?.value;
  const fields: Record<string, FieldState> = { ...d.fields, [id]: { final, how: proposed !== undefined && proposed === final ? "kept" : how } };
  const covers = fieldDef(id)?.covers;
  if (covers) {
    const look = o.look ?? (proposed === final ? (d.plan?.fields[id]?.data as Partial<SubtitleStyle> | undefined) : undefined);
    if (look) {
      const vals = lookFields(look);
      for (const cid of covers) {
        const cur = fields[cid];
        if (cur && cur.how !== "kept" && !cur.byLook) continue;
        const v = vals[cid];
        if (v === undefined) continue;
        const p = d.plan?.fields[cid]?.value;
        fields[cid] = p === v ? { final: v, how: "kept" } : { final: v, how, byLook: true };
      }
    }
  }
  return { ...d, fields, at: Date.now() };
}

// ------------------------------------------------------------------ the trail

export interface TrailStation {
  id: JourneyScreenId;
  state: "done" | "current" | "todo";
  why?: PlanField;
}

/** Is the step shown (7.1): it applies, it is on, and its review is yes (or it has none). */
export function stepShown(d: JourneyDraft, s: StepId): boolean {
  const ps = d.plan?.steps.find((x) => x.id === s);
  if (!ps?.applicable) return false;
  if (!yes(d, onField(s))) return false;
  return hasReview(s) ? value(d, reviewField(s)) !== "no" : true;
}

/** The stations in order (4.2): request, the shown steps with the script after text, the summary the build starts from, the result. */
export function stations(d: JourneyDraft): JourneyScreenId[] {
  if (!d.plan) return ["request", "review"];
  const out: JourneyScreenId[] = ["request"];
  const shown = STEP_ORDER.filter((s) => stepShown(d, s));
  if (shown.includes("text")) out.push("text");
  out.push("script");
  for (const s of shown) if (s !== "text") out.push(s);
  out.push("summary", "review");
  return out;
}

export function trail(d: JourneyDraft): TrailStation[] {
  const ids = stations(d);
  const screen = d.screen;
  let cur = ids.indexOf(screen);
  if (screen === "waiting") cur = 0.5;
  else if (screen === "building") cur = ids.length - 1.5;
  else if (cur < 0) cur = 0;
  return ids.map((id, i) => {
    // A station already opened stays reachable: going back to change one thing never means walking every step again.
    const seen = !!d.visited[id as StepId | "script" | "summary"];
    const state = i === cur ? "current" : i < cur || seen ? "done" : "todo";
    const st: TrailStation = { id, state };
    if (d.plan && (STEP_ORDER as readonly string[]).includes(id)) {
      const s = id as StepId;
      const rf = hasReview(s) ? d.plan.fields[reviewField(s)] : undefined;
      const of = d.plan.fields[onField(s)];
      const why = rf?.source && rf.source !== "default" ? rf : of;
      if (why?.source && why.source !== "default" && d.fields[why.id]?.how === "kept") st.why = why;
    }
    return st;
  });
}

export interface LeftOut {
  id: StepId;
  applicable: boolean;
  mode: "feature-off" | "auto";
  /** Why it was left out: the plan field's `because` (feature-off). */
  why?: string;
  /** Why it cannot be added. */
  reason?: ReasonCode;
}

/** The steps not shown, for the "+" menu (6.3). */
export function leftOut(d: JourneyDraft): LeftOut[] {
  if (!d.plan) return [];
  const out: LeftOut[] = [];
  for (const s of STEP_ORDER) {
    if (stepShown(d, s)) continue;
    const ps = d.plan.steps.find((x) => x.id === s);
    const mode = yes(d, onField(s)) ? "auto" : "feature-off";
    if (!ps?.applicable) out.push({ id: s, applicable: false, mode, ...(ps?.why ? { reason: ps.why } : {}) });
    else out.push({ id: s, applicable: true, mode, ...(mode === "feature-off" && d.plan.fields[onField(s)]?.because ? { why: d.plan.fields[onField(s)].because } : {}) });
  }
  return out;
}

export function addStep(d: JourneyDraft, s: StepId): JourneyDraft {
  let n = d;
  if (!yes(n, onField(s))) n = setField(n, onField(s), "yes", "chose");
  if (hasReview(s) && value(n, reviewField(s)) !== "yes") n = setField(n, reviewField(s), "yes", "chose");
  return n;
}

export function removeStep(d: JourneyDraft, s: StepId): JourneyDraft {
  return hasReview(s) ? setField(d, reviewField(s), "no", "chose") : setField(d, onField(s), "no", "chose");
}

// ------------------------------------------------------------------ the material and the text

/** Does code place the material (4.2)? Scope video on an empty project, or a stretch without a range; never a piece. */
export function placesMaterial(p: Project, d: JourneyDraft): boolean {
  if (d.plan?.scope === "piece") return false;
  if (d.request.scope === "stretch") return !d.request.range;
  return !p.clips.length;
}

/** The selected video and audio files with speech, placed in the order of `request.material` (4.2). */
export function placeMaterial(p: Project, d: JourneyDraft, sources: Sources, scripts: ScriptSources): Project {
  if (!placesMaterial(p, d)) return p;
  const types = new Map(p.assets.map((a) => [a.id, a.type]));
  const wanted = d.request.material.filter((id, i, all) => all.indexOf(id) === i && (types.get(id) === "video" || types.get(id) === "audio") && scripts.has(id));
  if (!wanted.length) return p;
  const rows = sourceRows(p, sources, new Set(scripts.keys()));
  const onTimeline = rows.filter((r) => r.onTimeline && r.checked);
  const add = wanted.filter((id) => !onTimeline.some((r) => r.assetId === id));
  if (!add.length) return p;
  const byId = new Map(rows.map((r) => [r.assetId, r]));
  const next: SourceRow[] = [...onTimeline];
  for (const id of add) {
    const r = byId.get(id);
    if (r) next.push({ ...r, checked: true });
  }
  for (const r of rows) if (!next.some((x) => x.assetId === r.assetId)) next.push(r);
  return applySources(p, sources, next, scripts);
}

/** The script doc the Text step shows: the material as placed, before this step's cuts; with a range, only its blocks. */
export function textDoc(p: Project, d: JourneyDraft, sources: Sources, scripts: ScriptSources): { base: Project; doc: ScriptDoc } {
  const base = placeMaterial(p, d, sources, scripts);
  const full = buildScript(base, sources, scripts);
  const r = d.request.scope === "stretch" ? d.request.range : undefined;
  if (!r) return { base, doc: full };
  const blocks = full.blocks
    .map((b) => ({ ...b, tokens: b.tokens.filter((k) => k.cut || (k.start >= r.start - EPS && k.end <= r.end + EPS)) }))
    .filter((b) => b.tokens.some((k) => !k.cut));
  return { base, doc: { ...full, blocks, tokens: blocks.flatMap((b) => b.tokens) } };
}

const speechKind = (k: ScriptToken) => k.kind === "word" || k.kind === "event";
const mid = (k: ScriptToken) => (k.srcStart + k.srcEnd) / 2;
type Range = { asset: string; from: number; to: number };

function beatRanges(script: DirectorScript | null): Range[] {
  return (script?.beats ?? []).filter((b) => b.type === "camera" && b.words).map((b) => ({ asset: b.words!.asset, from: b.words!.from, to: b.words!.to }));
}
const inside = (ranges: Range[], k: ScriptToken) => ranges.some((r) => r.asset === k.assetId && mid(k) >= r.from - EPS && mid(k) <= r.to + EPS);
const tokSeconds = (doc: ScriptDoc, keys: Iterable<string>) => {
  const set = new Set(keys);
  return doc.tokens.filter((k) => set.has(k.key)).reduce((s, k) => s + Math.max(0, k.end - k.start), 0);
};

/** Summary level (11): everything outside every beat's `words` is cut, one cut per run; plus the tight cuts inside the beats. */
export function summaryCuts(doc: ScriptDoc, script: DirectorScript | null, scripts: ScriptSources, pauseMin = PAUSE_CUT_DEFAULT): ReviewCut[] {
  const ranges = beatRanges(script);
  if (!ranges.length) return [];
  const out: ReviewCut[] = [];
  let run: string[] = [];
  let runAsset = "";
  const flush = () => {
    if (run.length) out.push({ id: `summary:${out.length + 1}`, kind: "fora", keys: run, seconds: tokSeconds(doc, run), confident: true, enabled: true });
    run = [];
  };
  for (const k of doc.tokens) {
    if (k.cut) continue;
    const out_ = !inside(ranges, k);
    if (!out_ || (run.length && k.assetId !== runAsset)) flush();
    if (out_) {
      run.push(k.key);
      runAsset = k.assetId;
    }
  }
  flush();
  const pos = new Map(doc.tokens.map((k, i) => [k.key, i]));
  const byKey = new Map(doc.tokens.map((k) => [k.key, k]));
  const within = reviewCuts(doc, scripts, { level: "tight", pauseMin }).filter((c) => c.keys.every((key) => byKey.has(key) && inside(ranges, byKey.get(key)!)));
  return [...out, ...within].sort((a, b) => (pos.get(a.keys[0]) ?? 0) - (pos.get(b.keys[0]) ?? 0));
}

/** The level's cuts with the draft's switches: `enabled` is "on" (11). */
export function draftCuts(d: JourneyDraft, doc: ScriptDoc, scripts: ScriptSources): ReviewCut[] {
  if (!yes(d, "text.on")) return [];
  const level = (value(d, "text.level") ?? "standard") as CutLevel;
  const pauseMin = Number(value(d, "text.pause") ?? PAUSE_CUT_DEFAULT) || PAUSE_CUT_DEFAULT;
  if (level === "manual") return [];
  const cuts = level === "summary" ? summaryCuts(doc, d.script, scripts, pauseMin) : reviewCuts(doc, scripts, { level, pauseMin });
  const keep = new Set(d.text.keep);
  // A summary's own cuts (what is outside its lines) are not "off topic" cuts: the kind's switch leaves them.
  return cuts.map((c) => ({ ...c, enabled: c.enabled && (c.id.startsWith("summary:") || kindOn(d, c.kind)) && !keep.has(c.id) }));
}

/** Is a kind of cut on? Its switch (`text.kinds`) and its field (`text.cut.*`, filled from the request or a habit). */
export function kindOn(d: JourneyDraft, kind: CutKind): boolean {
  const f = CUT_KIND_FIELD[kind as keyof typeof CUT_KIND_FIELD];
  return d.text.kinds[kind] ?? (f ? value(d, f) !== "no" : true);
}

/**
 * The caption look the fields give (lines, animation, capitals, position, colours, font),
 * whatever filled them: the request, a habit, a look picked. The build applies it over the
 * look the Captions screen keeps (`captions.style`), so an option asked in words holds even
 * when that screen is never opened. A custom animation needs its file: never from a field.
 */
export function fieldStyle(d: JourneyDraft, p: Pick<Project, "format">): Partial<SubtitleStyle> {
  const out: Partial<SubtitleStyle> = {};
  const v = (id: string) => value(d, id);
  const lines = v("captions.lines");
  if (lines === "one" || lines === "two" || lines === "word") out.lines = lines;
  const anim = v("captions.animation");
  if (anim && anim !== "custom") out.animation = anim as SubtitleStyle["animation"];
  const up = v("captions.uppercase");
  if (up === "yes" || up === "no") out.uppercase = up === "yes";
  const pos = v("captions.position") as keyof typeof CAPTION_POSITIONS | undefined;
  if (pos && CAPTION_POSITIONS[pos]) {
    // A caption placed by hand in that same band stays where it was put.
    const h = frameSize(p).height;
    const own = d.captions.style.y;
    if (!(typeof own === "number" && captionPosition(own / h) === pos)) out.y = Math.round(h * CAPTION_POSITIONS[pos]);
  }
  const color = v("captions.color");
  if (color && /^#[0-9A-Fa-f]{6}$/.test(color)) out.color = color.toUpperCase();
  const hl = v("captions.highlight");
  if (hl && /^#[0-9A-Fa-f]{6}$/.test(hl)) out.highlightColor = hl.toUpperCase();
  const font = v("captions.font");
  if (font) out.fontFamily = font;
  return out;
}

/** Every token key the draft cuts: the cuts that are on plus the hand cuts that still exist. */
export function cutKeys(d: JourneyDraft, doc: ScriptDoc, scripts: ScriptSources): Set<string> {
  const known = new Set(doc.tokens.map((k) => k.key));
  const keys = new Set<string>();
  for (const c of draftCuts(d, doc, scripts)) if (c.enabled) for (const k of c.keys) keys.add(k);
  if (yes(d, "text.on") || d.text.cut.length) for (const k of d.text.cut) if (known.has(k)) keys.add(k);
  return keys;
}

/** The token keys of a beat's speech (for removing a camera line, 12.2 control 11). */
export function beatKeys(b: ScriptBeat, doc: ScriptDoc): string[] {
  if (!b.words) return [];
  const r = [{ asset: b.words.asset, from: b.words.from, to: b.words.to }];
  return doc.tokens.filter((k) => !k.cut && inside(r, k)).map((k) => k.key);
}

/**
 * The script kept true to the Text step (7.3), in code. Never moves the lines that exist; a camera
 * line that names no words of a file with speech is replaced by that speech (its treatment kept).
 */
export function syncScriptToText(script: DirectorScript, doc: ScriptDoc, cuts: ReadonlySet<string>): { script: DirectorScript; removed: ScriptBeat[] } {
  const removed: ScriptBeat[] = [];
  const beats: ScriptBeat[] = [];
  const isCut = (k: ScriptToken) => k.cut || cuts.has(k.key);
  for (const b of script.beats) {
    if (b.type !== "camera" || !b.words) {
      beats.push(b);
      continue;
    }
    const r = [{ asset: b.words.asset, from: b.words.from, to: b.words.to }];
    const toks = doc.tokens.filter((k) => k.assetId === b.words!.asset && inside(r, k));
    if (!toks.length) {
      beats.push(b);
      continue;
    }
    const kept = toks.filter((k) => !isCut(k));
    const secs = kept.reduce((s, k) => s + Math.max(0, k.srcEnd - k.srcStart), 0);
    if (secs < 0.4) {
      removed.push(b);
      continue;
    }
    const says = kept
      .filter(speechKind)
      .map((k) => k.text)
      .filter(Boolean)
      .join(" ")
      .slice(0, 600);
    const nb: ScriptBeat = { ...b, seconds: round1(secs), ...(says ? { says } : {}) };
    beats.push(JSON.stringify(nb) === JSON.stringify(b) ? b : nb);
  }
  // Kept speech no line covers becomes a new line.
  const ranges = beatRanges({ ...script, beats });
  const runs: { asset: string; toks: ScriptToken[] }[] = [];
  let cur: { asset: string; toks: ScriptToken[] } | null = null;
  for (const k of doc.tokens) {
    const free = !isCut(k) && speechKind(k) && !inside(ranges, k);
    if (!free || (cur && cur.asset !== k.assetId)) {
      if (cur) runs.push(cur);
      cur = null;
    }
    if (free) {
      cur ??= { asset: k.assetId, toks: [] };
      cur.toks.push(k);
    } else if (k.kind === "pause" && !isCut(k) && cur) {
      /* a pause inside a run keeps it going */
    }
  }
  if (cur) runs.push(cur);
  /** The treatment of a camera line the speech of a file replaced, for every new line of that file. */
  const heldHow = new Map<string, string>();
  let nextId = Math.max(0, ...[...script.beats, ...beats].map((b) => Number(b.id.slice(1)) || 0)) + 1;
  for (const run of runs) {
    const from = run.toks[0].srcStart;
    const to = run.toks[run.toks.length - 1].srcEnd;
    if (to - from < 1.5 - EPS) continue;
    const words = run.toks.map((k) => k.text).filter(Boolean);
    const nb: ScriptBeat = {
      id: `b${nextId++}`,
      title: words.slice(0, 6).join(" ").slice(0, 60) || run.asset,
      seconds: round1(to - from),
      shows: run.asset,
      how: "",
      says: words.join(" ").slice(0, 600),
      uses: ["footage"],
      type: "camera",
      words: { asset: run.asset, from, to },
      basis: "material",
    };
    const how = heldHow.get(run.asset);
    if (how) nb.how = how;
    const same = beats.map((b, i) => ({ b, i })).filter(({ b }) => b.type === "camera" && b.words?.asset === run.asset);
    const before = same.filter(({ b }) => b.words!.to <= from + EPS).sort((a, b) => b.b.words!.to - a.b.words!.to)[0];
    if (before) beats.splice(before.i + 1, 0, nb);
    else if (same.length) beats.splice(same[0].i, 0, nb);
    else {
      // A camera line of this file that names no words ("the summary of the speech") stands for
      // its speech: the speech takes its place, with its treatment. Else the speech goes after
      // the last camera line, never after a closing line (an ending animation stays last).
      const holder = beats.findIndex((b) => b.type === "camera" && !b.words && (!b.source || b.source === run.asset));
      if (holder >= 0) {
        const h = beats[holder];
        if (h.how) heldHow.set(run.asset, (nb.how = h.how));
        beats.splice(holder, 1, nb);
      } else {
        const lastCamera = beats.map((b) => b.type).lastIndexOf("camera");
        beats.splice(lastCamera >= 0 ? lastCamera + 1 : beats.length > 1 ? beats.length - 1 : 0, 0, nb);
      }
    }
  }
  const changed = removed.length > 0 || beats.length !== script.beats.length || beats.some((b, i) => b !== script.beats[i]);
  if (!changed) return { script, removed };
  const seconds = script.layout === "sequence" ? sequenceSeconds(beats) : script.seconds;
  return { script: { ...script, beats, seconds }, removed };
}

// ------------------------------------------------------------------ the script's lines

/** The start time of each beat: the running sum for a sequence (its inserts at their own time), `start` for layers and single. */
export const beatStarts = (script: DirectorScript): number[] => lineStarts(script);

/**
 * The moment of its file that shows a line (thumbnails, the Framing step): inside its words, else
 * its share of the file among the lines of that file that name no words, so each line has a
 * picture of its own. By id, not by place: a line that is moved keeps its picture.
 */
export function beatMoment(script: DirectorScript | null, b: ScriptBeat, duration: number): number {
  if (b.words) return round2(b.words.from + Math.min(1, Math.max(0, b.words.to - b.words.from) / 2));
  const same = (script?.beats ?? []).filter((x) => x.source === b.source && !x.words && x.type === b.type).map((x) => x.id);
  if (!same.includes(b.id)) same.push(b.id);
  same.sort((x, y) => (Number(x.slice(1)) || 0) - (Number(y.slice(1)) || 0) || x.localeCompare(y));
  return round2((Math.max(0, duration) * (same.indexOf(b.id) + 0.5)) / same.length);
}

const fileOf = (b: ScriptBeat) => (b.type === "camera" ? (b.words?.asset ?? b.source) : undefined);

/** Puts the line `id` at position `to` (12.4). Unknown id or the same position: `d` itself. */
export function moveBeat(d: JourneyDraft, id: string, to: number): JourneyDraft {
  const s = d.script;
  if (!s) return d;
  const from = s.beats.findIndex((b) => b.id === id);
  const dest = Math.max(0, Math.min(s.beats.length - 1, Math.round(to)));
  if (from < 0 || from === dest) return d;
  const beats = [...s.beats];
  const [b] = beats.splice(from, 1);
  beats.splice(dest, 0, b);
  let next: ScriptBeat[] = beats;
  if (s.layout === "layers") {
    const starts = s.beats.map((x, i) => x.start ?? beatStarts(s)[i]).sort((a, c) => a - c);
    next = beats.map((x, i) => ({ ...x, start: starts[i] }));
  } else if (s.layout === "single") {
    let run = s.beats[0].start ?? 0;
    next = beats.map((x) => {
      const y = { ...x, start: round1(run) };
      run += x.seconds;
      return y;
    });
  }
  // An insert of a sequence moved by hand plays from the point of the order it was put at.
  if (s.layout === "sequence" && b.type === "overlay") next = beats.map((x, i) => (x === b ? { ...x, start: sequenceSeconds(beats.slice(0, i).filter((y) => y.type !== "overlay")) } : x));
  let material = d.request.material;
  if (s.layout === "sequence") {
    const order: string[] = [];
    for (const x of next) {
      const f = fileOf(x);
      if (f && !order.includes(f)) order.push(f);
    }
    material = [...order.filter((f) => material.includes(f)), ...material.filter((f) => !order.includes(f))];
  }
  return { ...d, script: { ...s, beats: next }, ordered: true, request: { ...d.request, material }, at: Date.now() };
}

/** Takes a line out (12.2 control 11); a camera line's speech becomes a cut. */
export function removeBeat(d: JourneyDraft, id: string, doc?: ScriptDoc): JourneyDraft {
  const s = d.script;
  const i = s?.beats.findIndex((b) => b.id === id) ?? -1;
  if (!s || i < 0) return d;
  const b = s.beats[i];
  const beats = s.beats.filter((x) => x.id !== id);
  const keys = b.type === "camera" && doc ? beatKeys(b, doc) : [];
  const cut = keys.length ? [...d.text.cut, ...keys.filter((k) => !d.text.cut.includes(k))] : d.text.cut;
  const seconds = s.layout === "sequence" ? sequenceSeconds(beats) : s.seconds;
  return {
    ...d,
    script: { ...s, beats, seconds },
    removedBeats: [...d.removedBeats.filter((x) => x.id !== id), b],
    removedAfter: { ...d.removedAfter, [id]: i > 0 ? s.beats[i - 1].id : null },
    text: { ...d.text, cut },
    at: Date.now(),
  };
}

/** Puts a removed line back under the line it was under (else at the end; layers and single stay sorted by start). */
export function restoreBeat(d: JourneyDraft, id: string, doc?: ScriptDoc): JourneyDraft {
  const s = d.script;
  const b = d.removedBeats.find((x) => x.id === id);
  if (!s || !b) return d;
  const beats = [...s.beats];
  if (s.layout === "sequence") {
    const after = d.removedAfter[id];
    const i = after === null ? -1 : after !== undefined ? beats.findIndex((x) => x.id === after) : -2;
    if (after === null) beats.unshift(b);
    else if (i >= 0) beats.splice(i + 1, 0, b);
    else beats.push(b);
  } else {
    beats.push(b);
    beats.sort((x, y) => (x.start ?? 0) - (y.start ?? 0));
  }
  const keys = new Set(b.type === "camera" && doc ? beatKeys(b, doc) : []);
  const removedAfter = { ...d.removedAfter };
  delete removedAfter[id];
  const seconds = s.layout === "sequence" ? sequenceSeconds(beats) : s.seconds;
  return {
    ...d,
    script: { ...s, beats, seconds },
    removedBeats: d.removedBeats.filter((x) => x.id !== id),
    removedAfter,
    text: { ...d.text, cut: d.text.cut.filter((k) => !keys.has(k)) },
    at: Date.now(),
  };
}

/** Can the lines be dragged (12.4)? With an assistant always; without, only when code applies the order of the files. */
export function canReorder(d: JourneyDraft, p: Project, assistant: boolean): boolean {
  if (assistant) return true;
  const s = d.script;
  if (!s || s.layout !== "sequence" || !placesMaterial(p, d)) return false;
  const files = s.beats.filter((b) => b.type === "camera").map(fileOf);
  return files.every((f) => !!f) && new Set(files).size === files.length;
}

// ------------------------------------------------------------------ the project the draft makes

export interface DraftSources {
  sources: Sources;
  scripts: ScriptSources;
}

/** What code applies at the build (5.4): material, fixes, caption breaks, the Text step's cuts, the look. No caption items. */
export function prebuild(p: Project, d: JourneyDraft, s: DraftSources): Project {
  const { base, doc } = textDoc(p, d, s.sources, s.scripts);
  let next = base;
  if (d.text.fixes.length) next = correctWords(next, doc, s.scripts, d.text.fixes);
  for (const [key, on] of d.captions.breaks) next = setCaptionBreak(next, doc, key, on);
  const keys = cutKeys(d, doc, s.scripts);
  if (keys.size) {
    next = deleteTokens(next, s.sources, doc, keys, s.scripts);
    if (yes(d, "text.jumpZoom")) next = applyJumpZoom(next, s.sources);
  }
  const look = yes(d, "captions.on") || p.subtitles.items.length ? { ...d.captions.style, ...fieldStyle(d, p) } : {};
  if (Object.keys(look).length) next = { ...next, subtitles: { ...next.subtitles, style: { ...next.subtitles.style, ...look } } };
  return next;
}

/** The project the preview shows while the person decides (4.2). `captions` makes the captions on the fly (the Captions screen only). */
export function draftProject(p: Project, d: JourneyDraft, s: DraftSources, o: { captions?: (q: Project) => Project } = {}): Project {
  const next = prebuild(p, d, s);
  return o.captions ? o.captions(next) : next;
}

// ------------------------------------------------------------------ "Edit the text" (11.5)

/** A stretch of one file's speech by its source times: stays true while clips split and keys change. */
export interface SourceRange {
  asset: string;
  from: number;
  to: number;
}

/** The project the Text editor opens on from the journey: the material placed, the word fixes and caption breaks applied; nothing cut. */
export function editorBase(p: Project, d: JourneyDraft, s: DraftSources): Project {
  const { base, doc } = textDoc(p, d, s.sources, s.scripts);
  let next = base;
  if (d.text.fixes.length) next = correctWords(next, doc, s.scripts, d.text.fixes);
  for (const [key, on] of d.captions.breaks) next = setCaptionBreak(next, doc, key, on);
  return next;
}

/** The words struck by hand in the Text step, as runs of source time (one per stretch of one file). */
export function handRanges(d: JourneyDraft, doc: ScriptDoc): SourceRange[] {
  const hand = new Set(d.text.cut);
  const out: SourceRange[] = [];
  let cur: SourceRange | null = null;
  for (const k of doc.tokens) {
    const on = hand.has(k.key) && !k.cut;
    if (!on || (cur && (cur.asset !== k.assetId || k.srcStart < cur.to - EPS))) {
      if (cur) out.push(cur);
      cur = null;
    }
    if (!on) continue;
    if (cur) cur.to = Math.max(cur.to, k.srcEnd);
    else cur = { asset: k.assetId, from: k.srcStart, to: k.srcEnd };
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * The journey's cuts as the Text editor's proposals, on the doc as it is now: the level's cuts
 * with the Text step's switches (`draftCuts`), and the words struck by hand (`hand`, from
 * `handRanges`). Built again after every edit there: the keys follow the clips, the ids stay
 * (but a pause's, which is the editor's own and follows its clip).
 */
export function editorProposals(d: JourneyDraft, doc: ScriptDoc, scripts: ScriptSources, hand: readonly SourceRange[]): ReviewCut[] {
  const byKey = new Map(doc.tokens.map((k) => [k.key, k]));
  // A summary's cuts are numbered in order: by where they start in the file, so a run removed there does not renumber the rest.
  // (A pause keeps the editor's own id, by clip, so its switch and the editor's are one.)
  const cuts = draftCuts(d, doc, scripts).map((c) => {
    const k = c.id.startsWith("summary:") ? byKey.get(c.keys[0]) : undefined;
    return k ? { ...c, id: `summary:${k.assetId}:${Math.round(k.srcStart * 1000)}` } : c;
  });
  for (const r of hand) {
    const keys = doc.tokens.filter((k) => !k.cut && k.assetId === r.asset && mid(k) >= r.from - EPS && mid(k) <= r.to + EPS).map((k) => k.key);
    if (keys.length) cuts.push({ id: `hand:${r.asset}:${Math.round(r.from * 1000)}`, kind: "fora", keys, seconds: tokSeconds(doc, keys), confident: true, enabled: true });
  }
  const pos = new Map(doc.tokens.map((k, i) => [k.key, i]));
  return cuts.sort((a, b) => (pos.get(a.keys[0]) ?? 0) - (pos.get(b.keys[0]) ?? 0));
}

/**
 * Back from the Text editor (11.5): what was struck there is on the timeline, so the step
 * starts again from the edited text: no cut of its own, the level "by hand" (a level picked
 * again proposes cuts over the edited text), the script's lines in the text's new order.
 * `baseKey`: the project's content key now (the plan is not stale for it).
 */
export function afterTextEditor(d: JourneyDraft, doc: ScriptDoc, baseKey: string): JourneyDraft {
  const n0 = setField(d, "text.level", "manual", "chose");
  const n: JourneyDraft = { ...n0, baseKey, text: { ...n0.text, cut: [], keep: [], kinds: {}, fixes: [], edited: true }, captions: { ...n0.captions, breaks: [] } };
  const s = n.script;
  if (!s) return n;
  // The camera lines go in the order their speech now plays; the other lines keep their places.
  const pos = new Map(doc.tokens.map((k, i) => [k.key, i]));
  const at = (b: ScriptBeat): number | undefined => {
    if (b.type !== "camera" || !b.words) return undefined;
    const r = [{ asset: b.words.asset, from: b.words.from, to: b.words.to }];
    const toks = doc.tokens.filter((k) => !k.cut && k.assetId === b.words!.asset && inside(r, k));
    return toks.length ? Math.min(...toks.map((k) => pos.get(k.key)!)) : undefined;
  };
  const placed = s.beats.map((b, i) => ({ b, i, at: at(b) })).filter((x) => x.at !== undefined);
  const sorted = [...placed].sort((a, b) => a.at! - b.at!);
  const beats = [...s.beats];
  placed.forEach((x, j) => (beats[x.i] = sorted[j].b));
  const moved = beats.some((b, i) => b !== s.beats[i]);
  const r = syncScriptToText(moved ? { ...s, beats } : s, doc, new Set());
  const removedAfter = { ...n.removedAfter };
  for (const b of r.removed) {
    const i = beats.findIndex((x) => x.id === b.id);
    removedAfter[b.id] = i > 0 ? beats[i - 1].id : null;
  }
  return {
    ...n,
    script: r.script,
    removedBeats: [...n.removedBeats.filter((x) => !r.removed.some((y) => y.id === x.id)), ...r.removed],
    removedAfter,
    ...(moved && s.layout === "sequence" ? { ordered: true as const } : {}),
  };
}

// ------------------------------------------------------------------ the build

/** What the build sends (AI plan 9.9). */
export function draftFinals(d: JourneyDraft): { fields: FinalField[]; steps: { id: StepId; on: boolean; visited: boolean }[] } {
  const fields = Object.entries(d.fields).map(([id, f]) => ({ id, final: f.final, how: f.how }));
  const steps = (d.plan?.steps ?? []).map((s) => ({ id: s.id, on: s.applicable && yes(d, onField(s.id)), visited: !!d.visited[s.id] }));
  return { fields, steps };
}

/** The content key of what the timeline holds: a file only added to the library changes nothing the plan was made from. */
export function timelineKey(p: Project): string {
  const used = new Set(p.clips.map((c) => c.asset));
  return contentKey({ ...p, assets: p.assets.filter((a) => used.has(a.id)) });
}

/**
 * The timeline changed under the plan (6.8). Never once a build started: what it changed is the
 * plan itself applied, and what the person changes after it is theirs ("Undo all" asks first).
 */
export function stale(d: JourneyDraft, p: Project): boolean {
  if (d.baseKey === null || d.request.scope !== "video" || d.build) return false;
  // The whole project's key too: a draft kept from before the timeline had a key of its own.
  return timelineKey(p) !== d.baseKey && contentKey(p) !== d.baseKey;
}

/** The text and token keys of the draft that still exist in a new doc (11, "proposes again"). */
export function keepKnownKeys(d: JourneyDraft, doc: ScriptDoc): JourneyDraft {
  const known = new Set(doc.tokens.map((k) => k.key));
  const cut = d.text.cut.filter((k) => known.has(k));
  const fixes = d.text.fixes.filter(([k]) => known.has(k));
  const breaks = d.captions.breaks.filter(([k]) => known.has(k));
  if (cut.length === d.text.cut.length && fixes.length === d.text.fixes.length && breaks.length === d.captions.breaks.length) return d;
  return { ...d, text: { ...d.text, cut, fixes }, captions: { ...d.captions, breaks } };
}

/** The draft as it is written to localStorage: alternatives dropped (4.3). */
export function storable(d: JourneyDraft): JourneyDraft {
  if (!d.plan) return d;
  const fields: Record<string, PlanField> = {};
  for (const [id, f] of Object.entries(d.plan.fields)) {
    const { alternatives: _a, ...rest } = f;
    fields[id] = rest;
  }
  return { ...d, plan: { ...d.plan, fields } };
}

/** The length the person wants, in seconds: the Text step's target, else the duration bucket's top; undefined: none. */
export function targetSeconds(d: JourneyDraft): number | undefined {
  const raw = value(d, "text.target");
  const own = Number(raw);
  if (raw !== undefined && Number.isFinite(own)) return own > 0 ? Math.round(own) : undefined;
  const b = value(d, "duration");
  const top: Record<string, number> = { "≤30": 30, "31-60": 60, "61-90": 90, "91-180": 180 };
  return b && top[b] ? top[b] : undefined;
}

/** "Summary · up to n s" (11, control 5): the target, else the script's length rounded up to 15. */
export function summaryTarget(d: JourneyDraft): number {
  return targetSeconds(d) ?? Math.max(15, Math.ceil((d.script?.seconds ?? 15) / 15) * 15);
}

/**
 * The instruction a summary sends to the planner (never empty: the revise route refuses an empty one).
 * In the app's language: it is written in the conversation as what the person asked, and
 * `readRequest` reads its level and target in any of the four.
 */
export function summaryInstruction(d: JourneyDraft): string {
  return t("journey.text.summaryAsk", { n: summaryTarget(d) });
}


// ------------------------------------------------------------------ the Text step's translation (11.4)

/** One phrase of the speech: what is translated as one piece. */
export interface TextPhrase {
  /** The key of its first word (stable while the material does not change). */
  key: string;
  keys: string[];
  assetId: string;
  /** Timeline time of its first word. */
  start: number;
  /** Its words as the person sees them (with the fixes). */
  text: string;
}

export interface TextTranslation {
  /** BCP 47 ("pt-BR", "es"). */
  language: string;
  /** Per phrase key: the text it was translated from (a phrase whose words changed is translated again) and the translation; `fixed`: written by the person. */
  phrases: Record<string, { from: string; text: string; fixed?: true }>;
}

const PHRASE_END = /[.?!…;:]["'”’)\]]*$/;
const PHRASE_SOFT = /[,]["'”’)\]]*$/;
/** A pause at least this long ends a phrase (seconds). */
export const PHRASE_PAUSE = 0.7;
const PHRASE_WORDS = 14;
const PHRASE_MAX = 22;

/**
 * The speech of `doc` in phrases: a phrase ends at a sentence's end, at a pause of
 * `PHRASE_PAUSE` or more, at a new file, or near `PHRASE_WORDS` words (at a comma when it
 * can, never past `PHRASE_MAX`). Cut tokens (`cut`) are not speech of the edit and are skipped.
 */
export function textPhrases(doc: ScriptDoc, fixes: ReadonlyMap<string, string> = new Map()): TextPhrase[] {
  const out: TextPhrase[] = [];
  let cur: { keys: string[]; words: string[]; assetId: string; start: number } | null = null;
  const flush = () => {
    if (cur?.keys.length) out.push({ key: cur.keys[0], keys: cur.keys, assetId: cur.assetId, start: cur.start, text: cur.words.join(" ") });
    cur = null;
  };
  for (const k of doc.tokens) {
    if (k.cut) continue;
    if (k.kind === "pause") {
      if (k.srcEnd - k.srcStart >= PHRASE_PAUSE) flush();
      continue;
    }
    if (k.kind !== "word") continue;
    const text = (fixes.get(k.key) ?? k.text).trim();
    if (!text) continue;
    if (cur && cur.assetId !== k.assetId) flush();
    if (!cur) cur = { keys: [], words: [], assetId: k.assetId, start: k.start };
    cur.keys.push(k.key);
    cur.words.push(text);
    const n = cur.words.length;
    if (PHRASE_END.test(text) || n >= PHRASE_MAX || (n >= PHRASE_WORDS && PHRASE_SOFT.test(text))) flush();
  }
  flush();
  return out;
}

/** The phrases still to translate into `t.language`: never translated, or their words changed since. */
export function untranslated(phrases: TextPhrase[], t: TextTranslation | undefined): TextPhrase[] {
  return phrases.filter((p) => {
    const e = t?.phrases[p.key];
    return !e || (!e.fixed && e.from !== p.text);
  });
}

/** Keeps the translations of `texts` (one per phrase of `phrases`, same order) in the draft. */
export function withTranslation(d: JourneyDraft, language: string, phrases: TextPhrase[], texts: string[]): JourneyDraft {
  const prev = d.text.translation?.language === language ? d.text.translation.phrases : {};
  const next = { ...prev };
  phrases.forEach((p, i) => {
    const text = (texts[i] ?? "").trim();
    if (text && !prev[p.key]?.fixed) next[p.key] = { from: p.text, text };
  });
  return { ...d, text: { ...d.text, translation: { language, phrases: next } }, at: Date.now() };
}

/** The person's own translation of one phrase (empty: back to the machine's, translated again). */
export function fixTranslation(d: JourneyDraft, p: TextPhrase, text: string): JourneyDraft {
  const tr = d.text.translation;
  if (!tr) return d;
  const phrases = { ...tr.phrases };
  const v = text.trim();
  if (v) phrases[p.key] = { from: p.text, text: v, fixed: true };
  else delete phrases[p.key];
  return { ...d, text: { ...d.text, translation: { ...tr, phrases } }, at: Date.now() };
}

/**
 * The translation the build carries (`BuildDecisions.captions.translation`): the phrases with
 * at least one word not cut by the draft, said → translated, in the order spoken. Undefined
 * when the captions are not translated or nothing is translated into their language.
 */
export function buildTranslation(d: JourneyDraft, phrases: TextPhrase[], cuts: ReadonlySet<string>): { language: string; lines: { said: string; text: string }[] } | undefined {
  const lang = value(d, "captions.language");
  const tr = d.text.translation;
  if (!lang || lang === "spoken" || !tr || tr.language !== lang) return undefined;
  const lines: { said: string; text: string }[] = [];
  for (const p of phrases) {
    if (p.keys.every((k) => cuts.has(k))) continue;
    const e = tr.phrases[p.key];
    if (e) lines.push({ said: p.text, text: e.text });
  }
  return lines.length ? { language: lang, lines } : undefined;
}
