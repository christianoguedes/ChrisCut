/**
 * The visual log ("decupagem") of a media file: what is SEEN in it, as text.
 * Scenes with start and end times, one short description each, and a summary;
 * the assistant reads it like a transcript, so it can edit by what is on
 * screen. Pure (also runs in the browser): the log's shape, the plan of scenes
 * and contact sheets, the text for the model and the check of what an
 * assistant saves. The server part (ffmpeg, cache, tools) is
 * src/server/visual-log.ts.
 *
 * How a log is made: shot changes give the scenes (`planScenes`), one to three
 * frames of each scene go on contact sheets of 3×3 frames (`planSheets`), an
 * assistant looks at the sheets and writes one line per scene (`applySave`).
 */
import { z } from "zod";

export const VISUAL_LOG_VERSION = 1;

export interface VisualScene {
  index: number;
  /** Seconds in the file. */
  start: number;
  end: number;
  /** One short factual sentence: what is on screen. "" while not described yet. */
  caption: string;
  tags?: string[];
}

export interface VisualLog {
  version: typeof VISUAL_LOG_VERSION;
  /** The file's identity by content (src/server/file-fingerprint.ts). */
  fingerprint: string;
  /** Seconds; 0 for an image. */
  duration: number;
  scenes: VisualScene[];
  summary: string;
  /** Language the captions are written in, when known (e.g. "pt"). */
  language?: string;
  /** Who described it: the assistant's id ("claude", "codex", "gemini", "opencode"). */
  by: string;
  /** When it was last saved (ISO date). */
  at: string;
}

export interface PlannedScene {
  index: number;
  start: number;
  end: number;
}

/** One frame on a contact sheet. */
export interface SheetCell {
  scene: number;
  /** Seconds in the file. */
  time: number;
}

export interface PlannedSheet {
  index: number;
  /** Page of `make_visual_log` this sheet is shown on (from 1). */
  page: number;
  cells: SheetCell[];
}

/** No scene shorter than this (s): quick cuts are merged. */
export const SCENE_MIN = 1;
/** No scene longer than this (s): a long shot is split, so a description never covers too much. */
export const SCENE_MAX = 12;
/** Most scenes of one file: above it the scenes get wider (the end of the file is never dropped). */
export const SCENES_CAP = 200;
/** Frames on one contact sheet (3×3). */
export const SHEET_COLUMNS = 3;
export const SHEET_CELLS = SHEET_COLUMNS * SHEET_COLUMNS;
/** Contact sheets shown per `make_visual_log` call (and per automatic request). */
export const SHEETS_PER_PAGE = 6;
/** A long scene gets one frame per this many seconds… */
export const FRAME_EVERY = 6;
/** …up to this many. */
export const FRAMES_PER_SCENE = 3;

export const CAPTION_MAX = 300;
export const SUMMARY_MAX = 3000;
export const TAG_MAX = 40;
export const TAGS_MAX = 12;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export interface ScenePlanOptions {
  minScene?: number;
  maxScene?: number;
  maxScenes?: number;
}

function boundaries(duration: number, cuts: number[], min: number, max: number): number[] {
  const kept: number[] = [];
  let last = 0;
  // A cut too close to the previous one, or to the end, is dropped: its short scene joins a neighbour.
  for (const c of cuts) {
    if (c - last < min || duration - c < min) continue;
    kept.push(c);
    last = c;
  }
  const bounds = [0, ...kept, duration];
  const out = [0];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const a = bounds[i];
    const b = bounds[i + 1];
    const parts = Math.max(1, Math.ceil((b - a) / max - 1e-9));
    for (let k = 1; k <= parts; k++) out.push(k === parts ? b : a + ((b - a) * k) / parts);
  }
  return out;
}

/**
 * The scenes of a file from its shot changes (seconds): cuts closer than
 * `minScene` are merged, shots longer than `maxScene` are split in equal
 * parts, and a file with more than `maxScenes` scenes gets wider scenes (both
 * limits grow) until it fits. An image (duration 0) is one scene.
 */
