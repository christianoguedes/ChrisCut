/**
 * Subtitles drawn as HTML over the canvas, in output-frame pixels (a W×H box
 * scaled to the preview size). The CSS mimics how libass draws the render's
 * ASS file (src/render/ass.ts):
 *
 * - ASS font size = ascent+descent of the font (not the CSS "em"), so the CSS
 *   size is derived from the font's real metrics measured with canvas.
 * - line height = that same ascent+descent
 * - outline = stroke outside the glyphs (paint-order: stroke)
 * - box (BorderStyle 3) = per-line background padded by fontSize*0.25
 * - smart wrapping ≈ text-wrap: balance, within maxWidth
 * - anchor = bottom of the block; x = center/left/right edge per `align`
 *
 * Animated subtitles are REAL: the layer shows the very composition the
 * export renders (`captionsHtml` from src/core/captions.ts) in an iframe
 * over the preview, seeked to the current time every frame. Captions are
 * always the top layer of the export (overlaid on everything by ffmpeg), so
 * an iframe on top of the canvas is the same picture, in every preview
 * (main preview and transcription screen) and in any browser.
 *
 * Under the iframe the layer keeps the same phrases as plain DOM, made
 * transparent (class "ghost"), drawn by the same animation code
 * (`captionBlockHtml`, `captionCss`, `CAPTION_RUNTIME`): they are what the
 * mouse hits (drag to move, double click to edit) and what shows while the
 * composition's page loads, so nothing blinks.
 *
 * Cost: neither page holds every phrase of the project. The animation code
 * asks for the element of a phrase when it comes on screen (`Phrases.make`) and
 * gives it back when it leaves, so a frame, a change of look, a caption moved
 * or a word fixed costs what is on screen, whatever the length of the video.
 * The composition's page is loaded once (its frame: size, fonts, the custom
 * animation's code); looks and phrases change in place (`__chrisSwap`).
 *
 * A custom caption animation (made by the assistant) runs only inside the
 * composition's iframe: its code comes from the server, already checked
 * (`ProjectSnapshot.captionAnimation`), and the DOM phrases of the editor's
 * page draw that animation as still text (they are transparent anyway).
 */
import {
  animatedCaptions,
  CAPTION_RUNTIME,
  CAPTIONS_COMPOSITION,
  captionBlockHtml,
  captionCss,
  captionFontFaces,
  captionGroups,
  captionLetters,
  captionPlacement,
  captionRuntimeData,
  captionsHtmlParts,
  STATIC_SHADOW,
  STATIC_SHADOW_OPACITY,
  tarjaSpans,
  type CaptionGroup,
  type CaptionRuntimeData,
} from "../../../src/core/captions.js";
import type { ResolvedTimeline } from "../../../src/core/timeline.js";
import { frameSize, type Project, type SubtitleItem, type Subtitles } from "../../../src/schema/project.js";
import { perfCount } from "../perf.js";

/** True when two subtitle lists hold the same items (compared field by field: edits clone the project). */
function sameItems(a: SubtitleItem[], b: SubtitleItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (x.start !== y.start || x.end !== y.end || x.text !== y.text || x.x !== y.x || x.y !== y.y || x.clip !== y.clip || x.id !== y.id) return false;
    const wx = x.words;
    const wy = y.words;
    if (wx === wy) continue;
    if (!wx || !wy || wx.length !== wy.length) return false;
    for (let j = 0; j < wx.length; j++) if (wx[j].text !== wy[j].text || wx[j].start !== wy[j].start || wx[j].end !== wy[j].end) return false;
  }
  return true;
}

/** What the layer shows depends on: the subtitles, the frame, the speaker bars, the fonts and the length. */
interface LayerInput {
  subs: Subtitles;
  style: string;
  frame: string;
  tarjas: string;
  fonts: string;
  duration: number;
  /** The custom animation's code (runs in the composition only). */
  code: string;
}

let customCaption: { path?: string; code?: string; error?: string } | undefined;
/** The custom caption animation of the project (from the server's snapshot): every layer uses it. */
export function setCustomCaptionState(s: { path?: string; code?: string; error?: string } | undefined): void {
  customCaption = s;
}
/** What the server said about the custom animation (its code, or why it cannot be used). */
export function customCaptionState(): { path?: string; code?: string; error?: string } | undefined {
  return customCaption;
}

