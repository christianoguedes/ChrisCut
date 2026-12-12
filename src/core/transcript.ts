/**
 * Transcripts and automatic cuts. Browser-safe (no Node imports): the server
 * stores and analyses transcripts, the UI shows the diff and applies the cuts
 * through these pure functions (so the result is undoable with Ctrl+Z).
 *
 * Flow:
 *   1. ElevenLabs Scribe transcribes a library video VERBATIM (fillers, false
 *      starts, repetitions, audio events such as "(risos)"), one entry per word
 *      with source-media times → `Transcript`.
 *   2. Claude (Claude Code via the Agent SDK) reads it and returns a
 *      `TranscriptAnalysis`: a readable ("bonito") display text for each kept
 *      word and suggested cuts (errors, repeated takes, hesitations, odd sounds…).
 *   3. The UI shows verbatim text (struck-through cuts) beside the clean text.
 *      The user toggles cuts and the long-pause rule, then inserts the video on
 *      the timeline already cut (`insertTranscribed`), optionally with captions
 *      carrying per-word timings.
 *
 * All times here are seconds in the SOURCE media unless the name says otherwise.
 */
import { isAnimationAsset, type Clip, type Project, type SubtitleItem, type SubtitleStyle } from "../schema/project.js";
import { captionMaxChars, groupWords, type CaptionWord } from "./captions.js";
import { nextId, snapFrame } from "./edit.js";
import { t } from "../i18n/index.js";

/** One token of the verbatim transcript. */
export interface TranscriptWord {
  /** Index in `Transcript.words` (stable id used by analyses and cuts). */
  id: number;
  /** As spoken ("é", "tipo", "né", "a-a-amanhã"); for events, e.g. "(risos)". */
  text: string;
  start: number;
  end: number;
  /** "event": a non-speech sound tagged by ElevenLabs (laughter, cough, noise…). */
  type: "word" | "event";
  speaker?: string;
}

export interface Transcript {
  assetId: string;
  /** ISO 639 code reported by the engine (e.g. "pt", "por"). */
  language: string;
  /** Media duration, seconds. */
  duration: number;
  words: TranscriptWord[];
  /** Model id used (e.g. "scribe_v1", "whisper-large-v3-turbo-q5_0"). */
  model: string;
  /** Engine that made it: ElevenLabs Scribe (online) or whisper.cpp on this computer. Absent: "elevenlabs" (older transcripts). */
  engine?: "elevenlabs" | "local";
  createdAt: string;
  /** Content key of the media file (re-transcribe when the file changes). */
  contentKey?: string;
}

export type CutReason =
  /** Wrong word / slip the speaker then corrects. */
  | "erro"
  /** A sentence said again (keep the last good take). */
  | "repeticao"
  /** "é…", "hã", "tipo", "né" used as filler. */
  | "hesitacao"
  /** Cough, laugh, noise, breath, odd sound. */
  | "som"
  /** Long pause between phrases (computed, not from Claude). */
  | "pausa"
  /** Off-topic talk, "corta essa parte", talking to the camera operator… */
  | "fora"
  | "outro";

/** A suggested cut: removes words `from..to` (inclusive ids) or, for pauses, a time range. */
export interface CutSuggestion {
  /** Stable within an analysis ("c1", "c2"…; pause cuts: "p<fromWordId>"). */
  id: string;
  reason: CutReason;
  /** First and last word id removed (inclusive). Pause cuts: the words around the gap (from = word before, to = word after), nothing removed. */
  from: number;
  to: number;
  /** Source-time range removed. For word cuts: words[from].start .. words[to].end (padding is applied later). */
  start: number;
  end: number;
  /** Short explanation in the interface language for the user ("repetiu a frase; ficou a 2ª tentativa"). */
  note?: string;
  /** Default state in the UI. */
  enabled: boolean;
}

/** Claude's reading of a transcript. */
export interface TranscriptAnalysis {
  /**
   * Readable text per word id, for words that are NOT inside a suggested cut:
   * punctuation, capitalization and obvious transcription fixes
   * ("pra" stays "pra"; "nos" → "nós" when meant). Empty string drops the word
   * from the clean text and captions without cutting it from the video
   * (e.g. a quick "né" in the middle of a sentence).
   * Words missing here fall back to their verbatim `text`.
   */
  display: Record<number, string>;
  cuts: CutSuggestion[];
  /** One-paragraph summary in Portuguese of what was suggested and why. */
  summary?: string;
  /** Model used for the analysis. */
  model?: string;
  createdAt: string;
  /** Extra instructions the user gave for this analysis ("seja mais agressivo"). */
  instructions?: string;
}

