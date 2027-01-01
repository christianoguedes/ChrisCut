/**
 * The project's script: the words spoken in the edit, in timeline order, and
 * editing the video through them (Descript style). Browser-safe (no Node
 * imports): the "Script" panel builds the text from the project and the
 * transcripts, and every text edit becomes a normal project edit (undoable,
 * captions linked to the clips follow through `syncLinked`).
 *
 * - One token per spoken word (or sound, like "(laughs)"), plus a "pause"
 *   token for every silence of PAUSE_MIN or more inside a clip.
 * - Words the edit does not play show struck through ("cut") where they
 *   were: between two clips of the same file whose source skips them, and
 *   before the first / after the last clip of a transcription insert (or of a
 *   file whose first or last words were deleted here). Edits
 *   made on the timeline (trims, cuts, deletes) show up here the same way.
 * - Deleting words cuts that part of the clip and pulls everything after it
 *   left (ripple, on every track); restoring puts it back; moving, copying
 *   and pasting insert pieces of the same file at a word boundary.
 *
 * Times: `src*` are seconds in the source file, `start`/`end` timeline seconds.
 */
import { clipSpeed, type Clip, type Project, type SubtitleItem } from "../schema/project.js";
import { idMaker, lengthOf, nextId, reversedOf, snapFrame, splitClip, syncLinked, type Sources } from "./edit.js";
import { CAPTION_HOLD, DEFAULT_PAD, type CutSuggestion, type Transcript, type TranscriptAnalysis } from "./transcript.js";
import { captionItemLimits, groupWords, type CaptionWord } from "./captions.js";
import { clipGrid, placeEdge, refineRange, type EdgeResult, type WordSpan } from "./cut-refine.js";
import type { AudioEnvelope } from "./audio-envelope.js";

/** Silences at least this long (s) get their own token, to read and delete. */
export const PAUSE_MIN = 1;
const PAD = DEFAULT_PAD;
const EPS = 1e-6;

export interface ScriptSource {
  transcript: Transcript;
  analysis?: TranscriptAnalysis | null;
  /**
   * The file's loudness, to place cuts where it is quiet (src/core/cut-refine.ts).
   * Absent: cuts fall back to the word times. A clip with "Improve voice" uses the
   * original file's envelope too: the quiet places are the same.
   */
  envelope?: AudioEnvelope;
}
/** Transcripts by asset id. */
export type ScriptSources = Map<string, ScriptSource>;

export interface ScriptToken {
  /** Stable while the edit does not change this piece: `<clip>:<word>`, `<clip>:p<word>` (pause), `x<side>:<clip>:<word>` (cut). */
  key: string;
  kind: "word" | "event" | "pause";
  text: string;
  assetId: string;
  /** Clip that plays it; for a cut token, the clip it would go back next to. */
  clipId: string;
  cut: boolean;
  /** Cut token: it goes back after (or before) `clipId`. */
  side?: "after" | "before";
  /** Id of the transcript word (words and events). */
  wordId?: number;
  /** Its text was corrected by the person (`asset.transcriptEdits.text`). */
  edited?: boolean;
  /**
   * The word exactly as transcribed (`transcript.words[id].text`), set only when it
   * differs from `text` (the tidy-up rewrote or blanked it, or the person corrected it).
   * "As spoken" draws it; "Clean" draws `text`.
   */
  said?: string;
  /** A caption phrase starts at this word (`asset.transcriptEdits.breaks`). */
  br?: boolean;
  srcStart: number;
  srcEnd: number;
  /** Timeline times (played tokens only). */
  start: number;
  end: number;
  speaker?: string;
  /** The word's time cannot be trusted (no voice under it, `tightenWords`). */
  loose?: true;
}

export interface ScriptBlock {
  assetId: string;
  /** Clips of this paragraph, in order. */
  clipIds: string[];
  tokens: ScriptToken[];
  /** Timeline start of the paragraph's first clip. */
  start: number;
  speaker?: string;
}

export interface ScriptDoc {
  blocks: ScriptBlock[];
  /** Every token in reading order. */
  tokens: ScriptToken[];
  /** Assets on the timeline that have no transcript yet (to offer transcribing them). */
  untranscribed: string[];
  /**
   * Each transcribed file in the edit: the middles of its first and last words
   * (source seconds). Tells whether a file's pieces play all of its speech.
   */
  spoken?: Record<string, [number, number]>;
}