export function planScenes(duration: number, shotChanges: number[], opts: ScenePlanOptions = {}): PlannedScene[] {
  const dur = Number.isFinite(duration) && duration > 0 ? duration : 0;
  if (!dur) return [{ index: 0, start: 0, end: 0 }];
  const cap = Math.max(1, Math.floor(opts.maxScenes ?? SCENES_CAP));
  let min = Math.max(0.01, opts.minScene ?? SCENE_MIN);
  let max = Math.max(opts.maxScene ?? SCENE_MAX, min * 2);
  const cuts = [...new Set(shotChanges.filter((t) => Number.isFinite(t) && t > 0 && t < dur))].sort((a, b) => a - b);
  let bounds = boundaries(dur, cuts, min, max);
  while (bounds.length - 1 > cap) {
    min *= 1.25;
    max = Math.max(max * 1.1, (dur / cap) * 1.001, min * 2);
    bounds = boundaries(dur, cuts, min, max);
  }
  return bounds.slice(0, -1).map((start, index) => ({ index, start: r3(start), end: r3(bounds[index + 1]) }));
}

/**
 * Which frames go on which contact sheet: one frame from the middle of each
 * scene, more for a long scene (one per FRAME_EVERY seconds, at most
 * FRAMES_PER_SCENE), nine to a sheet, SHEETS_PER_PAGE sheets to a page. The
 * frames of one scene never straddle two pages (a page ends early instead), so
 * each page can be described on its own.
 */
export function planSheets(scenes: PlannedScene[], duration = scenes.length ? scenes[scenes.length - 1].end : 0): PlannedSheet[] {
  const perPage = SHEET_CELLS * SHEETS_PER_PAGE;
  // A frame at the very end of a file may not decode: stay a little before it.
  const lastTime = Math.max(0, duration - 0.05);
  const pages: SheetCell[][] = [[]];
  for (const s of scenes) {
    const len = Math.max(0, s.end - s.start);
    const n = Math.max(1, Math.min(FRAMES_PER_SCENE, Math.ceil(len / FRAME_EVERY - 1e-9)));
    const cells: SheetCell[] = [];
    for (let k = 0; k < n; k++) cells.push({ scene: s.index, time: r3(Math.min(lastTime, s.start + (len * (k + 0.5)) / n)) });
    if (pages[pages.length - 1].length + cells.length > perPage) pages.push([]);
    pages[pages.length - 1].push(...cells);
  }
  const sheets: PlannedSheet[] = [];
  pages.forEach((cells, p) => {
    for (let i = 0; i < cells.length; i += SHEET_CELLS) sheets.push({ index: sheets.length, page: p + 1, cells: cells.slice(i, i + SHEET_CELLS) });
  });
  return sheets;
}

/** How many pages the sheets make. */
export function sheetPages(sheets: PlannedSheet[]): number {
  return sheets.reduce((m, s) => Math.max(m, s.page), 0);
}

/** The scene indices shown on a page, in order. */
export function scenesOfPage(sheets: PlannedSheet[], page: number): number[] {
  return [...new Set(sheets.filter((s) => s.page === page).flatMap((s) => s.cells.map((c) => c.scene)))];
}

/** The label burned into a contact sheet's cell: scene index and time in the file. */
export function cellLabel(cell: SheetCell): string {
  return `#${cell.scene} ${cell.time.toFixed(1)}s`;
}

// ------------------------------------------------------------------ the log

/** An empty log for these scenes (nothing described yet). */
export function blankLog(fingerprint: string, duration: number, scenes: PlannedScene[], by: string, at: string): VisualLog {
  return { version: VISUAL_LOG_VERSION, fingerprint, duration, scenes: scenes.map((s) => ({ index: s.index, start: s.start, end: s.end, caption: "" })), summary: "", by, at };
}

/** Scenes still without a description. */
export function missingScenes(log: VisualLog): number[] {
  return log.scenes.filter((s) => !s.caption.trim()).map((s) => s.index);
}

/** Every scene is described and there is a summary. */
export function isComplete(log: VisualLog | null | undefined): log is VisualLog {
  return !!log && log.scenes.length > 0 && !missingScenes(log).length && !!log.summary.trim();
}