/** Options of the cut screen. */
export interface CutOptions {
  /** Cut pauses between words longer than this (seconds); null = rule off. */
  pauseMin: number | null;
  /** Silence kept on each side of a cut, seconds (default 0.12). */
  pad?: number;
}

/** What GET /api/transcripts/:assetId returns. */
export interface TranscriptBundle {
  transcript: Transcript;
  analysis: TranscriptAnalysis | null;
  /** Analysis failed (Claude not signed in, bad output…): show it, cuts can still be made by hand / pauses. */
  analysisError?: string;
}

/** A kept piece of the source media. */
export interface KeptRange {
  start: number;
  end: number;
}

/** Default silence kept on each side of a cut (s). */
export const DEFAULT_PAD = 0.12;
/** Kept pieces shorter than this are dropped (2 frames at 30 fps). */
const MIN_PIECE = 2 / 30;
/** Seconds a caption stays after its last word (same as the animated subtitles). */
const CAPTION_HOLD = 0.35;

const r6 = (tt: number) => Math.round(tt * 1e6) / 1e6;

/** Length of the media: the reported duration, or the end of the last word. */
function mediaEnd(tt: Transcript): number {
  const last = tt.words.length ? tt.words[tt.words.length - 1].end : 0;
  return tt.duration > 0 ? Math.max(tt.duration, last) : last;
}

/**
 * Cuts for pauses longer than `pauseMin` between consecutive words (also before
 * the first and after the last word). Ids are "p<fromWordId>"; enabled: true.
 * The removed range leaves `pad` of silence next to each word.
 *
 * - between words i and i+1: id "p<i>", from = i, to = i + 1;
 * - before the first word (leading): id "p-1", from = -1, to = 0, start = 0,
 *   end = words[0].start - pad (≤ the first word's start);
 * - after the last word (trailing): id "p<lastId>", from = lastId,
 *   to = words.length, start = last.end + pad, end = media duration.
 * Pause cuts remove no words (cleanText ignores them).
 */
export function pauseCuts(tt: Transcript, pauseMin: number, pad = DEFAULT_PAD): CutSuggestion[] {
  const w = tt.words;
  if (!w.length) return [];
  const end = mediaEnd(tt);
  const out: CutSuggestion[] = [];
  const add = (from: number, to: number, a: number, b: number, gap: number) => {
    if (gap > pauseMin && b - a > 1e-6) out.push({ id: `p${from}`, reason: "pausa", from, to, start: r6(a), end: r6(b), enabled: true });
  };
  add(-1, 0, 0, w[0].start - pad, w[0].start);
  for (let i = 0; i + 1 < w.length; i++) add(w[i].id, w[i + 1].id, w[i].end + pad, w[i + 1].start - pad, w[i + 1].start - w[i].end);
  const last = w[w.length - 1];
  add(last.id, w.length, last.end + pad, end, end - last.end);
  return out;
}

/**
 * Source range removed by a word cut: the words plus the silence around them,
 * keeping `pad` (or half the gap, when shorter) next to the neighbours. A cut
 * at the very start/end of the media removes up to the edge.
 */
function wordCutRange(tt: Transcript, c: CutSuggestion, pad: number): KeptRange | null {
  const w = tt.words;
  const from = Math.max(0, Math.min(c.from, c.to));
  const to = Math.min(w.length - 1, Math.max(c.from, c.to));
  if (!w.length || from > to) return null;
  const first = w[from];
  const last = w[to];
  const prev = from > 0 ? w[from - 1] : null;
  const next = to + 1 < w.length ? w[to + 1] : null;
  const start = prev ? prev.end + Math.min(pad, Math.max(0, first.start - prev.end) / 2) : 0;
  const end = next ? next.start - Math.min(pad, Math.max(0, next.start - last.end) / 2) : mediaEnd(tt);
  return { start: Math.min(start, first.start), end: Math.max(end, last.end) };
}

/**
 * The pause cuts in effect: those of the `pauseMin` rule (minus any the user
 * turned off, i.e. a "pausa" cut with the same id and enabled: false in
 * `cuts`), plus enabled "pausa" cuts passed in `cuts`.
 */
