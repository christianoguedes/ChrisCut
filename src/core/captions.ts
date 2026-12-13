/**
 * Animated subtitles as a HyperFrames composition.
 *
 * Subtitles with word timings (from a transcription) are split into short
 * phrases (up to `wordsPerGroup` words / what fits in one line, never ending
 * on an article or preposition) animated word by word with one of the
 * `CAPTION_ANIMATIONS`; subtitles without word timings stay static. Phrases
 * move up while a clip with role "tarja" (the speaker's name bar) is on screen.
 *
 * One animation code (`CAPTION_RUNTIME`, plain JS) draws a phrase at any time
 * t: the export runs it inside the composition (driven by a GSAP timeline
 * that HyperFrames seeks frame by frame; the HyperFrames CLI renders it to a
 * WebM with transparency, overlaid by ffmpeg) and the editor's preview runs
 * the same code over the same markup (`captionBlocksHtml`), CSS
 * (`captionCss`) and placement (`captionPlacement`), so what the editor shows
 * is what the export gets.
 *
 * Runs in the browser too: no Node imports.
 */
import { frameSize, type Project, type SubtitleItem, type SubtitleStyle } from "../schema/project.js";
import { t } from "../i18n/index.js";
import { customCaptionColorValues, customCaptionScripts, type CustomCaptionPreset } from "./caption-custom.js";

export const CAPTIONS_COMPOSITION = "main";
/** Seconds a phrase stays after its last word. */
const HOLD = 0.35;
/** A silence this long ends a phrase. */
const PAUSE = 0.35;

export interface CaptionWord {
  text: string;
  start: number;
  end: number;
  /** A line break before this word in the subtitle's text: a new phrase starts here. */
  br?: boolean;
}

export interface CaptionGroup {
  /** Index of the subtitle item (in project.subtitles.items) the phrase comes from. */
  item: number;
  /** Which phrase of that item this is (0 = its first). */
  n: number;
  words: CaptionWord[];
  /** When the phrase disappears. */
  end: number;
  /** Position (output px) from the item, if it overrides the style. */
  x?: number;
  y?: number;
  /** No word timings (not from a transcription): shown whole, without animation. */
  static?: boolean;
}

export type CaptionAnimation = SubtitleStyle["animation"];
export type CaptionParam = "highlightColor" | "boxColor" | "dimOpacity" | "emphasisScale";

/** The animations offered, in menu order, with the settings each one uses. */
export const CAPTION_ANIMATIONS: { id: Exclude<CaptionAnimation, "none">; label: string; hint: string; params: CaptionParam[] }[] = [
  { id: "palavra", get label() { return t("captions.palavra"); }, get hint() { return t("captions.palavraHint"); }, params: ["highlightColor"] },
  { id: "subir", get label() { return t("captions.subir"); }, get hint() { return t("captions.subirHint"); }, params: [] },
  { id: "maquina", get label() { return t("captions.maquina"); }, get hint() { return t("captions.maquinaHint"); }, params: [] },
  { id: "negrito", get label() { return t("captions.negrito"); }, get hint() { return t("captions.negritoHint"); }, params: ["highlightColor", "dimOpacity"] },
  { id: "karaoke", get label() { return t("captions.karaoke"); }, get hint() { return t("captions.karaokeHint"); }, params: ["highlightColor", "dimOpacity"] },
  { id: "caixa", get label() { return t("captions.caixa"); }, get hint() { return t("captions.caixaHint"); }, params: ["boxColor"] },
  { id: "foco", get label() { return t("captions.foco"); }, get hint() { return t("captions.focoHint"); }, params: ["highlightColor", "emphasisScale"] },
  { id: "cor", get label() { return t("captions.cor"); }, get hint() { return t("captions.corHint"); }, params: ["highlightColor"] },
];

export const CAPTION_PARAM_LABEL: Record<CaptionParam, string> = {
  get highlightColor() { return t("captions.highlightColor"); },
  get boxColor() { return t("captions.boxColor"); },
  get dimOpacity() { return t("captions.dimOpacity"); },
  get emphasisScale() { return t("captions.emphasisScale"); },
};

const STOP = new Set(
  "a o as os um uma uns umas de da do das dos em na no nas nos e que para pra por com à ao aos se ou mas pela pelo pelas pelos the of to and in".split(" "),
);
const isStop = (w: CaptionWord) => STOP.has(w.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));

/** The words of a text, each marked when a line break comes before it. */
export function textTokens(text: string): { text: string; br: boolean }[] {
  const out: { text: string; br: boolean }[] = [];
  text.split(/\r?\n/).forEach((line, l) => {
    line
      .split(/\s+/)
      .filter(Boolean)
      .forEach((w, i) => out.push({ text: w, br: l > 0 && i === 0 && out.length > 0 }));
  });
  return out;
}

const weightOfWord = (w: string) => Math.max(2, w.length + 1);

/** Spreads words over [from, to] by their length. */
function spread(texts: string[], from: number, to: number): { start: number; end: number }[] {
  const weights = texts.map(weightOfWord);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const span = Math.max(0, to - from);
  let tt = from;
  return weights.map((wt) => {
    const d = (span * wt) / total;
    const r = { start: tt, end: tt + d };
    tt += d;
    return r;
  });
}

const normWord = (s: string) => s.toLowerCase().normalize("NFD").replace(/[^\p{L}\p{N}]/gu, "");

/**
 * The timed words of a subtitle whose text was edited after the transcription:
 * the words of the current text, with the timings of the words they match
 * (same count: one to one; otherwise the longest common sequence), new words
 * spread over the time of the words they replace (or shared with the word
 * before them). Line breaks of the text are kept (`br`).
 */