const loadedFaces = new Set<string>();

/** What the animation code asks of the page that holds the phrases: an element when a phrase shows, taken back when it leaves. */
interface PhraseMaker {
  make(i: number): Element | null;
  drop(el: Element): void;
}
type PhraseMap = (i: number, el: Element) => number;
interface CaptionDraw {
  (t: number): void;
  /** Every phrase back to its markup (their elements dropped). */
  drop(): void;
  /** New data over the phrases on screen (see `draw.swap` in CAPTION_RUNTIME). */
  swap(data: CaptionRuntimeData, map: PhraseMap, look: boolean): void;
}
type CaptionFactory = (doc: Document, data: CaptionRuntimeData, hook?: unknown, maker?: PhraseMaker) => CaptionDraw;
let factory: CaptionFactory | null = null;
let layers = 0;
/** The animation code of the export, compiled once. */
export function captionRuntime(): CaptionFactory {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  factory ??= new Function(`${CAPTION_RUNTIME}\nreturn chrisCaptions;`)() as CaptionFactory;
  return factory;
}

/** What the phrases are made from: the project, its phrases and the speaker bars. */
interface Model {
  project: Project;
  groups: CaptionGroup[];
  tarjas: { start: number; end: number }[];
}

/** Index of each subtitle's first phrase (-1: none), per list of phrases. */
const firstPhrases = new WeakMap<CaptionGroup[], Int32Array>();
function firstPhrase(m: Model): Int32Array {
  let f = firstPhrases.get(m.groups);
  if (!f || f.length !== m.project.subtitles.items.length) {
    f = new Int32Array(m.project.subtitles.items.length).fill(-1);
    for (let i = m.groups.length - 1; i >= 0; i--) f[m.groups[i].item] = i;
    firstPhrases.set(m.groups, f);
  }
  return f;
}

/** A name for a subtitle that survives edits elsewhere: its id, or one given here (kept when the subtitle is edited in place). */
const uids = new WeakMap<SubtitleItem, string>();
let uidCount = 0;
function uidOf(it: SubtitleItem): string {
  if (it.id !== undefined) return `i${String(it.id).replace(/[^\w-]/g, "_")}`;
  let u = uids.get(it);
  if (!u) uids.set(it, (u = `n${++uidCount}`));
  return u;
}