function activePauseCuts(tt: Transcript, cuts: CutSuggestion[], opts: CutOptions): CutSuggestion[] {
  const pad = opts.pad ?? DEFAULT_PAD;
  const given = new Map(cuts.filter((c) => c.reason === "pausa").map((c) => [c.id, c]));
  const out = opts.pauseMin === null || opts.pauseMin === undefined ? [] : pauseCuts(tt, opts.pauseMin, pad).filter((c) => given.get(c.id)?.enabled !== false);
  const ids = new Set(out.map((c) => c.id));
  for (const c of given.values()) if (c.enabled && !ids.has(c.id)) out.push(c);
  return out;
}

/**
 * Source ranges to keep, in order: the whole media minus the enabled cuts
 * (word cuts expanded to the silence around them, keeping `pad`), merged,
 * dropping pieces shorter than 2 frames at 30 fps.
 *
 * Pause cuts come from `opts.pauseMin` (see `pauseCuts`); a "pausa" cut in
 * `cuts` with enabled: false turns that pause off, an enabled one is applied.
 */
export function keptRanges(tt: Transcript, cuts: CutSuggestion[], opts: CutOptions): KeptRange[] {
  const pad = opts.pad ?? DEFAULT_PAD;
  const end = mediaEnd(tt);
  if (end <= 0) return [];
  const removed: KeptRange[] = [];
  for (const c of cuts) {
    if (!c.enabled || c.reason === "pausa") continue;
    const r = wordCutRange(tt, c, pad);
    if (r) removed.push(r);
  }
  for (const c of activePauseCuts(tt, cuts, opts)) removed.push({ start: c.start, end: c.end });
  const sorted = removed
    .map((r) => ({ start: Math.max(0, r.start), end: Math.min(end, r.end) }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const kept: KeptRange[] = [];
  let cursor = 0;
  for (const r of sorted) {
    if (r.start > cursor) kept.push({ start: cursor, end: r.start });
    cursor = Math.max(cursor, r.end);
  }
  if (cursor < end) kept.push({ start: cursor, end });
  return kept.filter((k) => k.end - k.start >= MIN_PIECE - 1e-9).map((k) => ({ start: r6(k.start), end: r6(k.end) }));
}

/** Ids of the words removed by enabled word cuts (pauses remove no words). */
function cutWordIds(tt: Transcript, cuts: CutSuggestion[]): Set<number> {
  const ids = new Set<number>();
  for (const c of cuts) {
    if (!c.enabled || c.reason === "pausa") continue;
    const a = Math.max(0, Math.min(c.from, c.to));
    const b = Math.min(tt.words.length - 1, Math.max(c.from, c.to));
    for (let i = a; i <= b; i++) ids.add(i);
  }
  return ids;
}

/** Readable text of a kept word ("" = left out of text and captions). Events only show when the analysis gives them a text. */
function displayOf(w: TranscriptWord, a: TranscriptAnalysis | null): string {
  const d = a?.display?.[w.id];
  if (typeof d === "string") return d.trim();
  return w.type === "event" ? "" : w.text.trim();
}

/** The kept words with their readable text, in order. */
function cleanWords(tt: Transcript, a: TranscriptAnalysis | null, cuts: CutSuggestion[]): { w: TranscriptWord; text: string }[] {
  const cut = cutWordIds(tt, cuts);
  const out: { w: TranscriptWord; text: string }[] = [];
  for (const w of tt.words) {
    if (cut.has(w.id)) continue;
    const text = displayOf(w, a);
    if (text) out.push({ w, text });
  }
  return out;
}

/** Clean ("bonito") text of what stays, sentences joined with spaces. */
export function cleanText(tt: Transcript, a: TranscriptAnalysis | null, cuts: CutSuggestion[]): string {
  return cleanWords(tt, a, cuts)
    .map((x) => x.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?…])/g, "$1")
    .trim();
}

/** Timeline end of a clip, Infinity when it cannot be known without the media. */
function clipEnd(c: Clip): number {
  if (c.duration !== undefined) return c.start + c.duration;
  if (c.out !== undefined) return c.start + (c.out - c.in) / (c.speed ?? 1);
  return Infinity;
}

/**
 * Inserts the asset on the timeline at `at` (timeline seconds), one clip per
 * kept range, back to back (same track as other video, or a new one), and,
 * when `captions` is true, subtitle items built from the clean text with
 * per-word timings mapped to timeline time (grouped like the subtitles
 * inspector does; existing subtitles overlapping the inserted span are
 * replaced). Returns a new project (does not mutate `p`).
 *
 * Track: the first track (bottom up) that holds video and has nothing in the
 * inserted span, else the first empty track, else a new track on top. Each
 * clip plays picture and sound of the asset, like any clip. Clip starts land
 * on whole frames, each clip running up to the next one (no gaps).
 */
