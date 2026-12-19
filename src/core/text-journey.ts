/**
 * Pure logic of the Text workspace's journey (docs/TEXT-JOURNEY.md, section 6.1):
 * which files go into the edit and in which order (Sources), the cuts each level
 * proposes and their review, "hide the jumps" (alternating zoom) and the per-step
 * suggestions of the AI pass. No Node imports: it runs in the browser.
 *
 * Every edit returns a new project (or `p` itself when nothing changes) and is
 * meant to be applied as ONE `store.apply` (one undo per decision).
 */
import { clipSpeed, type Clip, type Project } from "../schema/project.js";
import { addClip, addTrack, lengthOf, nextId, reversedOf, syncLinked, type Sources } from "./edit.js";
import { buildScript, cutSource, deleteTokens, insertSegments, moveStretch, suggestedCuts, type ScriptDoc, type ScriptSource, type ScriptSources, type ScriptToken } from "./script.js";
import { clipGrid, refineByWords } from "./cut-refine.js";
import { DEFAULT_PAD, type StepSuggestion } from "./transcript.js";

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
/** Zoom factor of "Hide the cuts". */
export const JUMP_ZOOM = 1.08;

/** The screens of Text mode (6.6). Shared by the shell (web/src/ui/text-mode.ts) and the chat context (src/server/types.ts). */
export type TextScreenId = "sources" | "passages" | "transcribing" | "cuts" | "finding" | "captions" | "editor";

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
  /**
   * Whether the row started checked when `sourceRows` built it (W1, spec 9.2). An
   * untranscribed audio-only file on the timeline (a music bed) starts unchecked, and
   * `applySources` never removes a row that started unchecked. Left out, it is worked
   * out from the row itself (`kind` and `transcribed`).
   */
  startChecked?: boolean;
}
/**
 * The rows of the Sources step (S1): the files with a speech clip on the timeline first,
 * checked, in the order of their first clip; then the other video and audio files in
 * library order, unchecked. An audio-only file without a transcript is never checked at
 * the start, even when it is on the timeline (W1: most often a music bed); the person
 * checks it when it is narration. Automatic uses the same rows (it transcribes the
 * checked ones only).
 */
export function sourceRows(p: Project, sources: Sources, transcribed: Set<string>): SourceRow[] {
  const aside = new Set(p.assets.filter((a) => a.type === "audio" && !transcribed.has(a.id)).map((a) => a.id));
  const on = speechOrder(p, sources, aside);
  const all = aside.size ? speechOrder(p, sources) : on;
  const rows: SourceRow[] = [];
  const row = (assetId: string, checked: boolean, onTimeline: boolean): SourceRow => {
    const a = p.assets.find((x) => x.id === assetId)!;
    const info = sourceInfo(sources, assetId);
    return {
      assetId,
      checked,
      onTimeline,
      transcribed: transcribed.has(assetId),
      hasAudio: hasAudio(sources, assetId),
      kind: a.type === "audio" ? "audio" : "video",
      duration: info?.duration ?? 0,
      movable: onTimeline ? (checked ? on : all).movable.has(assetId) : true,
      startChecked: checked,
    };
  };
  for (const id of on.order) rows.push(row(id, true, true));
  for (const a of p.assets) if ((a.type === "video" || a.type === "audio") && !on.stretch.has(a.id)) rows.push(row(a.id, false, all.stretch.has(a.id)));
  return rows;
}

/** Whether a draft row started checked (W1): its own mark, else worked out as `sourceRows` does. */
function startedChecked(r: SourceRow): boolean {
  return r.startChecked ?? !(r.kind === "audio" && !r.transcribed);
}