export function alignWords(own: CaptionWord[], text: string): CaptionWord[] {
  const toks = textTokens(text);
  if (!toks.length || !own.length) return own;
  const mk = (i: number, start: number, end: number): CaptionWord => ({ text: toks[i].text, start, end, ...(toks[i].br ? { br: true } : {}) });
  if (toks.length === own.length) return toks.map((_, i) => mk(i, own[i].start, own[i].end));
  const n = toks.length;
  const m = own.length;
  const a = toks.map((x) => normWord(x.text));
  const b = own.map((x) => normWord(x.text));
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] && a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs: [number, number][] = [[-1, -1]];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] && a[i] === b[j]) pairs.push([i++, j++]);
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  pairs.push([n, m]);
  const out: CaptionWord[] = new Array(n);
  for (const [i, j] of pairs) if (i >= 0 && i < n) out[i] = mk(i, own[j].start, own[j].end);
  for (let q = 0; q + 1 < pairs.length; q++) {
    const [i0, j0] = pairs[q];
    const [i1, j1] = pairs[q + 1];
    if (i1 - i0 <= 1) continue;
    const idx = Array.from({ length: i1 - i0 - 1 }, (_, r) => i0 + 1 + r);
    let from: number;
    let to: number;
    if (j1 - j0 > 1) {
      // They replace the words in between: their time.
      from = own[j0 + 1].start;
      to = own[j1 - 1].end;
    } else {
      from = j0 >= 0 ? out[i0].end : own[0].start;
      to = j1 < m ? own[j1].start : own[m - 1].end;
      if (to - from < 0.08 * idx.length) {
        // No time between the neighbours: share the word before (or after) them.
        if (i0 >= 0) {
          idx.unshift(i0);
          from = out[i0].start;
          to = Math.max(out[i0].end, to);
        } else {
          idx.push(i1);
          from = Math.min(from, own[j1].start);
          to = own[j1].end;
        }
      }
    }
    spread(idx.map((i) => toks[i].text), from, to).forEach((r, k) => (out[idx[k]] = mk(idx[k], r.start, r.end)));
  }
  return out;
}

/** The words of a subtitle: its own timings (matched to the current text), or spread over the item by length. */
export function itemWords(it: SubtitleItem): { words: CaptionWord[]; timed: boolean } {
  const own = (it.words ?? []).filter((w) => w.text.trim() && w.end > w.start);
  if (own.length) return { words: alignWords(own.map((w) => ({ text: w.text.trim(), start: w.start, end: w.end })), it.text), timed: true };
  const toks = textTokens(it.text);
  const times = spread(toks.map((x) => x.text), it.start, it.end);
  return { words: toks.map((x, i) => ({ text: x.text, ...times[i], ...(x.br ? { br: true } : {}) })), timed: false };
}

/** Splits one subtitle's words into short phrases (same rules as the UFCAT make_captions.py). */
export function groupWords(words: CaptionWord[], maxWords: number, maxChars: number): CaptionWord[][] {
  const groups: CaptionWord[][] = [];
  let cur: CaptionWord[] = [];
  // Characters of the phrase so far, as its words joined by one space.
  let len = 0;
  for (const w of words) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      const gap = w.start - last.end;
      const sentenceEnd = /[.!?…]$/.test(last.text);
      const commaBreak = last.text.endsWith(",") && cur.length >= 3;
      const tooLong = len + 1 + w.text.length > maxChars;
      const hard = gap >= PAUSE || sentenceEnd || commaBreak || !!w.br;
      if (hard || cur.length >= maxWords || tooLong) {
        const carry: CaptionWord[] = [];
        // Broken for length: linking words go to the next phrase ("transforma a | nossa região" → "transforma | a nossa região").
        if (!hard) while (cur.length > 1 && isStop(cur[cur.length - 1]) && carry.length < 2) carry.unshift(cur.pop()!);
        groups.push(cur);
        cur = carry;
        len = carry.reduce((a, x) => a + x.text.length, 0) + Math.max(0, carry.length - 1);
      }
    }
    len += (cur.length ? 1 : 0) + w.text.length;
    cur.push(w);
  }
  if (cur.length) groups.push(cur);
  return groups;
}

/** Drop shadow of the static subtitles (ASS and the preview): offset straight down (× font size) and opacity. */
export const STATIC_SHADOW = 0.06;
export const STATIC_SHADOW_OPACITY = 0.5;

/** Letter spacing of the animated subtitles (output px). */
export const captionLetterSpacing = (s: SubtitleStyle): number => s.letterSpacing ?? -0.5;

/**
 * Characters of one phrase line: what fits in maxWidth (bold sans ≈ 0.56 em
 * per character plus the letter spacing; UFCAT: 34 at 1920 px wide).
 */
export function captionMaxChars(project: Project): number {
  const s = project.subtitles.style;
  const { width } = frameSize(project);
  const maxWidth = s.maxWidth ?? width * 0.85;
  const perChar = Math.max(1, Math.max(8, s.fontSize) * (s.uppercase ? 0.68 : 0.56) + captionLetterSpacing(s) + 0.5);
  return Math.max(4, Math.floor(maxWidth / perChar));
}

/** Words and characters of one phrase for the style's line mode. */
export function captionPhraseLimits(project: Project): { words: number; chars: number } {
  const s = project.subtitles.style;
  const chars = captionMaxChars(project);
  if (s.lines === "word") return { words: 1, chars: Infinity };
  if (s.lines === "two") return { words: s.wordsPerGroup * 2, chars: chars * 2 };
  return { words: s.wordsPerGroup, chars };
}

/** The phrases of one subtitle, kept while the subtitle and the limits are the same (projects are never changed in place). */
interface ItemPhrases {
  start: number;
  end: number;
  text: string;
  own: SubtitleItem["words"];
  words: number;
  chars: number;
  static: boolean;
  phrases: CaptionWord[][];
  /** When each phrase disappears, before looking at the next subtitle. */
  ends: number[];
}
const itemPhrases = new WeakMap<SubtitleItem, ItemPhrases>();