export function insertTranscribed(
  p: Project,
  args: {
    assetId: string;
    transcript: Transcript;
    analysis: TranscriptAnalysis | null;
    cuts: CutSuggestion[];
    options: CutOptions;
    at: number;
    captions: boolean;
    /** Put the clips on this track (it must be free in the inserted span). */
    track?: string;
    /** Caption look to use (replaces the project's subtitle style). */
    style?: Partial<SubtitleStyle>;
  },
): Project {
  const next = structuredClone(p);
  if (args.style) Object.assign(next.subtitles.style, args.style);
  const asset = next.assets.find((a) => a.id === args.assetId);
  if (!asset) throw new Error(t("edit.noAsset", { assetId: args.assetId }));
  if (asset.type === "image" || isAnimationAsset(asset)) throw new Error(t("transcriptCore.notAv", { assetId: args.assetId }));
  const fps = next.format.fps;
  const tt = args.transcript;
  const kept = keptRanges(tt, args.cuts, args.options);
  const at = snapFrame(Math.max(0, args.at), fps);

  const pieces: { start: number; in: number; out: number }[] = [];
  let cum = 0;
  for (const k of kept) {
    const start = snapFrame(at + cum, fps);
    cum += k.end - k.start;
    const end = snapFrame(at + cum, fps);
    if (end - start < 1 / fps - 1e-9) continue;
    pieces.push({ start: r6(start), in: r6(k.start), out: r6(k.start + (end - start)) });
  }
  if (!pieces.length) throw new Error(t("transcriptCore.nothingLeft"));
  const last = pieces[pieces.length - 1];
  const spanEnd = r6(last.start + (last.out - last.in));

  const busy = (trackId: string) => next.clips.some((c) => c.track === trackId && c.start < spanEnd - 1e-6 && clipEnd(c) > at + 1e-6);
  const videoAssets = new Set(next.assets.filter((a) => a.type === "video").map((a) => a.id));
  const holdsVideo = (trackId: string) => next.clips.some((c) => c.track === trackId && videoAssets.has(c.asset));
  const free = next.tracks.filter((tr) => !busy(tr.id));
  let trackId = args.track && next.tracks.some((tr) => tr.id === args.track) ? args.track : (free.find((tr) => holdsVideo(tr.id)) ?? free.find((tr) => !next.clips.some((c) => c.track === tr.id)))?.id;
  if (!trackId) {
    trackId = nextId("v", next.tracks.map((tr) => tr.id));
    next.tracks.push({ id: trackId, name: next.tracks.length ? t("edit.trackN", { n: next.tracks.length + 1 }) : t("transcriptCore.video"), hidden: false, muted: false, locked: false });
  }
  const taken = next.clips.map((c) => c.id);
  const group = nextId("tr", next.clips.map((c) => c.transcript ?? ""));
  const pieceIds: string[] = [];
  for (const pc of pieces) {
    const id = nextId("c", taken);
    taken.push(id);
    pieceIds.push(id);
    next.clips.push({
      transcript: group,
      id,
      asset: asset.id,
      track: trackId,
      start: pc.start,
      in: pc.in,
      out: pc.out,
      transform: { fit: "contain", scale: 1, rotation: 0, opacity: 1 },
      audio: { volume: 1, muted: false },
    });
  }
  if (next.duration !== undefined && next.duration < spanEnd) next.duration = spanEnd;

  if (args.captions) {
    // Words per piece: a caption never spans a cut, and belongs to the clip that plays it.
    const perPiece: CaptionWord[][] = pieces.map(() => []);
    for (const { w, text } of cleanWords(tt, args.analysis, args.cuts)) {
      // The clip that plays the middle of the word; words inside a removed range get no caption.
      const mid = (w.start + w.end) / 2;
      const pi = pieces.findIndex((x) => mid >= x.in - 1e-6 && mid <= x.out + 1e-6);
      if (pi < 0) continue;
      const pc = pieces[pi];
      const words = perPiece[pi];
      const map = (s: number) => pc.start + (Math.min(Math.max(s, pc.in), pc.out) - pc.in);
      let start = r6(map(w.start));
      const end = r6(Math.max(map(w.end), start + 1 / fps));
      const prev = words[words.length - 1];
      if (prev && start < prev.end) {
        // Overlapping timings (or two words of the same instant): keep them in order.
        prev.end = r6(Math.max(prev.start + 0.01, start));
        start = Math.max(start, prev.end);
      }
      words.push({ text, start, end: Math.max(end, start + 0.01) });
    }
    next.subtitles.items = next.subtitles.items.filter((it) => !(it.start < spanEnd - 1e-6 && it.end > at + 1e-6));
    const ids = next.subtitles.items.map((it) => it.id ?? "");
    const items: SubtitleItem[] = [];
    perPiece.forEach((words, pi) => {
      const pc = pieces[pi];
      const pieceEnd = r6(pc.start + (pc.out - pc.in));
      const groups = groupWords(words, next.subtitles.style.wordsPerGroup, captionMaxChars(next));
      groups.forEach((g, i) => {
        const lastEnd = g[g.length - 1].end;
        const nextStart = i + 1 < groups.length ? groups[i + 1][0].start : pieceEnd;
        const end = Math.min(pieceEnd, Math.max(lastEnd, Math.min(lastEnd + CAPTION_HOLD, nextStart)));
        const id = nextId("s", ids);
        ids.push(id);
        items.push({
          id,
          start: g[0].start,
          end: r6(Math.max(end, g[0].start + 1 / fps)),
          text: g.map((x) => x.text).join(" "),
          words: g.map((x) => ({ text: x.text, start: x.start, end: x.end })),
          clip: pieceIds[pi],
        });
      });
    });
    next.subtitles.items.push(...items);
    next.subtitles.items.sort((a, b) => a.start - b.start);
  }
  return next;
}