/** A piece of a file, to insert somewhere (move, copy/paste). */
export interface ScriptSegment {
  /** Clip the piece comes from (its settings are copied). */
  template: Clip;
  from: number;
  to: number;
  /**
   * The captions linked to the piece when it was copied (`copyTokens`), their times (and
   * their words') in source seconds: pasting the piece brings them back, linked to it.
   */
  captions?: SubtitleItem[];
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;
/** Timeline time at which a clip shows source time `src` (in/out are in file time; the clip may play faster or slower). */
const toTimeline = (c: Clip, src: number) => c.start + (src - c.in) / clipSpeed(c);
/** Source seconds a clip plays: its timeline length × its speed. */
const srcLength = (c: Clip, sources: Sources, p: Project) => lengthOf(c, sources, p.assets) * clipSpeed(c);

/** Clips whose speech goes in the script: from a transcribed file, audible, played forwards (reversed speech is not text). */
function scriptClips(p: Project, sources: Sources, scripts: ScriptSources): Clip[] {
  const tracks = new Map(p.tracks.map((tr, i) => [tr.id, { tr, i }]));
  return p.clips
    .filter((c) => {
      const tr = tracks.get(c.track);
      return scripts.has(c.asset) && tr && !tr.tr.muted && !c.audio.muted && !reversedOf(c, p.assets) && lengthOf(c, sources, p.assets) > EPS;
    })
    .sort((a, b) => a.start - b.start || tracks.get(b.track)!.i - tracks.get(a.track)!.i);
}

/**
 * The text a word shows before the person's corrections: the analysis'
 * readable text ("" = said, but left out of the captions), else as said.
 */
export function baseWordText(s: ScriptSource, id: number): string {
  const d = s.analysis?.display?.[id];
  return typeof d === "string" ? d.trim() : (s.transcript.words[id]?.text ?? "");
}

/** The person's text edits of each asset's transcript. */
type Edits = Map<string, { text: Record<string, string>; breaks: Set<number> }>;
function editsOf(p: Project): Edits {
  const m: Edits = new Map();
  for (const a of p.assets) {
    const e = a.transcriptEdits;
    if (e) m.set(a.id, { text: e.text ?? {}, breaks: new Set(e.breaks ?? []) });
  }
  return m;
}

export interface ScriptOptions {
  /** Silences at least this long (timeline s) get a pause token. Default PAUSE_MIN. */
  pauseMin?: number;
}

/** Builds the script of the edit. */
export function buildScript(p: Project, sources: Sources, scripts: ScriptSources, opts: ScriptOptions = {}): ScriptDoc {
  const pauseMin = Math.max(0.1, opts.pauseMin ?? PAUSE_MIN);
  const edits = editsOf(p);
  /** What a word shows and its marks: the person's correction, else the analysis' text, else as said. */
  const wordFields = (asset: string, s: ScriptSource, w: { id: number; text: string }): Pick<ScriptToken, "text" | "wordId" | "edited" | "br" | "said"> => {
    const e = edits.get(asset);
    const own = e?.text[String(w.id)];
    const out: Pick<ScriptToken, "text" | "wordId" | "edited" | "br" | "said"> = { text: own ?? baseWordText(s, w.id) ?? w.text, wordId: w.id };
    if (own !== undefined) out.edited = true;
    if (out.text !== w.text) out.said = w.text;
    if (e?.breaks.has(w.id)) out.br = true;
    return out;
  };
  const clips = scriptClips(p, sources, scripts);
  const blocks: ScriptBlock[] = [];
  const lenOf = new Map(clips.map((c) => [c.id, lengthOf(c, sources, p.assets)]));
  /** Where each clip's piece of the file ends (source time). */
  const srcEnd = new Map(clips.map((c) => [c.id, c.in + srcLength(c, sources, p)]));
  // Source ranges each file plays somewhere: a word played anywhere is not "cut".
  const played = new Map<string, [number, number][]>();
  for (const c of clips) {
    const list = played.get(c.asset) ?? [];
    list.push([c.in, srcEnd.get(c.id)!]);
    played.set(c.asset, list);
  }
  const isPlayed = (asset: string, mid: number) => (played.get(asset) ?? []).some(([a, b]) => mid >= a - EPS && mid < b - EPS);
  // Words by where they fall (their middle), to find a range's words without going through all of them.
  const byMid = new Map<string, { mids: number[]; idx: number[] }>();
  const wordsIn = (asset: string, s: ScriptSource, lo: number, hi: number): ScriptSource["transcript"]["words"] => {
    let m = byMid.get(asset);
    if (!m) {
      const mid = s.transcript.words.map((w) => (w.start + w.end) / 2);
      const idx = mid.map((_, i) => i).sort((a, b) => mid[a] - mid[b] || a - b);
      m = { mids: idx.map((i) => mid[i]), idx };
      byMid.set(asset, m);
    }
    const first = (x: number) => {
      let a = 0;
      let b = m!.mids.length;
      while (a < b) {
        const c = (a + b) >> 1;
        if (m!.mids[c] < x) a = c + 1;
        else b = c;
      }
      return a;
    };
    // mid >= lo - EPS && mid < hi - EPS, in transcript order.
    const picked = m.idx.slice(first(lo - EPS), first(hi - EPS));
    if (picked.length > 1) picked.sort((a, b) => a - b);
    return picked.map((i) => s.transcript.words[i]);
  };
  // The parts of a file not played anywhere are shown once, in source order, whatever the
  // timeline order (after a move the pieces are out of order): each gap goes after the clip
  // that plays up to its start; the opening before the clip that starts the file.
  // The file's opening and tail show when one of its clips is marked with a transcription
  // insert id (`clip.transcript`): an insert, or a clip that played every word of its file
  // until its first or last words were deleted by text (deleteTokens marks it). A clip that
  // only uses part of a file, as placed from the library, does not list the rest of the file.
  const firstOf = new Map<string, Clip>();
  const fromTranscript = new Set<string>();
  for (const c of clips) {
    const f = firstOf.get(c.asset);
    if (!f || c.in < f.in - EPS) firstOf.set(c.asset, c);
    if (c.transcript) fromTranscript.add(c.asset);
  }
  /** The source gap after clip c (from its end to the next piece of the file), if c owns it. */
  const ofAsset = new Map<string, Clip[]>();
  for (const c of clips) {
    const list = ofAsset.get(c.asset) ?? [];
    list.push(c);
    ofAsset.set(c.asset, list);
  }
  const order = new Map(clips.map((c, i) => [c, i]));
  const gapAfter = (c: Clip): [number, number] | null => {
    const e = srcEnd.get(c.id)!;
    const same = ofAsset.get(c.asset)!;
    for (const x of same) {
      if (x === c) continue;
      const xe = srcEnd.get(x.id)!;
      // Another piece plays on past this end, or ends at the same point and comes first.
      if (x.in <= e + EPS && xe > e + EPS) return null;
      if (Math.abs(xe - e) <= EPS && order.get(x)! < order.get(c)!) return null;
    }
    const next = same.filter((x) => x.in > e + EPS).sort((a, b) => a.in - b.in)[0];
    if (next) return [e, next.in];
    return fromTranscript.has(c.asset) ? [e, scripts.get(c.asset)!.transcript.duration || Infinity] : null;
  };

  const cutTokens = (s: ScriptSource, anchor: Clip, side: "after" | "before", lo: number, hi: number): ScriptToken[] => {
    const at = toTimeline(anchor, side === "after" ? srcEnd.get(anchor.id)! : anchor.in);
    const base = { assetId: anchor.asset, clipId: anchor.id, cut: true, side, start: at, end: at };
    const out: ScriptToken[] = [];
    // Silences of the cut part show too (struck), so a pause cut from here can come back with a click.
    let prev = lo;
    const silence = (from: number, to: number) => {
      if (to - from < pauseMin * clipSpeed(anchor) - EPS || !Number.isFinite(to)) return;
      out.push({ ...base, key: `x${side[0]}:${anchor.id}:p${Math.round(from * 1000)}`, kind: "pause", text: `${((to - from) / clipSpeed(anchor)).toFixed(1)} s`, srcStart: from, srcEnd: to });
    };
    for (const w of wordsIn(anchor.asset, s, lo, hi)) {
      if (isPlayed(anchor.asset, (w.start + w.end) / 2)) continue;
      silence(Math.max(lo, prev), Math.min(hi, w.start));
      out.push({
        ...base,
        key: `x${side[0]}:${anchor.id}:${w.id}`,
        kind: w.type === "event" ? "event" : "word",
        ...wordFields(anchor.asset, s, w),
        srcStart: w.start,
        srcEnd: w.end,
        speaker: w.speaker,
        ...(w.loose ? { loose: true as const } : {}),
      });
      prev = Math.max(prev, w.end);
    }
    silence(Math.max(lo, prev), hi);
    return out;
  };

  clips.forEach((c, ci) => {
    const s = scripts.get(c.asset)!;
    const len = lenOf.get(c.id)!;
    const out = srcEnd.get(c.id)!;
    const tokens: ScriptToken[] = [];
    const words = wordsIn(c.asset, s, c.in, out);
    // The file's opening, cut (by a transcription insert, or its first words deleted by text).
    if (firstOf.get(c.asset) === c && fromTranscript.has(c.asset) && c.in > EPS) tokens.push(...cutTokens(s, c, "before", 0, c.in));
    const clamp = (x: number) => Math.min(c.start + len, Math.max(c.start, x));
    const pause = (id: string, from: number, to: number) => {
      // How long the silence lasts on the timeline (at the clip's speed).
      const dur = (to - from) / clipSpeed(c);
      if (dur < pauseMin - EPS) return;
      tokens.push({
        key: `${c.id}:p${id}`,
        kind: "pause",
        text: `${dur.toFixed(1)} s`,
        assetId: c.asset,
        clipId: c.id,
        cut: false,
        srcStart: from,
        srcEnd: to,
        start: clamp(toTimeline(c, from)),
        end: clamp(toTimeline(c, to)),
      });
    };
    let prevEnd = c.in;
    words.forEach((w, k) => {
      pause(k === 0 ? `s${w.id}` : String(w.id), prevEnd, Math.max(prevEnd, w.start));
      tokens.push({
        key: `${c.id}:${w.id}`,
        kind: w.type === "event" ? "event" : "word",
        ...wordFields(c.asset, s, w),
        assetId: c.asset,
        clipId: c.id,
        cut: false,
        srcStart: w.start,
        srcEnd: w.end,
        start: clamp(toTimeline(c, w.start)),
        end: clamp(toTimeline(c, w.end)),
        speaker: w.speaker,
        ...(w.loose ? { loose: true as const } : {}),
      });
      prevEnd = Math.max(prevEnd, w.end);
    });
    if (words.length) pause(`e${words[words.length - 1].id}`, prevEnd, out);
    // What the file skips after this piece.
    const gap = gapAfter(c);
    if (gap) tokens.push(...cutTokens(s, c, "after", gap[0], gap[1]));

    const speaker = words.find((w) => w.speaker)?.speaker;
    const last = blocks[blocks.length - 1];
    if (last && last.assetId === c.asset && (last.speaker === speaker || !tokens.length)) {
      last.clipIds.push(c.id);
      last.tokens.push(...tokens);
    } else if (tokens.length) blocks.push({ assetId: c.asset, clipIds: [c.id], tokens, start: c.start, speaker });
    // A piece with no words (a bit of silence left by a cut) gets no paragraph of its own.
  });

  const used = new Set(p.clips.map((c) => c.asset));
  const untranscribed = p.assets
    .filter((a) => used.has(a.id) && !scripts.has(a.id) && (a.type === "video" || a.type === "audio") && sourceHasAudio(sources, a.id))
    .map((a) => a.id);
  const spoken: Record<string, [number, number]> = {};
  for (const c of clips) {
    if (spoken[c.asset]) continue;
    const ws = scripts.get(c.asset)!.transcript.words;
    let lo = Infinity;
    let hi = -Infinity;
    for (const w of ws) {
      const mid = (w.start + w.end) / 2;
      if (mid < lo) lo = mid;
      if (mid > hi) hi = mid;
    }
    if (ws.length) spoken[c.asset] = [lo, hi];
  }
  return { blocks, tokens: blocks.flatMap((b) => b.tokens), untranscribed, spoken };
}

function sourceHasAudio(sources: Sources, id: string): boolean {
  const s = sources instanceof Map ? sources.get(id) : sources[id];
  return !s || s.kind === "audio" || (s as { hasAudio?: boolean }).hasAudio !== false;
}

/** The played token under timeline time t (the playhead), if any. */
export function tokenAt(doc: ScriptDoc, tt: number): ScriptToken | undefined {
  return doc.tokens.find((k) => !k.cut && tt >= k.start - EPS && tt < k.end - EPS);
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Every place where the words of `query` are said in a row (accents and punctuation ignored): token keys of each match. */
export function searchScript(doc: ScriptDoc, query: string): string[][] {
  const q = fold(query).split(" ").filter(Boolean);
  if (!q.length) return [];
  const words = doc.tokens.filter((k) => k.kind !== "pause");
  const folded = words.map((k) => fold(k.text));
  const hits: string[][] = [];
  for (let i = 0; i + q.length <= words.length; i++) {
    const ok =
      q.length === 1
        ? folded[i].includes(q[0])
        : q.every((part, j) => (j === 0 ? folded[i].endsWith(part) : j === q.length - 1 ? folded[i + j].startsWith(part) : folded[i + j] === part));
    if (ok) hits.push(words.slice(i, i + q.length).map((k) => k.key));
  }
  return hits;
}

// ---------------------------------------------------------------- source ranges of a selection

interface Run {
  clip: Clip;
  from: number;
  to: number;
  /** How the cut sounds at each edge (with an envelope; undefined at the clip's own edge). */
  seamOut?: EdgeResult;
  seamIn?: EdgeResult;
  /** The played tokens next to the cut (the kept side), for the reports. */
  before?: ScriptToken;
  after?: ScriptToken;
}

/** A token's span in source seconds when it is a word or a sound (not a pause). */
const spanOf = (k: ScriptToken | undefined): WordSpan | undefined => (k && k.kind !== "pause" ? { start: k.srcStart, end: k.srcEnd, ...(k.loose ? { loose: true } : {}) } : undefined);
/** The nearest word (not a pause) from list[i] going by `dir`, staying within [lo, hi]. */
function wordNear(list: ScriptToken[], i: number, dir: 1 | -1, lo = 0, hi = list.length - 1): ScriptToken | undefined {
  for (let x = i; x >= lo && x <= hi; x += dir) if (list[x] && list[x].kind !== "pause") return list[x];
  return undefined;
}

/** Played tokens of each clip, in order. */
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
 * Where to cut before token `first` (source time): between it and the token
 * before, keeping a little air after the previous word; the clip's start when
 * it is the first one.
 */
function cutStart(c: Clip, list: ScriptToken[], i: number): number {
  const first = list[i];
  const prev = list[i - 1];
  if (!prev) return c.in;
  if (first.kind === "pause") return Math.min(first.srcEnd, first.srcStart + PAD);
  if (prev.kind === "pause") return first.srcStart;
  return Math.max(prev.srcEnd, Math.min((prev.srcEnd + first.srcStart) / 2, prev.srcEnd + PAD));
}

/** Where to cut after token `last` (source time); the clip's end when it is the last one. */
function cutEnd(c: Clip, list: ScriptToken[], j: number, len: number): number {
  const last = list[j];
  const next = list[j + 1];
  if (!next) return c.in + len;
  if (last.kind === "pause") return Math.max(last.srcStart, last.srcEnd - PAD);
  if (next.kind === "pause") return last.srcEnd;
  return Math.min(next.srcStart, Math.max((last.srcEnd + next.srcStart) / 2, next.srcStart - PAD));
}

/**
 * The source ranges a selection of played tokens covers: one per run of
 * neighbouring tokens of a clip. With `scripts` holding the file's envelope,
 * each edge moves to the quietest frame allowed near it (src/core/cut-refine.ts);
 * the clip's own edges never move.
 */
function selectionRuns(p: Project, sources: Sources, doc: ScriptDoc, keys: Iterable<string>, scripts?: ScriptSources): Run[] {
  const want = new Set(keys);
  const runs: Run[] = [];
  for (const [clipId, list] of playedByClip(doc)) {
    const c = p.clips.find((x) => x.id === clipId);
    if (!c) continue;
    const len = srcLength(c, sources, p);
    const env = scripts?.get(c.asset)?.envelope;
    for (let i = 0; i < list.length; i++) {
      if (!want.has(list[i].key)) continue;
      let j = i;
      while (j + 1 < list.length && want.has(list[j + 1].key)) j++;
      const wantFrom = Math.max(c.in, cutStart(c, list, i));
      const wantTo = Math.min(c.in + len, cutEnd(c, list, j, len));
      const before = list[i - 1];
      const after = list[j + 1];
      let from = wantFrom;
      let to = wantTo;
      let seamOut: EdgeResult | undefined;
      let seamIn: EdgeResult | undefined;
      if (env && wantTo - wantFrom > EPS) {
        const r = refineRange(
          env,
          clipGrid(c, p.format.fps),
          { wanted: wantFrom, kept: spanOf(wordNear(list, i - 1, -1)), removed: spanOf(wordNear(list, i, 1, i, j)), fixed: !before },
          { wanted: wantTo, kept: spanOf(wordNear(list, j + 1, 1)), removed: spanOf(wordNear(list, j, -1, i, j)), fixed: !after },
          { lo: c.in, hi: c.in + len },
        );
        ({ from, to, seamOut, seamIn } = r);
      }
      if (to - from > EPS) runs.push({ clip: c, from, to, seamOut, seamIn, before, after });
      i = j;
    }
  }
  // Timeline order.
  return runs.sort((a, b) => toTimeline(a.clip, a.from) - toTimeline(b.clip, b.from));
}

// ---------------------------------------------------------------- ripple helpers

/** Pulls everything that starts at or after `at` left by `d` (clips on every track, captions not linked to a clip). */
function rippleClose(p: Project, at: number, d: number): void {
  const fps = p.format.fps;
  for (const c of p.clips) {
    if (c.start >= at - EPS) c.start = round(snapFrame(c.start - d, fps));
    else if (c.start > at - d + EPS) c.start = round(snapFrame(at - d, fps));
  }
  for (const s of p.subtitles.items) {
    if (s.clip) continue;
    if (s.start >= at - EPS) {
      s.start = round(s.start - d);
      s.end = round(s.end - d);
      if (s.words) for (const w of s.words) ((w.start = round(w.start - d)), (w.end = round(w.end - d)));
    }
  }
  if (p.duration !== undefined) p.duration = round(Math.max(0, p.duration - d));
}

/** Opens a gap of `d` at `at` (everything starting there moves later), except clip `keep`. */
function rippleOpen(p: Project, at: number, d: number, keep?: string): void {
  for (const c of p.clips) if (c.id !== keep && c.start >= at - EPS) c.start = round(c.start + d);
  for (const s of p.subtitles.items) {
    if (s.clip || s.start < at - EPS) continue;
    s.start = round(s.start + d);
    s.end = round(s.end + d);
    if (s.words) for (const w of s.words) ((w.start = round(w.start + d)), (w.end = round(w.end + d)));
  }
  if (p.duration !== undefined) p.duration = round(p.duration + d);
}

/** Cuts source range [from, to) out of a clip and closes the gap. */
export function cutSource(p: Project, sources: Sources, clipId: string, from: number, to: number): Project {
  const fps = p.format.fps;
  const c = p.clips.find((x) => x.id === clipId);
  if (!c) return p;
  const len = lengthOf(c, sources, p.assets);
  const start = c.start;
  const end = c.start + len;
  let a = Math.max(start, snapFrame(toTimeline(c, from), fps));
  let b = Math.min(end, snapFrame(toTimeline(c, to), fps));
  if (b - a < 1 / fps - EPS) return p;
  // Less than a frame of the clip would stay on a side (a file rarely ends on a frame of the
  // project): it goes with the cut, never a sliver of a clip that shows no frame.
  if (end - b < 1 / fps - EPS) b = end;
  if (a - start < 1 / fps - EPS) a = start;
  let next = p;
  let tail: string | undefined;
  if (b < end - EPS) {
    const r = splitClip(next, sources, clipId, b);
    next = r.project;
    tail = r.newId ?? undefined;
  }
  let middle = clipId;
  if (a > start + EPS) {
    const r = splitClip(next, sources, clipId, a);
    if (!r.newId) return p;
    next = r.project;
    middle = r.newId;
  }
  // splitClip already gave a copy of its own.
  if (next === p) next = structuredClone(next);
  next.clips = next.clips.filter((x) => x.id !== middle);
  // A cut head: what is left keeps the clip's id (and its linked captions).
  if (middle === clipId && tail) {
    for (const x of next.clips) if (x.id === tail) x.id = clipId;
    for (const s of next.subtitles.items) if (s.clip === tail) s.clip = clipId;
  }
  rippleClose(next, b, b - a);
  return next;
}

/** One cut a deletion makes: the source range and how each edge sounds. */
export interface CutReport {
  clipId: string;
  from: number;
  to: number;
  /** The kept sound ends at `from` (undefined: the clip's own start, nothing joins there). */
  seamOut?: EdgeResult;
  /** The kept sound starts again at `to` (undefined: the clip's own end). */
  seamIn?: EdgeResult;
  /** The played tokens kept next to the cut. */
  before?: ScriptToken;
  after?: ScriptToken;
}

/** The cuts `deleteTokens` would make for `keys`, without cutting (same code path). */
export function cutReport(p: Project, sources: Sources, doc: ScriptDoc, keys: Iterable<string>, scripts?: ScriptSources): CutReport[] {
  return selectionRuns(p, sources, doc, keys, scripts).map((r) => ({ clipId: r.clip.id, from: r.from, to: r.to, seamOut: r.seamOut, seamIn: r.seamIn, before: r.before, after: r.after }));
}

/**
 * Deletes the played words (and pauses) among `keys`: cuts them out of the
 * video, closing the gaps. `scripts`: with the files' envelopes, each cut
 * lands on the quietest frame allowed near the word times; without, on the
 * word times as before.
 */
export function deleteTokens(p: Project, sources: Sources, doc: ScriptDoc, keys: Iterable<string>, scripts?: ScriptSources): Project {
  const runs = selectionRuns(p, sources, doc, keys, scripts);
  // Words deleted at the very start or end of a file's played part must stay in the text,
  // struck, so they can be restored: the file's opening and tail show once one of its clips
  // carries a transcription insert id, so a clip without one gets it (spec E1.3, section 7).
  // Only when its pieces played every word of the file: then the opening and tail hold just
  // what this edit removed. A clip that plays part of a file (placed from the library) is not
  // marked, or the whole rest of its file would show as cut words it never played; its
  // deleted edge words leave the text, as a trim on the timeline would (Undo brings them back).
  const edges = new Set<string>();
  for (const r of runs) {
    const span = doc.spoken?.[r.clip.asset];
    if (!span) continue;
    const same = p.clips.filter((x) => x.asset === r.clip.asset);
    if (same.some((x) => x.transcript)) continue;
    const lo = Math.min(...same.map((x) => x.in));
    const hi = Math.max(...same.map((x) => x.in + srcLength(x, sources, p)));
    const whole = span[0] >= lo - EPS && span[1] < hi - EPS;
    if (whole && (r.from <= lo + EPS || r.to >= hi - EPS)) edges.add(r.clip.asset);
  }
  let next = p;
  // Last first: earlier positions do not move.
  for (const r of runs.reverse()) next = cutSource(next, sources, r.clip.id, r.from, r.to);
  if (next === p) return p;
  if (edges.size) {
    if (next.clips === p.clips) next = structuredClone(next);
    for (const asset of edges) {
      const keep = next.clips.find((c) => c.asset === asset);
      if (keep) keep.transcript = nextId("tr", next.clips.map((c) => c.transcript ?? ""));
    }
  }
  return syncLinked(p, next);
}

// ---------------------------------------------------------------- insert pieces

function pieceOf(next: Project, seg: ScriptSegment, start: number): Clip {
  const piece: Clip = structuredClone(seg.template);
  piece.id = nextId(`${seg.template.id.replace(/_\d+$/, "")}_`, next.clips.map((x) => x.id));
  piece.start = round(start);
  piece.in = round(seg.from);
  piece.out = round(seg.to);
  delete piece.duration;
  delete piece.transitionIn;
  delete piece.transitionOut;
  // Keyframes count from the clip's start: keep them on the same content.
  const dt = (seg.from - seg.template.in) / clipSpeed(seg.template);
  if (piece.keyframes) for (const list of Object.values(piece.keyframes)) for (const k of list ?? []) k.t = round(k.t - dt);
  return piece;
}

/**
 * Inserts pieces of files at timeline time `at` on `trackId`, one after the
 * other: a clip of that track playing at `at` is split there, and everything
 * from `at` on moves later.
 */
export function insertSegments(p: Project, sources: Sources, segments: ScriptSegment[], at: number, trackId: string): Project {
  const fps = p.format.fps;
  const T = snapFrame(Math.max(0, at), fps);
  const segs = segments.filter((s) => s.to - s.from > EPS);
  if (!segs.length) return p;
  let next = p;
  const inside = p.clips.find((c) => c.track === trackId && T > c.start + EPS && T < c.start + lengthOf(c, sources, p.assets) - EPS);
  if (inside) next = splitClip(next, sources, inside.id, T).project;
  next = structuredClone(next);
  // Timeline lengths in whole frames (a piece plays at its clip's speed).
  const lens = segs.map((s) => snapFrame((s.to - s.from) / clipSpeed(s.template), fps) || 1 / fps);
  const total = lens.reduce((a, b) => a + b, 0);
  rippleOpen(next, T, total);
  let tt = T;
  segs.forEach((s, i) => {
    const piece = pieceOf(next, { ...s, to: s.from + lens[i] * clipSpeed(s.template) }, tt);
    piece.track = trackId;
    next.clips.push(piece);
    placeCaptions(next, s, piece, tt + lens[i]);
    tt += lens[i];
  });
  if (segs.some((s) => s.captions?.length)) next.subtitles.items.sort((a, b) => a.start - b.start);
  return next;
}

/** The captions a copied piece carried (source seconds), linked to the clip `piece` that now plays it (until `end`). */
function placeCaptions(p: Project, seg: ScriptSegment, piece: Clip, end: number): void {
  if (!seg.captions?.length) return;
  const fps = p.format.fps;
  const map = (src: number) => round(Math.min(end, Math.max(piece.start, toTimeline(piece, src))));
  const freshId = idMaker("s", p.subtitles.items.map((it) => it.id ?? ""));
  for (const cap of seg.captions) {
    const it: SubtitleItem = { ...structuredClone(cap), start: map(cap.start), end: map(cap.end), clip: piece.id };
    if (it.words) it.words = it.words.map((w) => ({ ...w, start: map(w.start), end: map(w.end) }));
    if (it.end - it.start < 1 / fps - EPS) continue;
    it.id = freshId();
    p.subtitles.items.push(it);
  }
}

/**
 * The captions linked to clip `c` over its source range [from, to), in source seconds:
 * only the words inside the range (a caption across the edge keeps its inner words).
 */
function captionsOver(p: Project, c: Clip, from: number, to: number): SubtitleItem[] {
  const sp = clipSpeed(c);
  const src = (tt: number) => c.in + (tt - c.start) * sp;
  const inside = (a: number, b: number) => {
    const mid = (src(a) + src(b)) / 2;
    return mid >= from - EPS && mid < to - EPS;
  };
  const out: SubtitleItem[] = [];
  for (const it of p.subtitles.items) {
    if (it.clip !== c.id) continue;
    const words = it.words?.length ? it.words.filter((w) => inside(w.start, w.end)) : null;
    if (words ? !words.length : !inside(it.start, it.end)) continue;
    const cap: SubtitleItem = structuredClone(it);
    delete cap.id;
    const clampSrc = (tt: number) => round(Math.min(to, Math.max(from, src(tt))));
    if (words) {
      cap.words = words.map((w) => ({ ...structuredClone(w), start: clampSrc(w.start), end: clampSrc(w.end) }));
      const whole = words.length === it.words!.length;
      if (!whole) cap.text = words.map((w) => w.text).join(" ");
      // Part of a caption across the edge: it spans its inner words only.
      cap.start = whole ? Math.min(clampSrc(it.start), cap.words[0].start) : cap.words[0].start;
      cap.end = whole ? Math.max(clampSrc(it.end), cap.words[cap.words.length - 1].end) : cap.words[cap.words.length - 1].end;
    } else {
      cap.start = clampSrc(it.start);
      cap.end = clampSrc(it.end);
    }
    out.push(cap);
  }
  return out;
}

/** Copies the played words among `keys`: the pieces of the files they are in. */
export function copyTokens(p: Project, sources: Sources, doc: ScriptDoc, keys: Iterable<string>): ScriptSegment[] {
  return selectionRuns(p, sources, doc, keys).map((r) => {
    const seg: ScriptSegment = { template: structuredClone(r.clip), from: r.from, to: r.to };
    // Its captions go with it: a paste (after a copy, or a cut to move) shows them again.
    const captions = captionsOver(p, r.clip, r.from, r.to);
    if (captions.length) seg.captions = captions;
    return seg;
  });
}

/** Where a token boundary is now: a clip and a source time (or null). */
interface Place {
  asset: string;
  track: string;
  src: number;
  before: boolean;
}

function placeOf(p: Project, sources: Sources, doc: ScriptDoc, targetKey: string, before: boolean): Place | null {
  const k = doc.tokens.find((x) => x.key === targetKey);
  if (!k) return null;
  const c = p.clips.find((x) => x.id === k.clipId);
  if (!c) return null;
  if (k.cut) {
    // Next to the clip the cut words belong with.
    const len = srcLength(c, sources, p);
    return { asset: c.asset, track: c.track, src: k.side === "before" ? c.in : c.in + len, before: k.side === "before" };
  }
  const list = playedByClip(doc).get(c.id) ?? [];
  const i = list.findIndex((x) => x.key === targetKey);
  const len = srcLength(c, sources, p);
  return { asset: c.asset, track: c.track, src: before ? cutStart(c, list, i) : cutEnd(c, list, i, len), before };
}

/** Timeline time of a place in the project as it is now (the clip may have been split or moved). */
function timeOfPlace(p: Project, sources: Sources, at: Place): number | null {
  for (const c of p.clips) {
    if (c.asset !== at.asset || c.track !== at.track || reversedOf(c, p.assets)) continue;
    const len = srcLength(c, sources, p);
    const lo = c.in;
    const hi = c.in + len;
    const ok = at.before ? at.src >= lo - EPS && at.src < hi - EPS : at.src > lo + EPS && at.src <= hi + EPS;
    if (ok) return toTimeline(c, at.src);
  }
  return null;
}

/** Pastes pieces before (or after) a token. */
export function pasteSegments(p: Project, sources: Sources, doc: ScriptDoc, segments: ScriptSegment[], targetKey: string, before: boolean): Project {
  const at = placeOf(p, sources, doc, targetKey, before);
  if (!at) return p;
  const T = timeOfPlace(p, sources, at);
  if (T === null) return p;
  return syncLinked(p, insertSegments(p, sources, segments, T, at.track));
}

/** Moves the played words among `keys` before (or after) another token. */
export function moveTokens(p: Project, sources: Sources, doc: ScriptDoc, keys: Iterable<string>, targetKey: string, before: boolean): Project {
  const sel = new Set(keys);
  if (sel.has(targetKey)) return p;
  // The moved words' own captions follow their clip (syncLinked): no copies of them.
  const segs = copyTokens(p, sources, doc, sel).map(({ captions: _c, ...s }) => s);
  const at = placeOf(p, sources, doc, targetKey, before);
  if (!segs.length || !at) return p;
  // The target must not fall inside what moves.
  if (segs.some((s) => s.template.asset === at.asset && s.template.track === at.track && at.src > s.from + EPS && at.src < s.to - EPS)) return p;
  let next = p;
  for (const r of selectionRuns(p, sources, doc, sel).reverse()) next = cutSource(next, sources, r.clip.id, r.from, r.to);
  const T = timeOfPlace(next, sources, at);
  if (T === null) return p;
  return syncLinked(p, insertSegments(next, sources, segs, T, at.track));
}

/**
 * Moves paragraph `from` before paragraph `to` (`to` = the number of
 * paragraphs: after the last one), like moving that stretch of the timeline:
 * - its clips go, with every clip of any track that lies entirely inside its
 *   stretch (b-roll, titles, sounds over it) and the captions there; what
 *   comes after closes up, and what comes after the target opens up for it;
 * - clips that cross the stretch's edges (a music bed) are neither cut nor moved;
 *   on a track that receives a clip, one playing across the target point is
 *   split there to make room;
 * - each clip keeps its settings, keyframes and dissolves: a cross dissolve
 *   belongs to the clip on the right of a cut, so it now crosses into
 *   whatever touches that clip.
 */
export function moveBlock(p: Project, sources: Sources, doc: ScriptDoc, from: number, to: number): Project {
  const blocks = doc.blocks;
  const src = blocks[from];
  if (!src || to < 0 || to > blocks.length || to === from || to === from + 1) return p;
  const lenOf = (c: Clip) => lengthOf(c, sources, p.assets);
  const clipsOf = (b: ScriptBlock) => {
    const set = new Set(b.clipIds);
    return p.clips.filter((c) => set.has(c.id));
  };
  const mine = clipsOf(src);
  if (!mine.length) return p;
  const a = Math.min(...mine.map((c) => c.start));
  const b = Math.max(...mine.map((c) => c.start + lenOf(c)));
  const target = blocks[to] ? clipsOf(blocks[to]) : clipsOf(blocks[blocks.length - 1]);
  if (!target.length) return p;
  const T = blocks[to] ? Math.min(...target.map((c) => c.start)) : Math.max(...target.map((c) => c.start + lenOf(c)));
  return moveStretch(p, sources, a, b, T, src.clipIds);
}

/**
 * Moves the stretch `[a, b)` of the timeline to time `T` (a time of the timeline as
 * it is now, outside the stretch), the way `moveBlock` moves a paragraph:
 * - the clips `ownIds` go, with every clip of any track that lies entirely inside the
 *   stretch and the captions there; what comes after closes up, and what comes after
 *   the target opens up for it;
 * - clips that cross the stretch's edges (a music bed) are neither cut nor moved; on a
 *   track that receives a clip, one playing across the target point is split there;
 * - each clip keeps its settings, keyframes and dissolves.
 * Returns `p` itself when `T` falls inside the stretch (or on its edges).
 */
export function moveStretch(p: Project, sources: Sources, a: number, b: number, T: number, ownIds?: Iterable<string>): Project {
  if (!(b - a > EPS) || (T > a - EPS && T < b + EPS)) return p;
  const fps = p.format.fps;
  const lenOf = (q: Project, c: Clip) => lengthOf(c, sources, q.assets);
  const d = b - a;
  const own = new Set(ownIds ?? []);
  const carried = new Set(p.clips.filter((c) => own.has(c.id) || (c.start >= a - EPS && c.start + lenOf(p, c) <= b + EPS)).map((c) => c.id));
  if (!carried.size) return p;
  // Partly inside the stretch (a music bed across it): neither cut nor moved.
  const stays = new Set(
    p.clips.filter((c) => !carried.has(c.id) && c.start < b - EPS && c.start + lenOf(p, c) > a + EPS).map((c) => c.id),
  );
  const carriedSubs = new Set(p.subtitles.items.filter((s) => !s.clip && s.start >= a - EPS && s.end <= b + EPS));
  const shiftSub = (s: Project["subtitles"]["items"][number], dt: number) => {
    s.start = round(s.start + dt);
    s.end = round(s.end + dt);
    if (s.words) for (const w of s.words) ((w.start = round(w.start + dt)), (w.end = round(w.end + dt)));
  };
  const offsets = new Map(p.clips.filter((c) => carried.has(c.id)).map((c) => [c.id, c.start - a]));

  let next = structuredClone(p);
  const subIndex = new Map(p.subtitles.items.map((s, i) => [s, i]));
  const carriedSubIdx = new Set([...carriedSubs].map((s) => subIndex.get(s)!));
  // 1. The stretch goes: what comes after it closes up.
  for (const c of next.clips) if (!carried.has(c.id) && !stays.has(c.id) && c.start >= b - EPS) c.start = round(snapFrame(c.start - d, fps));
  next.subtitles.items.forEach((s, i) => {
    if (!s.clip && !carriedSubIdx.has(i) && s.start >= b - EPS) shiftSub(s, -d);
  });
  const at = round(snapFrame(T >= b - EPS ? T - d : T, fps));
  // 2. Room at the target: split what plays across it on the tracks that receive a clip.
  const tracks = new Set(p.clips.filter((c) => carried.has(c.id)).map((c) => c.track));
  for (const c of [...next.clips]) {
    if (carried.has(c.id) || !tracks.has(c.track)) continue;
    if (c.start < at - EPS && c.start + lenOf(next, c) > at + EPS) next = splitClip(next, sources, c.id, at).project;
  }
  for (const c of next.clips) if (!carried.has(c.id) && !stays.has(c.id) && c.start >= at - EPS) c.start = round(c.start + d);
  next.subtitles.items.forEach((s, i) => {
    if (!s.clip && !carriedSubIdx.has(i) && s.start >= at - EPS) shiftSub(s, d);
  });
  // 3. The stretch goes in there, as it was.
  for (const c of next.clips) if (carried.has(c.id)) c.start = round(snapFrame(at + offsets.get(c.id)!, fps));
  next.subtitles.items.forEach((s, i) => {
    if (carriedSubIdx.has(i)) shiftSub(s, at - a);
  });
  next.subtitles.items.sort((x, y) => x.start - y.start);
  return syncLinked(p, next);
}

/** Puts cut (struck) words among `keys` back into the video, next to the clip they were cut from. */
export function restoreTokens(p: Project, sources: Sources, doc: ScriptDoc, keys: Iterable<string>, scripts: ScriptSources): Project {
  const want = new Set(keys);
  // Gaps: the cut tokens of one clip and side, in order.
  const gaps = new Map<string, ScriptToken[]>();
  for (const k of doc.tokens) {
    if (!k.cut) continue;
    const g = `${k.side}:${k.clipId}`;
    const list = gaps.get(g) ?? [];
    list.push(k);
    gaps.set(g, list);
  }
  interface Restore {
    clipId: string;
    side: "after" | "before";
    from: number;
    to: number;
  }
  const todo: Restore[] = [];
  for (const list of gaps.values()) {
    const c = p.clips.find((x) => x.id === list[0].clipId);
    if (!c) continue;
    const len = srcLength(c, sources, p);
    const side = list[0].side!;
    // The gap's edges in the source.
    const s = scripts.get(c.asset);
    const nextSame = p.clips
      .filter((x) => x.asset === c.asset && x.id !== c.id && x.in >= c.in + len - EPS)
      .sort((a, b) => a.in - b.in)[0];
    const gapLo = side === "after" ? c.in + len : 0;
    const gapHi = side === "after" ? (nextSame?.in ?? (s?.transcript.duration || list[list.length - 1].srcEnd + PAD)) : c.in;
    for (let i = 0; i < list.length; i++) {
      if (!want.has(list[i].key)) continue;
      let j = i;
      while (j + 1 < list.length && want.has(list[j + 1].key)) j++;
      const prev = list[i - 1];
      const nxt = list[j + 1];
      // Next to a silence that stays cut, a little air of it comes back with the words.
      const from = !prev ? gapLo : prev.kind === "pause" ? Math.max(prev.srcStart, list[i].srcStart - PAD) : Math.max(prev.srcEnd, list[i].srcStart - PAD, (prev.srcEnd + list[i].srcStart) / 2);
      const to = !nxt ? gapHi : nxt.kind === "pause" ? Math.min(nxt.srcEnd, list[j].srcEnd + PAD) : Math.min(nxt.srcStart, list[j].srcEnd + PAD);
      let a = Math.max(gapLo, from);
      let b = Math.min(gapHi, to);
      // With the file's envelope, an edge next to words that stay cut moves to a quiet
      // point (the gap's own limits join the clip exactly and never move). The restored
      // words are the kept side. The edge away from the clip is placed on whole frames
      // from the other one, as the piece's length is.
      const env = s?.envelope;
      if (env && b - a > EPS) {
        const step = clipSpeed(c) / p.format.fps;
        const restored = list.slice(i, j + 1);
        const firstWord = spanOf(wordNear(restored, 0, 1));
        const lastWord = spanOf(wordNear(restored, restored.length - 1, -1));
        if (side === "after") {
          if (prev) a = placeEdge(env, { side: "in", wanted: a, kept: firstWord, removed: spanOf(prev), bounds: { lo: gapLo, hi: b }, grid: { origin: 0, step: env.hop } }).time;
          if (nxt) b = placeEdge(env, { side: "out", wanted: b, kept: lastWord, removed: spanOf(nxt), bounds: { lo: a, hi: gapHi }, grid: { origin: a, step } }).time;
        } else {
          if (nxt) b = placeEdge(env, { side: "out", wanted: b, kept: lastWord, removed: spanOf(nxt), bounds: { lo: a, hi: gapHi }, grid: { origin: 0, step: env.hop } }).time;
          if (prev) a = placeEdge(env, { side: "in", wanted: a, kept: firstWord, removed: spanOf(prev), bounds: { lo: gapLo, hi: b }, grid: { origin: b, step } }).time;
        }
        if (b - a <= EPS) ((a = Math.max(gapLo, from)), (b = Math.min(gapHi, to)));
      }
      if (b - a > EPS) todo.push({ clipId: c.id, side, from: a, to: b });
      i = j;
    }
  }
  if (!todo.length) return p;
  const fps = p.format.fps;
  const next = structuredClone(p);
  const timeOf = (r: Restore) => {
    const c = next.clips.find((x) => x.id === r.clipId)!;
    return r.side === "after" ? c.start + lengthOf(c, sources, next.assets) : c.start;
  };
  // Latest first, and within one gap the last piece first: each goes in at the clip's edge.
  todo.sort((a, b) => timeOf(b) - timeOf(a) || b.from - a.from);
  for (const r of todo) {
    const c = next.clips.find((x) => x.id === r.clipId);
    if (!c) continue;
    const sp = clipSpeed(c);
    const len = lengthOf(c, sources, next.assets);
    const srcLen = len * sp;
    // Whole frames on the timeline (dt); the file part is that × the clip's speed (d).
    const dt = snapFrame((r.to - r.from) / sp, fps) || 1 / fps;
    const d = dt * sp;
    const near = sp / fps;
    if (r.side === "after") {
      const at = c.start + len;
      if (Math.abs(r.from - (c.in + srcLen)) < near && !c.transitionOut) {
        // Right after the clip's end: the clip grows.
        rippleOpen(next, at - EPS * 10, dt, c.id);
        c.out = round(c.in + srcLen + d);
        delete c.duration;
      } else {
        rippleOpen(next, at - EPS * 10, dt);
        next.clips.push(pieceOf(next, { template: c, from: r.from, to: r.from + d }, at));
      }
    } else {
      const at = c.start;
      if (Math.abs(r.to - c.in) < near && !c.transitionIn) {
        // Right before the clip's start: the clip grows to the left, its end moves later.
        rippleOpen(next, at, dt, c.id);
        const end = c.in + srcLen;
        c.in = round(Math.max(0, c.in - d));
        if (c.out !== undefined) c.out = round(end);
        else if (c.duration !== undefined) c.duration = round(len + dt);
        if (c.keyframes) for (const list of Object.values(c.keyframes)) for (const k of list ?? []) k.t = round(k.t + dt);
      } else {
        rippleOpen(next, at, dt);
        next.clips.push(pieceOf(next, { template: c, from: r.to - d, to: r.to }, at));
      }
    }
  }
  return mergeContiguous(syncLinked(p, next), sources);
}

/**
 * Pieces of one clip that play on together again (same track, same file, the
 * source and the timeline both continuous, nothing else different, no
 * keyframes) become one clip, as before the cut. Their captions follow it.
 */
function mergeContiguous(p: Project, sources: Sources): Project {
  const strip = (c: Clip) => {
    const { id: _i, start: _s, in: _in, out: _o, duration: _d, transitionIn: _ti, transitionOut: _to, ...rest } = c;
    return JSON.stringify(rest);
  };
  let next: Project | null = null;
  for (;;) {
    const cur: Project = next ?? p;
    let pair: [Clip, Clip] | null = null;
    for (const a of cur.clips) {
      if (a.out === undefined || a.keyframes || a.transitionOut) continue;
      const len = lengthOf(a, sources, cur.assets);
      const b = cur.clips.find(
        (x) =>
          x !== a &&
          x.track === a.track &&
          x.asset === a.asset &&
          x.out !== undefined &&
          !x.keyframes &&
          !x.transitionIn &&
          Math.abs(x.start - (a.start + len)) < 1e-3 &&
          Math.abs(x.in - (a.in + len * clipSpeed(a))) < 1e-3 &&
          strip(x) === strip(a),
      );
      if (b) {
        pair = [a, b];
        break;
      }
    }
    if (!pair) return cur;
    next ??= structuredClone(p);
    const a = next.clips.find((c) => c.id === pair![0].id)!;
    const b = next.clips.find((c) => c.id === pair![1].id)!;
    a.out = b.out;
    if (b.transitionOut) a.transitionOut = b.transitionOut;
    next.clips = next.clips.filter((c) => c !== b);
    for (const it of next.subtitles.items) if (it.clip === b.id) it.clip = a.id;
  }
}

/** Timeline time of a token's start (played) or of the edge it was cut next to. */
export function tokenTime(doc: ScriptDoc, key: string): number | undefined {
  return doc.tokens.find((k) => k.key === key)?.start;
}

// ---------------------------------------------------------------- caption text

/** Where a played word shows in the captions: the item and, when it has word timings, the word. */
export interface CaptionHit {
  item: number;
  /** Index in the item's `words` (undefined: the item has no word timings). */
  word?: number;
  text: string;
}

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase();

/**
 * The caption word that shows a played token: a word of a caption item (linked
 * to the token's clip, or not linked) whose middle falls inside the token's
 * timeline range; else, for items without word timings, the item playing at
 * the token's middle when its text contains the word.
 */
export function captionOf(p: Project, tok: ScriptToken): CaptionHit | undefined {
  if (tok.cut || tok.kind === "pause") return undefined;
  const mid = (tok.start + tok.end) / 2;
  const items = p.subtitles.items;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.clip && it.clip !== tok.clipId) continue;
    if (it.end < tok.start - EPS || it.start > tok.end + EPS) continue;
    if (it.words?.length) {
      const k = it.words.findIndex((w) => {
        const m = (w.start + w.end) / 2;
        return m >= tok.start - 0.02 && m <= tok.end + 0.02;
      });
      if (k >= 0) return { item: i, word: k, text: it.words[k].text };
    } else if (mid >= it.start - EPS && mid <= it.end + EPS) {
      const want = norm(tok.text);
      const found = it.text.split(/\s+/).find((w) => want && norm(w) === want);
      if (found) return { item: i, text: found };
    }
  }
  return undefined;
}