function phrasesOf(it: SubtitleItem, lim: { words: number; chars: number }): ItemPhrases {
  const m = itemPhrases.get(it);
  // The fields are checked too: an item edited in place is not served stale.
  if (m && m.words === lim.words && m.chars === lim.chars && m.start === it.start && m.end === it.end && m.text === it.text && m.own === it.words) return m;
  const { words, timed } = itemWords(it);
  const r: ItemPhrases = { start: it.start, end: it.end, text: it.text, own: it.words, words: lim.words, chars: lim.chars, static: !timed, phrases: [], ends: [] };
  if (!timed) {
    // Not from a transcription: the whole subtitle, standing still.
    r.phrases = [words];
    r.ends = [it.end];
  } else {
    r.phrases = groupWords(words, lim.words, lim.chars);
    r.ends = r.phrases.map((g, i) => {
      const lastEnd = g[g.length - 1].end;
      const next = i + 1 < r.phrases.length ? r.phrases[i + 1][0].start : Infinity;
      return Math.max(lastEnd + 0.05, Math.min(lastEnd + HOLD, next - 0.04));
    });
  }
  itemPhrases.set(it, r);
  return r;
}

/** The last list of phrases made: the same list again while its subtitles and limits are the same. */
let lastGroups: { items: SubtitleItem[]; parts: ItemPhrases[]; xy: (number | undefined)[]; out: CaptionGroup[] } | null = null;

/**
 * Every phrase of the project, in time order. The list is shared (the same
 * array comes back while the subtitles and the phrase limits are unchanged):
 * read only.
 */
export function captionGroups(project: Project): CaptionGroup[] {
  const lim = captionPhraseLimits(project);
  const all = project.subtitles.items;
  const parts: ItemPhrases[] = new Array(all.length);
  const xy: (number | undefined)[] = new Array(all.length * 2);
  const last = lastGroups && lastGroups.items.length === all.length ? lastGroups : null;
  let same = !!last;
  for (let i = 0; i < all.length; i++) {
    const it = all[i];
    parts[i] = phrasesOf(it, lim);
    xy[2 * i] = it.x;
    xy[2 * i + 1] = it.y;
    if (same && (last!.items[i] !== it || last!.parts[i] !== parts[i] || last!.xy[2 * i] !== it.x || last!.xy[2 * i + 1] !== it.y)) same = false;
  }
  if (same) return last!.out;
  const items = all
    .map((it, index) => ({ it, index }))
    .filter(({ it }) => it.end > it.start && it.text.trim())
    .sort((a, b) => a.it.start - b.it.start);
  const out: CaptionGroup[] = [];
  for (const { it, index } of items) {
    const m = parts[index];
    for (let n = 0; n < m.phrases.length; n++) {
      if (m.static) out.push({ item: index, n, words: m.phrases[n], end: m.ends[n], x: it.x, y: it.y, static: true });
      else out.push({ item: index, n, words: m.phrases[n], end: m.ends[n], x: it.x, y: it.y });
    }
  }
  // A phrase never stays over the next one.
  for (let i = 0; i + 1 < out.length; i++) out[i].end = Math.max(out[i].words[out[i].words.length - 1].end, Math.min(out[i].end, out[i + 1].words[0].start - 0.02));
  lastGroups = { items: all, parts, xy, out };
  return out;
}

export interface FontFace {
  family: string;
  url: string;
  weight: number;
  style: "normal" | "italic";
}

const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const weightOf = (name: string) =>
  /black|heavy/i.test(name) ? 900 : /extra-?bold|ultra-?bold/i.test(name) ? 800 : /semi-?bold|demi/i.test(name) ? 600 : /bold/i.test(name) ? 700 : /medium/i.test(name) ? 500 : /extra-?light|ultra-?light/i.test(name) ? 200 : /light/i.test(name) ? 300 : /thin/i.test(name) ? 100 : 400;

/**
 * @font-face list for the subtitle font: Work Sans comes with the editor
 * (`bundledBase`), other fonts from the project's fonts/ folder when the file
 * name starts with the family name (e.g. Montserrat-Bold.ttf).
 */
export function captionFontFaces(family: string, bundledBase: string, projectFonts: { name: string; url: string }[]): FontFace[] {
  const faces: FontFace[] = [];
  const fam = flat(family);
  for (const f of projectFonts) {
    if (!flat(f.name).startsWith(fam)) continue;
    faces.push({ family, url: f.url, weight: weightOf(f.name), style: /italic|oblique/i.test(f.name) ? "italic" : "normal" });
  }
  if (!faces.length && fam === "worksans") {
    faces.push({ family, url: `${bundledBase}WorkSans-ExtraBold.ttf`, weight: 800, style: "normal" });
    faces.push({ family, url: `${bundledBase}WorkSans-Medium.ttf`, weight: 500, style: "normal" });
  }
  return faces;
}