/** The Sources step as one edit (S1 rules). Returns `p` itself when the draft equals the timeline. */
export function applySources(p: Project, sources: Sources, rows: SourceRow[], scripts?: ScriptSources): Project {
  const known = new Set(p.assets.filter((a) => a.type === "video" || a.type === "audio").map((a) => a.id));
  const seen = new Set<string>();
  const draft = rows.filter((r) => {
    if (!known.has(r.assetId) || seen.has(r.assetId)) return false;
    seen.add(r.assetId);
    return true;
  });
  const picksOf = (r: SourceRow) => mergeRanges(r.picks ?? [], durationOf(sources, r.assetId));
  // A file of the timeline whose row started unchecked and still is (a music bed, W1) is
  // not a source: it is never removed and lies in the stretches like b-roll does.
  const aside = new Set(draft.filter((r) => !r.checked && !startedChecked(r)).map((r) => r.assetId));
  const now = speechOrder(p, sources, aside);
  const checked = draft.filter((r) => r.checked && (now.stretch.has(r.assetId) || hasAudio(sources, r.assetId)));
  const checkedIds = new Set(checked.map((r) => r.assetId));
  // Nothing checked or unchecked, the same order, no passages: nothing to apply.
  const same =
    checked.length === now.order.length && checked.every((r, i) => r.assetId === now.order[i] && !(r.picks && r.picks.length));
  if (same) return p;

  let next = p;
  const step = (fn: (q: Project) => Project) => {
    const q = fn(next);
    if (q !== next) next = syncLinked(next, q);
  };
  // 1. Unchecked files on the timeline: their speech clips go, and the gap closes on every track.
  for (const id of now.order) {
    if (checkedIds.has(id)) continue;
    step((q) => removeSpeech(q, sources, id));
  }
  // 2. Passages of a file already on the timeline: everything else of that file goes.
  for (const r of checked) {
    if (!now.stretch.has(r.assetId) || !r.picks?.length) continue;
    step((q) => keepOnly(q, sources, r.assetId, picksOf(r), scripts?.get(r.assetId)));
  }
  // 3. Files whose place in the list changed move, with what lies inside their stretch.
  const wanted = checked.filter((r) => now.stretch.has(r.assetId)).map((r) => r.assetId);
  for (let guard = 0; guard <= wanted.length; guard++) {
    const cur = speechOrder(next, sources, aside);
    const movable = (id: string) => cur.movable.has(id) && cur.stretch.has(id);
    const want = wanted.filter(movable);
    const have = cur.order.filter((id) => want.includes(id));
    const i = want.findIndex((id, k) => have[k] !== id);
    if (i < 0) break;
    const s = cur.stretch.get(want[i])!;
    const target = cur.stretch.get(have[i])!;
    step((q) => moveStretch(q, sources, s.a, s.b, target.a, s.clips.map((c) => c.id)));
    if (speechOrder(next, sources, aside).order.join("\n") === cur.order.join("\n")) break; // could not move: leave it
  }
  // 4. Checked files not on the timeline: inserted right before the next checked file that is there, or at the end.
  checked.forEach((r, i) => {
    if (now.stretch.has(r.assetId)) return;
    const len = durationOf(sources, r.assetId);
    if (!(len > EPS)) return;
    const segs = r.picks?.length ? picksOf(r) : [{ from: 0, to: len }];
    if (!segs.length) return;
    const after = checked.slice(i + 1).find((x) => now.stretch.has(x.assetId));
    step((q) => insertFile(q, sources, r.assetId, segs, after?.assetId, !!r.picks?.length, aside));
  });
  return next;
}