/**
 * Changes the caption text of played words (a misheard or misspelled word),
 * nothing else: no clip, cut or timing moves. `corrections` maps token keys to
 * the new text ("" drops the word from the caption). The item's text follows
 * its words (the item's own spacing and line breaks are kept where the old
 * word is found). Returns the edited project and what changed / was not found.
 */
export function correctCaptions(
  p: Project,
  doc: ScriptDoc,
  corrections: { key: string; text: string }[],
): { project: Project; changed: { key: string; item: number; from: string; to: string }[]; missing: string[] } {
  const changed: { key: string; item: number; from: string; to: string }[] = [];
  const missing: string[] = [];
  // Translated captions do not show the transcript's words.
  if (p.subtitles.language) return { project: p, changed, missing: corrections.map((c) => c.key) };
  const next = structuredClone(p);
  const byKey = new Map(doc.tokens.map((k) => [k.key, k]));
  for (const c of corrections) {
    const tok = byKey.get(c.key);
    const hit = tok && captionOf(next, tok);
    if (!tok || !hit) {
      missing.push(c.key);
      continue;
    }
    const it = next.subtitles.items[hit.item];
    const to = c.text.trim();
    const replaceIn = (s: string, from: string): string => {
      const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(^|\\s)${esc}(?=\\s|$)`);
      if (!re.test(s)) return s;
      const out = s.replace(re, (_m, pre: string) => (to ? pre + to : pre));
      return to ? out : out.replace(/[ \t]{2,}/g, " ").trim();
    };
    if (hit.word !== undefined && it.words) {
      const before = it.words.map((w) => w.text).join(" ");
      const joined = it.text.replace(/\s+/g, " ").trim() === before;
      const prevText = it.text;
      if (to) it.words[hit.word].text = to;
      else it.words.splice(hit.word, 1);
      // The item's text: rebuilt from the words when it was just them, else the word swapped in place.
      it.text = joined ? it.words.map((w) => w.text).join(" ") : replaceIn(prevText, hit.text);
    } else it.text = replaceIn(it.text, hit.text);
    changed.push({ key: c.key, item: hit.item, from: hit.text, to });
  }
  return { project: changed.length ? next : p, changed, missing };
}

// ---------------------------------------------------------------- the text (never the cut)
//
// Correcting what a word says (a misheard word, a name) and breaking a caption
// phrase change only `asset.transcriptEdits` and the captions linked to the
// clips: the video is not cut, nothing moves on the timeline.

type Item = Project["subtitles"]["items"][number];

/** The caption word (item index, word index) that shows a played token, if any. */
function captionWordOf(p: Project, k: ScriptToken): { item: number; word: number } | null {
  let best: { item: number; word: number; d: number } | null = null;
  const tol = Math.max(0.15, k.end - k.start);
  p.subtitles.items.forEach((it, i) => {
    if (it.clip !== k.clipId || !it.words) return;
    if (it.end < k.start - tol || it.start > k.end + tol) return;
    it.words.forEach((w, j) => {
      const d = Math.abs(w.start - k.start);
      if (d <= tol && (!best || d < best.d)) best = { item: i, word: j, d };
    });
  });
  return best ? { item: (best as { item: number }).item, word: (best as { word: number }).word } : null;
}

const itemText = (it: Item) => (it.words ?? []).map((w) => w.text).filter(Boolean).join(" ");

function editsFor(p: Project, assetId: string): NonNullable<Project["assets"][number]["transcriptEdits"]> | null {
  const a = p.assets.find((x) => x.id === assetId);
  if (!a) return null;
  return (a.transcriptEdits ??= {});
}

function tidyEdits(p: Project): void {
  for (const a of p.assets) {
    const e = a.transcriptEdits;
    if (!e) continue;
    if (e.text && !Object.keys(e.text).length) delete e.text;
    if (e.breaks && !e.breaks.length) delete e.breaks;
    if (!e.text && !e.breaks) delete a.transcriptEdits;
  }
}

/**
 * Keeps corrected word texts (key → new text) in `asset.transcriptEdits` only,
 * without touching the captions: for edits whose captions were already
 * changed another way (the assistant's `correctCaptions`), so the Text screen
 * shows them and captions made again keep them.
 */
export function noteWordTexts(p: Project, doc: ScriptDoc, scripts: ScriptSources, changes: Iterable<[string, string]>): Project {
  const byKey = new Map(doc.tokens.map((k) => [k.key, k]));
  const next = structuredClone(p);
  let changed = false;
  for (const [key, raw] of changes) {
    const k = byKey.get(key);
    if (!k || k.wordId === undefined) continue;
    const e = editsFor(next, k.assetId);
    if (!e) continue;
    const text = raw.replace(/\s+/g, " ").trim();
    const s = scripts.get(k.assetId);
    e.text ??= {};
    if (s && text === baseWordText(s, k.wordId)) delete e.text[String(k.wordId)];
    else e.text[String(k.wordId)] = text;
    changed = true;
  }
  if (!changed) return p;
  tidyEdits(next);
  return next;
}

/**
 * Corrects the text of words (key → new text): kept in `asset.transcriptEdits`
 * and written into the captions that show them. "" hides a word from the
 * captions (it is still said: nothing is cut). Text equal to the transcript's
 * own drops the correction.
 */
export function correctWords(p: Project, doc: ScriptDoc, scripts: ScriptSources, changes: Map<string, string> | Iterable<[string, string]>): Project {
  const byKey = new Map(doc.tokens.map((k) => [k.key, k]));
  const next = structuredClone(p);
  let changed = false;
  const dropped: { item: number; word: number }[] = [];
  for (const [key, raw] of changes) {
    const k = byKey.get(key);
    if (!k || k.wordId === undefined) continue;
    const text = raw.replace(/\s+/g, " ").trim();
    const e = editsFor(next, k.assetId);
    if (!e) continue;
    const s = scripts.get(k.assetId);
    const base = s ? baseWordText(s, k.wordId) : undefined;
    e.text ??= {};
    const id = String(k.wordId);
    if (text === base) delete e.text[id];
    else e.text[id] = text;
    changed = true;
    // Translated captions (`subtitles.language`) have words of their own: only the transcript changes.
    if (k.cut || next.subtitles.language) continue;
    const at = captionWordOf(next, k);
    if (!at) continue;
    if (text) next.subtitles.items[at.item].words![at.word].text = text;
    else dropped.push(at);
  }
  if (!changed) return p;
  if (next.subtitles.language) {
    tidyEdits(next);
    return next;
  }
  // Hidden words leave their captions (last first: indexes stay right); an empty caption goes.
  dropped.sort((a, b) => b.item - a.item || b.word - a.word);
  for (const d of dropped) next.subtitles.items[d.item].words!.splice(d.word, 1);
  next.subtitles.items = next.subtitles.items.filter((it) => {
    if (!it.clip || !it.words) return true;
    it.text = itemText(it);
    return it.words.length > 0;
  });
  tidyEdits(next);
  return next;
}

/**
 * A caption phrase starts at this word (`on`), or no longer does: kept in
 * `asset.transcriptEdits.breaks`, and the caption that shows it is split
 * there (or joined with the one before).
 */
export function setCaptionBreak(p: Project, doc: ScriptDoc, key: string, on: boolean): Project {
  const k = doc.tokens.find((x) => x.key === key);
  if (!k || k.wordId === undefined || !!k.br === on) return p;
  const next = structuredClone(p);
  const e = editsFor(next, k.assetId)!;
  const set = new Set(e.breaks ?? []);
  if (on) set.add(k.wordId);
  else set.delete(k.wordId);
  e.breaks = [...set].sort((a, b) => a - b);
  tidyEdits(next);
  if (k.cut || next.subtitles.language) return next;
  const at = captionWordOf(next, k);
  if (!at) return next;
  const items = next.subtitles.items;
  const it = items[at.item];
  const words = it.words!;
  if (on && at.word > 0) {
    const tail = words.splice(at.word);
    const piece: Item = { ...structuredClone(it), id: nextId("s", items.map((x) => x.id ?? "")), start: tail[0].start, words: tail };
    piece.text = itemText(piece);
    it.end = round(Math.max(words[words.length - 1].end, Math.min(it.end, tail[0].start)));
    it.text = itemText(it);
    items.splice(at.item + 1, 0, piece);
  } else if (!on && at.word === 0) {
    // The caption of the same clip right before it takes its words back.
    let prev = -1;
    items.forEach((x, i) => {
      if (i !== at.item && x.clip === it.clip && x.words && x.end <= it.start + 1e-3 && (prev < 0 || x.end > items[prev].end)) prev = i;
    });
    if (prev >= 0) {
      const pv = items[prev];
      pv.words = [...pv.words!, ...words];
      pv.end = it.end;
      pv.text = itemText(pv);
      items.splice(at.item, 1);
    }
  }
  return next;
}

/**
 * Captions made from the text, for the clips whose words are in the script
 * (all of them, or only `clipIds`): one phrase at a time with each word's
 * timing, linked to its clip, with the person's corrections and phrase breaks.
 * Only spoken words: sounds (`event` tokens) are left out.
 * Captions already linked to those clips, and loose captions (linked to no clip) over
 * them, are replaced. Made for every clip, they are in the language spoken again:
 * `subtitles.language` (a translation) is removed.
 */
export function captionsFromScript(p: Project, sources: Sources, doc: ScriptDoc, clipIds?: Iterable<string>): Project {
  const want = clipIds ? new Set(clipIds) : null;
  const byClip = new Map<string, ScriptToken[]>();
  for (const k of doc.tokens) {
    if (k.cut || k.kind === "pause" || (want && !want.has(k.clipId))) continue;
    const list = byClip.get(k.clipId) ?? [];
    list.push(k);
    byClip.set(k.clipId, list);
  }
  if (!byClip.size) return p;
  const next = structuredClone(p);
  const fps = next.format.fps;
  // Spans of these clips on the timeline: loose captions (not linked to any clip) whose middle
  // falls inside one are replaced too, so old captions never pile up under the new ones.
  const spans = [...byClip.keys()].flatMap((id) => {
    const c = next.clips.find((x) => x.id === id);
    return c ? [[c.start, c.start + lengthOf(c, sources, next.assets)] as const] : [];
  });
  const loose = (it: { start: number; end: number; clip?: string }) => {
    if (it.clip && next.clips.some((c) => c.id === it.clip)) return false;
    const mid = (it.start + it.end) / 2;
    return spans.some(([a, b]) => mid >= a && mid < b);
  };
  next.subtitles.items = next.subtitles.items.filter((it) => !(it.clip && byClip.has(it.clip)) && !loose(it));
  // One set of the ids in use, built once (a set per caption made long videos slow).
  const freshId = idMaker("s", next.subtitles.items.map((it) => it.id ?? ""));
  const lim = captionItemLimits(next);
  for (const [clipId, list] of byClip) {
    const c = next.clips.find((x) => x.id === clipId);
    if (!c) continue;
    const clipEnd = c.start + lengthOf(c, sources, next.assets);
    // Phrases never cross a break the person made.
    const chunks: CaptionWord[][] = [[]];
    // A break on a word left out (a sound, a blanked filler) starts the phrase at the next word.
    let br = false;
    for (const k of list) {
      const text = k.text.trim();
      br ||= !!k.br;
      // Sounds ("(cough)", "[Música]") are not speech: never captioned, like the Clean text.
      if (!text || k.kind === "event") continue;
      if (br && chunks[chunks.length - 1].length) chunks.push([]);
      br = false;
      const words = chunks[chunks.length - 1];
      const prev = words[words.length - 1] ?? chunks[chunks.length - 2]?.[chunks[chunks.length - 2].length - 1];
      let start = round(k.start);
      if (prev && start < prev.end) {
        prev.end = round(Math.max(prev.start + 0.01, start));
        start = Math.max(start, prev.end);
      }
      words.push({ text, start, end: round(Math.max(k.end, start + 1 / fps, start + 0.01)) });
    }
    const groups = chunks.flatMap((ch) => (ch.length ? groupWords(ch, lim.words, lim.chars) : []));
    groups.forEach((g, i) => {
      const lastEnd = g[g.length - 1].end;
      const nextStart = i + 1 < groups.length ? groups[i + 1][0].start : clipEnd;
      const end = Math.min(clipEnd, Math.max(lastEnd, Math.min(lastEnd + CAPTION_HOLD, nextStart)));
      const id = freshId();
      next.subtitles.items.push({
        id,
        start: g[0].start,
        end: round(Math.max(end, g[0].start + 1 / fps)),
        text: g.map((x) => x.text).join(" "),
        words: g.map((x) => ({ text: x.text, start: x.start, end: x.end })),
        clip: clipId,
      });
    });
  }
  next.subtitles.items.sort((a, b) => a.start - b.start);
  // Every speech caption made again: they are in the language spoken (not a translation any more).
  if (!want) delete next.subtitles.language;
  return next;
}

/** Normalized text of a list of words (to compare captions with the script). */
const wordsKey = (ws: string[]) => ws.map((w) => w.trim()).filter(Boolean).join(" ");

/**
 * The captions split again for `next`'s look when it fits more or fewer words in
 * a caption than `prev`'s (two lines, a smaller font, a narrower width...): the
 * captions of each clip are made again from the text (`captionsFromScript`),
 * with the person's corrections and phrase breaks, and a caption's own position
 * goes to the new captions that start inside it.
 * Only captions that are the script's words (full captions): key-word captions,
 * captions whose text was changed elsewhere, translated captions (`subtitles.language`)
 * and an edit that also changes the captions are left as they are. Returns `next`
 * itself when nothing is split again.
 */
export function reflowCaptions(prev: Project, next: Project, sources: Sources, scripts: ScriptSources): Project {
  if (next.subtitles.language || !next.subtitles.items.length) return next;
  const a = captionItemLimits(prev);
  const b = captionItemLimits(next);
  if (a.words === b.words && a.chars === b.chars) return next;
  if (JSON.stringify(prev.subtitles.items) !== JSON.stringify(next.subtitles.items)) return next;
  const doc = buildScript(next, sources, scripts);
  const said = new Map<string, string[]>();
  for (const k of doc.tokens) {
    if (k.cut || k.kind === "pause" || k.kind === "event" || !k.text.trim()) continue;
    const list = said.get(k.clipId) ?? [];
    list.push(k.text);
    said.set(k.clipId, list);
  }
  const shown = new Map<string, string[]>();
  for (const it of [...next.subtitles.items].sort((x, y) => x.start - y.start)) {
    if (!it.clip || !said.has(it.clip)) continue;
    const list = shown.get(it.clip) ?? [];
    list.push(...(it.words?.length ? it.words.map((w) => w.text) : it.text.split(/\s+/)));
    shown.set(it.clip, list);
  }
  const ids = new Set([...shown].filter(([id, ws]) => wordsKey(ws) === wordsKey(said.get(id)!)).map(([id]) => id));
  if (!ids.size) return next;
  const made = captionsFromScript(next, sources, doc, ids);
  const old = next.subtitles.items.filter((it) => it.clip && ids.has(it.clip)).sort((x, y) => x.start - y.start);
  const fresh = made.subtitles.items
    .filter((it) => it.clip && ids.has(it.clip))
    .map((it) => {
      const from = old.find((o) => o.clip === it.clip && o.start <= it.start + 1e-6 && it.start < o.end && (o.x !== undefined || o.y !== undefined));
      return from ? { ...it, ...(from.x !== undefined ? { x: from.x } : {}), ...(from.y !== undefined ? { y: from.y } : {}) } : it;
    });
  if (JSON.stringify(fresh.map((it) => [it.start, it.text])) === JSON.stringify(old.map((it) => [it.start, it.text]))) return next;
  const out = structuredClone(next);
  out.subtitles.items = [...out.subtitles.items.filter((it) => !(it.clip && ids.has(it.clip))), ...fresh].sort((x, y) => x.start - y.start);
  return out;
}

/**
 * The analysis' suggested cuts still in the edit: the played words of each one (accept them to cut).
 * Only the cuts the analysis turned on, unless `o.all` (the review also lists the ones it was not sure of).
 */
export function suggestedCuts(doc: ScriptDoc, scripts: ScriptSources, o: { all?: boolean } = {}): { cut: CutSuggestion; keys: string[] }[] {
  const out = new Map<string, { cut: CutSuggestion; keys: string[] }>();
  const owner = new Map<string, Map<number, CutSuggestion>>();
  for (const k of doc.tokens) {
    if (k.cut || k.wordId === undefined) continue;
    let m = owner.get(k.assetId);
    if (!m) {
      m = new Map();
      for (const c of scripts.get(k.assetId)?.analysis?.cuts ?? []) {
        if ((!c.enabled && !o.all) || c.reason === "pausa") continue;
        for (let i = c.from; i <= c.to; i++) m.set(i, c);
      }
      owner.set(k.assetId, m);
    }
    const c = m.get(k.wordId);
    if (!c) continue;
    const id = `${k.assetId}:${c.id}`;
    const e = out.get(id) ?? { cut: c, keys: [] };
    e.keys.push(k.key);
    out.set(id, e);
  }
  return [...out.values()];
}
