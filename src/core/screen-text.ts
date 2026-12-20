/**
 * The text on screen (pure, also for the browser): what was read on each
 * second of a file (titles, captions burnt into the picture, signs, slides,
 * name tags), how it is stored, grouped into lines that stay on screen for a
 * while, searched, and written for the assistant.
 *
 * The reader (src/core/ocr.ts, src/server/screen-text-reader.ts) gives the
 * lines of one frame; a file is read at one frame per second, like the footage
 * index, and the index holds those lines second by second (`frames[n]`: the
 * frame shown at second n). The same words are often read a little
 * differently from one frame to the next ("PROGREDIR", "PROGREOR"): a line
 * that stays (`screenSegments`) keeps every reading, and the search matches
 * any of them, allowing one wrong letter in a long word and words read glued
 * together.
 */
import { foldText, queryWords, type TextHit, type TimeRange } from "./footage-search.js";

/** Changes when the model or the way frames are read changes (older indexes are then made again). */
export const SCREEN_TEXT_MODEL_VERSION = "pp-ocrv6-small/1";
export const SCREEN_TEXT_INDEX_VERSION = 1;

/** One line read on a frame. */
export interface ScreenLine {
  text: string;
  /** The recogniser's mean likelihood (0.5..1). */
  score: number;
  /** Where it is, as fractions of the frame: x, y, width, height. */
  box: [number, number, number, number];
}

export interface ScreenTextIndex {
  version: number;
  model: string;
  /** Seconds of the file (0: a photo). */
  duration: number;
  /** Every second was read. */
  complete: boolean;
  /** The lines of the frame at second n (a photo: one frame). */
  frames: ScreenLine[][];
}

export function emptyScreenIndex(duration: number, model = SCREEN_TEXT_MODEL_VERSION): ScreenTextIndex {
  return { version: SCREEN_TEXT_INDEX_VERSION, model, duration, complete: false, frames: [] };
}

export function encodeScreenIndex(index: ScreenTextIndex): string {
  return JSON.stringify(index);
}

const isLine = (l: unknown): l is ScreenLine => {
  const x = l as ScreenLine;
  return !!x && typeof x.text === "string" && typeof x.score === "number" && Array.isArray(x.box) && x.box.length === 4 && x.box.every((v) => typeof v === "number");
};