/** The clips of a transcription insert and the captions linked to them, with the span they cover. */
export function transcriptGroup(p: Project, group: string): { clips: Clip[]; track: string; start: number; end: number } | null {
  const clips = p.clips.filter((c) => c.transcript === group);
  if (!clips.length) return null;
  const ids = new Set(clips.map((c) => c.id));
  const start = Math.min(...clips.map((c) => c.start));
  let end = Math.max(...clips.map((c) => clipEnd(c)));
  for (const it of p.subtitles.items) if (it.clip && ids.has(it.clip)) end = Math.max(end, it.end);
  return { clips, track: clips[0].track, start, end };
}

/**
 * "Edit transcript": replaces the clips of a transcription insert (and the
 * captions linked to them) with a new cut of the same video, starting where
 * the old one started, on the same track. What came after the old cut on the
 * timeline (clips and subtitles starting at or after its end) moves by the
 * difference in length, so nothing overlaps and nothing leaves a gap.
 */
export function replaceTranscribed(
  p: Project,
  group: string,
  args: Omit<Parameters<typeof insertTranscribed>[1], "at" | "track">,
): Project {
  const old = transcriptGroup(p, group);
  if (!old) throw new Error(t("transcriptCore.gone"));
  const ids = new Set(old.clips.map((c) => c.id));
  const base = structuredClone(p);
  base.clips = base.clips.filter((c) => !ids.has(c.id));
  base.subtitles.items = base.subtitles.items.filter((it) => !(it.clip && ids.has(it.clip)));
  const fps = base.format.fps;
  const kept = keptRanges(args.transcript, args.cuts, args.options);
  const newLen = snapFrame(kept.reduce((s, r) => s + r.end - r.start, 0), fps);
  const oldLen = old.end - old.start;
  const d = r6(snapFrame(old.start + newLen, fps) - snapFrame(old.start + oldLen, fps));
  const eps = 1e-6;
  if (Math.abs(d) > eps) {
    for (const c of base.clips) if (c.start >= old.end - eps) c.start = r6(Math.max(0, c.start + d));
    for (const it of base.subtitles.items) {
      if (it.start < old.end - eps) continue;
      it.start = r6(it.start + d);
      it.end = r6(it.end + d);
      if (it.words) for (const w of it.words) ((w.start = r6(w.start + d)), (w.end = r6(w.end + d)));
    }
    if (base.duration !== undefined) base.duration = r6(Math.max(0.1, base.duration + d));
  }
  const next = insertTranscribed(base, { ...args, at: old.start, track: old.track });
  // Keep the transcription id, so the next "Edit transcript" finds the clips again.
  const before = new Set(base.clips.map((c) => c.transcript));
  for (const c of next.clips) if (c.transcript && !before.has(c.transcript)) c.transcript = group;
  return next;
}