export interface CaptionsHtmlOptions {
  /** Composition length (s). */
  duration: number;
  /** Multiplies every pixel value (draft renders). Default 1. */
  scale?: number;
  /** Times when a speaker bar (role "tarja") is on screen: phrases there move up. */
  tarjas?: { start: number; end: number }[];
  /** URL of gsap.min.js. */
  gsapUrl: string;
  fonts: FontFace[];
  /** false: the phrases just appear and disappear, no motion (drafts and still frames, like the editor shows). Default true. */
  animate?: boolean;
  /**
   * The code of the custom animation (`subtitles.style.custom.path`, already
   * checked by the caller), used when the animation is "custom": it runs in
   * the page only. Missing: the captions stay still.
   */
  customCode?: string;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const css = (s: string) => s.replace(/["\\<>]/g, "");
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** How much phrases move up while a tarja is on screen (UFCAT: from above y 1248 to above the bar at y 1010, in 1920). */
export const TARJA_RAISE = 0.135;

/** The default look ("Destaque") for a frame size (Work Sans, white with cinza noite outline, orange highlight, above y 1248 of 1920). */
export function defaultCaptionStyle(width: number, height: number): Partial<SubtitleStyle> {
  return {
    fontFamily: "Work Sans",
    fontSize: Math.round(Math.min(width, height) * 0.07),
    bold: true,
    italic: false,
    color: "#FFFFFF",
    outlineColor: "#0D2428",
    outlineWidth: Math.max(2, Math.round(Math.min(width, height) * 0.0055)),
    backgroundColor: undefined,
    // Vertical: above the Instagram interface (y 1248 of 1920). Horizontal: near the bottom.
    y: Math.round(height * (height > width ? 0.65 : 0.88)),
    maxWidth: Math.round(width * 0.85),
    align: "center",
    animation: "palavra",
    highlightColor: "#FC831E",
    wordsPerGroup: 5,
  };
}

/**
 * A person's own default look ("save as my default"): the style without the
 * placement, sizes kept relative to the frame's short side (`ref`) so the same
 * look fits a 9:16 or a 16:9 project.
 */
export interface CaptionPreset {
  ref: number;
  style: Partial<SubtitleStyle>;
  /** A custom animation (animation "custom"): carried with its code, written into a project when the preset is applied there. */
  custom?: CustomCaptionPreset;
}

const PRESET_KEYS = [
  "fontFamily", "fontSize", "bold", "italic", "color", "outlineColor", "outlineWidth", "backgroundColor", "backgroundOpacity",
  "animation", "highlightColor", "boxColor", "dimOpacity", "emphasisScale", "wordsPerGroup", "letterSpacing", "lines", "uppercase", "shadow",
] as const satisfies readonly (keyof SubtitleStyle)[];
const PRESET_PX = ["fontSize", "outlineWidth", "letterSpacing"] as const;

/**
 * The preset of a style, for a frame size. A custom animation goes with its
 * code (`customCode`, the file's text); without the code it cannot travel, so
 * the preset keeps the default animation instead.
 */
export function captionPreset(style: SubtitleStyle, width: number, height: number, customCode?: string): CaptionPreset {
  const out: Record<string, unknown> = {};
  for (const k of PRESET_KEYS) if (style[k] !== undefined) out[k] = style[k];
  // A look without a box keeps "no box" when applied.
  if (style.backgroundColor === undefined) out.backgroundColor = null;
  const preset: CaptionPreset = { ref: Math.min(width, height), style: out as Partial<SubtitleStyle> };
  if (style.animation === "custom") {
    if (style.custom && customCode) {
      preset.custom = { name: style.custom.name, code: customCode, ...(style.custom.colors ? { colors: style.custom.colors } : {}), ...(style.custom.letters ? { letters: true } : {}) };
    } else out.animation = "palavra";
  }
  return preset;
}

/** The style fields of a preset for a frame size (null fields: remove them). */
export function applyCaptionPreset(preset: CaptionPreset, width: number, height: number): Record<string, unknown> {
  const k = preset.ref > 0 ? Math.min(width, height) / preset.ref : 1;
  const out: Record<string, unknown> = {};
  for (const key of PRESET_KEYS) {
    if (!(key in preset.style)) continue;
    const v = (preset.style as Record<string, unknown>)[key];
    out[key] = typeof v === "number" && (PRESET_PX as readonly string[]).includes(key) ? Math.round(v * k * 10) / 10 : v;
  }
  return out;
}

/** What the animation code needs to draw the phrases (JSON-safe). */
export interface CaptionRuntimeData {
  /** Animation of the timed phrases. */
  a: CaptionAnimation;
  /** Pixel scale (drafts). */
  k: number;
  base: string;
  hl: string;
  box: string;
  dim: number;
  zoom: number;
  /** Prefix of the element ids (several layers in one page). */
  p: string;
  /** Text alignment (words that grow push their neighbours from there). */
  al?: "left" | "center" | "right";
  /** Most lines a timed phrase may take (1 or 2; 0 = no limit) and the box width (px): a phrase that would take more is scaled down to fit. */
  L?: number;
  mw?: number;
  /** Custom animation: its declared colors (id → hex) and the font size (px × k), for its draw() and css(). */
  cc?: Record<string, string>;
  fs?: number;
  /** Phrases: when they disappear, static or not, and the [start, end] of each word (shared between calls: read only). */
  groups: { e: number; s: boolean; w: [number, number][] }[];
}

/**
 * The animation code, as plain JavaScript source (so the very same code runs
 * inside the export's composition and in the editor): `chrisCaptions(doc, data)`
 * returns `draw(t)`, which sets the style of the phrases on screen at the time t
 * (#<p>g<i>, their words .w and letters .c), from scratch (seeking works both
 * ways), and hides the ones that left it. Every phrase starts hidden in its
 * markup, so a frame costs what is on screen, whatever the length of the video
 * (phrases are found by time). The editor passes `M` ({ make(i), drop(el) }): it
 * keeps in its page only the elements of the phrases on screen.
 */
export const CAPTION_RUNTIME = String.raw`function chrisCaptions(doc, D, H, M) {
  function cl(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function back(x) { var c = 2.4, c3 = c + 1; x = x - 1; return 1 + c3 * x * x * x + c * x * x; }
  function out2(x) { return 1 - (1 - x) * (1 - x); }
  function rgb(h) { var n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function mix(a, b, m) {
    if (m <= 0 || a === b) return a;
    var A = rgb(a), B = rgb(b);
    return "rgb(" + Math.round(A[0] + (B[0] - A[0]) * m) + "," + Math.round(A[1] + (B[1] - A[1]) * m) + "," + Math.round(A[2] + (B[2] - A[2]) * m) + ")";
  }
  function rgba(h, a) { var c = rgb(h); return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + a + ")"; }
  // Phrases looked at so far, by index: { i, el, ws: [{ el, cs, tx }] }. A phrase is
  // looked up (or, in the editor, made by M.make) the first time it shows.
  var G = {}, ON = [], stamp = 0;
  function ent(i) {
    var E = G[i];
    if (E) return E;
    var el = M ? M.make(i) : doc.getElementById(D.p + "g" + i);
    var ws = el ? el.querySelectorAll(".w") : [];
    E = G[i] = { i: i, el: el, ws: [] };
    for (var j = 0; j < D.groups[i].w.length; j++) {
      var w = ws[j] || null;
      E.ws.push({ el: w, cs: w ? w.querySelectorAll(".c") : [], tx: w ? w.textContent : "" });
    }
    return E;
  }
  // Phrases by start time, with the latest end so far: the ones on at a time
  // are found without visiting the rest (a long video has thousands).
  var IX, PM;
  function from(i) { var w = D.groups[i].w; return w.length ? w[0][0] : Infinity; }
  function index() {
    var n = D.groups.length, sorted = true, i, m = -Infinity;
    IX = new Array(n); PM = new Array(n);
    for (i = 0; i < n; i++) { IX[i] = i; if (i && from(i) < from(i - 1)) sorted = false; }
    if (!sorted) IX.sort(function (a, b) { return from(a) - from(b) || a - b; });
    for (i = 0; i < n; i++) { m = Math.max(m, D.groups[IX[i]].e); PM[i] = m; }
  }
  index();
  // A custom animation (src/core/caption-custom.ts): its draw(w, u) gives each
  // word's look; without it (not loaded, or it failed) the words stay still.
  var X = null, CC = null;
  var U = Object.freeze({ clamp: cl, back: back, out: out2, mix: mix, rgba: rgba, lerp: function (a, b, m) { return a + (b - a) * m; } });
  function num(v, d) { return typeof v === "number" && isFinite(v) ? v : d; }
  function str(v) { return typeof v === "string" && v.length < 400 && !/url\s*\(/i.test(v) ? v : ""; }
  function hook(i, j, t) {
    var g = D.groups[i], x = ent(i).ws[j], w0 = g.w[j][0], w1 = g.w[j][1];
    var nxt = j + 1 < g.w.length ? g.w[j + 1][0] : g.e;
    var r = X.draw({
      t: t, start: w0, end: w1, next: nxt, current: t >= w0 && t < Math.max(nxt, w1),
      index: j, count: g.w.length, text: x.tx, letters: x.cs.length || x.tx.length,
      phrase: { index: i, start: g.w[0][0], end: g.e, count: g.w.length },
      k: D.k, color: D.base, colors: CC,
    }, U);
    return r && typeof r === "object" ? r : {};
  }
  // What depends on the look (D's colors and animation): the custom animation and its CSS.
  function look() {
    X = D.a === "custom" && H && typeof H.draw === "function" ? H : null;
    CC = Object.freeze(Object.assign({}, D.cc || {}));
    // Extra CSS of the custom animation (only the export's page has the #cx element).
    var cx = doc.getElementById(D.p + "cx");
    if (cx) {
      var ct = "";
      if (X && typeof X.css === "function") {
        try { ct = String(X.css({ k: D.k, colors: CC, color: D.base, fontSize: D.fs || 0 }) || ""); } catch (e) { ct = ""; }
        if (/@import|url\s*\(|<\//i.test(ct)) ct = "";
      }
      cx.textContent = ct;
    }
    // An error shows at once rather than mid-video: try the first phrases first.
    if (X) {
      try {
        for (var pi = 0; pi < D.groups.length && pi < 4; pi++) {
          var pg = D.groups[pi];
          if (pg.s || !ent(pi).el) continue;
          for (var pj = 0; pj < pg.w.length; pj++) {
            var a0 = pg.w[pj][0], a1 = pg.w[pj][1];
            var ts = [a0 - 0.2, a0, (a0 + a1) / 2, a1, pg.e - 0.01];
            for (var pq = 0; pq < ts.length; pq++) hook(pi, pj, ts[pq]);
          }
        }
      } catch (e) { X = null; }
      // Phrases made only to be tried go away again.
      if (M) for (var gk in G) if (ON.indexOf(G[gk]) < 0) { if (G[gk].el) M.drop(G[gk].el); delete G[gk]; }
    }
  }
  look();
  // A new look over a phrase already drawn: start from its markup.
  function clear(E) {
    if (!E.el) return;
    var st = E.el.style;
    st.width = st.marginLeft = st.transform = st.transformOrigin = "";
    E.f = 0; E.m = null;
    E.ws.forEach(function (x) {
      if (!x.el) return;
      x.el.removeAttribute("style");
      x.v = null; x.shown = undefined;
      for (var q = 0; q < x.cs.length; q++) x.cs[q].style.visibility = "";
    });
  }
  function set(x, k, v) {
    var c = x.v || (x.v = {});
    if (c[k] === v) return;
    c[k] = v;
    x.el.style[k] = v;
  }
  // Width and line (top) of each word of a phrase, measured once it is laid out.
  function measure(E) {
    if (E.m) return E.m;
    var m = E.ws.map(function (x) { return x.el ? [x.el.offsetWidth, x.el.offsetTop] : [0, 0]; });
    if (m.some(function (v) { return v[0] > 0; })) E.m = m;
    return m;
  }
  // Lines a phrase takes and its widest line (layout px, from the words' offsets).
  function lay(E) {
    var tops = [], w = 0, lo = {}, hi = {};
    for (var j = 0; j < E.ws.length; j++) {
      var el = E.ws[j].el;
      if (!el) continue;
      var top = el.offsetTop, l = el.offsetLeft, r = l + el.offsetWidth;
      if (!(top in lo)) { tops.push(top); lo[top] = l; hi[top] = r; }
      lo[top] = Math.min(lo[top], l); hi[top] = Math.max(hi[top], r);
    }
    for (var q = 0; q < tops.length; q++) w = Math.max(w, hi[tops[q]] - lo[tops[q]]);
    return { n: tops.length, w: w };
  }
  // The line mode is exact: a phrase that takes more lines than allowed (or is
  // wider than the box) is laid out wider and scaled down into the box.
  function fit(E, g) {
    if (E.f || g.s || !D.L || !D.mw) return;
    var st = E.el.style, W = D.mw, f = 1, an = D.al === "left" ? 0 : D.al === "right" ? 1 : 0.5;
    st.width = W + "px"; st.marginLeft = ""; st.transform = ""; st.transformOrigin = "";
    for (var it = 0; it < 24; it++) {
      var o = lay(E);
      if (!o.w) return;
      if (o.n <= D.L && o.w <= W / f + 0.5) break;
      f = Math.max(0.2, o.n <= D.L ? (W / o.w) * 0.999 : f * 0.94);
      st.width = (W / f).toFixed(2) + "px";
      st.marginLeft = (-(W / f - W) * an).toFixed(2) + "px";
      if (f <= 0.2) break;
    }
    if (f < 1) { st.transformOrigin = an * 100 + "% 100%"; st.transform = "scale(" + f.toFixed(4) + ")"; }
    E.m = null;
    // Measured with the real font only: before it loads, measure again next time.
    if (!doc.fonts || doc.fonts.status === "loaded") E.f = f;
  }
  var Y = [], S = [], XO = [], R = [];
  // A phrase that left the screen: hidden (in the editor, its element goes away).
  function off(E) {
    set(E, "visibility", "hidden");
    set(E, "opacity", "0");
    if (M) { M.drop(E.el); if (G[E.i] === E) delete G[E.i]; }
  }
  function frame(t) {
    var s = ++stamp, lo = 0, hi = IX.length - 1, k = -1, q, E, now = [];
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (Math.max(0, from(IX[mid]) - 0.02) <= t) { k = mid; lo = mid + 1; } else hi = mid - 1;
    }
    // Only the phrases on at t are visited (and those that were on before, to hide them):
    // every phrase starts hidden in its markup.
    for (; k >= 0 && PM[k] > t; k--) {
      if (!(t < D.groups[IX[k]].e)) continue;
      E = ent(IX[k]);
      if (!E.el) continue;
      E.s = s;
      now.push(E);
    }
    var was = ON;
    ON = now;
    for (q = 0; q < was.length; q++) if (was[q].s !== s) off(was[q]);
    for (q = now.length - 1; q >= 0; q--) phrase(now[q], t);
  }
  function phrase(E, t) {
    var i = E.i, g = D.groups[i], j;
    set(E, "visibility", "visible");
    set(E, "opacity", String(g.s ? 1 : cl((g.e - t) / 0.12)));
    fit(E, g);
    var a = g.s ? "none" : D.a;
    for (j = 0; j < g.w.length; j++) {
      var x = E.ws[j];
      Y[j] = 0; S[j] = 1; XO[j] = 0; R[j] = 0;
      if (!x.el) continue;
      var w0 = g.w[j][0], w1 = g.w[j][1];
      var nxt = j + 1 < g.w.length ? g.w[j + 1][0] : g.e;
      var cur = t >= w0 && t < Math.max(nxt, w1);
      var o = 1, y = 0, sc = 1, c = D.base, bg = "", fw = "", sh = "", lf = 1, m, p, b;
      if (a === "custom") {
        if (X) {
          var cr = hook(i, j, t);
          o = cl(num(cr.opacity, 1)); y = num(cr.y, 0) * D.k; XO[j] = num(cr.x, 0) * D.k;
          sc = Math.max(0, num(cr.scale, 1)); R[j] = num(cr.rotate, 0);
          c = str(cr.color) || D.base; sh = str(cr.textShadow); bg = str(cr.backgroundColor);
          var fwn = num(cr.fontWeight, 0); fw = fwn >= 100 && fwn <= 1000 ? String(Math.round(fwn)) : "";
          lf = cl(num(cr.letters, 1));
        }
      } else if (a === "palavra") {
        p = cl((t - w0) / 0.18); b = p > 0 ? back(p) : 0;
        o = cl(b); y = 28 * D.k * (1 - b); sc = 0.8 + 0.2 * b;
        m = t < w0 ? 0 : t < Math.max(w1, w0 + 0.14) ? cl((t - w0) / 0.06) : cl(1 - (t - Math.max(w1, w0 + 0.14)) / 0.14);
        c = mix(D.base, D.hl, m);
      } else if (a === "subir") {
        p = out2(cl((t - w0) / 0.3)); o = p; y = 18 * D.k * (1 - p);
      } else if (a === "negrito") {
        o = t >= w0 ? 1 : D.dim; fw = t >= w0 ? "800" : "500";
        c = cur ? D.hl : D.base;
      } else if (a === "karaoke") {
        o = t >= w0 ? 1 : D.dim;
        c = mix(D.base, D.hl, cl((t - w0) / 0.08));
      } else if (a === "caixa") {
        m = cur ? cl((t - w0) / 0.08) : 0;
        bg = m > 0 ? rgba(D.box, m) : "transparent";
      } else if (a === "foco") {
        m = cur ? cl((t - w0) / 0.1) : 0;
        sc = 1 + (D.zoom - 1) * m; c = mix(D.base, D.hl, m);
      } else if (a === "cor") {
        c = mix(D.base, D.hl, cur ? cl((t - w0) / 0.06) : 0);
      }
      Y[j] = y; S[j] = sc;
      set(x, "opacity", String(o));
      set(x, "color", c);
      if (bg || (x.v && x.v.backgroundColor)) set(x, "backgroundColor", bg);
      if (sh || (x.v && x.v.textShadow)) set(x, "textShadow", sh);
      set(x, "fontWeight", fw);
      if (x.cs.length) {
        var n = x.cs.length, shown = n;
        if (a === "maquina") {
          var dur = Math.max(0.05, Math.min(w1 - w0, n * 0.055));
          shown = t < w0 ? 0 : Math.ceil(n * cl((t - w0) / dur));
        } else if (a === "custom") shown = Math.round(n * lf);
        if (x.shown !== shown) {
          x.shown = shown;
          for (var q = 0; q < n; q++) x.cs[q].style.visibility = q < shown ? "visible" : "hidden";
        }
      }
    }
    // A word that grows pushes the others of its line aside (never over them).
    var grow = false;
    for (j = 0; j < g.w.length; j++) if (S[j] > 1.0005) grow = true;
    var M = grow ? measure(E) : null;
    for (j = 0; j < g.w.length; j++) {
      x = E.ws[j];
      if (!x.el) continue;
      var dx = 0;
      if (M) {
        var before = 0, after = 0, own = Math.max(0, S[j] - 1) * M[j][0];
        for (var r = 0; r < g.w.length; r++) {
          if (r === j || M[r][1] !== M[j][1]) continue;
          var gr = Math.max(0, S[r] - 1) * M[r][0];
          if (r < j) before += gr; else after += gr;
        }
        dx = D.al === "left" ? before + own / 2 : D.al === "right" ? -(after + own / 2) : (before - after) / 2;
      }
      dx += XO[j];
      set(x, "transform", Y[j] || dx || S[j] !== 1 || R[j] ? "translate(" + dx.toFixed(2) + "px," + Y[j].toFixed(2) + "px) scale(" + S[j].toFixed(4) + ")" + (R[j] ? " rotate(" + R[j].toFixed(2) + "deg)" : "") : "");
    }
  }
  function draw(t) {
    try {
      frame(t);
    } catch (e) {
      // The custom code failed: every phrase drawn again as still text, from now on.
      if (!X) throw e;
      X = null;
      frame(t);
    }
  }
  // Every phrase back to its markup (hidden), before another runtime draws over them.
  draw.drop = function () {
    for (var k in G) {
      var E = G[k];
      if (!E.el) continue;
      clear(E);
      E.el.style.visibility = "hidden";
      E.el.style.opacity = "0";
      if (M) M.drop(E.el);
    }
    G = {}; ON = [];
  };
  // New data over the phrases on screen (the editor, which makes the elements
  // itself: M). map(i, el) gives the new index of a phrase that is still the
  // same text (or -1); look: the CSS or the look's data changed, so what was
  // measured and written on the kept phrases starts over.
  draw.swap = function (d, map, relook) {
    var was = ON, q, E, ni;
    D = d; G = {}; ON = [];
    index();
    for (q = 0; q < was.length; q++) {
      E = was[q];
      ni = map ? map(E.i, E.el) : -1;
      if (ni >= 0 && ni < D.groups.length && !G[ni] && D.groups[ni].w.length === E.ws.length) {
        E.i = ni; G[ni] = E; ON.push(E);
        if (relook) clear(E);
      } else if (M) M.drop(E.el);
    }
    if (relook) look();
  };
  return draw;
}`;

type RuntimeGroups = CaptionRuntimeData["groups"];
/** The runtime's times of a phrase's words and of a list of phrases, kept while they are the same objects (shared: read only). */
const wordTimes = new WeakMap<CaptionWord[], [number, number][]>();
const runtimeGroups = new WeakMap<CaptionGroup[], RuntimeGroups>();

function runtimeGroupsOf(groups: CaptionGroup[]): RuntimeGroups {
  let out = runtimeGroups.get(groups);
  if (out) return out;
  out = groups.map((g) => {
    let w = wordTimes.get(g.words);
    if (!w) wordTimes.set(g.words, (w = g.words.map((x) => [r3(x.start), r3(x.end)] as [number, number])));
    return { e: r3(g.end), s: !!g.static, w };
  });
  runtimeGroups.set(groups, out);
  return out;
}

/** The runtime data of the phrases. */
export function captionRuntimeData(project: Project, groups: CaptionGroup[], k = 1, prefix = "", animate = true): CaptionRuntimeData {
  const s = project.subtitles.style;
  return {
    a: animate ? s.animation : "none",
    k,
    base: s.color,
    hl: s.highlightColor,
    box: s.boxColor,
    dim: s.dimOpacity,
    zoom: s.emphasisScale,
    p: prefix,
    al: s.align,
    L: s.lines === "two" ? 2 : 1,
    mw: r3((s.maxWidth ?? frameSize(project).width * 0.85) * k),
    ...(s.animation === "custom" ? { cc: customCaptionColorValues(s.custom), fs: r3(s.fontSize * k) } : {}),
    groups: runtimeGroupsOf(groups),
  };
}

/** True when the words are split into letters (animations that show them one by one). */
export function captionLetters(st: SubtitleStyle): boolean {
  return st.animation === "maquina" || (st.animation === "custom" && !!st.custom?.letters);
}

/** Markup of one phrase: an absolute block with the element id `id` (its words: `<id>w<j>`). */
export function captionBlockHtml(project: Project, g: CaptionGroup, id: string, tarjas: { start: number; end: number }[], k = 1): string {
  const H = Math.round(frameSize(project).height * k);
  const letters = captionLetters(project.subtitles.style);
  const p = captionPlacement(project, g, tarjas, k);
  const words = g.words
    .map((w, j) => {
      const inner = letters && !g.static ? [...w.text].map((ch) => `<span class="c">${esc(ch)}</span>`).join("") : esc(w.text);
      return `<span class="w" id="${id}w${j}">${inner}</span>`;
    })
    .join(" ");
  return `<div class="grp subtitle${g.static ? " st" : ""}" id="${id}" data-index="${g.item}" style="left:${r3(p.left)}px;bottom:${r3(H - p.y)}px;visibility:hidden;opacity:0"><span class="line">${words}</span></div>`;
}

/** Markup of the phrases (ids `<prefix>g<i>` for the runtime), shared by the composition and the editor. */
export function captionBlocksHtml(project: Project, groups: CaptionGroup[], tarjas: { start: number; end: number }[], k = 1, prefix = ""): string {
  return groups.map((g, i) => captionBlockHtml(project, g, `${prefix}g${i}`, tarjas, k)).join("\n");
}

/** The composition: a transparent W×H page with one GSAP timeline registered as window.__timelines.main. */
export function captionsHtml(project: Project, o: CaptionsHtmlOptions): string {
  return captionsHtmlParts(project, o).html;
}

const CSS_SLOT = "\u0000css\u0000";
const DATA_SLOT = "\u0000data\u0000";

/**
 * The composition and its parts: the phrases' CSS and the runtime data (what
 * a change of colors, outline, box or animation changes) and `frame`, the
 * rest of the page. Two projects with the same `frame` differ only in look:
 * the editor restyles the loaded composition (`window.__chrisRestyle(css,
 * data)`) instead of loading it again; the result is the same page.
 */
export function captionsHtmlParts(project: Project, o: CaptionsHtmlOptions, groupsIn?: CaptionGroup[]): { html: string; frame: string; css: string; data: CaptionRuntimeData } {
  const k = o.scale ?? 1;
  const full = frameSize(project);
  const W = Math.round(full.width * k);
  const H = Math.round(full.height * k);
  const groups = project.subtitles.hidden ? [] : (groupsIn ?? captionGroups(project));
  const tarjas = o.tarjas ?? [];
  const data = captionRuntimeData(project, groups, k, "", o.animate ?? true);
  const cssText = captionCss(project, k);
  const dur = r3(Math.max(o.duration, 0.1));
  const custom = project.subtitles.style.animation === "custom" && (o.animate ?? true) && o.customCode ? o.customCode : "";
  const faces = o.fonts
    .map((f) => `@font-face{font-family:"${css(f.family)}";src:url("${css(f.url)}");font-weight:${f.weight};font-style:${f.style};}`)
    .join("\n");
  const frame = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=${W}, height=${H}"/>
<script src="${esc(o.gsapUrl)}"></script>
<style>
${faces}
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${W}px;height:${H}px;overflow:hidden;background:transparent}
</style>
<style id="cc">
${CSS_SLOT}
</style>
${custom ? `<style id="cx"></style>\n${customCaptionScripts(custom)}` : ""}
</head>
<body>
<div id="root" data-composition-id="${CAPTIONS_COMPOSITION}" data-start="0" data-duration="${dur}" data-width="${W}" data-height="${H}" data-fps="${project.format.fps}">
${captionBlocksHtml(project, groups, tarjas, k)}
<script>
(function(){
  ${CAPTION_RUNTIME}
  // The data drawn (window.__chrisCaptionData: what the page shows, also after a restyle).
  window.__chrisCaptionData=${DATA_SLOT};
  var draw=chrisCaptions(document, window.__chrisCaptionData, window.__chrisCaptionHook);
  // HyperFrames seeks the timeline frame by frame (without events): the
  // modifier runs on every render and draws the frame of that time.
  var clock={t:0};
  var tl=gsap.timeline({paused:true});
  tl.to(clock,{t:${dur},duration:${dur},ease:"none",modifiers:{t:function(v){draw(parseFloat(v));return v;}}},0);
  draw(0);
  window.__timelines=window.__timelines||{};
  window.__timelines[${JSON.stringify(CAPTIONS_COMPOSITION)}]=tl;
  // The editor drives the page in place: a new look and data (m makes the phrases'
  // elements on demand), or new data over the phrases on screen (see draw.swap).
  window.__chrisRestyle=function(c,d,m){document.getElementById("cc").textContent=c;draw.drop();window.__chrisCaptionData=d;draw=chrisCaptions(document,d,window.__chrisCaptionHook,m);draw(clock.t);};
  window.__chrisSwap=function(c,d,map,look){if(c!=null)document.getElementById("cc").textContent=c;window.__chrisCaptionData=d;draw.swap(d,map,look);draw(clock.t);};
})();
</script>
</div>
</body>
</html>
`;
  const html = frame.replace(CSS_SLOT, () => cssText).replace(DATA_SLOT, () => JSON.stringify(data));
  return { html, frame, css: cssText, data };
}

/**
 * CSS of the phrases (selectors .grp, .line, .w), in frame pixels times `k`.
 * The composition and the editor's preview use this same text.
 */
export function captionCss(project: Project, k = 1, scope = ""): string {
  const s = project.subtitles.style;
  const full = frameSize(project);
  const maxW = (s.maxWidth ?? full.width * 0.85) * k;
  const fs = s.fontSize * k;
  const ow = s.outlineWidth * k;
  const box = s.backgroundColor;
  const shadow = box || s.shadow === false ? "none" : `0 ${r3(6 * k)}px ${r3(18 * k)}px rgba(0,0,0,.45)`;
  const sc = scope ? scope + " " : "";
  return `${sc}.grp{position:absolute;width:${r3(maxW)}px;text-align:${s.align};margin:0;padding:0;
  font-family:"${css(s.fontFamily)}",sans-serif;font-weight:${s.bold ? 800 : 500};font-style:${s.italic ? "italic" : "normal"};
  font-size:${r3(fs)}px;line-height:1.15;letter-spacing:${r3(captionLetterSpacing(s) * k)}px;text-wrap:balance;white-space:${s.lines === "two" ? "normal" : "nowrap"}${s.uppercase ? ";text-transform:uppercase" : ""}}
${sc}.grp.st{white-space:normal}
${sc}.line{${box ? `background:${hexA(box, s.backgroundOpacity)};padding:${r3(fs * 0.12)}px ${r3(fs * 0.25)}px;box-decoration-break:clone;-webkit-box-decoration-break:clone;border-radius:${r3(fs * 0.12)}px;` : ""}}
${sc}.w{display:inline-block;transform-origin:50% 70%;${s.animation === "caixa" ? `padding:0 ${r3(fs * 0.12)}px;margin:0 ${r3(-fs * 0.06)}px;border-radius:${r3(fs * 0.14)}px;` : ""}color:${s.color};${ow > 0 ? `-webkit-text-stroke:${r3(ow * 2)}px ${s.outlineColor};paint-order:stroke fill;` : ""}text-shadow:${shadow}}`;
}

/** Left edge and baseline-box bottom (y, from the top) of a phrase, in frame pixels times `k`. */
export function captionPlacement(project: Project, g: CaptionGroup, tarjas: { start: number; end: number }[], k = 1): { left: number; y: number; raised: boolean } {
  const s = project.subtitles.style;
  const full = frameSize(project);
  const maxW = (s.maxWidth ?? full.width * 0.85) * k;
  const from = g.words[0].start;
  const raised = tarjas.some((tt) => tt.start < g.end && tt.end > from);
  const x = (g.x ?? s.x ?? full.width / 2) * k;
  const y = ((g.y ?? s.y ?? full.height * 0.8) - (raised ? full.height * TARJA_RAISE : 0)) * k;
  const left = s.align === "left" ? x : s.align === "right" ? x - maxW : x - maxW / 2;
  return { left, y, raised };
}

function hexA(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Times when clips with role "tarja" are on screen. */
export function tarjaSpans(clips: { start: number; end: number; clip: { role?: string } }[]): { start: number; end: number }[] {
  return clips.filter((c) => c.clip.role === "tarja").map((c) => ({ start: c.start, end: c.end }));
}

/** True when the subtitles are drawn by this module (instead of the static ASS/HTML text). */
export function animatedCaptions(project: Project): boolean {
  return project.subtitles.style.animation !== "none" && !project.subtitles.hidden && project.subtitles.items.length > 0;
}

/** @deprecated old name of `defaultCaptionStyle`. */
export const ufcatCaptionStyle = defaultCaptionStyle;