/** What an assistant saves: descriptions of scenes (by index) and, at the end, the summary. */
export const VisualLogSave = z.object({
  scenes: z
    .array(
      z.object({
        index: z.number().int("the index must be a whole number").min(0),
        caption: z.string().trim().min(1, "empty caption").max(CAPTION_MAX, `caption longer than ${CAPTION_MAX} characters: one short sentence`),
        tags: z.array(z.string().trim().min(1).max(TAG_MAX)).max(TAGS_MAX).optional(),
      }),
    )
    .default([]),
  summary: z.string().trim().min(1, "empty summary").max(SUMMARY_MAX, `summary longer than ${SUMMARY_MAX} characters`).optional(),
  language: z.string().trim().min(2).max(20).optional(),
});
export type VisualLogSaveInput = z.input<typeof VisualLogSave>;

/** What was wrong with a save, one line per problem (for the model to fix). */
export class VisualLogInvalid extends Error {
  constructor(readonly issues: string[]) {
    super(issues.join("\n"));
  }
}

/**
 * Puts an assistant's descriptions into a log (pages merge: a later save keeps
 * what an earlier one wrote and replaces the scenes it names). Refuses, changing
 * nothing, a scene that does not exist, a scene named twice, an empty or long
 * caption, and a save with nothing in it.
 */
export function applySave(log: VisualLog, input: unknown, meta: { by: string; at: string }): { log: VisualLog; saved: number; missing: number[] } {
  const r = VisualLogSave.safeParse(input);
  if (!r.success) throw new VisualLogInvalid(r.error.issues.slice(0, 12).map((i) => `${i.path.join(".") || "(input)"}: ${i.message}`));
  const data = r.data;
  const issues: string[] = [];
  if (!data.scenes.length && !data.summary) issues.push("nothing to save: give scenes ([{ index, caption }]) and/or summary");
  const byIndex = new Map(log.scenes.map((s) => [s.index, s]));
  const seen = new Set<number>();
  const last = log.scenes.length - 1;
  for (const s of data.scenes) {
    if (!byIndex.has(s.index)) issues.push(`scene ${s.index} does not exist (the scenes are 0–${last})`);
    else if (seen.has(s.index)) issues.push(`scene ${s.index} appears twice`);
    seen.add(s.index);
  }
  if (issues.length) throw new VisualLogInvalid(issues.slice(0, 12));
  const next: VisualLog = { ...log, scenes: log.scenes.map((s) => ({ ...s })), by: meta.by, at: meta.at };
  for (const s of data.scenes) {
    const target = next.scenes.find((x) => x.index === s.index)!;
    target.caption = s.caption;
    const tags = [...new Set(s.tags ?? [])];
    if (tags.length) target.tags = tags;
    else delete target.tags;
  }
  if (data.summary) next.summary = data.summary;
  if (data.language) next.language = data.language;
  return { log: next, saved: data.scenes.length, missing: missingScenes(next) };
}

// ------------------------------------------------------------------ text for the model

/** The words a transcript needs here (a `Transcript` of src/core/transcript.ts fits). */
export interface SpokenWords {
  language?: string;
  words: { text: string; start: number; end: number; type?: string }[];
}

/** What is said between two times (words whose middle falls inside), shortened in the middle when long. */
export function saidDuring(t: SpokenWords | null | undefined, start: number, end: number, maxChars = 160): string {
  if (!t) return "";
  const text = t.words
    .filter((w) => w.type !== "event" && (w.start + w.end) / 2 >= start && (w.start + w.end) / 2 < end)
    .map((w) => w.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxChars) return text;
  const half = Math.floor((maxChars - 3) / 2);
  return `${text.slice(0, half).trimEnd()} … ${text.slice(-half).trimStart()}`;
}

/** A line of text read on screen (src/core/screen-text.ts), from `start` to `end` seconds. */
export interface WrittenLine {
  start: number;
  end: number;
  text: string;
}

