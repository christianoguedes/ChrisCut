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
 *   before the first / after the last clip of a transcription insert. Edits
 *   made on the timeline (trims, cuts, deletes) show up here the same way.
 * - Deleting words cuts that part of the clip and pulls everything after it
 *   left (ripple, on every track); restoring puts it back; moving, copying
 *   and pasting insert pieces of the same file at a word boundary.
 *
 * Times: `src*` are seconds in the source file, `start`/`end` timeline seconds.
 */
import { clipSpeed, type Clip, type Project } from "../schema/project.js";
import { assetIndex, clipIndex, idMaker, lengthOf, mapList, nextId, snapFrame, splitClip, syncLinked, type Sources } from "./edit.js";
import { CAPTION_HOLD, DEFAULT_PAD, type CutSuggestion, type Transcript, type TranscriptAnalysis } from "./transcript.js";
import { captionMaxChars, groupWords, type CaptionWord } from "./captions.js";

/** Silences at least this long (s) get their own token, to read and delete. */
export const PAUSE_MIN = 1;
const PAD = DEFAULT_PAD;
const EPS = 1e-6;

export interface ScriptSource {
  transcript: Transcript;
  analysis?: TranscriptAnalysis | null;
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
  /** A caption phrase starts at this word (`asset.transcriptEdits.breaks`). */
  br?: boolean;
  srcStart: number;
  srcEnd: number;
  /** Timeline times (played tokens only). */
  start: number;
  end: number;
  speaker?: string;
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
}

