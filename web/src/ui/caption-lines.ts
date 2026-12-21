/**
 * The editor's Captions tab (docs/TEXT-JOURNEY.md, E2): one row per caption as it
 * will appear, its line row (split, join, next long line, key words, translate) and
 * text fixes that never cut the video. Mounted by the editor (text-screen.ts) under
 * its Captions tab.
 *
 * Also the pieces the Captions step (S3, text-steps/captions-step.ts) shares with it:
 * the caption style panel wired to the store (`captionStyleView`), full and key-word
 * captions (`fullCaptions`, `keywordCaptions`) and the key-word job with its
 * row-by-row loading (`runKeywords`, loading pattern 4).
 */
import type { Project, SubtitleStyle } from "../../../src/schema/project.js";
import { frameSize } from "../../../src/schema/project.js";
import { captionMaxChars, captionShowTime } from "../../../src/core/captions.js";
import { applyCaptionTranslation } from "../../../src/core/caption-translate.js";
import { lengthOf, nextId, type Sources } from "../../../src/core/edit.js";
import { captionsFromScript, correctWords, setCaptionBreak, type ScriptDoc, type ScriptSources, type ScriptToken } from "../../../src/core/script.js";
import type { SourceInfo } from "../../../src/core/timeline.js";
import { fmtNumber, getLocale, t } from "../../../src/i18n/index.js";
import { api, textAiFailure } from "../api.js";
import { applyLastOrDefaultCaptionStyle, defaultCaptionPreset } from "../caption-defaults.js";
import { stableJson, type EditorStore } from "../state/store.js";
import { busyCard, rowBusy, rowsHeader, type BusyAction, type RowBusy } from "./ai-busy.js";
import { captionStylePanel } from "./caption-style.js";
import { h } from "./dom.js";
import { inlineIcon } from "./icons.js";
import type { TextCtx } from "./text-mode.js";

/** What the Captions tab gets: the shell's context of the editor screen (playback, scripts, doc, message, timeline, events). */
export type CaptionLinesEnv = TextCtx;

type Item = Project["subtitles"]["items"][number];
type Change = (patch: Partial<SubtitleStyle>) => void;

const round = (x: number) => Math.round(x * 1e6) / 1e6;
/** Shortest key-word caption (s), docs/TEXT-JOURNEY.md 6.4. */
export const KEYWORD_MIN = 0.6;

// ------------------------------------------------------------------ data (no DOM)

/** The project's media as `buildScript` / `captionsFromScript` read them. */
export function mediaSources(store: EditorStore): Map<string, SourceInfo> {
  return new Map(Object.entries(store.media ?? {})) as Map<string, SourceInfo>;
}

/** A copy of the project with these caption style fields (`undefined` removes a field). */
export function styledProject(p: Project, patch: Partial<SubtitleStyle> | Record<string, unknown>): Project {
  const next = structuredClone(p);
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete (next.subtitles.style as Record<string, unknown>)[k];
    else (next.subtitles.style as Record<string, unknown>)[k] = v;
  }
  return next;
}

/** Full captions for every speech clip (`captionsFromScript`), shown. Returns `p` itself when there is nothing to caption. */
export function fullCaptions(p: Project, sources: Sources, doc: ScriptDoc): Project {
  const next = captionsFromScript(p, sources, doc);
  if (next === p) return p;
  next.subtitles.hidden = false;
  return next;
}

/**
 * What S3's preview shows (never applied, never saved): the project with the pending
 * look and, while it has no captions, the captions Next would create in that look.
 */
export function captionDraft(real: Project, look: Partial<SubtitleStyle>, sources: Sources, doc: ScriptDoc): Project {
  const lookKey = stableJson(look);
  const hit = drafts.find((d) => d.real === real && d.doc === doc && d.look === lookKey && sameSources(d.sources, sources));
  if (hit) return hit.out;
  // Always a project of its own (a copy when the look adds nothing), so the preview treats the
  // caption on screen as S3's: it has the dashed frame and corner handles without a click (S3.4).
  const styled = Object.keys(look).length ? styledProject(real, look) : { ...real };
  const out = real.subtitles.items.length ? styled : fullCaptions(styled, sources, doc);
  drafts.unshift({ real, doc, look: lookKey, sources, out });
  drafts.length = Math.min(drafts.length, DRAFTS_KEPT);
  return out;
}

/**
 * The last drafts made (S3 asks for one on every preview refresh, and the look
 * may go back and forth): the same project, script and look give the same draft,
 * so a long transcript's captions are not made again.
 */
const drafts: { real: Project; doc: ScriptDoc; look: string; sources: Sources; out: Project }[] = [];
const DRAFTS_KEPT = 4;

/** The same media (a new map of the same entries, as `mediaSources` makes). */
function sameSources(a: Sources, b: Sources): boolean {
  if (a === b) return true;
  const ea = a instanceof Map ? [...a] : Object.entries(a);
  const mb = b instanceof Map ? b : new Map(Object.entries(b));
  return ea.length === mb.size && ea.every(([k, v]) => mb.get(k) === v);
}

/**
 * Asked of the shell (TextCtx, beyond 6.6; see docs/text-journey/handoff/P10.md): the
 * preview column (engine and handles) shows `map(store.project)` instead of the project
 * while set; saves and the undo history never see it. A drag or a corner of a caption
 * that exists only there changes `subtitles.style` of the real project (one undo).
 * `null` gives the preview back. S3 calls it when the shell offers it.
 */
export interface CaptionPreviewHook {
  previewProject?(map: ((p: Project) => Project) | null): void;
}

/** Spans (timeline) of the clips whose words are in the script. */
function scriptSpans(p: Project, sources: Sources, doc: ScriptDoc): { ids: Set<string>; spans: [number, number][] } {
  const ids = new Set(doc.tokens.filter((k) => !k.cut && k.kind !== "pause").map((k) => k.clipId));
  const spans: [number, number][] = [];
  for (const id of ids) {
    const c = p.clips.find((x) => x.id === id);
    if (c) spans.push([c.start, c.start + lengthOf(c, sources, p.assets)]);
  }
  return { ids, spans };
}