/** Latest end of a list of subtitles (kept per list: the store keeps the list while it is unchanged). */
const lastEnds = new WeakMap<SubtitleItem[], number>();
function lastEnd(items: SubtitleItem[]): number {
  let e = lastEnds.get(items);
  if (e === undefined) {
    e = 0;
    for (const it of items) if (it.end > e) e = it.end;
    lastEnds.set(items, e);
  }
  return e;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** A phrase element in a page and what it was made from. */
interface Live {
  item: SubtitleItem;
  index: number;
  /** Its place in the list of phrases (the export's pages hold the phrases in that order: a later one paints over an earlier one). */
  gi: number;
  /** How many subtitles there were (a subtitle without id is the same one only at the same place of a list of the same length). */
  count: number;
  n: number;
  /** What its markup depends on besides position: static, letters and the words. */
  sig: string;
  left: string;
  bottom: string;
}

/**
 * The phrase elements of one page (the editor's, or the composition's): only
 * the phrases on screen have one, made from the model when the animation code
 * asks. `remap` tells that code which of them stay over new data.
 */
class Phrases implements PhraseMaker {
  model: Model | null = null;
  private live = new Map<Element, Live>();

  constructor(
    private readonly host: Element,
    private readonly prefix: string,
  ) {}

  private sig(m: Model, g: CaptionGroup): string {
    return `${g.static ? 1 : 0}${captionLetters(m.project.subtitles.style) ? 1 : 0}${g.words.map((w) => w.text).join("\u0001")}`;
  }

  private place(m: Model, g: CaptionGroup): { left: string; bottom: string } {
    const p = captionPlacement(m.project, g, m.tarjas);
    return { left: `${r3(p.left)}px`, bottom: `${r3(Math.round(frameSize(m.project).height) - p.y)}px` };
  }

  make = (i: number): Element | null => {
    const m = this.model;
    const g = m?.groups[i];
    const it = g && m!.project.subtitles.items[g.item];
    if (!m || !g || !it) return null;
    // The id names the subtitle, not the phrase's place in the video: removing one leaves the others' names alone.
    const html = captionBlockHtml(m.project, g, `${this.prefix}g${uidOf(it)}-${g.n}`, m.tarjas);
    // Same stacking as the export's page: before the first phrase on screen that comes after it.
    let after: Element | null = null;
    let least = Infinity;
    for (const [e, rec] of this.live) if (rec.gi > i && rec.gi < least) [after, least] = [e, rec.gi];
    (after ?? this.host).insertAdjacentHTML(after ? "beforebegin" : "beforeend", html);
    const el = after ? after.previousElementSibling : this.host.lastElementChild;
    if (el) this.live.set(el, { item: it, index: g.item, gi: i, count: m.project.subtitles.items.length, n: g.n, sig: this.sig(m, g), ...this.place(m, g) });
    return el;
  };

  drop = (el: Element): void => {
    this.live.delete(el);
    el.remove();
  };

  /** Where a phrase on screen is in the new model, when it is still the same words (its place and item index brought up to date): else -1. */
  remap: PhraseMap = (_i, el) => {
    const m = this.model;
    const rec = this.live.get(el);
    if (!m || !rec) return -1;
    const items = m.project.subtitles.items;
    let idx = items[rec.index] === rec.item ? rec.index : items.indexOf(rec.item);
    if (idx < 0) {
      // The subtitle itself changed (moved, trimmed, retimed): found by id, or at the same place of the list.
      const c = items[rec.index];
      if (c && (rec.item.id !== undefined ? c.id === rec.item.id : c.id === undefined && items.length === rec.count)) idx = rec.index;
      else if (rec.item.id !== undefined) idx = items.findIndex((x) => x.id === rec.item.id);
    }
    if (idx < 0) return -1;
    const first = firstPhrase(m)[idx];
    const g = first < 0 ? undefined : m.groups[first + rec.n];
    if (!g || g.item !== idx || g.n !== rec.n || this.sig(m, g) !== rec.sig) return -1;
    const it = items[idx];
    if (it !== rec.item && it.id === undefined) uids.set(it, uidOf(rec.item));
    const st = (el as HTMLElement).style;
    const at = this.place(m, g);
    if (at.left !== rec.left) st.left = rec.left = at.left;
    if (at.bottom !== rec.bottom) st.bottom = rec.bottom = at.bottom;
    if (idx !== rec.index) (el as HTMLElement).dataset.index = String(idx);
    rec.item = it;
    rec.index = idx;
    rec.count = items.length;
    rec.gi = first + rec.n;
    return rec.gi;
  };
}

/** Loads the fonts that come with the editor (Work Sans) for a family; `onLoad` when one finishes. */
export function loadBundledFaces(family: string, onLoad: () => void): void {
  for (const f of captionFontFaces(family, "/assets/fonts/", [])) {
    const key = `${f.family}|${f.weight}`;
    if (loadedFaces.has(key)) continue;
    loadedFaces.add(key);
    const face = new FontFace(f.family, `url("${f.url}")`, { weight: String(f.weight), style: f.style });
    document.fonts.add(face);
    void face.load().then(onLoad, () => {});
  }
}

const metricsCache = new Map<string, number>();

/** CSS px per ASS font-size unit for a font (ASS size = ascent + descent). */
function cssPerAssUnit(family: string, bold: boolean, italic: boolean): number {
  const key = `${family}|${bold}|${italic}`;
  let r = metricsCache.get(key);
  if (r === undefined) {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = `${italic ? "italic " : ""}${bold ? 700 : 400} 100px "${family}", sans-serif`;
    const m = ctx.measureText("Hg");
    const h = (m.fontBoundingBoxAscent ?? 0) + (m.fontBoundingBoxDescent ?? 0);
    r = h > 0 ? 100 / h : 1;
    // Only cache once the web font is really loaded (otherwise metrics are the fallback's).
    if (document.fonts.check(`100px "${family}"`)) metricsCache.set(key, r);
  }
  return r;
}

function rgba(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

type CaptionsWindow = Window & {
  __timelines?: Record<string, { seek: (t: number, suppress?: boolean) => unknown }>;
  __chrisRestyle?: (css: string, data: CaptionRuntimeData, maker: PhraseMaker) => void;
  __chrisSwap?: (css: string | null, data: CaptionRuntimeData, map: PhraseMap, look: boolean) => void;
};

/** How long after an edit a new captions page starts loading (the DOM phrases show meanwhile). */
const COMPOSITION_DELAY_MS = 150;
/** The editor's composition is as long as the video rounded up to this (s): a trim does not make a new page. */
const DURATION_STEP = 600;

/** What a page of captions shows: the phrases' model, the CSS and the animation data. */
interface Look {
  model: Model;
  css: string;
  data: CaptionRuntimeData;
}

/**
 * The export's captions composition in an iframe, seeked by the layer. The
 * page is the export's (same CSS, animation code and timeline) without the
 * phrases: their elements are made in it as they come on screen.
 */
class CaptionsFrame {
  readonly iframe: HTMLIFrameElement;
  ready = false;
  /** Shows an older look (the layer moved on to another page, or back): not drawn until set again. */
  stale = false;
  private tl: { seek: (t: number, suppress?: boolean) => unknown } | null = null;
  private last = NaN;
  private shown = false;
  private phrases: Phrases | null = null;
  /** The document the timeline and the phrases belong to. */
  private doc: Document | null = null;

  constructor(
    host: HTMLElement,
    /** What the page was made from (`SubtitleLayer.shellKey`). */
    readonly key: string,
    html: string,
    width: number,
    height: number,
    onReady: () => void,
    /** The page that was drawn is gone (the iframe was moved): `onReady` again once it has loaded anew. */
    private readonly onLost: () => void,
  ) {
    const f = document.createElement("iframe");
    f.className = "captions-frame";
    f.setAttribute("aria-hidden", "true");
    f.tabIndex = -1;
    Object.assign(f.style, {
      position: "absolute",
      left: "0",
      top: "0",
      width: `${width}px`,
      height: `${height}px`,
      border: "0",
      background: "transparent",
      pointerEvents: "none",
      visibility: "hidden",
      // A different color scheme than the page would give the iframe an opaque backdrop.
      colorScheme: "light",
    } as Partial<CSSStyleDeclaration>);
    f.srcdoc = html;
    // Every load, not only the first: a browser loads an iframe's page again when the
    // iframe (or something around it) is put elsewhere in the document, as the Text
    // window does with the whole stage. The page that was drawn is gone then.
    f.addEventListener("load", () => {
      this.lose();
      const doc = f.contentDocument;
      const fonts = doc?.fonts;
      // No phrase is in the page yet, so nothing asks for its fonts: load them now,
      // or the first phrase would be measured and shown with another font.
      const faces = fonts ? Array.from(fonts as unknown as Iterable<FontFace>, (face) => face.load().catch(() => {})) : [];
      void Promise.all(faces)
        .then(() => fonts?.ready)
        .then(() => {
          // Moved again while its fonts loaded: the load of the page now in the iframe does this.
          if (!doc || f.contentDocument !== doc || !f.isConnected) return;
          const root = doc.getElementById("root");
          this.tl = (f.contentWindow as CaptionsWindow | null)?.__timelines?.[CAPTIONS_COMPOSITION] ?? null;
          if (!this.tl || !root) return;
          this.doc = doc;
          this.phrases = new Phrases(root, "");
          this.last = NaN;
          this.ready = true;
          onReady();
        });
    });
    this.iframe = f;
    host.appendChild(f);
  }

  /** Forgets a page that is no longer the iframe's. */
  private lose(): void {
    if (!this.ready) return;
    this.ready = false;
    this.tl = null;
    this.phrases = null;
    this.doc = null;
    this.last = NaN;
    this.onLost();
  }

  /**
   * True while the page drawn is still the one in the iframe. Moving the iframe
   * in the document replaces its page at once and loads it again later: until
   * then nothing here may be drawn (the timeline and phrases are the old page's).
   */
  alive(): boolean {
    if (this.ready && this.iframe.contentDocument !== this.doc) this.lose();
    return this.ready;
  }

  seek(t: number): void {
    if (!this.tl || t === this.last) return;
    this.last = t;
    try {
      this.tl.seek(Math.max(0, t), false);
    } catch {
      /* composition script error: the DOM phrases still show */
    }
  }

  show(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.iframe.style.visibility = on ? "visible" : "hidden";
  }

  /** Draws a look from scratch (false: the page cannot, load another). */
  set(look: Look): boolean {
    const w = this.iframe.contentWindow as CaptionsWindow | null;
    if (!this.alive() || !this.phrases || !w?.__chrisRestyle) return false;
    this.phrases.model = look.model;
    try {
      w.__chrisRestyle(look.css, look.data, this.phrases);
    } catch {
      return false;
    }
    this.stale = false;
    return true;
  }

  /** New data (and CSS, when `relook`) over the phrases on screen (false: the page cannot). */
  swap(look: Look, relook: boolean): boolean {
    const w = this.iframe.contentWindow as CaptionsWindow | null;
    if (!this.alive() || !this.phrases || !w?.__chrisSwap) return false;
    this.phrases.model = look.model;
    try {
      w.__chrisSwap(relook ? look.css : null, look.data, this.phrases.remap, relook);
    } catch {
      return false;
    }
    return true;
  }

  dispose(): void {
    this.iframe.remove();
  }
}

const GHOST_RULE = "\n.subtitle-layer.ghost .grp{opacity:0!important}";

export class SubtitleLayer {
  private box: HTMLDivElement;
  private nodes = new Map<SubtitleItem, HTMLDivElement>();
  private project: Project | null = null;
  private lastKey = "";
  /** The animated subtitles of the editor's page (null: static ASS-like subtitles). */
  private ghost: { host: HTMLElement; phrases: Phrases; draw: CaptionDraw; look: Look; lookKey: string } | null = null;
  /** Id prefix of this layer's phrases (the transcription screen has its own layer). */
  private readonly prefix = `pv${++layers}-`;
  private css: HTMLStyleElement;
  /** The composition page shown (and the next one, while it loads). */
  private frame: CaptionsFrame | null = null;
  private nextFrame: CaptionsFrame | null = null;
  /** A page waiting to load (asked for by an edit, loaded once the screen has updated). */
  private waiting: ReturnType<typeof setTimeout> | null = null;
  /** What the composition's page is made from (size, fonts, custom code, length): a change loads another page. */
  private shellKey = "";
  /** What the composition's page draws (the same phrases as the ghost, with the page's CSS and ids). */
  private frameLook: Look | null = null;
  private fonts: { name: string; url: string }[] = [];
  private time = -1;
  /** Something changed since the last draw (the same time must be drawn again). */
  private dirty = true;
  /** What the layer was last built from (an edit elsewhere in the project changes nothing here). */
  private input: LayerInput | null = null;
  private lastTl: ResolvedTimeline | null = null;
  /** Full rebuilds and in-place updates (tests). */
  readonly stats = { builds: 0, restyles: 0 };

  constructor(private readonly host: HTMLElement) {
    this.box = document.createElement("div");
    this.box.className = "subtitle-layer";
    this.box.style.zIndex = "2";
    Object.assign(this.box.style, { position: "absolute", left: "0", top: "0", transformOrigin: "0 0", pointerEvents: "none" });
    host.appendChild(this.box);
    this.css = document.createElement("style");
    document.head.appendChild(this.css);
    document.fonts?.addEventListener?.("loadingdone", () => this.fontsChanged());
  }

  /** A font arrived: text measured with the one before it is measured (and drawn) again. */
  private fontsChanged(): void {
    metricsCache.clear();
    this.lastKey = "";
    for (const n of this.nodes.values()) n.remove();
    this.nodes.clear();
    const g = this.ghost;
    if (g) g.draw.swap(g.look.data, g.phrases.remap, true);
    this.redraw();
  }

  private redraw(): void {
    this.dirty = true;
    if (this.project) this.update(this.time);
  }

  /** The project's fonts (URLs /fonts/<file>), for the captions composition. */
  setFonts(urls: string[]): void {
    this.fonts = urls.map((url) => ({ name: decodeURIComponent(url.split("/").pop() ?? ""), url }));
  }

  setProject(p: Project, tl?: ResolvedTimeline | null): void {
    const { width, height } = frameSize(p);
    const prev = this.input;
    const tarjas = tl ? tarjaSpans(tl.clips) : [];
    const animated = animatedCaptions(p);
    const input: LayerInput = {
      subs: p.subtitles,
      // The store keeps the style object while it is unchanged.
      style: prev && prev.subs.style === p.subtitles.style ? prev.style : JSON.stringify(p.subtitles.style),
      frame: `${width}x${height}@${p.format.fps}`,
      tarjas: JSON.stringify(tarjas),
      fonts: this.fonts.map((f) => f.url).join("|"),
      // Only the composition's page depends on the length, in long steps.
      duration: animated ? Math.ceil((Math.max(tl?.duration ?? 0, lastEnd(p.subtitles.items)) + 1) / DURATION_STEP) * DURATION_STEP : 0,
      code: p.subtitles.style.animation === "custom" ? (customCaption?.code ?? "") : "",
    };
    this.project = p;
    this.lastTl = tl ?? null;
    const same = (k: keyof LayerInput) => prev && prev[k] === input[k];
    const itemsSame = !!prev && prev.subs.hidden === input.subs.hidden && sameItems(prev.subs.items, input.subs.items);
    this.input = input;
    if (itemsSame && same("style") && same("frame") && same("tarjas") && same("fonts") && same("duration") && same("code")) return;
    if (!animated) {
      // Static subtitles: only the ones on screen have a node, made again at the next draw.
      this.stats.builds++;
      perfCount("subs.patch");
      this.dropGhost();
      this.dropFrames();
      this.lastKey = "";
      for (const n of this.nodes.values()) n.remove();
      this.nodes.clear();
      this.dirty = true;
      return;
    }
    const groups = captionGroups(p);
    const model: Model = { project: p, groups, tarjas };
    const look: Look = { model, css: captionCss(p, 1, ".subtitle-layer") + GHOST_RULE, data: captionRuntimeData(p, groups, 1, this.prefix) };
    // What a phrase's fit and drawn styles depend on besides its words: the CSS and the data's settings.
    const lookKey = `${look.css}\n${JSON.stringify({ ...look.data, groups: 0 })}`;
    this.frameLook = { model, css: captionCss(p, 1), data: { ...look.data, p: "" } };
    // Fonts that come with the editor (Work Sans); the project's own fonts are loaded by fonts.ts.
    loadBundledFaces(p.subtitles.style.fontFamily, () => this.fontsChanged());
    const g = this.ghost;
    if (!g || !same("frame")) {
      this.build(look, lookKey);
      this.syncFrame(p, input, true);
      return;
    }
    // In place: the phrases on screen that are still the same words stay (moved, restyled or
    // retimed), the others are made when the animation code draws them.
    const relook = lookKey !== g.lookKey;
    g.phrases.model = model;
    g.look = look;
    g.lookKey = lookKey;
    if (relook) this.css.textContent = look.css;
    g.draw.swap(look.data, g.phrases.remap, relook);
    this.stats.restyles++;
    perfCount("subs.patch");
    if (!this.syncFrame(p, input, false)) {
      const f = this.frame;
      if (f && f.alive() && !f.stale && !f.swap(this.frameLook, relook) && !f.set(this.frameLook)) this.reloadFrame(p);
    }
    this.redraw();
  }

  /** (tests) Everything made again from scratch, as when the project opens: the reference an in-place update must equal. */
  rebuild(): void {
    const g = this.ghost;
    if (!g) return;
    this.build(g.look, g.lookKey);
    const f = this.frame;
    if (f && f.alive() && !f.stale && this.frameLook) f.set(this.frameLook);
    this.redraw();
  }

  /** The editor's own phrases from scratch (none until the animation code asks for the ones on screen). */
  private build(look: Look, lookKey: string): void {
    this.stats.builds++;
    perfCount("subs.rebuild");
    this.lastKey = "";
    for (const n of this.nodes.values()) n.remove();
    this.nodes.clear();
    this.dropGhost();
    // The DOM phrases go transparent while the real composition is shown (they stay for the mouse).
    this.css.textContent = look.css;
    const host = document.createElement("div");
    this.box.appendChild(host);
    const phrases = new Phrases(host, this.prefix);
    phrases.model = look.model;
    this.ghost = { host, phrases, draw: captionRuntime()(document, look.data, undefined, phrases), look, lookKey };
    this.dirty = true;
  }

  private dropGhost(): void {
    if (!this.ghost) return;
    this.ghost.host.remove();
    this.ghost = null;
    this.css.textContent = "";
  }

  /**
   * The composition's page for this project: loaded again only when what the
   * page itself is made from changes (true: another page is on its way, or the
   * one shown was just set). Looks and phrases never load a page.
   */
  private syncFrame(p: Project, input: LayerInput, rebuilt: boolean): boolean {
    const key = `${input.frame}|${input.fonts}|${p.subtitles.style.fontFamily}|${input.code}|${input.duration}`;
    if (key === this.shellKey) {
      const f = this.frame;
      if (rebuilt && f && f.alive() && !f.stale && this.frameLook && !f.set(this.frameLook)) this.reloadFrame(p);
      return rebuilt;
    }
    this.shellKey = key;
    if (this.waiting) clearTimeout(this.waiting);
    this.waiting = null;
    this.nextFrame?.dispose();
    this.nextFrame = null;
    if (this.frame?.key === key && this.frameLook && this.frame.alive() && this.frame.set(this.frameLook)) {
      // Back to the page shown (an undo while the next one was loading).
      if (this.time >= 0) this.frame.seek(this.time);
      this.frame.show(this.time >= 0);
      this.box.classList.add("ghost");
      return true;
    }
    this.reloadFrame(p);
    return true;
  }

  /** Loads the composition's page for `p`; the DOM phrases show until it is ready. */
  private reloadFrame(p: Project): void {
    if (this.waiting) clearTimeout(this.waiting);
    this.waiting = null;
    this.nextFrame?.dispose();
    this.nextFrame = null;
    const key = this.shellKey;
    if (this.frame) {
      this.frame.stale = true;
      this.frame.show(false);
    }
    this.box.classList.remove("ghost");
    const start = () => {
      this.waiting = null;
      const { width, height } = frameSize(p);
      // The page without phrases: the export's own page for a project with nothing to say.
      const html = captionsHtmlParts(
        p,
        {
          duration: this.input?.duration ?? DURATION_STEP,
          gsapUrl: "/hf/_lib/gsap.min.js",
          fonts: captionFontFaces(p.subtitles.style.fontFamily, "/assets/fonts/", this.fonts),
          customCode: p.subtitles.style.animation === "custom" ? customCaption?.code : undefined,
        },
        [],
      ).html;
      perfCount("subs.reload");
      const next: CaptionsFrame = new CaptionsFrame(
        this.box,
        key,
        html,
        width,
        height,
        () => {
          if (this.nextFrame === next) {
            this.frame?.dispose();
            this.frame = next;
            this.nextFrame = null;
          } else if (this.frame !== next || next.stale) return; // loaded again after a move, but no longer the page shown
          // The latest look: edits made while the page loaded never loaded another.
          if (!this.frameLook || !next.set(this.frameLook)) return;
          if (this.time >= 0) next.seek(this.time);
          next.show(this.time >= 0);
          this.box.classList.add("ghost");
        },
        () => {
          // The page shown went away with a move of the iframe: the DOM phrases show until it is back.
          if (this.frame !== next || next.stale) return;
          next.show(false);
          this.box.classList.remove("ghost");
        },
      );
      this.nextFrame = next;
    };
    // Loading a page takes a moment on the page's thread: let the edit show first
    // (and a run of quick edits load only the last one).
    if (this.frame) this.waiting = setTimeout(start, COMPOSITION_DELAY_MS);
    else start();
  }

  private dropFrames(): void {
    if (this.waiting) clearTimeout(this.waiting);
    this.waiting = null;
    this.frame?.dispose();
    this.nextFrame?.dispose();
    this.frame = this.nextFrame = null;
    this.frameLook = null;
    this.shellKey = "";
    this.box.classList.remove("ghost");
  }

  destroy(): void {
    this.dropFrames();
    this.box.remove();
    this.css.remove();
  }

  /** Positions the layer over the canvas (display size in CSS px). */
  layout(displayW: number, displayH: number): void {
    if (!this.project) return;
    const { width, height } = frameSize(this.project);
    Object.assign(this.box.style, {
      width: `${width}px`,
      height: `${height}px`,
      transform: `scale(${displayW / width}, ${displayH / height})`,
    });
  }

  update(t: number): void {
    const p = this.project;
    if (!p) return;
    // Nothing to draw when neither the time nor what is shown changed (every frame while paused).
    const moved = t !== this.time || this.dirty;
    this.time = t;
    if (this.ghost) {
      if (moved) {
        this.dirty = false;
        this.ghost.draw(t);
      }
      const f = this.frame;
      if (f && !f.stale && f.alive()) {
        // Negative time: outside the cut (transcription screen), nothing shows.
        f.show(t >= 0);
        if (t >= 0) f.seek(t);
      }
      return;
    }
    if (!moved) return;
    this.dirty = false;
    const subs = p.subtitles;
    const active = subs.hidden ? [] : subs.items.filter((s) => t >= s.start && t < s.end);
    const key = active.map((a) => subs.items.indexOf(a)).join(",");
    if (key === this.lastKey) return;
    this.lastKey = key;

    for (const [item, node] of this.nodes) {
      if (!active.includes(item)) {
        node.remove();
        this.nodes.delete(item);
      }
    }
    for (const item of active) {
      if (!this.nodes.has(item)) {
        const n = this.render(p, item);
        this.box.appendChild(n);
        this.nodes.set(item, n);
      }
    }
  }

  private render(p: Project, it: SubtitleItem): HTMLDivElement {
    const s = p.subtitles.style;
    const full = frameSize(p);
    const k = cssPerAssUnit(s.fontFamily, s.bold, s.italic);
    const cssSize = s.fontSize * k;
    const x = it.x ?? s.x ?? full.width / 2;
    const y = it.y ?? s.y ?? full.height * 0.8;
    const maxWidth = s.maxWidth ?? full.width * 0.85;
    const tx = s.align === "left" ? "0" : s.align === "right" ? "-100%" : "-50%";

    const block = document.createElement("div");
    block.className = "subtitle";
    block.dataset.index = String(p.subtitles.items.indexOf(it));
    Object.assign(block.style, {
      position: "absolute",
      left: `${x}px`,
      top: `${y}px`,
      transform: `translate(${tx}, -100%)`,
      width: "max-content",
      maxWidth: `${maxWidth}px`,
      textAlign: s.align,
      fontFamily: `"${s.fontFamily}", sans-serif`,
      fontSize: `${cssSize}px`,
      fontWeight: s.bold ? "700" : "400",
      fontStyle: s.italic ? "italic" : "normal",
      lineHeight: `${s.fontSize}px`,
      letterSpacing: `${s.letterSpacing ?? 0}px`,
      color: s.color,
      whiteSpace: "pre-line",
      textWrap: "balance",
      textTransform: s.uppercase ? "uppercase" : "none",
    } as Partial<CSSStyleDeclaration>);

    const span = document.createElement("span");
    span.textContent = it.text;
    if (s.backgroundColor) {
      const pad = Math.round(s.fontSize * 0.25);
      Object.assign(span.style, {
        background: rgba(s.backgroundColor, s.backgroundOpacity),
        padding: `${pad}px`,
        boxDecorationBreak: "clone",
        webkitBoxDecorationBreak: "clone",
      } as Partial<CSSStyleDeclaration>);
    } else {
      if (s.outlineWidth > 0)
        Object.assign(span.style, {
          webkitTextStroke: `${s.outlineWidth * 2}px ${s.outlineColor}`,
          paintOrder: "stroke fill",
        } as Partial<CSSStyleDeclaration>);
      // libass draws the shadow as a hard copy of the outlined text, moved down.
      // (a filter, not text-shadow: the outline must cast it too).
      if (s.shadow === true) block.style.filter = `drop-shadow(0 ${Math.max(1, Math.round(s.fontSize * STATIC_SHADOW))}px 0 ${rgba("#000000", STATIC_SHADOW_OPACITY)})`;
    }
    block.appendChild(span);
    return block;
  }
}
