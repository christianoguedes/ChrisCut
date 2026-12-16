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
 * (`captionBlocksHtml`, `captionCss`, `CAPTION_RUNTIME`): they are what the
 * mouse hits (drag to move, double click to edit) and what shows while a
 * new version of the composition loads, so nothing blinks.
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
  captionBlocksHtml,
  captionCss,
  captionFontFaces,
  captionGroups,
  captionRuntimeData,
  captionsHtmlParts,
  STATIC_SHADOW,
  STATIC_SHADOW_OPACITY,
  tarjaSpans,
  type CaptionRuntimeData,
} from "../../../src/core/captions.js";
import type { ResolvedTimeline } from "../../../src/core/timeline.js";
import { frameSize, type Project, type SubtitleItem, type Subtitles } from "../../../src/schema/project.js";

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
  /** Fonts loaded so far (text measured with a font that just arrived is built again). */
  epoch: number;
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

type CaptionFactory = (doc: Document, data: CaptionRuntimeData) => (t: number) => void;
let factory: CaptionFactory | null = null;
let layers = 0;
/** The animation code of the export, compiled once. */
export function captionRuntime(): CaptionFactory {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  factory ??= new Function(`${CAPTION_RUNTIME}\nreturn chrisCaptions;`)() as CaptionFactory;
  return factory;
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

type TimelineWindow = Window & { __timelines?: Record<string, { seek: (t: number, suppress?: boolean) => unknown }> };

/** How long after an edit the new captions composition starts loading (the DOM phrases show meanwhile). */
const COMPOSITION_DELAY_MS = 150;

/** The export's captions composition in an iframe, seeked by the layer. */
class CaptionsFrame {
  readonly iframe: HTMLIFrameElement;
  /** The page without its look (`captionsHtmlParts().frame`): the same frame can be restyled in place. */
  frameKey = "";
  ready = false;
  private tl: { seek: (t: number, suppress?: boolean) => unknown } | null = null;
  private last = NaN;

  constructor(
    host: HTMLElement,
    readonly html: string,
    width: number,
    height: number,
    onReady: () => void,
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
    // Every load, not only the first: an iframe moved in the page (Text mode moves the preview
    // into its column and back) loads its page again, and the old page's timeline is dead.
    f.addEventListener("load", () => {
      const win = f.contentWindow;
      void (f.contentDocument?.fonts?.ready ?? Promise.resolve()).then(() => {
        if (f.contentWindow !== win || !f.isConnected) return;
        const tl = (win as TimelineWindow | null)?.__timelines?.[CAPTIONS_COMPOSITION] ?? null;
        if (!tl) return;
        this.tl = tl;
        this.win = win;
        this.last = NaN;
        if (!this.ready) {
          this.ready = true;
          onReady();
        } else if (!Number.isNaN(this.want)) this.seek(this.want);
      });
    });
    this.iframe = f;
    host.appendChild(f);
  }

  /** The window whose timeline `tl` is (a reload gives the iframe a new one). */
  private win: Window | null = null;
  /** The last time asked for (seeked again once a reload is over). */
  private want = NaN;

  seek(t: number): void {
    this.want = t;
    // Reloading after a move: the old page's timeline is gone; the load seeks the new one.
    if (this.tl && this.iframe.contentWindow !== this.win) this.tl = null;
    if (!this.tl || t === this.last) return;
    this.last = t;
    try {
      this.tl.seek(Math.max(0, t), false);
    } catch {
      /* composition script error: the DOM phrases still show */
    }
  }

  show(on: boolean): void {
    this.iframe.style.visibility = on ? "visible" : "hidden";
  }

  /** A new look for the same phrases, without loading the page again (false: not possible, load it). */
  restyle(css: string, data: CaptionRuntimeData, html: string): boolean {
    const w = this.iframe.contentWindow as (Window & { __chrisRestyle?: (c: string, d: CaptionRuntimeData) => void }) | null;
    if (!this.ready || !w?.__chrisRestyle) return false;
    try {
      w.__chrisRestyle(css, data);
    } catch {
      return false;
    }
    (this as { html: string }).html = html;
    this.last = NaN;
    return true;
  }

  dispose(): void {
    this.iframe.remove();
  }
}

export class SubtitleLayer {
  private box: HTMLDivElement;
  private nodes = new Map<SubtitleItem, HTMLDivElement>();
  private project: Project | null = null;
  private lastKey = "";
  /** Draws the animated subtitles at a time (null: static ASS-like subtitles). */
  private draw: ((t: number) => void) | null = null;
  private groupHost: HTMLElement | null = null;
  /** Id prefix of this layer's phrases (the transcription screen has its own layer). */
  private readonly prefix = `pv${++layers}-`;
  private css: HTMLStyleElement;
  /** The composition shown (and the next one, while it loads). */
  private frame: CaptionsFrame | null = null;
  private nextFrame: CaptionsFrame | null = null;
  /** The composition waiting to load (an edit's new HTML, loaded once the screen has updated). */
  private waiting: { html: string; timer: ReturnType<typeof setTimeout> } | null = null;
  private fonts: { name: string; url: string }[] = [];
  private time = -1;
  /** What the layer was last built from (an edit elsewhere in the project changes nothing here). */
  private input: LayerInput | null = null;
  private fontEpoch = 0;
  /** The phrases' markup shown (a change of look only keeps it). */
  private blocks = "";
  /** Full rebuilds and in-place restyles (tests). */
  readonly stats = { builds: 0, restyles: 0 };

  constructor(private readonly host: HTMLElement) {
    this.box = document.createElement("div");
    this.box.className = "subtitle-layer";
    this.box.style.zIndex = "2";
    Object.assign(this.box.style, { position: "absolute", left: "0", top: "0", transformOrigin: "0 0", pointerEvents: "none" });
    host.appendChild(this.box);
    this.css = document.createElement("style");
    document.head.appendChild(this.css);
    document.fonts?.addEventListener?.("loadingdone", () => {
      this.fontEpoch++;
      this.lastKey = "";
      metricsCache.clear();
    });
  }

  /** The project's fonts (URLs /fonts/<file>), for the captions composition. */
  setFonts(urls: string[]): void {
    this.fonts = urls.map((url) => ({ name: decodeURIComponent(url.split("/").pop() ?? ""), url }));
  }

  setProject(p: Project, tl?: ResolvedTimeline | null): void {
    const { width, height } = frameSize(p);
    const tarjas = tl ? tarjaSpans(tl.clips) : [];
    const input: LayerInput = {
      subs: p.subtitles,
      style: JSON.stringify(p.subtitles.style),
      frame: `${width}x${height}@${p.format.fps}`,
      tarjas: JSON.stringify(tarjas),
      fonts: this.fonts.map((f) => f.url).join("|"),
      duration: tl?.duration ?? 0,
      epoch: this.fontEpoch,
      code: p.subtitles.style.animation === "custom" ? (customCaption?.code ?? "") : "",
    };
    const prev = this.input;
    this.project = p;
    const same = (k: keyof LayerInput) => prev && prev[k] === input[k];
    const itemsSame = !!prev && prev.subs.hidden === input.subs.hidden && sameItems(prev.subs.items, input.subs.items);
    this.input = input;
    const placed = itemsSame && same("frame") && same("tarjas") && same("fonts") && same("duration") && same("epoch") && same("code");
    if (placed && same("style")) return;
    if (placed && this.restyle(p, tl ?? null, tarjas)) return;
    this.stats.builds++;
    this.lastKey = "";
    for (const n of this.nodes.values()) n.remove();
    this.nodes.clear();
    this.groupHost?.remove();
    this.groupHost = null;
    this.draw = null;
    if (animatedCaptions(p)) {
      const groups = captionGroups(p);
      const tarjas = tl ? tarjaSpans(tl.clips) : [];
      // The DOM phrases go transparent while the real composition is shown (they stay for the mouse).
      this.css.textContent = `${captionCss(p, 1, ".subtitle-layer")}\n.subtitle-layer.ghost .grp{opacity:0!important}`;
      const host = document.createElement("div");
      this.blocks = captionBlocksHtml(p, groups, tarjas, 1, this.prefix);
      host.innerHTML = this.blocks;
      this.box.appendChild(host);
      this.groupHost = host;
      this.draw = captionRuntime()(document, captionRuntimeData(p, groups, 1, this.prefix));
      // Fonts that come with the editor (Work Sans); the project's own fonts are loaded by fonts.ts.
      loadBundledFaces(p.subtitles.style.fontFamily, () => (this.lastKey = ""));
      this.loadComposition(p, tl ?? null, tarjas, groups);
    } else {
      this.blocks = "";
      this.css.textContent = "";
      this.dropFrames();
    }
  }

  /**
   * Only the look changed and the phrases are the same (colors, outline, box,
   * shadow, the animation…): new CSS and animation data over the same DOM, and
   * the loaded composition restyled in place, so dragging a color is instant.
   * False when the phrases changed (size, width, line mode…): rebuild.
   */
  private restyle(p: Project, tl: ResolvedTimeline | null, tarjas: { start: number; end: number }[]): boolean {
    if (!this.groupHost || !animatedCaptions(p) || this.waiting || this.nextFrame) return false;
    const groups = captionGroups(p);
    const blocks = captionBlocksHtml(p, groups, tarjas, 1, this.prefix);
    if (blocks !== this.blocks) return false;
    const parts = this.compositionParts(p, tl, tarjas, groups);
    if (this.frame && (this.frame.frameKey !== parts.frame || !this.frame.restyle(parts.css, parts.data, parts.html))) return false;
    this.css.textContent = `${captionCss(p, 1, ".subtitle-layer")}\n.subtitle-layer.ghost .grp{opacity:0!important}`;
    this.draw = captionRuntime()(document, captionRuntimeData(p, groups, 1, this.prefix));
    loadBundledFaces(p.subtitles.style.fontFamily, () => (this.lastKey = ""));
    this.stats.restyles++;
    if (this.time >= 0) this.update(this.time);
    return true;
  }

  private compositionParts(p: Project, tl: ResolvedTimeline | null, tarjas: { start: number; end: number }[], groups: ReturnType<typeof captionGroups>) {
    const end = Math.max(tl?.duration ?? 0, ...p.subtitles.items.map((it) => it.end)) + 1;
    return captionsHtmlParts(
      p,
      {
        duration: end,
        tarjas,
        gsapUrl: "/hf/_lib/gsap.min.js",
        fonts: captionFontFaces(p.subtitles.style.fontFamily, "/assets/fonts/", this.fonts),
        customCode: p.subtitles.style.animation === "custom" ? customCaption?.code : undefined,
      },
      groups,
    );
  }

  /** The export's composition for this project (reloaded only when its HTML changes). */
  private loadComposition(p: Project, tl: ResolvedTimeline | null, tarjas: { start: number; end: number }[], groups: ReturnType<typeof captionGroups>): void {
    const { width, height } = frameSize(p);
    const parts = this.compositionParts(p, tl, tarjas, groups);
    const html = parts.html;
    if (this.waiting?.html === html || this.nextFrame?.html === html) return;
    if (this.waiting) clearTimeout(this.waiting.timer);
    this.waiting = null;
    if (this.frame?.html === html) {
      // Back to the composition shown (an undo while the next one was loading).
      this.nextFrame?.dispose();
      this.nextFrame = null;
      this.frame.show(true);
      this.box.classList.add("ghost");
      return;
    }
    this.nextFrame?.dispose();
    this.nextFrame = null;
    // While the new version loads, the DOM phrases (already the new text) show instead.
    this.frame?.show(false);
    this.box.classList.remove("ghost");
    if (!this.frame) {
      this.startFrame(html, parts.frame, width, height);
      return;
    }
    // Loading a long composition takes a while on the page's thread: let the edit show first
    // (and a run of quick edits load only the last one).
    this.waiting = {
      html,
      timer: setTimeout(() => {
        this.waiting = null;
        this.startFrame(html, parts.frame, width, height);
      }, COMPOSITION_DELAY_MS),
    };
  }

  private startFrame(html: string, frameKey: string, width: number, height: number): void {
    const next = new CaptionsFrame(this.box, html, width, height, () => {
      if (this.nextFrame !== next) return;
      this.frame?.dispose();
      this.frame = next;
      this.nextFrame = null;
      next.seek(this.time);
      next.show(true);
      this.box.classList.add("ghost");
    });
    next.frameKey = frameKey;
    this.nextFrame = next;
  }

  private dropFrames(): void {
    if (this.waiting) clearTimeout(this.waiting.timer);
    this.waiting = null;
    this.frame?.dispose();
    this.nextFrame?.dispose();
    this.frame = this.nextFrame = null;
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
    this.time = t;
    if (this.draw) {
      this.draw(t);
      // Negative time: outside the cut (transcription screen), nothing shows.
      this.frame?.show(t >= 0);
      if (t >= 0) this.frame?.seek(t);
      return;
    }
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
      if (s.shadow === true) block.style.filter = `drop-shadow(0 ${Math.max(1, Math.round(s.fontSize * STATIC_SHADOW))}px 0 ${rgba(s.shadowColor ?? "#000000", STATIC_SHADOW_OPACITY)})`;
    }
    block.appendChild(span);
    return block;
  }
}