/** A script doc of one whole file, as if it were alone on the timeline (S1b). */
export function assetDoc(p: Project, sources: Sources, scripts: ScriptSources, assetId: string): ScriptDoc {
  const s = scripts.get(assetId);
  const asset = p.assets.find((a) => a.id === assetId);
  if (!s || !asset) return { blocks: [], tokens: [], untranscribed: [] };
  const words = s.transcript.words;
  const end = Math.max(durationOf(sources, assetId), s.transcript.duration || 0, words.length ? words[words.length - 1].end : 0);
  const clip: Clip = {
    id: assetId,
    asset: assetId,
    track: "t",
    start: 0,
    in: 0,
    out: end,
    transform: { fit: "contain", scale: 1, rotation: 0, opacity: 1 },
    audio: { volume: 1, muted: false },
  };
  const alone: Project = {
    ...p,
    assets: [asset],
    tracks: [{ id: "t", name: "t", hidden: false, muted: false, locked: false }],
    clips: [clip],
    subtitles: { ...p.subtitles, items: [] },
  };
  // Its length comes from the clip itself, whatever the sources know.
  return buildScript(alone, new Map([[assetId, { kind: asset.type === "audio" ? "audio" : "video", duration: end, width: 0, height: 0, hasAudio: true }]]), new Map([[assetId, s]]));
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
export function reviewCuts(
  doc: ScriptDoc,
  scripts: ScriptSources,
  o: {
    level: Exclude<CutLevel, "manual">;
    pauseMin: number;
    /** Summary level: the summary job's answer (6.4), script indices (`doc.tokens`) to remove. They replace the analysis' off-topic cuts. */
    summary?: { from: number; to: number; note?: string }[];
  },
): ReviewCut[] {
  const kinds = new Set(LEVEL_KINDS[o.level]);
  const pos = new Map(doc.tokens.map((k, i) => [k.key, i]));
  const out: ReviewCut[] = [];
  const add = (c: Omit<ReviewCut, "seconds" | "enabled">, enabled?: boolean) => {
    if (!c.keys.length) return;
    out.push({ ...c, seconds: cutsSeconds(doc, c.keys), enabled: enabled ?? (kinds.has(c.kind) && c.confident) });
  };
  for (const k of doc.tokens) {
    if (k.cut || k.kind !== "pause" || k.end - k.start < o.pauseMin - EPS) continue;
    add({ id: `pause:${k.key}`, kind: "pausa", keys: [k.key], confident: true });
  }
  const summary = o.level === "summary" && o.summary ? summaryKeys(doc, o.summary) : null;
  for (const { cut, keys } of suggestedCuts(doc, scripts, { all: true })) {
    const kind = cutKind(cut.reason);
    if (summary && kind === "fora") continue;
    const note = cut.note ? { note: cut.note } : {};
    add({ id: `${doc.tokens[pos.get(keys[0])!]?.assetId ?? ""}:${cut.id}`, kind, keys, confident: cut.enabled, ...note });
  }
  if (summary) {
    summary.forEach((r, i) => add({ id: `summary:${i + 1}`, kind: "fora", keys: r.keys, confident: true, ...(r.note ? { note: r.note } : {}) }, true));
    // What the summary already removes is not proposed twice.
    const covered = new Set(summary.flatMap((r) => r.keys));
    for (let i = out.length - 1; i >= 0; i--) if (!out[i].id.startsWith("summary:") && out[i].keys.every((k) => covered.has(k))) out.splice(i, 1);
  }
  return out.sort((a, b) => (pos.get(a.keys[0]) ?? 0) - (pos.get(b.keys[0]) ?? 0));
}

/** Seconds of the edit the enabled cuts remove together (the review's "10:52 → 7:45"). */
export function reviewSavings(doc: ScriptDoc, cuts: ReviewCut[]): number {
  return cutsSeconds(doc, cuts.filter((c) => c.enabled).flatMap((c) => c.keys));
}

export function levelSavings(doc: ScriptDoc, scripts: ScriptSources, level: Exclude<CutLevel, "manual">, pauseMin: number): number {
  return reviewSavings(doc, reviewCuts(doc, scripts, { level, pauseMin }));
}

export function recommendLevel(doc: ScriptDoc, scripts: ScriptSources, pauseMin: number): { level: "light" | "standard" | "tight"; why: { kind: CutKind; count: number }[] } {
  const cuts = reviewCuts(doc, scripts, { level: "tight", pauseMin }).filter((c) => c.confident);
  const count = (k: CutKind) => cuts.filter((c) => c.kind === k).length;
  const fora = cutsSeconds(doc, cuts.filter((c) => c.kind === "fora").flatMap((c) => c.keys));
  const speech = playedSpeech(doc);
  const level = speech > 0 && fora >= 0.08 * speech - EPS && count("fora") ? "tight" : count("repeticao") || count("erro") ? "standard" : "light";
  const why = LEVEL_KINDS[level].map((kind) => ({ kind, count: count(kind) })).filter((w) => w.count > 0);
  return { level, why };
}

/** Applies the enabled cuts (and the zoom) as one edit. `scripts`: with envelopes, the cuts land where it is quiet. */
export function applyReview(p: Project, sources: Sources, doc: ScriptDoc, cuts: ReviewCut[], o: { jumpZoom: boolean }, scripts?: ScriptSources): Project {
  const keys = new Set(cuts.filter((c) => c.enabled).flatMap((c) => c.keys));
  const cut = keys.size ? deleteTokens(p, sources, doc, keys, scripts) : p;
  return o.jumpZoom ? applyJumpZoom(cut, sources) : cut;
}

/**
 * "Hide the cuts": walking each track's speech clips in timeline order, a flag
 * toggles at every jump (two touching clips of the same file, the second starting
 * later in the file than the first ended: a cut made by text) and goes back off
 * where a run of jumps ends; the clips with the flag on are zoomed by `JUMP_ZOOM`
 * (`transform.scale` × factor, `autoZoom` = factor). Removes an earlier zoom first,
 * so it can run again after more cuts. Clips with scale keyframes are left alone.
 */
export function applyJumpZoom(p: Project, sources: Sources): Project {
  const base = removeJumpZoom(p);
  const work = base === p ? structuredClone(p) : base;
  const fps = work.format.fps;
  const tracks = new Map(work.tracks.map((tr) => [tr.id, tr]));
  const speech = work.clips.filter((c) => isSpeech(work, sources, c, tracks));
  const byTrack = new Map<string, Clip[]>();
  for (const c of speech) byTrack.set(c.track, [...(byTrack.get(c.track) ?? []), c]);
  for (const list of byTrack.values()) {
    list.sort((a, b) => a.start - b.start);
    let on = false;
    list.forEach((c, i) => {
      const prev = list[i - 1];
      const jump =
        !!prev &&
        prev.asset === c.asset &&
        Math.abs(prev.start + lengthOf(prev, sources, work.assets) - c.start) < 0.5 / fps + EPS &&
        c.in > prev.in + lengthOf(prev, sources, work.assets) * clipSpeed(prev) + EPS;
      on = jump ? !on : false;
      if (!on || c.keyframes?.scale || work.assets.find((a) => a.id === c.asset)?.type !== "video") return;
      c.transform.scale = round(c.transform.scale * JUMP_ZOOM);
      c.autoZoom = JUMP_ZOOM;
    });
  }
  // The same zoom as before (run again with no new cut): nothing changes.
  const same = work.clips.length === p.clips.length && work.clips.every((c, i) => c.transform.scale === p.clips[i].transform.scale && c.autoZoom === p.clips[i].autoZoom);
  return same ? p : work;
}

/** Takes the zoom of "Hide the cuts" away: `transform.scale` ÷ `autoZoom`, and the marker goes. */
export function removeJumpZoom(p: Project): Project {
  if (!p.clips.some((c) => c.autoZoom !== undefined)) return p;
  const next = structuredClone(p);
  for (const c of next.clips) {
    if (c.autoZoom === undefined) continue;
    // Zoom keyframes came later (applyJumpZoom never zooms such a clip): they hold the person's zoom.
    if (!c.keyframes?.scale?.length) c.transform.scale = round(c.transform.scale / c.autoZoom);
    delete c.autoZoom;
  }
  return next;
}

/** The chips of one step: AI suggestions of every file (in file order, no repeats), at most `max`. */
export function stepSuggestions(scripts: ScriptSources, step: StepSuggestion["step"], max = 3): StepSuggestion[] {
  const out: StepSuggestion[] = [];
  const titles = new Set<string>();
  for (const [assetId, s] of scripts) {
    for (const g of s.analysis?.suggestions ?? []) {
      if (out.length >= max) return out;
      if (g.step !== step || !g.title?.trim() || !g.prompt?.trim()) continue;
      const key = fold(g.title);
      if (titles.has(key)) continue;
      titles.add(key);
      out.push({ ...g, id: `${assetId}:${g.id}` });
    }
  }
  return out;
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
  /** "Hide the cuts" (S2). */
  jumpZoom: boolean;
  /** The review's cuts with their enabled state (S2c); null = not built yet. */
  review: ReviewCut[] | null;
  /** What the journey added in this visit of Text mode (the E4 toast); reset on every entry. */
  added: { cuts: number; captions: number; jumpZoom: boolean };
  /** The caption look (S3) was shown in this session: "Finish" leaves at once (else it shows it first). */
  styleSeen?: boolean;
}

/** A fresh journey state (before the first step). */
export function newJourney(o: { pauseMin?: number; jumpZoom?: boolean; targetSeconds?: number } = {}): JourneyState {
  return {
    screen: null,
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

// ---------------------------------------------------------------- helpers

const EPS = 1e-6;
const PAD = DEFAULT_PAD;
const round = (x: number) => Math.round(x * 1e6) / 1e6;

/** Case and accents ignored (repeated suggestion titles). */
const fold = (x: string) =>
  x
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

function sourceInfo(sources: Sources, id: string) {
  return sources instanceof Map ? sources.get(id) : sources[id];
}
function hasAudio(sources: Sources, id: string): boolean {
  const s = sourceInfo(sources, id);
  return !s || s.kind === "audio" || s.hasAudio !== false;
}
function durationOf(sources: Sources, id: string): number {
  return sourceInfo(sources, id)?.duration ?? 0;
}

/** A speech clip (the glossary's): from a video or audio file with sound, audible, on a track that is not muted. */
function isSpeech(p: Project, sources: Sources, c: Clip, tracks: Map<string, Project["tracks"][number]>): boolean {
  const a = p.assets.find((x) => x.id === c.asset);
  const tr = tracks.get(c.track);
  // A reversed clip's speech plays backwards: it is not speech the text can cut.
  return !!a && (a.type === "video" || a.type === "audio") && !!tr && !tr.muted && !c.audio.muted && !reversedOf(c, p.assets) && hasAudio(sources, a.id) && lengthOf(c, sources, p.assets) > EPS;
}

interface Stretch {
  a: number;
  b: number;
  /** The file's speech clips, in timeline order. */
  clips: Clip[];
}

/**
 * The files of the timeline's speech clips, in the order of their first clip (the
 * same order as the script), with the stretch each one covers. A file is movable when
 * it sits in one continuous stretch: no speech clip of another file starts inside it.
 * The files of `aside` are not sources here (a music bed, W1): left out like b-roll.
 */
function speechOrder(p: Project, sources: Sources, aside?: Set<string>): { order: string[]; stretch: Map<string, Stretch>; movable: Set<string> } {
  const tracks = new Map(p.tracks.map((tr) => [tr.id, tr]));
  const idx = new Map(p.tracks.map((tr, i) => [tr.id, i]));
  const clips = p.clips
    .filter((c) => !aside?.has(c.asset) && isSpeech(p, sources, c, tracks))
    .sort((a, b) => a.start - b.start || idx.get(b.track)! - idx.get(a.track)!);
  const order: string[] = [];
  const stretch = new Map<string, Stretch>();
  for (const c of clips) {
    const end = c.start + lengthOf(c, sources, p.assets);
    const s = stretch.get(c.asset);
    if (!s) {
      order.push(c.asset);
      stretch.set(c.asset, { a: c.start, b: end, clips: [c] });
    } else {
      s.b = Math.max(s.b, end);
      s.clips.push(c);
    }
  }
  const movable = new Set(order.filter((id) => {
    const s = stretch.get(id)!;
    return !clips.some((c) => c.asset !== id && c.start > s.a + EPS && c.start < s.b - EPS);
  }));
  return { order, stretch, movable };
}

/** Source ranges sorted, clamped to the file and merged. */
function mergeRanges(list: { from: number; to: number }[], len: number): { from: number; to: number }[] {
  const max = len > 0 ? len : Infinity;
  const sorted = list
    .map((r) => ({ from: Math.max(0, Math.min(r.from, r.to)), to: Math.min(max, Math.max(r.from, r.to)) }))
    .filter((r) => r.to - r.from > EPS)
    .sort((a, b) => a.from - b.from);
  const out: { from: number; to: number }[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.from <= last.to + EPS) last.to = Math.max(last.to, r.to);
    else out.push({ ...r });
  }
  return out;
}

/** Removes a file's speech clips, closing the gaps on every track (as deleting all its words does). */
function removeSpeech(p: Project, sources: Sources, assetId: string): Project {
  const tracks = new Map(p.tracks.map((tr) => [tr.id, tr]));
  const ids = p.clips
    .filter((c) => c.asset === assetId && isSpeech(p, sources, c, tracks))
    .sort((a, b) => b.start - a.start)
    .map((c) => c.id);
  let next = p;
  for (const id of ids) {
    const c = next.clips.find((x) => x.id === id);
    if (!c) continue;
    next = cutSource(next, sources, id, c.in, c.in + lengthOf(c, sources, next.assets) * clipSpeed(c));
  }
  return next;
}

/**
 * Cuts out every part of a file's speech clips that falls outside `picks` (source ranges).
 * With the file's envelope (`script`), each cut lands on the quietest frame allowed near
 * the passage's edge; the clip's own edges never move.
 */
function keepOnly(p: Project, sources: Sources, assetId: string, picks: { from: number; to: number }[], script?: ScriptSource): Project {
  const tracks = new Map(p.tracks.map((tr) => [tr.id, tr]));
  const clips = p.clips.filter((c) => c.asset === assetId && isSpeech(p, sources, c, tracks)).sort((a, b) => b.start - a.start);
  let next = p;
  for (const c0 of clips) {
    const from = c0.in;
    const to = c0.in + lengthOf(c0, sources, p.assets) * clipSpeed(c0);
    // What of [from, to) is not picked, last first (earlier positions do not move).
    const drop: { from: number; to: number }[] = [];
    let at = from;
    for (const r of picks) {
      if (r.to <= at + EPS) continue;
      if (r.from >= to - EPS) break;
      if (r.from > at + EPS) drop.push({ from: at, to: r.from });
      at = Math.max(at, r.to);
    }
    if (at < to - EPS) drop.push({ from: at, to });
    const env = script?.envelope;
    const words = env ? script!.transcript.words : [];
    for (const r of drop.reverse()) {
      const x = env ? refineByWords(env, clipGrid(c0, p.format.fps), words, r.from, r.to, { lo: from, hi: to }, { fixedFrom: r.from <= from + EPS, fixedTo: r.to >= to - EPS }) : r;
      next = cutSource(next, sources, c0.id, x.from, x.to);
    }
  }
  return next;
}

/** Inserts pieces of a file before the stretch of file `before` (on the track of its first clip), or at the end of the speech. */
function insertFile(
  p: Project,
  sources: Sources,
  assetId: string,
  segs: { from: number; to: number }[],
  before: string | undefined,
  passages: boolean,
  aside: Set<string> = new Set(),
): Project {
  let next = p;
  const now = speechOrder(p, sources, aside);
  const target = before ? now.stretch.get(before) : undefined;
  let at: number;
  let trackId: string | undefined;
  if (target) {
    at = target.a;
    trackId = target.clips[0].track;
  } else if (now.order.length) {
    // After the speech clip that ends last, on its track.
    const all = [...now.stretch.values()].flatMap((s) => s.clips);
    const endOf = (c: Clip) => c.start + lengthOf(c, sources, p.assets);
    const lastClip = all.reduce((x, c) => (endOf(c) > endOf(x) + EPS ? c : x));
    at = endOf(lastClip);
    trackId = lastClip.track;
  } else {
    // An empty edit: at the end of what is there, on the first track holding a video (as "Transcribe" from the library does).
    at = Math.max(0, ...p.clips.map((c) => c.start + lengthOf(c, sources, p.assets)));
    trackId = p.tracks.find((tr) => p.clips.some((c) => c.track === tr.id && sourceInfo(sources, c.asset)?.kind === "video"))?.id;
    if (!trackId) {
      const r = addTrack(next);
      next = r.project;
      trackId = r.trackId;
    }
  }
  const made = addClip(next, sources, { assetId, trackId, start: 0 });
  const template = made.project.clips.find((c) => c.id === made.clipId)!;
  const pieces = segs.filter((r) => r.to - r.from > EPS);
  const inserted = insertSegments(next, sources, pieces.map((r) => ({ template, from: r.from, to: r.to })), at, trackId);
  if (inserted === next) return p;
  // insertSegments adds the pieces last. They get plain ids (c1, c2…), as clips added from the library do;
  // passages share a transcription insert id, so the words left out show struck in the editor.
  const pieceClips = inserted.clips.slice(-pieces.length);
  const taken = inserted.clips.slice(0, -pieces.length).map((c) => c.id);
  const group = passages ? nextId("tr", inserted.clips.map((c) => c.transcript ?? "")) : undefined;
  for (const c of pieceClips) {
    c.id = nextId("c", taken);
    taken.push(c.id);
    if (group) c.transcript = group;
    else delete c.transcript;
  }
  return inserted;
}

/** The played tokens of each clip, in order. */
function playedByClip(doc: ScriptDoc): Map<string, ScriptToken[]> {
  const m = new Map<string, ScriptToken[]>();
  for (const k of doc.tokens) {
    if (k.cut) continue;
    const list = m.get(k.clipId) ?? [];
    list.push(k);
    m.set(k.clipId, list);
  }
  return m;
}

/**
 * Timeline seconds that cutting these played tokens removes, with the same air
 * `deleteTokens` keeps around a cut (an estimate: the clip's own edges are taken
 * at its first and last token).
 */
function cutsSeconds(doc: ScriptDoc, keys: Iterable<string>): number {
  const want = new Set(keys);
  if (!want.size) return 0;
  let total = 0;
  for (const list of playedByClip(doc).values()) {
    for (let i = 0; i < list.length; i++) {
      if (!want.has(list[i].key)) continue;
      let j = i;
      while (j + 1 < list.length && want.has(list[j + 1].key)) j++;
      const first = list[i];
      const prev = list[i - 1];
      const last = list[j];
      const nxt = list[j + 1];
      const from = !prev
        ? first.start
        : first.kind === "pause"
          ? Math.min(first.end, first.start + PAD)
          : prev.kind === "pause"
            ? first.start
            : Math.max(prev.end, Math.min((prev.end + first.start) / 2, prev.end + PAD));
      const to = !nxt
        ? last.end
        : last.kind === "pause"
          ? Math.max(last.start, last.end - PAD)
          : nxt.kind === "pause"
            ? last.end
            : Math.min(nxt.start, Math.max((last.end + nxt.start) / 2, nxt.start - PAD));
      total += Math.max(0, to - from);
      i = j;
    }
  }
  return round(total);
}

/** Seconds of speech the edit plays: from the first to the last played token of each clip. */
function playedSpeech(doc: ScriptDoc): number {
  let total = 0;
  for (const list of playedByClip(doc).values()) total += list[list.length - 1].end - list[0].start;
  return total;
}

/** The kind of a cut reason (3.8): "outro" counts as "fora". */
function cutKind(reason: string): CutKind {
  return reason === "outro" ? "fora" : (reason as CutKind);
}

/** The summary job's ranges (script indices) as played token keys. */
function summaryKeys(doc: ScriptDoc, ranges: { from: number; to: number; note?: string }[]): { keys: string[]; note?: string }[] {
  return ranges
    .map((r) => {
      const a = Math.max(0, Math.min(r.from, r.to));
      const b = Math.max(r.from, r.to);
      return { keys: doc.tokens.slice(a, b + 1).filter((k) => !k.cut).map((k) => k.key), note: r.note };
    })
    .filter((r) => r.keys.length);
}