export function decodeScreenIndex(text: string): ScreenTextIndex | null {
  try {
    const v = JSON.parse(text) as ScreenTextIndex;
    if (v?.version !== SCREEN_TEXT_INDEX_VERSION || typeof v.model !== "string" || typeof v.duration !== "number" || !Array.isArray(v.frames)) return null;
    if (!v.frames.every((f) => Array.isArray(f) && f.every(isLine))) return null;
    return { version: v.version, model: v.model, duration: v.duration, complete: !!v.complete, frames: v.frames };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Lines that stay

/** A line on screen from `start` to `end` (seconds, `end` excluded: the last frame it was read on + 1). */
export interface ScreenSegment {
  start: number;
  end: number;
  /** The reading seen most (ties: the more confident one). */
  text: string;
  /** Every different reading, the most seen first. */
  readings: string[];
  /** The best recognition score it had. */
  score: number;
  /** Where it was when first read (fractions of the frame). */
  box: [number, number, number, number];
}

/** How alike two folded texts are, 0..1 (1 - edit distance / longer length). */
export function textLikeness(a: string, b: string): number {
  if (a === b) return 1;
  const n = a.length;
  const m = b.length;
  if (!n || !m) return 0;
  if (Math.abs(n - m) / Math.max(n, m) > 0.5) return 0;
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[m] / Math.max(n, m);
}

/** Two boxes are the same place: their overlap is at least half of the smaller one. */
function samePlace(a: ScreenLine["box"], b: ScreenLine["box"]): boolean {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return false;
  return w * h >= 0.5 * Math.min(a[2] * a[3], b[2] * b[3]);
}

/** A line read again is the same line when its text is this alike (and it is in the same place). */
const SAME_LINE = 0.6;
/** A line missed on one frame (a flash, a hand passing) still goes on. */
const GAP = 1;

/** The lines of an index as lines that stay on screen, in order of appearance (then top to bottom). */
export function screenSegments(index: Pick<ScreenTextIndex, "frames">): ScreenSegment[] {
  interface Open {
    start: number;
    last: number;
    box: ScreenLine["box"];
    lastBox: ScreenLine["box"];
    lastText: string;
    counts: Map<string, { n: number; score: number }>;
    score: number;
  }
  const done: Open[] = [];
  let open: Open[] = [];
  index.frames.forEach((lines, sec) => {
    const used = new Set<Open>();
    for (const l of lines) {
      const f = foldText(l.text);
      if (!f) continue;
      const mine = open.filter((o) => !used.has(o) && samePlace(o.lastBox, l.box)).sort((a, b) => textLikeness(b.lastText, f) - textLikeness(a.lastText, f))[0];
      const o = mine && textLikeness(mine.lastText, f) >= SAME_LINE ? mine : null;
      const seg: Open = o ?? { start: sec, last: sec, box: l.box, lastBox: l.box, lastText: f, counts: new Map(), score: 0 };
      if (!o) open.push(seg);
      used.add(seg);
      seg.last = sec;
      seg.lastBox = l.box;
      seg.lastText = f;
      seg.score = Math.max(seg.score, l.score);
      const c = seg.counts.get(l.text.trim()) ?? { n: 0, score: 0 };
      c.n++;
      c.score = Math.max(c.score, l.score);
      seg.counts.set(l.text.trim(), c);
    }
    const still: Open[] = [];
    for (const o of open) (sec - o.last > GAP ? done : still).push(o);
    open = still;
  });
  done.push(...open);
  return done
    .map((o) => {
      const readings = [...o.counts].sort((a, b) => b[1].n - a[1].n || b[1].score - a[1].score).map(([t]) => t);
      return { start: o.start, end: o.last + 1, text: readings[0], readings, score: Math.round(o.score * 1000) / 1000, box: o.box };
    })
    .sort((a, b) => a.start - b.start || a.box[1] - b.box[1] || a.box[0] - b.box[0]);
}

// ---------------------------------------------------------------------------
// Search

export interface ScreenSource {
  asset: string;
  segments: ScreenSegment[];
  /** Search only these parts of the file. */
  ranges?: TimeRange[];
}

/** A hit of the text on screen: a `TextHit` with `source: "screen"`. */
export interface ScreenHit extends TextHit {
  source: "screen";
  /** Where the matching line is (fractions of the frame). */
  box: [number, number, number, number];
  /** The matching lines' best recognition score. */
  read: number;
  /** The matching line's height, as a fraction of the frame's. */
  size: number;
}

/** A query word against a read word: 1 the same (or its start, as in speech), 0.8 one letter off in a word of 5 letters or more (two in one of 10 or more), else 0. */
function wordMatch(read: string, q: string): number {
  if (read === q || (q.length >= 4 && read.startsWith(q)) || (read.length >= 4 && q.startsWith(read) && q.length - read.length <= 2)) return 1;
  const most = q.length >= 10 ? 2 : 1;
  if (q.length >= 5 && Math.abs(read.length - q.length) <= most) {
    const off = Math.round((1 - textLikeness(read, q)) * Math.max(read.length, q.length));
    if (off <= most) return 0.8;
  }
  return 0;
}

/** Fraction of the query's words a partial match needs (as in speech). */
const MIN_FRACTION = 0.5;

interface Moment {
  start: number;
  end: number;
  segs: ScreenSegment[];
}

/** The moments of a file where the same lines are on screen together. */
function moments(segs: ScreenSegment[]): Moment[] {
  const cuts = [...new Set(segs.flatMap((s) => [s.start, s.end]))].sort((a, b) => a - b);
  const out: Moment[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    const on = segs.filter((s) => s.start <= a && s.end >= b);
    if (on.length) out.push({ start: a, end: b, segs: on });
  }
  return out;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Two hits' texts are the same words (one line read twice, or one holds the other). */
function sameWords(a: string, b: string): boolean {
  const fa = [...new Set(foldText(a).split(" "))].join(" ");
  const fb = [...new Set(foldText(b).split(" "))].join(" ");
  return textLikeness(fa, fb) >= SAME_LINE || fa.includes(fb) || fb.includes(fa);
}

/**
 * Where the query's words are written on screen. A moment's lines are read
 * together (top to bottom, left to right), so a title over two lines is
 * found. Score as for what is said: 1 the whole query in a row (any reading,
 * or with the spaces lost); else the share of its words found × 0.9, a word
 * one letter off counting 0.8. A hit is the longest time the same match stays
 * on screen; its `peak` is its middle second (the text fully in).
 */
export function searchScreen(sources: ScreenSource[], query: string, opts: { limit?: number } = {}): ScreenHit[] {
  const q = queryWords(query);
  const phrase = foldText(query);
  if (!q.length) return [];
  const tight = phrase.replace(/ /g, "");
  const hits: ScreenHit[] = [];
  for (const src of sources) {
    let last: (ScreenHit & { key: string }) | null = null;
    for (const m of moments(src.segments)) {
      if (src.ranges && !src.ranges.some(([a, b]) => m.start < b && m.end > a)) continue;
      const segs = [...m.segs].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
      // Each line's readings, folded; the moment's text in reading order with each line's main reading.
      const readings = segs.map((s) => s.readings.map(foldText).filter(Boolean));
      const joined = readings.map((r) => r[0] ?? "").join(" ");
      let score = 0;
      const matched = new Set<ScreenSegment>();
      const whole = segs.filter((_, i) => readings[i].some((r) => ` ${r} `.includes(` ${phrase} `) || (tight.length >= 6 && r.replace(/ /g, "").includes(tight))));
      if (whole.length || ` ${joined} `.includes(` ${phrase} `)) {
        score = 1;
        // Over several lines: the lines that hold its words.
        const holds = (i: number) => readings[i].some((r) => r.split(" ").some((x) => q.some((w) => wordMatch(x, w) > 0)));
        for (const s of whole.length ? whole : segs.filter((_, i) => holds(i))) matched.add(s);
      } else {
        let sum = 0;
        let found = 0;
        for (const w of q) {
          let best = 0;
          let at: ScreenSegment | null = null;
          readings.forEach((rs, i) => {
            for (const r of rs) {
              const words = r.split(" ");
              let v = Math.max(0, ...words.map((x) => wordMatch(x, w)));
              // Words read glued together ("PREVENIRPARAPROGRED"): a long query word inside a long read word.
              if (!v && w.length >= 5 && words.some((x) => x.length > w.length && x.includes(w))) v = 0.9;
              if (v > best) {
                best = v;
                at = segs[i];
              }
            }
          });
          if (best > 0) {
            sum += best;
            found++;
            matched.add(at!);
          }
        }
        if (found / q.length < MIN_FRACTION) continue;
        score = (sum / q.length) * 0.9;
      }
      const lines = segs.filter((s) => matched.has(s));
      const key = lines.map((s) => `${s.start}:${s.box.join(",")}`).join("|") + `@${r3(score)}`;
      if (last && last.key === key && last.asset === src.asset && Math.abs(last.end - m.start) < 1e-6) {
        last.end = m.end;
        continue;
      }
      const box: ScreenHit["box"] = [
        Math.min(...lines.map((s) => s.box[0])),
        Math.min(...lines.map((s) => s.box[1])),
        0,
        0,
      ];
      box[2] = r3(Math.max(...lines.map((s) => s.box[0] + s.box[2])) - box[0]);
      box[3] = r3(Math.max(...lines.map((s) => s.box[1] + s.box[3])) - box[1]);
      last = {
        key,
        asset: src.asset,
        start: m.start,
        end: m.end,
        peak: m.start,
        score: r3(score),
        source: "screen",
        text: lines.map((s) => s.text).join(" / "),
        box,
        read: Math.max(...lines.map((s) => s.score)),
        size: r3(Math.max(...lines.map((s) => s.box[3]))),
      };
      hits.push(last);
    }
  }
  // The same words read again right after (a title that moves, a line read apart for a moment): one hit.
  const merged: ScreenHit[] = [];
  for (const h of [...hits].sort((a, b) => a.asset.localeCompare(b.asset) || a.start - b.start)) {
    const prev = merged[merged.length - 1];
    if (prev && prev.asset === h.asset && h.start - prev.end <= GAP && prev.score === h.score && sameWords(prev.text, h.text)) {
      prev.end = Math.max(prev.end, h.end);
      prev.read = Math.max(prev.read, h.read);
      continue;
    }
    merged.push(h);
  }
  hits.length = 0;
  hits.push(...merged);
  for (const h of hits) {
    const src = sources.find((s) => s.asset === h.asset)!;
    let a = h.start;
    let b = h.end;
    // The part of it that is searched.
    if (src.ranges) {
      const r = src.ranges.filter(([x, y]) => x < b && y > a).sort((u, v) => Math.min(v[1], b) - Math.max(v[0], a) - (Math.min(u[1], b) - Math.max(u[0], a)))[0];
      if (r) [a, b] = [Math.max(a, r[0]), Math.min(b, r[1])];
    }
    h.peak = Math.max(a, Math.floor((a + b - 1) / 2));
    delete (h as Partial<ScreenHit & { key: string }>).key;
  }
  const order = new Map(sources.map((s, i) => [s.asset, i]));
  hits.sort((a, b) => b.score - a.score || order.get(a.asset)! - order.get(b.asset)! || a.start - b.start);
  return hits.slice(0, opts.limit ?? 8);
}

// ---------------------------------------------------------------------------
// For the assistant

/** Where a box is, in words: "top left", "middle", "bottom"… */
export function placeWords(box: ScreenLine["box"]): string {
  const cx = box[0] + box[2] / 2;
  const cy = box[1] + box[3] / 2;
  const v = cy < 0.33 ? "top" : cy > 0.67 ? "bottom" : "middle";
  const h = box[2] > 0.6 ? "" : cx < 0.33 ? "left" : cx > 0.67 ? "right" : "";
  return h ? `${v} ${h}` : v === "middle" && !h ? "center" : v;
}

/** Lines shorter than this many seconds are left out of the assistant's text (a flash of a sign read once). */
export const SCREEN_MIN_SECONDS = 1;

/** Lines worth telling the assistant: not noise (one or two characters for a moment, a line read once with a low score). */
export function shownSegments(segments: ScreenSegment[]): ScreenSegment[] {
  return segments.filter((s) => {
    const f = foldText(s.text);
    if (f.replace(/ /g, "").length < 3 && s.end - s.start < 3) return false;
    if (s.end - s.start < SCREEN_MIN_SECONDS + 1 && s.score < 0.8) return false;
    return true;
  });
}

/**
 * The text on screen of a file for the assistant, one line of text per line
 * that stays: `[12.0-15.0 s, top] PREVENIR PARA PROGREDIR`, optionally only in
 * `[from, to)`. Lines that look like noise (one or two characters, read once
 * with a low score) are left out.
 */
export function screenTextForModel(segments: ScreenSegment[], opts: { from?: number; to?: number; max?: number } = {}): string[] {
  const from = opts.from ?? 0;
  const to = opts.to ?? Infinity;
  const out: string[] = [];
  for (const s of shownSegments(segments)) {
    if (s.end <= from || s.start >= to) continue;
    const f = foldText(s.text);
    const other = s.readings.length > 1 && foldText(s.readings[1]) !== f ? ` (also read "${s.readings[1]}")` : "";
    out.push(`[${s.start.toFixed(1)}-${s.end.toFixed(1)} s, ${placeWords(s.box)}] ${s.text}${other}`);
    if (opts.max && out.length >= opts.max) break;
  }
  return out;
}