/** What is written on screen between two times (each line once, in order), shortened when long. */
export function writtenDuring(lines: WrittenLine[] | null | undefined, start: number, end: number, maxChars = 160): string {
  if (!lines?.length) return "";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lines) {
    if (l.end <= start || l.start >= end || (end === start && !(l.start <= start && l.end > start))) continue;
    const key = l.text.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(l.text.trim());
  }
  const text = out.join(" / ");
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 2).trimEnd()} …`;
}

const span = (s: { start: number; end: number }) => `${s.start.toFixed(1)}–${s.end.toFixed(1)}`;

/** The scenes to describe, one per line: `index: start–end s — said: "…" — written: "…"`. */
export function sceneTable(scenes: PlannedScene[], transcript?: SpokenWords | null, screen?: WrittenLine[] | null): string {
  return scenes
    .map((s) => {
      const said = saidDuring(transcript, s.start, s.end);
      const written = writtenDuring(screen, s.start, s.end);
      return `${s.index}: ${span(s)} s${said ? ` — said: "${said}"` : ""}${written ? ` — written: "${written}"` : ""}`;
    })
    .join("\n");
}

export interface ForModelOptions {
  /** Asset id and file name, for the first line. */
  asset?: string;
  name?: string;
  /** The file's transcript: each scene also says what is spoken during it. */
  transcript?: SpokenWords | null;
  /** The text read on screen in the file: each scene also says what is written during it. */
  screen?: WrittenLine[] | null;
  /** Longest text (characters): the speech goes first, then the last scenes (said in a note). */
  maxChars?: number;
}

/**
 * The log as compact text for the model (like `transcriptForModel` for speech):
 * a header, the summary and one line per scene with its times, what is on
 * screen, the tags and, with a transcript, what is said during it, and with
 * the text read on screen, what is written during it.
 */
export function visualLogForModel(log: VisualLog, o: ForModelOptions = {}): string {
  const head =
    `Visual log${o.asset ? ` of asset "${o.asset}"` : ""}${o.name ? ` (${o.name})` : ""}: ` +
    (log.duration > 0 ? `${log.duration.toFixed(1)} s, ` : "an image, ") +
    `${log.scenes.length} scene${log.scenes.length === 1 ? "" : "s"}${log.language ? `, written in ${log.language}` : ""} (described by ${log.by}, ${log.at.slice(0, 10)}). It says what is SEEN, not what is said.`;
  const missing = missingScenes(log);
  const build = (said: boolean, keep: number): string => {
    const lines = [head];
    if (log.summary) lines.push("", `Summary: ${log.summary}`);
    const screen = said && o.screen?.length ? o.screen : null;
    lines.push("", `Scenes (index: start–end s: what is on screen [tags]${said && o.transcript ? ' — said: "…"' : ""}${screen ? ' — written: "…" (read on the frames; a letter may be wrong)' : ""}):`);
    for (const s of log.scenes.slice(0, keep)) {
      const spoken = said ? saidDuring(o.transcript, s.start, s.end) : "";
      const written = screen ? writtenDuring(screen, s.start, s.end, 120) : "";
      lines.push(`${s.index}: ${span(s)}: ${s.caption || "(not described yet)"}${s.tags?.length ? ` [${s.tags.join(", ")}]` : ""}${spoken ? ` — said: "${spoken}"` : ""}${written ? ` — written: "${written}"` : ""}`);
    }
    if (keep < log.scenes.length) lines.push(`(… ${log.scenes.length - keep} more scene${log.scenes.length - keep === 1 ? "" : "s"} not shown: read this asset alone to see them all.)`);
    if (missing.length) lines.push("", `Not finished: ${missing.length} scene${missing.length === 1 ? "" : "s"} without a description${log.summary ? "" : " and no summary"}.`);
    else if (!log.summary) lines.push("", "Not finished: no summary yet.");
    return lines.join("\n");
  };
  const max = o.maxChars ?? Infinity;
  let text = build(true, log.scenes.length);
  if (text.length <= max) return text;
  text = build(false, log.scenes.length);
  if (text.length <= max) return text;
  // Drop scenes from the end until it fits (at least one stays).
  let lo = 1;
  let hi = log.scenes.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (build(false, mid).length <= max) lo = mid;
    else hi = mid - 1;
  }
  return build(false, lo);
}