/** A key word as a caption shows it: without the punctuation around it. */
function keywordText(text: string): string {
  return text.trim().replace(/^[\s"'“”‘’«»¿¡([{]+|[\s"'“”‘’«».,;:!?…)\]}]+$/gu, "") || text.trim();
}

/**
 * Key-word captions (6.4): one caption per key word (`words` are indices into
 * `doc.tokens`): the word, from its start, lasting at least `KEYWORD_MIN` (never
 * over the next key word or past its clip), linked to its clip, with that one word;
 * `subtitles.style.lines = "word"`. They replace the captions of the speech clips
 * (and loose captions over them), as `captionsFromScript` does.
 */
export function keywordCaptions(p: Project, sources: Sources, doc: ScriptDoc, words: number[]): Project {
  const toks = [...new Set(words)]
    .sort((a, b) => a - b)
    .map((i) => doc.tokens[i])
    .filter((k): k is ScriptToken => !!k && !k.cut && k.kind !== "pause" && !!k.text.trim())
    .sort((a, b) => a.start - b.start);
  const next = structuredClone(p);
  const fps = next.format.fps;
  const { ids: clipIds, spans } = scriptSpans(next, sources, doc);
  const loose = (it: Item) => {
    if (it.clip && next.clips.some((c) => c.id === it.clip)) return false;
    const mid = (it.start + it.end) / 2;
    return spans.some(([a, b]) => mid >= a && mid < b);
  };
  next.subtitles.items = next.subtitles.items.filter((it) => !(it.clip && clipIds.has(it.clip)) && !loose(it));
  // Ids as `nextId` gives them (the lowest free `sN`), in one pass: a long text has many key words.
  const taken = new Set(next.subtitles.items.map((it) => it.id ?? ""));
  let seq = 0;
  const freshId = () => {
    do seq++;
    while (taken.has(`s${seq}`));
    taken.add(`s${seq}`);
    return `s${seq}`;
  };
  toks.forEach((k, i) => {
    const c = next.clips.find((x) => x.id === k.clipId);
    if (!c) return;
    const clipEnd = c.start + lengthOf(c, sources, next.assets);
    const start = round(k.start);
    const nextStart = toks[i + 1]?.start ?? Infinity;
    let end = Math.max(k.end, start + KEYWORD_MIN);
    end = Math.min(end, Math.max(k.end, nextStart), clipEnd);
    end = round(Math.max(end, start + 1 / fps));
    const text = keywordText(k.text);
    const id = freshId();
    next.subtitles.items.push({ id, start, end, text, words: [{ text, start, end: round(Math.min(Math.max(k.end, start + 0.01), end)) }], clip: k.clipId });
  });
  next.subtitles.items.sort((a, b) => a.start - b.start);
  next.subtitles.style.lines = "word";
  next.subtitles.hidden = false;
  // The words of the script: in the language spoken.
  delete next.subtitles.language;
  return next;
}

/** The lines of the look before key-word captions (for "Back to full captions"), by project file. */
const linesBefore = new Map<string, SubtitleStyle["lines"]>();

/**
 * Applies key-word captions (one undo step, with `look`: a pending look such as
 * S3's starting one), remembering the lines of the look before them.
 */
export function applyKeywordCaptions(store: EditorStore, doc: ScriptDoc, words: number[], look: Partial<SubtitleStyle> = {}): boolean {
  const p = styledProject(store.project, look);
  const ok = store.apply(keywordCaptions(p, mediaSources(store), doc, words));
  if (ok) linesBefore.set(store.snapshot?.file ?? "", p.subtitles.style.lines);
  return ok;
}

/** Full captions again in place of key words (one undo step), with the lines of the look before them. */
export function applyFullCaptions(store: EditorStore, doc: ScriptDoc): boolean {
  const p = store.project;
  const lines = linesBefore.get(store.snapshot?.file ?? "") ?? (defaultCaptionPreset()?.style.lines as SubtitleStyle["lines"] | undefined) ?? "one";
  const next = fullCaptions(styledProject(p, { lines }), mediaSources(store), doc);
  return next !== p && store.apply(next);
}

/** The captions are key-word captions: word by word, one word each, fewer than the words said. */
export function isKeywordCaptions(p: Project, doc: ScriptDoc): boolean {
  if (p.subtitles.style.lines !== "word") return false;
  const clips = new Set(doc.tokens.filter((k) => !k.cut && k.kind !== "pause").map((k) => k.clipId));
  const linked = p.subtitles.items.filter((it) => it.clip && clips.has(it.clip));
  if (!linked.length || !linked.every((it) => it.words?.length === 1)) return false;
  const said = doc.tokens.filter((k) => !k.cut && k.kind === "word" && k.text.trim()).length;
  return linked.length < said;
}

/**
 * The most characters a caption can hold before it is "long" for the style:
 * `captionMaxChars` per line (one line), twice that with two lines; word by word
 * shows one word at a time, so there it is the limit of one word.
 */
export function captionLongLimit(p: Project): { chars: number; perWord: boolean } {
  const max = captionMaxChars(p);
  const lines = p.subtitles.style.lines;
  return { chars: lines === "two" ? max * 2 : max, perWord: lines === "word" };
}

/** Indices (in `subtitles.items`) of the captions longer than the style allows (`captionLongLimit`). */
export function longCaptions(p: Project): number[] {
  const { chars, perWord } = captionLongLimit(p);
  const out: number[] = [];
  p.subtitles.items.forEach((it, i) => {
    const text = it.text.replace(/\s+/g, " ").trim();
    const len = perWord ? Math.max(0, ...text.split(" ").map((w) => w.length)) : text.length;
    if (len > chars) out.push(i);
  });
  return out;
}

/**
 * The script token each caption word shows (item index → word index → token key):
 * a word of a caption linked to the token's clip whose middle falls inside the
 * token (as `captionOf` does), in one pass per clip.
 */
export function captionWordKeys(p: Project, doc: ScriptDoc): Map<number, (string | undefined)[]> {
  const out = new Map<number, (string | undefined)[]>();
  // Translated captions: their words are their own (typing changes the caption, never the transcript).
  if (p.subtitles.language) {
    p.subtitles.items.forEach((it, i) => it.words?.length && out.set(i, new Array(it.words.length).fill(undefined)));
    return out;
  }
  const byClip = new Map<string, { item: number; word: number; mid: number }[]>();
  p.subtitles.items.forEach((it, i) => {
    if (!it.words?.length) return;
    out.set(i, new Array(it.words.length).fill(undefined));
    if (!it.clip) return;
    const list = byClip.get(it.clip) ?? [];
    it.words.forEach((w, j) => list.push({ item: i, word: j, mid: (w.start + w.end) / 2 }));
    byClip.set(it.clip, list);
  });
  for (const list of byClip.values()) list.sort((a, b) => a.mid - b.mid);
  for (const k of doc.tokens) {
    if (k.cut || k.kind === "pause") continue;
    const list = byClip.get(k.clipId);
    if (!list) continue;
    const lo = k.start - 0.02;
    let a = 0;
    let b = list.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (list[m].mid < lo) a = m + 1;
      else b = m;
    }
    for (let i = a; i < list.length && list[i].mid <= k.end + 0.02; i++) {
      const row = out.get(list[i].item)!;
      if (row[list[i].word] === undefined) {
        row[list[i].word] = k.key;
        break;
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ translated captions (subtitles.language)

/** The script token a key-word caption was made from (same clip, same start). */
function keywordToken(doc: ScriptDoc, it: Item): number {
  return doc.tokens.findIndex((k) => !k.cut && k.kind !== "pause" && k.clipId === it.clip && Math.abs(round(k.start) - it.start) < 0.02);
}

/**
 * The project with its captions in the language spoken (`subtitles.language`
 * removed): the captions themselves when they are not translated; else made again
 * from the text: key-word captions from the same words, full captions otherwise.
 */
export function originalCaptions(p: Project, sources: Sources, doc: ScriptDoc): Project {
  if (!p.subtitles.language) return p;
  if (isKeywordCaptions(p, doc)) {
    const words = p.subtitles.items.filter((it) => it.clip).map((it) => keywordToken(doc, it)).filter((i) => i >= 0);
    if (words.length) return keywordCaptions(p, sources, doc, words);
  }
  const full = captionsFromScript(p, sources, doc);
  if (full !== p) return full;
  const plain = structuredClone(p);
  delete plain.subtitles.language;
  return plain;
}

/** Words of the same clip around a key word (the sentence it was said in), for its translation. */
function keywordContext(doc: ScriptDoc, at: number): string {
  const clip = doc.tokens[at].clipId;
  const near = (from: number, step: number) => {
    const out: string[] = [];
    for (let i = from; i >= 0 && i < doc.tokens.length && out.length < 8; i += step) {
      const k = doc.tokens[i];
      if (k.clipId !== clip) break;
      if (!k.cut && k.kind === "word" && k.text.trim()) out.push(k.text.trim());
    }
    return step < 0 ? out.reverse() : out;
  };
  return [...near(at - 1, -1), doc.tokens[at].text.trim(), ...near(at + 1, 1)].join(" ");
}

/** What the translator gets: each caption's text (key words with the sentence they were said in). */
export function captionsToTranslate(p: Project, doc: ScriptDoc): { items: { text: string; context?: string }[]; keyword: boolean } {
  const keyword = isKeywordCaptions(p, doc);
  const items = p.subtitles.items.map((it) => {
    const at = keyword && it.clip && it.words?.length === 1 ? keywordToken(doc, it) : -1;
    return at >= 0 ? { text: it.text, context: keywordContext(doc, at) } : { text: it.text };
  });
  return { items, keyword };
}

/** Splits a caption before its word `w` (the words after it become a new caption). */
function splitItem(p: Project, index: number, w: number): Project {
  const it = p.subtitles.items[index];
  if (!it?.words || w <= 0 || w >= it.words.length) return p;
  const next = structuredClone(p);
  const items = next.subtitles.items;
  const cur = items[index];
  const tail = cur.words!.splice(w);
  const piece: Item = { ...structuredClone(cur), id: nextId("s", items.map((x) => x.id ?? "")), start: tail[0].start, words: tail };
  piece.text = tail.map((x) => x.text).filter(Boolean).join(" ");
  cur.end = round(Math.max(cur.words![cur.words!.length - 1].end, Math.min(cur.end, tail[0].start)));
  cur.text = cur.words!.map((x) => x.text).filter(Boolean).join(" ");
  items.splice(index + 1, 0, piece);
  return next;
}

/** Joins a caption with the one right before it (same clip, or both loose). */
function joinItem(p: Project, index: number): Project {
  const it = p.subtitles.items[index];
  if (!it) return p;
  let prev = -1;
  p.subtitles.items.forEach((x, i) => {
    if (i === index || (x.clip ?? "") !== (it.clip ?? "") || x.end > it.start + 1e-3) return;
    if (prev < 0 || x.end > p.subtitles.items[prev].end) prev = i;
  });
  if (prev < 0) return p;
  const next = structuredClone(p);
  const items = next.subtitles.items;
  const pv = items[prev];
  const cur = items[index];
  if (pv.words && cur.words) {
    pv.words = [...pv.words, ...cur.words];
    pv.text = pv.words.map((x) => x.text).filter(Boolean).join(" ");
  } else {
    pv.text = `${pv.text.trim()} ${cur.text.trim()}`.trim();
    delete pv.words;
  }
  pv.end = cur.end;
  items.splice(index, 1);
  return next;
}

/** `0:14,2` (minutes, seconds and tenths, with the language's decimal mark). */
export function fmtCaptionTime(s: number): string {
  const d = Math.max(0, Math.floor(s * 10 + 1e-6)) / 10;
  const m = Math.floor(d / 60);
  const sec = d - m * 60;
  const mark = fmtNumber(1.5).replace(/\d/g, "") || ".";
  return `${m}:${String(Math.floor(sec + 1e-6)).padStart(2, "0")}${mark}${Math.round((sec - Math.floor(sec + 1e-6)) * 10) % 10}`;
}

// ------------------------------------------------------------------ the style panel, wired to the store

/**
 * A look shown by the panel but not in the project yet (S3's starting look, D2):
 * the first change applies it together with that change, in one undo step; Next
 * applies it with the captions. Empty when there is none.
 */
export interface PendingLook {
  get(): Partial<SubtitleStyle>;
  /** The look reached the project (a change applied it). */
  clear(): void;
}

/** What `captionStyleView` returns. */
export interface CaptionStyleView {
  el: HTMLElement;
  /** Draws the panel again (e.g. once a pending look is known). */
  refresh(): void;
  destroy(): void;
}

/**
 * The caption style panel (S3.1 to S3.4, `captionStylePanel`) over the project's
 * style: every change is one `store.apply`; hovering an animation card or a font
 * previews it with `store.transient` and `store.cancel()` (nothing reaches the
 * project); sizes dragged update live. Drawn again when the style changes.
 * With `pending`, the panel shows the project's style with that look over it, and
 * the first change applies the look with the change (one undo step).
 */
export function captionStyleView(store: EditorStore, ctx: Pick<TextCtx, "message" | "playback" | "doc">, opts: { pending?: PendingLook } = {}): CaptionStyleView {
  const el = h("div", { class: "capl-style-panel" });
  let drawn = "";
  let hovering = false;
  const pending = (): Partial<SubtitleStyle> => opts.pending?.get() ?? {};
  /** The look the panel shows: the project's style with the pending look over it. */
  const shown = (): Project => {
    const pd = pending();
    return Object.keys(pd).length ? styledProject(store.project, pd) : store.project;
  };
  const unhover = () => {
    if (!hovering) return;
    hovering = false;
    store.cancel();
  };
  const change: Change = (patch) => {
    unhover();
    const pd = pending();
    if (store.apply(styledProject(store.project, { ...pd, ...patch })) && Object.keys(pd).length) opts.pending?.clear();
  };
  const hover = (patch: Partial<SubtitleStyle>) => {
    unhover();
    hovering = true;
    store.transient(styledProject(store.project, { ...pending(), ...patch }));
  };
  const sample = (): string => {
    const p = store.project;
    const now = ctx.playback.time();
    const items = p.subtitles.items;
    const it = items.find((x) => x.start <= now && x.end > now) ?? items[0];
    if (it?.text.trim()) return it.text.replace(/\s+/g, " ").trim();
    return ctx
      .doc()
      .tokens.filter((k) => !k.cut && k.kind === "word" && k.text.trim())
      .slice(0, 4)
      .map((k) => k.text.trim())
      .join(" ");
  };
  const key = () => {
    const p = shown();
    return JSON.stringify([p.subtitles.style, frameSize(p)]);
  };
  const draw = () => {
    if (!store.project) return;
    const p = shown();
    const frame = frameSize(p);
    drawn = key();
    // Keep the scroll of the column while the panel is drawn again.
    const scroller = el.closest<HTMLElement>(".tm-content");
    const top = scroller?.scrollTop ?? 0;
    el.replaceChildren(
      captionStylePanel(p.subtitles.style, change, {
        frame,
        message: (m) => ctx.message(m, "error"),
        previewAnimation: (id) => (id === null ? unhover() : hover({ animation: id })),
        previewFont: (f) => (f === null ? unhover() : hover({ fontFamily: f })),
        live: (patch) => {
          unhover();
          store.transient(styledProject(store.project, { ...pending(), ...patch }));
        },
        sample,
        style: () => shown().subtitles.style,
      }),
    );
    if (scroller) scroller.scrollTop = top;
  };
  const off = store.on((r) => {
    if (r !== "project" && r !== "history") return;
    if (hovering || store.dragging || !el.isConnected) return;
    if (key() !== drawn) draw();
  });
  draw();
  return {
    el,
    refresh() {
      if (!hovering && !store.dragging && key() !== drawn) draw();
    },
    destroy() {
      off();
      unhover();
    },
  };
}

/**
 * D2 (spec 9.1): the look the captions start from when the project has none yet:
 * the last look used, else the default style, as the fields that differ from the
 * project's style (empty when the look is already in use or there are captions).
 * Nothing is applied: the caller keeps it pending (S3) or applies it with the
 * captions (one undo step). A custom animation's file is written first.
 */
export async function captionStartLook(store: EditorStore): Promise<Partial<SubtitleStyle>> {
  const p = store.project;
  if (!p || p.subtitles.items.length) return {};
  const { width, height } = frameSize(p);
  let look: Partial<SubtitleStyle> = {};
  await applyLastOrDefaultCaptionStyle(width, height, (patch) => (look = patch));
  const now = store.project.subtitles.style;
  if (stableJson(styledProject(store.project, look).subtitles.style) === stableJson(now)) return {};
  return look;
}

// ------------------------------------------------------------------ the key-word job (loading pattern 4)

export interface KeywordRun {
  cancel(): void;
}
export interface KeywordRunOptions {
  ctx: Pick<TextCtx, "onEvent" | "doc">;
  /** Its edits are saved before the AI reads the script, so the server reads the same text. */
  store: Pick<EditorStore, "flush">;
  /** The rows to mark busy (one spinner each until its part is read). */
  rows: HTMLElement[];
  /** Where the header line ("Choosing the key words… 12 of 41", Cancel) or the failure goes. */
  header: HTMLElement;
  /** The answer: indices into the script doc (`ctx.doc()`, default options), about the text as it is now. */
  onWords(words: number[]): void;
  /** 0..1 while the AI reads. */
  onProgress?(fraction: number): void;
  /** The person cancelled (the job is aborted on the server). */
  onCancel(): void;
  /** The job failed: the failure (reason, Try again, the way forward) shows in `header`; the run is over. */
  onFail?(reason: string): void;
  /** Try again on the failure: the caller starts a new run (default: the same rows again). */
  onRetry?(): void;
  /** The failure's way forward without the AI. */
  forward: BusyAction;
}

/** What the script indices point at (an answer about another text is refused). */
function docKey(doc: ScriptDoc): string {
  return JSON.stringify(doc.tokens.map((k) => [k.key, k.cut ? 1 : 0, k.text]));
}

/**
 * Runs `POST /api/text-ai/keywords` with the row-by-row loading; Cancel aborts it on
 * the server. The pending edits are saved first and the request carries the script's
 * `revision` (6.4); an answer about another text than the one on screen is refused.
 */
export function runKeywords(o: KeywordRunOptions): KeywordRun {
  let job = "";
  let over = false;
  let off: (() => void) | null = null;
  let busy: RowBusy[] = [];
  let head: ReturnType<typeof rowsHeader> | null = null;
  let card: ReturnType<typeof busyCard> | null = null;
  const clear = () => {
    off?.();
    off = null;
    head?.destroy();
    head = null;
    for (const b of busy) b.done();
    busy = [];
  };
  const start = () => {
    card?.destroy();
    card = null;
    over = false;
    job = `kw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const mine = job;
    const total = o.rows.length;
    head = rowsHeader({ total, label: t("textCaptions.kwLooking"), onCancel: () => run.cancel() });
    o.header.replaceChildren(head.el);
    o.header.hidden = false;
    busy = o.rows.map((r) => rowBusy(r));
    let done = 0;
    off = o.ctx.onEvent((e) => {
      if (e.type !== "text-ai" || e.job !== mine || e.state !== "running") return;
      o.onProgress?.(e.progress);
      const n = Math.min(total, Math.floor(e.progress * total));
      for (; done < n; done++) busy[done]?.done();
      head?.update(done);
    });
    let read = "";
    let revision = "";
    const ask = async () => {
      await o.store.flush();
      read = docKey(o.ctx.doc());
      revision = (await api.textAiRevision()).revision;
      if (over || job !== mine) return null;
      return api.textAiKeywords({ job: mine, revision });
    };
    ask().then(
      (a) => {
        if (!a || over || job !== mine) return;
        over = true;
        head?.update(total);
        clear();
        // The text changed while the AI read it (an edit not saved yet, or one made meanwhile).
        if ((a.revision && a.revision !== revision) || docKey(o.ctx.doc()) !== read) return fail(t("textAi.stale"));
        if (!a.words.length) return fail(t("textCaptions.kwNone"));
        o.header.hidden = true;
        o.header.replaceChildren();
        o.onWords(a.words);
      },
      (e: Error) => {
        if (over || job !== mine) return;
        over = true;
        clear();
        if (textAiFailure(e) === "canceled") return;
        fail(e.message);
      },
    );
  };
  const fail = (reason: string) => {
    const c = busyCard({ title: t("textCaptions.kwLooking"), onCancel: () => {} });
    card = c;
    const drop = () => {
      c.destroy();
      if (card === c) card = null;
      o.header.hidden = true;
    };
    c.fail({
      reason,
      retry: () => (drop(), o.onRetry ? o.onRetry() : start()),
      forward: { ...o.forward, onClick: () => (drop(), o.forward.onClick()) },
    });
    o.header.replaceChildren(c.el);
    o.header.hidden = false;
    o.onFail?.(reason);
  };
  const run: KeywordRun = {
    cancel() {
      card?.destroy();
      card = null;
      o.header.hidden = true;
      o.header.replaceChildren();
      if (over) return;
      over = true;
      clear();
      void api.textAiCancel(job).catch(() => {});
      o.onCancel();
    },
  };
  start();
  return run;
}

// ------------------------------------------------------------------ the translate job (loading pattern 4)

export interface TranslateRunOptions {
  ctx: Pick<TextCtx, "onEvent" | "doc">;
  store: Pick<EditorStore, "apply" | "project">;
  /** Captions language wanted (BCP 47). */
  language: string;
  /**
   * The project to translate: its captions in the language spoken. Asked at the start
   * and again with the answer: the translation goes in only if they are the same captions.
   */
  base(): Project;
  /** The rows to mark busy (one spinner each until its part is translated). */
  rows: HTMLElement[];
  /** Where the header line ("Translating the captions… 12 of 41", Cancel) or the failure goes. */
  header: HTMLElement;
  /** The run is over (`applied`: the translated captions went in, one undo step). */
  onEnd(applied: boolean): void;
}

/** What makes two caption lists the same for a translation (texts, times and clips). */
function captionsKey(p: Project): string {
  return JSON.stringify(p.subtitles.items.map((it) => [it.text, it.start, it.end, it.clip ?? "", it.words?.length ?? 0]));
}

/**
 * Runs `POST /api/text-ai/translate` over the captions of `o.base()` with the row-by-row
 * loading; Cancel aborts it on the server. The answer replaces the captions' text in
 * `o.language` (`applyCaptionTranslation`: words timed over the time they were said) in
 * one undo step.
 */
export function runTranslate(o: TranslateRunOptions): { cancel(): void } {
  let job = "";
  let over = false;
  let off: (() => void) | null = null;
  let busy: RowBusy[] = [];
  let head: ReturnType<typeof rowsHeader> | null = null;
  let card: ReturnType<typeof busyCard> | null = null;
  const clear = () => {
    off?.();
    off = null;
    head?.destroy();
    head = null;
    for (const b of busy) b.done();
    busy = [];
  };
  let ended = false;
  const end = (applied: boolean) => {
    if (ended) return;
    ended = true;
    o.header.hidden = true;
    o.header.replaceChildren();
    o.onEnd(applied);
  };
  const fail = (reason: string) => {
    const c = busyCard({ title: t("textCaptions.translating"), onCancel: () => {} });
    card = c;
    c.fail({
      reason,
      retry: () => (c.destroy(), start()),
      forward: { label: t("textCaptions.backToCaptions"), icon: "caption", act: "capl-tr-keep", onClick: () => (c.destroy(), end(false)) },
    });
    o.header.replaceChildren(c.el);
    o.header.hidden = false;
  };
  const start = () => {
    card = null;
    over = false;
    const base = o.base();
    const { items, keyword } = captionsToTranslate(base, o.ctx.doc());
    if (!items.length) return end(false);
    const key = captionsKey(base);
    job = `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const mine = job;
    const total = o.rows.length;
    head = rowsHeader({ total, label: t("textCaptions.translating"), onCancel: () => run.cancel() });
    o.header.replaceChildren(head.el);
    o.header.hidden = false;
    busy = o.rows.map((r) => rowBusy(r));
    let done = 0;
    off = o.ctx.onEvent((e) => {
      if (e.type !== "text-ai" || e.job !== mine || e.state !== "running") return;
      const n = Math.min(total, Math.floor(e.progress * total));
      for (; done < n; done++) busy[done]?.done();
      head?.update(done);
    });
    api.textAiTranslate({ language: o.language, items, job: mine }).then(
      (a) => {
        if (over || job !== mine) return;
        over = true;
        clear();
        // The captions changed while they were translated: their texts would land on other captions.
        const now = o.base();
        if (captionsKey(now) !== key || a.texts.length !== now.subtitles.items.length) return fail(t("textCaptions.translateStale"));
        const applied = o.store.apply(applyCaptionTranslation(now, a.texts, a.language, { keyword }));
        end(applied);
      },
      (e: Error) => {
        if (over || job !== mine) return;
        over = true;
        clear();
        if (textAiFailure(e) === "canceled") return end(false);
        fail(e.message);
      },
    );
  };
  const run = {
    cancel() {
      card?.destroy();
      card = null;
      if (over) return end(false);
      over = true;
      clear();
      void api.textAiCancel(job).catch(() => {});
      end(false);
    },
  };
  start();
  return run;
}

// ------------------------------------------------------------------ small popover (language menu, back to full captions)

export function popover(anchor: HTMLElement, items: HTMLElement[]): () => void {
  document.querySelector(".capl-pop")?.remove();
  const el = h("div", { class: "ctx-menu capl-pop", role: "menu" }, ...items);
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  const w = el.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(r.left, innerWidth - w.width - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(r.bottom + 4, innerHeight - w.height - 4))}px`;
  const away = (e: Event) => {
    if (!el.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  const close = () => {
    el.remove();
    removeEventListener("pointerdown", away, true);
    removeEventListener("keydown", key, true);
  };
  addEventListener("pointerdown", away, true);
  addEventListener("keydown", key, true);
  return close;
}

/** Languages the captions can be translated into (E2 translate menu). */
const CAPTION_LANGUAGES = ["pt-BR", "en", "es", "fr", "de", "it", "zh-CN", "ja", "ko", "ru", "ar", "hi"];

export function languageName(code: string): string {
  try {
    return new Intl.DisplayNames([getLocale()], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The language spoken in the transcripts ("pt", "en"…; "" when unknown). */
export function spokenLanguage(scripts: ScriptSources): string {
  for (const s of scripts.values()) if (s.transcript.language) return s.transcript.language.split("-")[0].toLowerCase();
  return "";
}

/** The label of a "Translate to" button: the language chosen, or "Translate". */
export function translateLabel(language: string | undefined): string {
  return language ? t("textCaptions.translatedTo", { language: languageName(language) }) : t("textCaptions.translate");
}

/**
 * The "Translate" menu under `anchor` (the Captions tab, Sources, the Text step): the
 * language spoken first ("Original"), then the others; `pick` gets the code ("" = original).
 */
export function openTranslateMenu(anchor: HTMLElement, o: { spoken: string; current: string; pick(code: string): void }): void {
  const item = (code: string, label: string) => {
    const on = code === o.current;
    const b = h(
      "button",
      { type: "button", class: `ctx-item capl-lang${on ? " on" : ""}`, role: "menuitemradio", "aria-checked": String(on), "data-act": "capl-lang", "data-lang": code },
      on ? inlineIcon("check", 14) : h("span", { class: "ii" }),
      h("span", { class: "ctx-label" }, label),
    );
    b.onclick = () => {
      close();
      if (code !== o.current) o.pick(code);
    };
    return b;
  };
  const original = item("", o.spoken ? t("textCaptions.original", { language: languageName(o.spoken) }) : t("textCaptions.originalPlain"));
  const others = CAPTION_LANGUAGES.filter((c) => c.split("-")[0] !== o.spoken).map((c) => item(c, languageName(c)));
  const close = popover(anchor, [h("div", { class: "capl-pop-head" }, t("textCaptions.languages")), original, ...others]);
}

/**
 * The captions in `language` ("" = as spoken), from Sources or the Text step. Without
 * captions it is only remembered (`subtitles.language`, one undo step): the captions made
 * later (the Captions step, the Captions tab) are translated. With captions they are
 * translated now, from the text as spoken; `header` shows the progress and Cancel.
 */
export function setCaptionsLanguage(o: {
  ctx: Pick<TextCtx, "onEvent" | "doc">;
  store: EditorStore;
  language: string;
  header: HTMLElement;
  onEnd?(): void;
}): { cancel(): void } | null {
  const p = o.store.project;
  if ((p.subtitles.language ?? "") === o.language) return null;
  if (!p.subtitles.items.length) {
    const next = structuredClone(p);
    if (o.language) next.subtitles.language = o.language;
    else delete next.subtitles.language;
    o.store.apply(next);
    o.onEnd?.();
    return null;
  }
  const base = () => originalCaptions(o.store.project, mediaSources(o.store), o.ctx.doc());
  if (!o.language) {
    const next = base();
    if (next !== p) o.store.apply(next);
    o.onEnd?.();
    return null;
  }
  return runTranslate({
    ctx: o.ctx,
    store: o.store,
    language: o.language,
    base,
    // No list on these screens: the rows only count the progress of the header.
    rows: p.subtitles.items.map(() => h("div")),
    header: o.header,
    onEnd: () => o.onEnd?.(),
  });
}

// ------------------------------------------------------------------ E2: the Captions tab

interface Original {
  /** Index in the item's words (−1: an item without word timings). */
  w: number;
  t: string;
  k?: string;
}

export class CaptionLines {
  private readonly root = h("div", { class: "capl", hidden: true });
  private readonly bar = h("div", { class: "capl-bar", role: "toolbar", "aria-label": t("textCaptions.line") });
  private readonly busy = h("div", { class: "capl-busy", hidden: true });
  private readonly list = h("div", { class: "capl-list", role: "list", "aria-label": t("textCaptions.list") });
  private readonly empty = h("div", { class: "capl-empty", hidden: true });
  private readonly page = h("div", { class: "capl-page", hidden: true });
  private readonly splitBtn: HTMLButtonElement;
  private readonly joinBtn: HTMLButtonElement;
  private readonly longBtn: HTMLButtonElement;
  private readonly kwBtn: HTMLButtonElement;
  private readonly trBtn: HTMLButtonElement;
  private rows = new Map<string, HTMLElement>();
  private originals = new WeakMap<HTMLElement, Original[]>();
  private visible = false;
  private sel = -1;
  private kw: KeywordRun | null = null;
  private tr: { cancel(): void } | null = null;
  private style: { el: HTMLElement; destroy(): void } | null = null;
  private offStore: () => void;

  constructor(
    host: HTMLElement,
    private readonly store: EditorStore,
    private readonly env: CaptionLinesEnv,
  ) {
    const btn = (icon: string, label: string, act: string, tip: string, kbd?: string) =>
      h("button", { type: "button", class: "capl-btn", "data-act": act, "data-tip": tip }, inlineIcon(icon, 15), h("span", { class: "capl-btn-label" }, label), kbd ? h("kbd", { class: "capl-kbd" }, kbd) : null);
    this.splitBtn = btn("split", t("textCaptions.split"), "capl-split", t("textCaptions.splitTip"), "Enter");
    this.joinBtn = btn("join", t("textCaptions.join"), "capl-join", t("textCaptions.joinTip"), "Backspace");
    this.longBtn = btn("warning", t("textCaptions.nextLong", { n: 0 }), "capl-long", t("textCaptions.nextLongTip"));
    this.kwBtn = btn("star", t("textCaptions.keywords"), "capl-keywords", t("textCaptions.keywordsBtnTip"));
    this.trBtn = btn("globe", t("textCaptions.translate"), "capl-translate", t("textCaptions.translateTip"));
    this.trBtn.setAttribute("aria-haspopup", "menu");
    // Split and join act at the text cursor: the buttons never take the focus from the row.
    for (const b of [this.splitBtn, this.joinBtn]) b.addEventListener("mousedown", (e) => e.preventDefault());
    this.splitBtn.onclick = () => this.split();
    this.joinBtn.onclick = () => this.join();
    this.longBtn.onclick = () => this.nextLong();
    this.kwBtn.onclick = () => this.keywords();
    this.trBtn.onclick = () => this.translateMenu();
    this.bar.append(h("span", { class: "capl-bar-label" }, t("textCaptions.line")), this.splitBtn, this.joinBtn, this.longBtn, this.kwBtn, this.trBtn);

    this.root.append(this.busy, this.list, this.empty, this.page);
    host.append(this.root);

    this.list.addEventListener("focusin", (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(".capl-row");
      if (row) this.select(Number(row.dataset.index), { seek: true });
    });
    this.list.addEventListener("focusout", (e) => {
      const text = (e.target as HTMLElement).closest<HTMLElement>(".capl-text");
      if (text && text.dataset.dirty) this.commit(text);
    });
    this.list.addEventListener("input", (e) => {
      const text = (e.target as HTMLElement).closest<HTMLElement>(".capl-text");
      if (text) text.dataset.dirty = "1";
    });
    this.list.addEventListener("keydown", (e) => this.onKey(e));
    // A click on the row outside its text places the cursor at the end of the text.
    this.list.addEventListener("mousedown", (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(".capl-row");
      if (!row || (e.target as HTMLElement).closest(".capl-text")) return;
      e.preventDefault();
      this.focusRow(Number(row.dataset.index), "end");
    });

    this.offStore = store.on((r) => {
      if ((r === "project" || r === "history") && this.visible) this.render();
      else if (r === "selection" && this.visible) this.followSelection();
    });
  }

  /** The line row (split, join, next long line, key words, translate), placed by the editor. */
  toolbar(): HTMLElement {
    return this.bar;
  }

  /** Shows the list, optionally with a caption selected (by its index in `subtitles.items`). */
  show(at?: { index?: number }): void {
    this.visible = true;
    this.root.hidden = false;
    this.closeStyle();
    if (at?.index !== undefined) this.sel = at.index;
    this.render();
    this.env.setChips(
      [
        { title: t("textCaptions.chipSpelling"), prompt: t("textCaptions.chipSpellingPrompt") },
        { title: t("textCaptions.chipBreak"), prompt: t("textCaptions.chipBreakPrompt") },
        { title: t("textCaptions.chipHighlight"), prompt: t("textCaptions.chipHighlightPrompt") },
      ],
      "captions",
    );
    if (at?.index !== undefined && this.sel >= 0) this.focusRow(this.sel, "start");
  }

  hide(): void {
    const editing = this.list.querySelector<HTMLElement>(".capl-text[data-dirty]");
    if (editing) this.commit(editing);
    this.closeStyle();
    this.visible = false;
    this.root.hidden = true;
  }

  /**
   * E2 "Style and animation": the S3 panel in place of the list, with "Back to the
   * captions" instead of the journey footer (the editor's `cap-style` button calls it).
   */
  showStyle(): void {
    if (this.style) return;
    this.style = captionStyleView(this.store, this.env);
    const back = h("button", { type: "button", class: "capl-back", "data-act": "capl-back" }, inlineIcon("arrowLeft", 16), h("span", {}, t("textCaptions.backToCaptions")));
    back.onclick = () => {
      this.closeStyle();
      this.render();
    };
    this.page.replaceChildren(h("div", { class: "capl-page-body" }, this.style.el), h("div", { class: "capl-page-foot" }, back));
    this.page.hidden = false;
    this.list.hidden = true;
    this.empty.hidden = true;
    this.bar.classList.add("capl-off");
  }

  /** Takes the tab down (the store subscription, a running job, the style page). */
  destroy(): void {
    this.kw?.cancel();
    this.tr?.cancel();
    this.closeStyle();
    this.offStore();
    this.root.remove();
  }

  private closeStyle(): void {
    if (!this.style) return;
    this.style.destroy();
    this.style = null;
    this.page.hidden = true;
    this.page.replaceChildren();
    this.list.hidden = false;
    this.bar.classList.remove("capl-off");
  }

  // ---------------------------------------------------------------- drawing

  private get project(): Project {
    return this.store.project;
  }

  /** Draws the rows that changed (a row being typed in, or one clicked, stays the same element). */
  render(): void {
    const p = this.project;
    if (!p) return;
    const doc = this.env.doc();
    const keys = captionWordKeys(p, doc);
    const byKey = new Map(doc.tokens.map((k) => [k.key, k]));
    const max = captionLongLimit(p).chars;
    const long = new Set(longCaptions(p));
    const order = p.subtitles.items.map((_, i) => i).sort((a, b) => p.subtitles.items[a].start - p.subtitles.items[b].start || a - b);
    const next = new Map<string, HTMLElement>();
    const want: HTMLElement[] = [];
    for (const i of order) {
      const it = p.subtitles.items[i];
      const ks = keys.get(i);
      const edited = (ks ?? []).map((k) => (k && byKey.get(k)?.edited ? 1 : 0)).join("");
      const sig = [i, it.id ?? "", it.start, it.text, JSON.stringify(it.words?.map((w) => w.text) ?? null), (ks ?? []).join(","), edited, long.has(i) ? max : ""].join("\u0001");
      let row = this.rows.get(sig);
      if (!row || next.has(sig)) row = this.row(i, it, ks, byKey, long.has(i) ? max : 0);
      row.classList.toggle("on", i === this.sel);
      next.set(sig, row);
      want.push(row);
    }
    // Reconcile: rows that did not change keep their place (and the focus).
    const keep = new Set(want);
    for (const el of [...this.list.children]) if (!keep.has(el as HTMLElement)) el.remove();
    const kids = this.list.children;
    want.forEach((row, n) => {
      if (kids[n] !== row) this.list.insertBefore(row, kids[n] ?? null);
    });
    while (this.list.children.length > want.length) this.list.lastElementChild!.remove();
    this.rows = next;
    this.empty.hidden = !!want.length || !!this.style;
    if (!want.length) this.paintEmpty();
    this.paintBar(long.size, doc);
  }

  private row(i: number, it: Item, ks: (string | undefined)[] | undefined, byKey: Map<string, ScriptToken>, long: number): HTMLElement {
    const text = h("span", { class: "capl-text", contenteditable: "true", spellcheck: "false", role: "textbox", "aria-multiline": "false" });
    const originals: Original[] = [];
    if (it.words?.length) {
      it.words.forEach((w, j) => {
        const k = ks?.[j];
        const tok = k ? byKey.get(k) : undefined;
        const span = h("span", { class: `capl-w${tok?.edited ? " capl-fixed" : ""}`, "data-w": String(j), ...(k ? { "data-k": k } : {}), ...(tok?.edited ? { "data-tip": t("textCaptions.fixedTip") } : {}) }, w.text);
        if (j) text.append(" ");
        text.append(span);
        originals.push({ w: j, t: w.text, k });
      });
    } else {
      text.textContent = it.text;
      text.classList.add("capl-plain");
      originals.push({ w: -1, t: it.text });
    }
    this.originals.set(text, originals);
    return h(
      "div",
      { class: "capl-row", role: "listitem", "data-index": String(i), ...(it.id ? { "data-id": it.id } : {}) },
      h("span", { class: "capl-time" }, fmtCaptionTime(it.start)),
      text,
      long ? h("span", { class: "capl-long", "data-tip": t("textCaptions.longLineTip", { n: long }) }, inlineIcon("warning", 13), h("span", {}, t("textCaptions.longLine"))) : null,
    );
  }

  private paintEmpty(): void {
    if (this.empty.firstChild) return;
    const make = h("button", { type: "button", class: "capl-btn", "data-act": "capl-make", "data-tip": t("textCaptions.makeTip") }, inlineIcon("caption", 15), h("span", {}, t("textCaptions.make")));
    make.onclick = () => this.makeCaptions();
    this.empty.append(make);
  }

  private paintBar(longCount: number, doc: ScriptDoc): void {
    this.longBtn.hidden = longCount === 0;
    (this.longBtn.querySelector(".capl-btn-label") as HTMLElement).textContent = t("textCaptions.nextLong", { n: longCount });
    const kw = isKeywordCaptions(this.project, doc);
    this.kwBtn.setAttribute("aria-pressed", String(kw));
    this.kwBtn.classList.toggle("on", kw);
    this.kwBtn.disabled = !!this.kw || !!this.tr;
    const lang = this.project.subtitles.language;
    (this.trBtn.querySelector(".capl-btn-label") as HTMLElement).textContent = lang ? languageName(lang) : t("textCaptions.translate");
    this.trBtn.dataset.tip = lang ? t("textCaptions.translatedTip", { language: languageName(lang) }) : t("textCaptions.translateTip");
    this.trBtn.classList.toggle("on", !!lang);
    this.trBtn.setAttribute("aria-pressed", String(!!lang));
    this.trBtn.disabled = !!this.kw || !!this.tr || !this.project.subtitles.items.length;
    const editable = this.sel >= 0 && !!this.project.subtitles.items[this.sel];
    this.splitBtn.disabled = !editable;
    this.joinBtn.disabled = !editable;
  }

  // ---------------------------------------------------------------- selection

  private rowEl(index: number): HTMLElement | null {
    return this.list.querySelector<HTMLElement>(`.capl-row[data-index="${index}"]`);
  }

  private select(index: number, o: { seek?: boolean } = {}): void {
    const it = this.project.subtitles.items[index];
    if (!it) return;
    const changed = index !== this.sel;
    this.sel = index;
    for (const r of this.list.querySelectorAll<HTMLElement>(".capl-row.on")) if (r.dataset.index !== String(index)) r.classList.remove("on");
    this.rowEl(index)?.classList.add("on");
    this.splitBtn.disabled = this.joinBtn.disabled = false;
    // The caption of the row is the selected one: the preview frames it, with its handles (E2).
    const sel = this.store.selection;
    if (sel?.kind !== "subtitle" || sel.index !== index) this.store.select({ kind: "subtitle", index });
    // A moment the caption shows whole (its first frame of a word-by-word look is nearly empty).
    if (o.seek && changed) this.env.playback.seek(captionShowTime(this.project, index) ?? it.start);
  }

  /** A caption picked on the preview or the timeline: its row is the selected one (in view; the focus stays where it is). */
  private followSelection(): void {
    const sel = this.store.selection;
    if (sel?.kind !== "subtitle" || sel.index === this.sel || !this.project.subtitles.items[sel.index]) return;
    this.sel = sel.index;
    for (const r of this.list.querySelectorAll<HTMLElement>(".capl-row.on")) r.classList.remove("on");
    const row = this.rowEl(sel.index);
    row?.classList.add("on");
    row?.scrollIntoView({ block: "nearest" });
    this.splitBtn.disabled = this.joinBtn.disabled = false;
  }

  /** Focuses a row's text with the cursor at its start, its end, or a character offset. */
  private focusRow(index: number, at: "start" | "end" | number): void {
    const row = this.rowEl(index);
    const text = row?.querySelector<HTMLElement>(".capl-text");
    if (!row || !text) return;
    text.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
    const len = text.textContent?.length ?? 0;
    setCaret(text, at === "start" ? 0 : at === "end" ? len : Math.min(len, at));
    this.select(index, { seek: true });
  }

  private nextLong(): void {
    const long = longCaptions(this.project);
    if (!long.length) return;
    const items = this.project.subtitles.items;
    const order = [...long].sort((a, b) => items[a].start - items[b].start || a - b);
    const cur = items[this.sel];
    const after = cur ? order.find((i) => items[i].start > cur.start + 1e-6 || (items[i].start === cur.start && i > this.sel)) : undefined;
    this.focusRow(after ?? order[0], "end");
  }

  // ---------------------------------------------------------------- keys

  private onKey(e: KeyboardEvent): void {
    const text = (e.target as HTMLElement).closest<HTMLElement>(".capl-text");
    if (!text || e.isComposing) return;
    const index = Number(text.closest<HTMLElement>(".capl-row")!.dataset.index);
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      this.split();
    } else if (e.key === "Backspace" && !e.ctrlKey && !e.metaKey && !e.altKey && caretOffset(text) === 0 && collapsed()) {
      e.preventDefault();
      e.stopPropagation();
      this.join();
    } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const rows = [...this.list.querySelectorAll<HTMLElement>(".capl-row")];
      const n = rows.findIndex((r) => r.dataset.index === String(index));
      const to = rows[n + (e.key === "ArrowUp" ? -1 : 1)];
      e.preventDefault();
      e.stopPropagation();
      if (!to) return;
      const target = Number(to.dataset.index);
      const id = this.project.subtitles.items[target]?.id;
      if (text.dataset.dirty) this.commit(text);
      this.focusRow(this.indexOf(id, target), e.key === "ArrowUp" ? "end" : "start");
    }
  }

  /** The index of an item after an edit: by its id, else the same index. */
  private indexOf(id: string | undefined, fallback: number): number {
    if (!id) return fallback;
    const i = this.project.subtitles.items.findIndex((x) => x.id === id);
    return i >= 0 ? i : fallback;
  }

  // ---------------------------------------------------------------- edits (text only: never a clip)

  /** The project with the typing of a row: corrected words (`correctWords`), the text of a caption without word timings. */
  private typed(p: Project, text: HTMLElement): Project {
    const index = Number(text.closest<HTMLElement>(".capl-row")?.dataset.index);
    const originals = this.originals.get(text) ?? [];
    const item = p.subtitles.items[index];
    if (!item) return p;
    if (originals[0]?.w === -1) {
      const now = (text.innerText ?? text.textContent ?? "").replace(/ /g, " ").trim();
      if (now === item.text.trim()) return p;
      const next = structuredClone(p);
      next.subtitles.items[index].text = now;
      return now ? next : p;
    }
    // What each word says now: text typed outside the words goes with the word before it (else the one after).
    const got = new Map<number, string>();
    let pending = "";
    let last = -1;
    for (const node of text.childNodes) {
      const w = node instanceof HTMLElement && node.dataset.w !== undefined ? Number(node.dataset.w) : -1;
      const s = (node.textContent ?? "").replace(/ /g, " ");
      if (w >= 0) {
        got.set(w, (got.get(w) ?? "") + pending + s);
        pending = "";
        last = w;
      } else if (last >= 0) got.set(last, (got.get(last) ?? "") + s);
      else pending += s;
    }
    const changes = new Map<string, string>();
    const direct: { w: number; text: string }[] = [];
    for (const o of originals) {
      const now = (got.get(o.w) ?? "").replace(/\s+/g, " ").trim();
      if (now === o.t.trim()) continue;
      if (o.k) changes.set(o.k, now);
      else direct.push({ w: o.w, text: now });
    }
    let next = p;
    if (direct.length) {
      next = structuredClone(p);
      const it = next.subtitles.items[index];
      for (const d of direct) if (it.words?.[d.w]) it.words[d.w].text = d.text;
      it.words = it.words?.filter((w) => w.text);
      it.text = (it.words ?? []).map((w) => w.text).join(" ");
      if (!it.words?.length) next.subtitles.items.splice(index, 1);
    }
    if (changes.size) next = correctWords(next, this.env.doc(), this.env.scripts(), changes);
    return next;
  }

  /** Writes a row's typing into the project (one undo step); never moves or cuts a clip. */
  private commit(text: HTMLElement): void {
    delete text.dataset.dirty;
    const p = this.project;
    const next = this.typed(p, text);
    if (next !== p) this.store.apply(next);
    else this.render();
  }

  /** The row being edited (the focused one, else the selected one). */
  private current(): { text: HTMLElement; index: number } | null {
    const focused = (document.activeElement as HTMLElement | null)?.closest?.(".capl-text") as HTMLElement | null;
    const text = focused && this.list.contains(focused) ? focused : this.rowEl(this.sel)?.querySelector<HTMLElement>(".capl-text");
    if (!text) return null;
    return { text, index: Number(text.closest<HTMLElement>(".capl-row")!.dataset.index) };
  }

  /** "Split the line here" / Enter: the caption breaks before the word at the cursor (kept as a phrase break of the text). */
  private split(): void {
    const cur = this.current();
    if (!cur) return;
    const { text, index } = cur;
    const offset = focusedIn(text) ? caretOffset(text) : -1;
    const spans = [...text.querySelectorAll<HTMLElement>(".capl-w")];
    let at = -1;
    if (offset >= 0) {
      let pos = 0;
      for (const node of text.childNodes) {
        if (node instanceof HTMLElement && node.dataset.w !== undefined && pos >= offset && Number(node.dataset.w) > 0) {
          at = spans.indexOf(node);
          break;
        }
        pos += node.textContent?.length ?? 0;
      }
    }
    if (at <= 0) return;
    const w = Number(spans[at].dataset.w);
    const key = spans[at].dataset.k;
    const id = this.project.subtitles.items[index]?.id;
    const startOf = this.project.subtitles.items[index]?.words?.[w]?.start;
    const base = this.typed(this.project, text);
    delete text.dataset.dirty;
    const bi = this.indexOf(id, index);
    let next = key ? setCaptionBreak(base, this.env.doc(), key, true) : base;
    if (next.subtitles.items.length === base.subtitles.items.length) next = splitItem(next, bi, w);
    if (next === this.project || !this.store.apply(next)) return this.render();
    // The cursor goes to the start of the new line.
    const items = this.project.subtitles.items;
    const clip = items[this.indexOf(id, bi)]?.clip;
    const piece = items.findIndex((x) => x.clip === clip && startOf !== undefined && Math.abs(x.start - startOf) < 1e-6);
    this.focusRow(piece >= 0 ? piece : bi, "start");
  }

  /** "Join with the previous" / Backspace at the start: this caption joins the one before it. */
  private join(): void {
    const cur = this.current();
    if (!cur) return;
    const { text, index } = cur;
    const p0 = this.project;
    const it = p0.subtitles.items[index];
    if (!it) return;
    const first = text.querySelector<HTMLElement>(".capl-w[data-k]");
    const key = it.words?.length && first && Number(first.dataset.w) === 0 ? first.dataset.k : undefined;
    const startOf = it.start;
    const clip = it.clip;
    const id = it.id;
    const base = this.typed(p0, text);
    delete text.dataset.dirty;
    const bi = this.indexOf(id, index);
    const doc = this.env.doc();
    const tok = key ? doc.tokens.find((k) => k.key === key) : undefined;
    let next = tok?.br ? setCaptionBreak(base, doc, tok.key, false) : base;
    if (next.subtitles.items.length === base.subtitles.items.length) next = joinItem(next, bi);
    if (next.subtitles.items.length === base.subtitles.items.length) return void (next !== p0 && this.store.apply(next));
    // The caption before it (same clip) that now holds both: the cursor at the join.
    const prevIdx = (() => {
      let best = -1;
      p0.subtitles.items.forEach((x, i) => {
        if (i !== index && (x.clip ?? "") === (clip ?? "") && x.end <= startOf + 1e-3 && (best < 0 || x.end > p0.subtitles.items[best].end)) best = i;
      });
      return best;
    })();
    const prevId = p0.subtitles.items[prevIdx]?.id;
    const prevLen = p0.subtitles.items[prevIdx]?.text.replace(/\s+/g, " ").trim().length ?? 0;
    if (!this.store.apply(next)) return this.render();
    const merged = prevId ? this.indexOf(prevId, prevIdx) : this.project.subtitles.items.findIndex((x) => (x.clip ?? "") === (clip ?? "") && x.end >= startOf);
    if (merged >= 0) this.focusRow(merged, prevLen + 1);
  }

  /** Captions from the text for every speech clip, in the last look used (the tab had none). */
  private makeCaptions(): void {
    const p = this.project;
    const { width, height } = frameSize(p);
    const sources = mediaSources(this.store);
    // The look first (D2), then the captions: one undo step.
    const lang = p.subtitles.language;
    void applyLastOrDefaultCaptionStyle(width, height, (patch) => {
      const next = fullCaptions(styledProject(this.project, patch), sources, this.env.doc());
      if (!lang) return void this.store.apply(next);
      // The captions were in another language: the new ones are translated too.
      const look = styledProject(this.project, patch).subtitles.style;
      this.translateTo(lang, () => fullCaptions(styledProject(this.project, look), sources, this.env.doc()));
    }).catch((e: Error) => this.env.message(e.message, "error"));
  }

  // ---------------------------------------------------------------- key words

  /** "Key words only (AI)": row by row over the list, then one undo step; again: "Back to full captions". */
  private keywords(): void {
    if (this.kw) return;
    const doc = this.env.doc();
    if (isKeywordCaptions(this.project, doc)) {
      const full = h("button", { type: "button", class: "ctx-item", role: "menuitem", "data-act": "capl-full" }, inlineIcon("caption", 14), h("span", { class: "ctx-label" }, t("textCaptions.backToFull")));
      const close = popover(this.kwBtn, [full]);
      full.onclick = () => {
        close();
        this.backToFull();
      };
      return;
    }
    const rows = [...this.list.querySelectorAll<HTMLElement>(".capl-row")];
    this.kwBtn.disabled = true;
    this.kw = runKeywords({
      ctx: this.env,
      store: this.store,
      rows,
      header: this.busy,
      onWords: (words) => {
        this.kw = null;
        const lang = this.project.subtitles.language;
        if (!lang) {
          applyKeywordCaptions(this.store, this.env.doc(), words);
          return this.render();
        }
        // Translated captions: the key words are translated too (each with the sentence it was said in).
        const lines = this.project.subtitles.style.lines;
        const file = this.store.snapshot?.file ?? "";
        this.translateTo(lang, () => keywordCaptions(this.project, mediaSources(this.store), this.env.doc(), words), () => linesBefore.set(file, lines));
      },
      onCancel: () => {
        this.kw = null;
        this.render();
      },
      onFail: () => {
        this.kw = null;
        this.render();
      },
      onRetry: () => this.keywords(),
      // Without the AI: the captions stay as they are (full).
      forward: {
        label: t("textCaptions.backToFull"),
        icon: "caption",
        act: "capl-full",
        onClick: () => this.render(),
      },
    });
  }

  private backToFull(): void {
    const lang = this.project.subtitles.language;
    if (!lang) return void applyFullCaptions(this.store, this.env.doc());
    const lines = linesBefore.get(this.store.snapshot?.file ?? "") ?? (defaultCaptionPreset()?.style.lines as SubtitleStyle["lines"] | undefined) ?? "one";
    this.translateTo(lang, () => fullCaptions(styledProject(this.project, { lines }), mediaSources(this.store), this.env.doc()));
  }

  // ---------------------------------------------------------------- translate (subtitles.language)

  /** "Translate": the captions' language (the original, or one to translate them into). */
  private translateMenu(): void {
    if (this.tr || this.kw) return;
    openTranslateMenu(this.trBtn, { spoken: spokenLanguage(this.env.scripts()), current: this.project.subtitles.language ?? "", pick: (code) => this.translateTo(code) });
  }

  /**
   * The captions in `language` (one undo step): `base` gives them in the language
   * spoken (default: the captions as they are, made again from the text when they
   * are a translation), then the AI translates them row by row. "" goes back to the
   * original language without the AI.
   */
  private translateTo(language: string, base?: () => Project, onApplied?: () => void): void {
    if (this.tr) return;
    const make = base ?? (() => originalCaptions(this.project, mediaSources(this.store), this.env.doc()));
    if (!language) {
      const next = make();
      if (next !== this.project && this.store.apply(next)) onApplied?.();
      return;
    }
    this.trBtn.disabled = this.kwBtn.disabled = true;
    this.tr = runTranslate({
      ctx: this.env,
      store: this.store,
      language,
      base: make,
      rows: [...this.list.querySelectorAll<HTMLElement>(".capl-row")],
      header: this.busy,
      onEnd: (applied) => {
        this.tr = null;
        if (applied) onApplied?.();
        this.render();
      },
    });
  }
}

// ------------------------------------------------------------------ caret helpers

function collapsed(): boolean {
  return !!getSelection()?.isCollapsed;
}

function focusedIn(el: HTMLElement): boolean {
  const s = getSelection();
  return !!s && s.rangeCount > 0 && el.contains(s.getRangeAt(0).startContainer);
}

/** Characters from the start of `el` to the cursor (−1 when the cursor is elsewhere). */
function caretOffset(el: HTMLElement): number {
  const s = getSelection();
  if (!s || !s.rangeCount) return -1;
  const r = s.getRangeAt(0);
  if (!el.contains(r.startContainer)) return -1;
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  return pre.toString().length;
}

/** Puts the cursor `offset` characters into `el`. */
function setCaret(el: HTMLElement, offset: number): void {
  const s = getSelection();
  if (!s) return;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = offset;
  let node = walker.nextNode() as Text | null;
  let lastNode: Text | null = null;
  while (node) {
    const len = node.data.length;
    if (left <= len) {
      const r = document.createRange();
      r.setStart(node, left);
      r.collapse(true);
      s.removeAllRanges();
      s.addRange(r);
      return;
    }
    left -= len;
    lastNode = node;
    node = walker.nextNode() as Text | null;
  }
  const r = document.createRange();
  if (lastNode) r.setStart(lastNode, lastNode.data.length);
  else r.setStart(el, 0);
  r.collapse(true);
  s.removeAllRanges();
  s.addRange(r);
}