/** A piece of a file, to insert somewhere (move, copy/paste). */
export interface ScriptSegment {
  /** Clip the piece comes from (its settings are copied). */
  template: Clip;
  from: number;
  to: number;
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;
/** Timeline time at which a clip shows source time `src` (in/out are in file time; the clip may play faster or slower). */
const toTimeline = (c: Clip, src: number) => c.start + (src - c.in) / clipSpeed(c);
/** Source seconds a clip plays: its timeline length × its speed. */
const srcLength = (c: Clip, sources: Sources, p: Project) => lengthOf(c, sources, p.assets) * clipSpeed(c);

/** Clips whose speech goes in the script: from a transcribed file, audible. */
function scriptClips(p: Project, sources: Sources, scripts: ScriptSources): Clip[] {
  const tracks = new Map(p.tracks.map((tr, i) => [tr.id, { tr, i }]));
  return p.clips
    .filter((c) => {
      const tr = tracks.get(c.track);
      return scripts.has(c.asset) && tr && !tr.tr.muted && !c.audio.muted && lengthOf(c, sources, p.assets) > EPS;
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

/** First index of sorted `list` whose value is > x. */
function upperBound(list: number[], x: number): number {
  let a = 0;
  let b = list.length;
  while (a < b) {
    const c = (a + b) >> 1;
    if (list[c] <= x) a = c + 1;
    else b = c;
  }
  return a;
}

/**
 * Everything the text depends on, kept from the last build: the clips that
 * speak (in order, with their lengths), each one's transcript and the
 * person's text edits of its file, and the pause threshold. The store shares
 * unchanged clips and `transcriptEdits` between projects (src/core/share.ts),
 * so comparing by identity says "nothing the text shows changed" without
 * reading a word: a caption style commit, a b-roll edit or a progress event
 * gives back the same document.
 */
interface ScriptMemo {
  clips: Clip[];
  /** Each clip's length, start, in and speed as numbers too: code that changed a clip in place (never the editor) still gets a new text. */
  lens: number[];
  at: number[];
  sources: (ScriptSource | undefined)[];
  edits: unknown[];
  pauseMin: number;
  doc: ScriptDoc;
}
let memo: ScriptMemo | null = null;

/** Builds the script of the edit. The result is shared (the same object while its inputs are the same): never change it. */
export function buildScript(p: Project, sources: Sources, scripts: ScriptSources, opts: ScriptOptions = {}): ScriptDoc {
  const pauseMin = Math.max(0.1, opts.pauseMin ?? PAUSE_MIN);
  const clips = scriptClips(p, sources, scripts);
  const lens = clips.map((c) => lengthOf(c, sources, p.assets));
  const assets = assetIndex(p.assets);
  const srcs = clips.map((c) => scripts.get(c.asset));
  const eds = clips.map((c) => assets.get(c.asset)?.transcriptEdits);
  const used = new Set(p.clips.map((c) => c.asset));
  const untranscribed = p.assets
    .filter((a) => used.has(a.id) && !scripts.has(a.id) && (a.type === "video" || a.type === "audio") && sourceHasAudio(sources, a.id))
    .map((a) => a.id);
  const at = clips.flatMap((c) => [c.start, c.in, clipSpeed(c)]);
  const m = memo;
  if (
    m &&
    m.pauseMin === pauseMin &&
    m.clips.length === clips.length &&
    clips.every((c, i) => c === m.clips[i] && lens[i] === m.lens[i] && srcs[i] === m.sources[i] && eds[i] === m.edits[i]) &&
    at.every((x, i) => x === m.at[i])
  ) {
    const same = m.doc.untranscribed.length === untranscribed.length && untranscribed.every((id, i) => id === m.doc.untranscribed[i]);
    if (!same) m.doc = { ...m.doc, untranscribed };
    return m.doc;
  }
  const doc = buildScriptDoc(p, clips, lens, scripts, pauseMin, untranscribed);
  memo = { clips, lens, at, sources: srcs, edits: eds, pauseMin, doc };
  return doc;
}

function buildScriptDoc(p: Project, clips: Clip[], lens: number[], scripts: ScriptSources, pauseMin: number, untranscribed: string[]): ScriptDoc {
  const edits = editsOf(p);
  /** What a word shows and its marks: the person's correction, else the analysis' text, else as said. */
  const wordFields = (asset: string, s: ScriptSource, w: { id: number; text: string }): Pick<ScriptToken, "text" | "wordId" | "edited" | "br"> => {
    const e = edits.get(asset);
    const own = e?.text[String(w.id)];
    const out: Pick<ScriptToken, "text" | "wordId" | "edited" | "br"> = { text: own ?? baseWordText(s, w.id) ?? w.text, wordId: w.id };
    if (own !== undefined) out.edited = true;
    if (e?.breaks.has(w.id)) out.br = true;
    return out;
  };
  const blocks: ScriptBlock[] = [];
  const lenOf = new Map(clips.map((c, i) => [c.id, lens[i]]));
  /** Where each clip's piece of the file ends (source time): its start plus its timeline length × its speed. */
  const srcEnd = new Map(clips.map((c, i) => [c.id, c.in + lens[i] * clipSpeed(c)]));
  const order = new Map(clips.map((c, i) => [c, i]));
  /**
   * The pieces of each file, indexed once (a long edit has hundreds of pieces of one file, and
   * every piece and every cut word asks about the others):
   * - `ins` / `maxEnd`: the pieces by where they start in the file, with the furthest end so far;
   * - `ends` / `endOrder`: where they end, with their place in the script;
   * - `lo` / `hi`: the source ranges the file plays somewhere, merged (a word played anywhere is not "cut").
   */
  interface Pieces {
    clips: Clip[];
    ins: number[];
    maxEnd: number[];
    ends: number[];
    endOrder: number[];
    lo: number[];
    hi: number[];
  }
  const pieces = new Map<string, Pieces>();
  for (const c of clips) {
    let f = pieces.get(c.asset);
    if (!f) pieces.set(c.asset, (f = { clips: [], ins: [], maxEnd: [], ends: [], endOrder: [], lo: [], hi: [] }));
    f.clips.push(c);
  }
  for (const f of pieces.values()) {
    const byIn = [...f.clips].sort((a, b) => a.in - b.in);
    let max = -Infinity;
    for (const c of byIn) {
      f.ins.push(c.in);
      max = Math.max(max, srcEnd.get(c.id)!);
      f.maxEnd.push(max);
    }
    const byEnd = [...f.clips].sort((a, b) => srcEnd.get(a.id)! - srcEnd.get(b.id)!);
    for (const c of byEnd) {
      f.ends.push(srcEnd.get(c.id)!);
      f.endOrder.push(order.get(c)!);
    }
    // Half-open ranges [in - EPS, end - EPS): their union is the same set whether merged or not.
    for (const c of byIn) {
      const lo = c.in - EPS;
      const hi = srcEnd.get(c.id)! - EPS;
      const n = f.lo.length;
      if (n && lo <= f.hi[n - 1]) f.hi[n - 1] = Math.max(f.hi[n - 1], hi);
      else {
        f.lo.push(lo);
        f.hi.push(hi);
      }
    }
  }
  const isPlayed = (asset: string, mid: number) => {
    const f = pieces.get(asset);
    if (!f) return false;
    const i = upperBound(f.lo, mid) - 1;
    return i >= 0 && mid < f.hi[i];
  };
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
  const firstOf = new Map<string, Clip>();
  const fromTranscript = new Set<string>();
  for (const c of clips) {
    const f = firstOf.get(c.asset);
    if (!f || c.in < f.in - EPS) firstOf.set(c.asset, c);
    if (c.transcript) fromTranscript.add(c.asset);
  }
  /** The source gap after clip c (from its end to the next piece of the file), if c owns it. */
  const gapAfter = (c: Clip): [number, number] | null => {
    const e = srcEnd.get(c.id)!;
    const f = pieces.get(c.asset)!;
    // Another piece plays on past this end (it starts at or before it and ends after it; c itself ends at e)...
    const n = upperBound(f.ins, e + EPS);
    if (n && f.maxEnd[n - 1] > e + EPS) return null;
    // ...or ends at the same point and comes first (c's own place is not before itself).
    const mine = order.get(c)!;
    for (let i = upperBound(f.ends, e - 2 * EPS); i < f.ends.length && f.ends[i] <= e + 2 * EPS; i++) {
      if (Math.abs(f.ends[i] - e) <= EPS && f.endOrder[i] < mine) return null;
    }
    // The next piece of the file: the first one that starts after this end.
    if (n < f.ins.length) return [e, f.ins[n]];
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
    // The file's opening, cut by a transcription insert.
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

  return { blocks, tokens: blocks.flatMap((b) => b.tokens), untranscribed };
}

function sourceHasAudio(sources: Sources, id: string): boolean {
  const s = sources instanceof Map ? sources.get(id) : sources[id];
  return !s || s.kind === "audio" || (s as { hasAudio?: boolean }).hasAudio !== false;
}

/** About how many transcript words a drawn piece of a paragraph holds. */
export const CHUNK_WORDS = 160;
const CHUNK_MIN = 60;
const CHUNK_SLACK = 48;
const CHUNK_MAX = 600;
const SENTENCE_END = /[.!?…]["'”’)\]]*$/;

/**
 * Where to split a paragraph's tokens into the pieces the Text screen draws (it only draws the
 * ones near what is on screen): the end index (exclusive) of each piece.
 *
 * The places depend on the words themselves, not on a count from the paragraph's start: a piece
 * ends at the first sentence end (or pause, cut edge, clip change, caption break) after the
 * transcript's word numbers pass a multiple of CHUNK_WORDS, so cutting or restoring words
 * somewhere leaves every other piece exactly as it was (and its drawing reusable).
 */
export function chunkEnds(tokens: ScriptToken[]): number[] {
  const ends: number[] = [];
  let n = 0;
  // Tokens since a split became due (-1: not due).
  let due = -1;
  let bucket: string | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const k = tokens[i];
    if (n > 0 && due >= 0) {
      const prev = tokens[i - 1];
      const soft = prev.kind === "pause" || prev.clipId !== k.clipId || prev.cut !== k.cut || !!k.br || SENTENCE_END.test(prev.text);
      if (soft || due >= CHUNK_SLACK) {
        ends.push(i);
        n = 0;
        due = -1;
      }
    }
    n++;
    if (due >= 0) due++;
    else if (n >= CHUNK_MAX) due = 0;
    if (k.wordId !== undefined) {
      const b = `${k.assetId}:${Math.floor(k.wordId / CHUNK_WORDS)}`;
      if (due < 0 && bucket !== undefined && b !== bucket && n >= CHUNK_MIN) due = 0;
      bucket = b;
    }
  }
  if (n > 0) ends.push(tokens.length);
  return ends;
}

/** The played tokens of a document in reading order, and whether their times only go forward. */
const playedTokens = new WeakMap<ScriptToken[], { list: ScriptToken[]; ordered: boolean }>();

/** The played token under timeline time t (the playhead), if any: the first one in reading order. */
export function tokenAt(doc: ScriptDoc, tt: number): ScriptToken | undefined {
  let ix = playedTokens.get(doc.tokens);
  if (!ix) {
    const list = doc.tokens.filter((k) => !k.cut);
    let ordered = true;
    for (let i = 1; i < list.length && ordered; i++) ordered = list[i].start >= list[i - 1].start && list[i].end >= list[i - 1].end;
    playedTokens.set(doc.tokens, (ix = { list, ordered }));
  }
  const { list } = ix;
  // Two tracks speaking at once, or words that overlap in the transcript: in reading order, one by one.
  if (!ix.ordered) return list.find((k) => tt >= k.start - EPS && tt < k.end - EPS);
  // Starts and ends both only grow: the tokens that end after t are a tail of the list and the ones
  // that started by t a head, so the first match is the first that ends after t (if it has started).
  let a = 0;
  let b = list.length;
  while (a < b) {
    const c = (a + b) >> 1;
    if (tt < list[c].end - EPS) b = c;
    else a = c + 1;
  }
  const k = list[a];
  return k && tt >= k.start - EPS ? k : undefined;
}

/** Folded texts by the text they come from: a script says the same few thousand words over and over. */
const folds = new Map<string, string>();
const fold = (s: string) => {
  let f = folds.get(s);
  if (f === undefined) {
    f = s
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
    if (folds.size > 50000) folds.clear();
    folds.set(s, f);
  }
  return f;
};

/** The words of a document (no pauses) with their folded text, made once per document. */
const searchWords = new WeakMap<ScriptToken[], { words: ScriptToken[]; folded: string[] }>();
/** The last search: typing one more letter of a word only looks at the words that matched so far. */
let lastSearch: { tokens: ScriptToken[]; q: string[]; at: number[]; hits: string[][] } | null = null;

/**
 * Every place where the words of `query` are said in a row (accents and punctuation ignored): token keys of each match.
 * The result is shared (asking again for the same document and query gives the same array): never change it.
 */
export function searchScript(doc: ScriptDoc, query: string): string[][] {
  const q = fold(query).split(" ").filter(Boolean);
  if (!q.length) return [];
  let ix = searchWords.get(doc.tokens);
  if (!ix) {
    const words = doc.tokens.filter((k) => k.kind !== "pause");
    searchWords.set(doc.tokens, (ix = { words, folded: words.map((k) => fold(k.text)) }));
  }
  const { words, folded } = ix;
  const last = lastSearch?.tokens === doc.tokens ? lastSearch : null;
  if (last && last.q.length === q.length && q.every((x, i) => x === last.q[i])) return last.hits;
  const match = (i: number) =>
    q.length === 1
      ? folded[i].includes(q[0])
      : q.every((part, j) => (j === 0 ? folded[i].endsWith(part) : j === q.length - 1 ? folded[i + j].startsWith(part) : folded[i + j] === part));
  const at: number[] = [];
  // One word that contains the last one searched: it can only be in the words that had that one.
  if (last && q.length === 1 && last.q.length === 1 && q[0].includes(last.q[0])) {
    for (const i of last.at) if (match(i)) at.push(i);
  } else for (let i = 0; i + q.length <= words.length; i++) if (match(i)) at.push(i);
  const hits = at.map((i) => (q.length === 1 ? [words[i].key] : words.slice(i, i + q.length).map((k) => k.key)));
  lastSearch = { tokens: doc.tokens, q, at, hits };
  return hits;
}

// ---------------------------------------------------------------- source ranges of a selection

interface Run {
  clip: Clip;
  from: number;
  to: number;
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

/** The source ranges a selection of played tokens covers: one per run of neighbouring tokens of a clip. */
function selectionRuns(p: Project, sources: Sources, doc: ScriptDoc, keys: Iterable<string>): Run[] {
  const want = new Set(keys);
  const runs: Run[] = [];
  const clips = clipIndex(p.clips);
  for (const [clipId, list] of playedByClip(doc)) {
    const c = clips.get(clipId);
    if (!c) continue;
    const len = srcLength(c, sources, p);
    for (let i = 0; i < list.length; i++) {
      if (!want.has(list[i].key)) continue;
      let j = i;
      while (j + 1 < list.length && want.has(list[j + 1].key)) j++;
      const from = Math.max(c.in, cutStart(c, list, i));
      const to = Math.min(c.in + len, cutEnd(c, list, j, len));
      if (to - from > EPS) runs.push({ clip: c, from, to });
      i = j;
    }
  }
  // Timeline order.
  return runs.sort((a, b) => toTimeline(a.clip, a.from) - toTimeline(b.clip, b.from));
}

// ---------------------------------------------------------------- ripple helpers

/**
 * `p` with everything that starts at or after `at` pulled left by `d` (clips on every track, captions not
 * linked to a clip). Copy-on-write, like the edits of edit.ts: what does not move is shared with `p`.
 */
function rippleClose(p: Project, at: number, d: number): Project {
  const fps = p.format.fps;
  const clips = mapList(p.clips, (c) => {
    const start = c.start >= at - EPS ? round(snapFrame(c.start - d, fps)) : c.start > at - d + EPS ? round(snapFrame(at - d, fps)) : c.start;
    return start === c.start ? c : { ...c, start };
  });
  const items = mapList(p.subtitles.items, (s) => {
    if (s.clip || !(s.start >= at - EPS)) return s;
    const moved = { ...s, start: round(s.start - d), end: round(s.end - d) };
    if (s.words) moved.words = s.words.map((w) => ({ ...w, start: round(w.start - d), end: round(w.end - d) }));
    return moved;
  });
  const next: Project = { ...p, clips };
  if (items !== p.subtitles.items) next.subtitles = { ...p.subtitles, items };
  if (p.duration !== undefined) next.duration = round(Math.max(0, p.duration - d));
  return next;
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
  const c = clipIndex(p.clips).get(clipId);
  if (!c) return p;
  const len = lengthOf(c, sources, p.assets);
  const start = c.start;
  const end = c.start + len;
  const a = Math.max(start, snapFrame(toTimeline(c, from), fps));
  const b = Math.min(end, snapFrame(toTimeline(c, to), fps));
  if (b - a < 1 / fps - EPS) return p;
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
  // Copy-on-write from here on too (never a copy of the whole project: "cut all pauses" cuts hundreds of runs).
  let clips = next.clips.filter((x) => x.id !== middle);
  let items = next.subtitles.items;
  // A cut head: what is left keeps the clip's id (and its linked captions).
  if (middle === clipId && tail) {
    clips = clips.map((x) => (x.id === tail ? { ...x, id: clipId } : x));
    items = mapList(items, (s) => (s.clip === tail ? { ...s, clip: clipId } : s));
  }
  return rippleClose({ ...next, clips, subtitles: items === next.subtitles.items ? next.subtitles : { ...next.subtitles, items } }, b, b - a);
}

/** Deletes the played words (and pauses) among `keys`: cuts them out of the video, closing the gaps. */
export function deleteTokens(p: Project, sources: Sources, doc: ScriptDoc, keys: Iterable<string>): Project {
  const runs = selectionRuns(p, sources, doc, keys);
  let next = p;
  // Last first: earlier positions do not move.
  for (const r of runs.reverse()) next = cutSource(next, sources, r.clip.id, r.from, r.to);
  return next === p ? p : syncLinked(p, next);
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
    tt += lens[i];
  });
  return next;
}

/** Copies the played words among `keys`: the pieces of the files they are in. */
export function copyTokens(p: Project, sources: Sources, doc: ScriptDoc, keys: Iterable<string>): ScriptSegment[] {
  return selectionRuns(p, sources, doc, keys).map((r) => ({ template: structuredClone(r.clip), from: r.from, to: r.to }));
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
    if (c.asset !== at.asset || c.track !== at.track) continue;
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
  const segs = copyTokens(p, sources, doc, sel);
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
  const fps = p.format.fps;
  const lenOf = (q: Project, c: Clip) => lengthOf(c, sources, q.assets);
  const ids = (b: ScriptBlock) => new Set(b.clipIds);
  const clipsOf = (b: ScriptBlock) => {
    const set = ids(b);
    return p.clips.filter((c) => set.has(c.id));
  };
  const mine = clipsOf(src);
  if (!mine.length) return p;
  const a = Math.min(...mine.map((c) => c.start));
  const b = Math.max(...mine.map((c) => c.start + lenOf(p, c)));
  const target = blocks[to] ? clipsOf(blocks[to]) : clipsOf(blocks[blocks.length - 1]);
  if (!target.length) return p;
  const T = blocks[to] ? Math.min(...target.map((c) => c.start)) : Math.max(...target.map((c) => c.start + lenOf(p, c)));
  if (T > a - EPS && T < b + EPS) return p;
  const d = b - a;
  const own = ids(src);
  const carried = new Set(p.clips.filter((c) => own.has(c.id) || (c.start >= a - EPS && c.start + lenOf(p, c) <= b + EPS)).map((c) => c.id));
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
      if (to - from > EPS) todo.push({ clipId: c.id, side, from: Math.max(gapLo, from), to: Math.min(gapHi, to) });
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
  const next = structuredClone(p);
  const changed: { key: string; item: number; from: string; to: string }[] = [];
  const missing: string[] = [];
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
    if (k.cut) continue;
    const at = captionWordOf(next, k);
    if (!at) continue;
    if (text) next.subtitles.items[at.item].words![at.word].text = text;
    else dropped.push(at);
  }
  if (!changed) return p;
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
  if (k.cut) return next;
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
 * Captions already linked to those clips, and loose captions (linked to no clip) over
 * them, are replaced.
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
  // Only the captions list is new: the clips are read, and the captions that stay are kept as they are.
  const clips = clipIndex(p.clips);
  const fps = p.format.fps;
  // Spans of these clips on the timeline: loose captions (not linked to any clip) whose middle
  // falls inside one are replaced too, so old captions never pile up under the new ones.
  const spans = [...byClip.keys()].flatMap((id) => {
    const c = clips.get(id);
    return c ? [[c.start, c.start + lengthOf(c, sources, p.assets)] as const] : [];
  });
  const loose = (it: { start: number; end: number; clip?: string }) => {
    if (it.clip && clips.has(it.clip)) return false;
    const mid = (it.start + it.end) / 2;
    return spans.some(([a, b]) => mid >= a && mid < b);
  };
  const items = p.subtitles.items.filter((it) => !(it.clip && byClip.has(it.clip)) && !loose(it));
  // One id per caption made, as `nextId` would give them one after the other.
  const newId = idMaker("s", items.map((it) => it.id ?? ""));
  const maxChars = captionMaxChars(p);
  for (const [clipId, list] of byClip) {
    const c = clips.get(clipId);
    if (!c) continue;
    const clipEnd = c.start + lengthOf(c, sources, p.assets);
    // Phrases never cross a break the person made.
    const chunks: CaptionWord[][] = [[]];
    for (const k of list) {
      const text = k.text.trim();
      if (!text) continue;
      if (k.br && chunks[chunks.length - 1].length) chunks.push([]);
      const words = chunks[chunks.length - 1];
      const prev = words[words.length - 1] ?? chunks[chunks.length - 2]?.[chunks[chunks.length - 2].length - 1];
      let start = round(k.start);
      if (prev && start < prev.end) {
        prev.end = round(Math.max(prev.start + 0.01, start));
        start = Math.max(start, prev.end);
      }
      words.push({ text, start, end: round(Math.max(k.end, start + 1 / fps, start + 0.01)) });
    }
    const groups = chunks.flatMap((ch) => (ch.length ? groupWords(ch, p.subtitles.style.wordsPerGroup, maxChars) : []));
    groups.forEach((g, i) => {
      const lastEnd = g[g.length - 1].end;
      const nextStart = i + 1 < groups.length ? groups[i + 1][0].start : clipEnd;
      const end = Math.min(clipEnd, Math.max(lastEnd, Math.min(lastEnd + CAPTION_HOLD, nextStart)));
      items.push({
        id: newId(),
        start: g[0].start,
        end: round(Math.max(end, g[0].start + 1 / fps)),
        text: g.map((x) => x.text).join(" "),
        words: g.map((x) => ({ text: x.text, start: x.start, end: x.end })),
        clip: clipId,
      });
    });
  }
  items.sort((a, b) => a.start - b.start);
  // `subtitles` and its style are the caller's own copies: the Text screen sets the look of the new captions on them.
  return { ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style }, items } };
}

/** The analysis' suggested cuts still in the edit: the played words of each one (accept them to cut). */
export function suggestedCuts(doc: ScriptDoc, scripts: ScriptSources): { cut: CutSuggestion; keys: string[] }[] {
  const out = new Map<string, { cut: CutSuggestion; keys: string[] }>();
  const owner = new Map<string, Map<number, CutSuggestion>>();
  for (const k of doc.tokens) {
    if (k.cut || k.wordId === undefined) continue;
    let m = owner.get(k.assetId);
    if (!m) {
      m = new Map();
      for (const c of scripts.get(k.assetId)?.analysis?.cuts ?? []) {
        if (!c.enabled || c.reason === "pausa") continue;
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
