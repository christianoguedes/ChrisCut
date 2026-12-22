/**
 * Live HyperFrames animations in the preview, without a render
 * (docs/PLAN-SEQUENCES.md, 7.2).
 *
 * Each animation clip on screen (or starting soon) gets an <iframe> of its
 * composition, served by our own server at /hf/<assetId>/… (same origin: the
 * browser only captures same-origin content). The iframe is the child of a
 * capture <canvas> using HTML-in-Canvas: every frame the composition is
 * seeked to the clip's local time, the canvas asks for a paint and, in its
 * `paint` event, draws the iframe into itself with `drawElementImage`. The
 * engine then hands that canvas to the compositor exactly like a video
 * frame, so transform, opacity, keyframes, dissolves, chroma key and layer
 * order work unchanged.
 *
 * - Capture happens at the canvas's backing/CSS scale: each capture canvas
 *   has its CSS size equal to the composition size, and its backing size is
 *   the composition size times the preview quality (`scale`: about the size
 *   the clip has on the preview canvas, never more than 1), which is what
 *   makes several compositions affordable.
 * - The page is laid out at devicePixelRatio 1, like the render's browser: its
 *   iframe carries a CSS zoom that cancels the display scaling (and the
 *   app's own zoom). Besides making what depends on devicePixelRatio match
 *   the video, this is what makes a <canvas> inside the composition (three.js,
 *   2D drawings) fill its place: Chromium 156 (Electron 45) draws a canvas
 *   of a captured page at its backing size in device pixels, so at 200%
 *   scaling a 3D scene showed at half size, up and left, until its video was
 *   ready (at 125%: 80%). The server's injected style does the other half
 *   (src/core/hf-live.ts: a canvas that is not at the page's corner).
 * - A canvas outside the viewport never paints, and an invisible one
 *   (opacity 0) captures nothing: the capture canvases live in a 1×1 px
 *   clipped box at the top-left corner, behind the interface.
 * - A frame is used only after the composition is ready: the HyperFrames
 *   runtime says so (`__renderReady`/`__playerReady`) and its fonts loaded.
 * - When the composition changes (new fingerprint → new URL) the old iframe
 *   keeps being shown until the new one is ready, so nothing blinks.
 * - The iframe is muted (the server injects that); the composition's sound
 *   is the mixer's job.
 */
import { pictureChanged } from "./compositor.js";

export type HtmlInCanvasForm = "layoutsubtree" | "drawable";

/**
 * The form this browser's HTML-in-Canvas takes, or null without it.
 * Electron 45 (Chromium 156) with the CanvasDrawElement flag: `layoutsubtree`;
 * Chromium 157+: `content="drawable"` + `drawable` on the children.
 * (Same detection as @hyperframes/core/html-in-canvas, Apache-2.0.)
 */
export function htmlInCanvasForm(): HtmlInCanvasForm | null {
  const ctx = (window as { CanvasRenderingContext2D?: { prototype: object } }).CanvasRenderingContext2D?.prototype;
  if (!ctx || !("drawElementImage" in ctx)) return null;
  const canvas = document.createElement("canvas");
  if (!("requestPaint" in canvas)) return null;
  // 155 already has updateElementGeometry but still wants layoutsubtree, so this order matters.
  if ("layoutSubtree" in canvas) return "layoutsubtree";
  return "updateElementGeometry" in canvas ? "drawable" : null;
}

/** Seconds a composition may take to get ready before the clip falls back to its video. */
const READY_TIMEOUT_MS = 15_000;

export interface LiveClip {
  clipId: string;
  /** Composition URL (changes with the folder's fingerprint). */
  url: string;
  width: number;
  height: number;
  /** On screen now (seek and capture) or just prepared (upcoming). */
  active: boolean;
  /** Composition time to show (clip-local: t - start + in). */
  time: number;
  /** Capture resolution relative to the composition size (0.25–1). */
  scale?: number;
  /** The clip's own values of the composition's variables (omitted: the defaults). */
  variables?: Record<string, unknown>;
}

/** Stable text of a set of values (to tell when they changed). */
const varsKey = (v: Record<string, unknown> | undefined) =>
  v && Object.keys(v).length ? JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))) : "";

/** The page URL with the values the runtime reads at start (`?vars=`). */
function withVars(url: string, key: string): string {
  return key ? `${url}${url.includes("?") ? "&" : "?"}vars=${encodeURIComponent(key)}` : url;
}

/** Capture scales used (few steps, so a zoom does not resize the canvas every frame). */
const SCALE_STEPS = [0.25, 0.375, 0.5, 0.75, 1];
export function captureScale(wanted: number): number {
  return SCALE_STEPS.find((s) => s >= wanted - 1e-6) ?? 1;
}

/**
 * The CSS zoom that cancels the display scaling for a composition's page
 * (1 on a plain display): inside, one CSS pixel is one device pixel.
 */
export function pageZoom(dpr: number = window.devicePixelRatio): number {
  return dpr > 0 && Number.isFinite(dpr) && Math.abs(dpr - 1) > 1e-6 ? 1 / dpr : 1;
}

/**
 * The iframe's CSS size (in its own zoomed pixels) for a composition `size` wide or high.
 * Layout keeps 1/64 px, so `size` × zoom can land a hair under the whole device pixel and the
 * page would get a viewport one pixel short (1079 at 175%): a margin under a tenth of a device
 * pixel keeps it whole.
 */
const zoomedSize = (size: number, zoom: number): string => `${zoom === 1 ? size : size + 1 / (32 * zoom)}px`;

interface HfWindow extends Window {
  __player?: { renderSeek?: (t: number) => void; seek?: (t: number) => void };
  __timelines?: Record<string, { seek: (t: number, suppress?: boolean) => unknown; totalTime?: (t: number, suppress?: boolean) => unknown }>;
  __renderReady?: boolean;
  __playerReady?: boolean;
  /** Injected by the server (src/core/hf-live.ts): false when only a reload shows new values. */
  __chrisSetVariables?: (v: Record<string, unknown>) => boolean;
}

interface Instance {
  /** drawElementImage takes a target size here (undefined: not tried yet). */
  sized?: boolean;
  url: string;
  /** Values the page shows now (varsKey). */
  vars: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  iframe: HTMLIFrameElement;
  /** Composition size and zoom the page is laid out with (`place`). */
  box: string;
  ready: boolean;
  failed: boolean;
  /** Composition time of the frame in the canvas (null: nothing captured yet). */
  captured: number | null;
  /** Time asked in the pending paint (null: no paint pending). */
  pending: number | null;
  pendingAt: number;
}

interface Entry {
  clipId: string;
  cur: Instance;
  /** The previous version, shown while `cur` loads. */
  old?: Instance;
}

export class LiveLayer {
  private box: HTMLDivElement;
  private entries = new Map<string, Entry>();
  /** Called when every paint asked in this frame has been captured. */
  onFrame: (() => void) | null = null;
  /** Clips whose composition failed (never got ready): they use the video. */
  readonly failed = new Set<string>();

  constructor(private readonly form: HtmlInCanvasForm) {
    this.box = document.createElement("div");
    this.box.className = "live-capture";
    Object.assign(this.box.style, {
      position: "fixed",
      left: "0",
      top: "0",
      width: "1px",
      height: "1px",
      overflow: "hidden",
      pointerEvents: "none",
      zIndex: "-1",
      contain: "strict",
    } as Partial<CSSStyleDeclaration>);
    document.body.appendChild(this.box);
  }

  /** Paints still waiting for their `paint` event. */
  get pending(): boolean {
    for (const e of this.entries.values()) if (e.cur.pending !== null || (e.old && e.old.pending !== null)) return true;
    return false;
  }

  /** Creates, seeks and disposes the iframes. Call once per animation frame. */
  sync(clips: LiveClip[]): void {
    const wanted = new Set<string>();
    for (const c of clips) {
      if (this.failed.has(`${c.clipId}|${c.url}`)) continue;
      wanted.add(c.clipId);
      let e = this.entries.get(c.clipId);
      if (!e) {
        e = { clipId: c.clipId, cur: this.create(c) };
        this.entries.set(c.clipId, e);
      } else if (e.cur.url !== c.url || (e.cur.ready && e.cur.vars !== varsKey(c.variables) && !this.setVariables(e.cur, c))) {
        // New version of the composition (or values only a reload shows): keep showing the old one until the new is ready.
        if (e.old) this.dispose(e.old);
        e.old = e.cur.captured !== null ? e.cur : undefined;
        if (!e.old) this.dispose(e.cur);
        e.cur = this.create(c);
      }
      if (e.cur.failed) {
        this.failed.add(`${c.clipId}|${c.url}`);
        this.drop(e);
        continue;
      }
      if (e.cur.ready && e.old) {
        if (e.cur.captured !== null) {
          this.dispose(e.old);
          e.old = undefined;
        }
      }
      this.resize(e.cur, c);
      if (!c.active) continue;
      for (const inst of [e.cur, e.old]) if (inst?.ready) this.capture(inst, c.time);
    }
    for (const [id, e] of this.entries) if (!wanted.has(id)) this.drop(e);
  }

  /** The capture canvas of a clip (its latest frame), or null before the first capture. */
  frameFor(clipId: string): HTMLCanvasElement | null {
    const e = this.entries.get(clipId);
    if (!e) return null;
    if (e.cur.captured !== null) return e.cur.canvas;
    return e.old?.captured != null ? e.old.canvas : null;
  }

  /** True when the clip shows the current version captured at `time`. */
  settled(clipId: string, time: number): boolean {
    const e = this.entries.get(clipId);
    if (!e) return this.failed.size > 0 && [...this.failed].some((k) => k.startsWith(clipId + "|"));
    return !e.old && e.cur.captured !== null && Math.abs(e.cur.captured - time) < 1e-4 && e.cur.pending === null;
  }

  /** Live clips (debug, tests). */
  get size(): number {
    return this.entries.size;
  }

  /** The page of a clip (tests). */
  iframeFor(clipId: string): HTMLIFrameElement | null {
    return this.entries.get(clipId)?.cur.iframe ?? null;
  }

  /** New values into a loaded page, without a reload; false when it needs one. */
  private setVariables(inst: Instance, c: LiveClip): boolean {
    const w = inst.iframe.contentWindow as HfWindow | null;
    let ok = false;
    try {
      ok = typeof w?.__chrisSetVariables === "function" && w.__chrisSetVariables(c.variables ?? {}) === true;
    } catch (e) {
      console.warn("live animation: variables", e);
    }
    if (!ok) return false;
    inst.vars = varsKey(c.variables);
    // Capture again at the same time: the text changed.
    if (inst.captured !== null) inst.captured = -1;
    return true;
  }

  destroy(): void {
    for (const e of this.entries.values()) this.drop(e);
    this.entries.clear();
    this.box.remove();
  }

  // ---------- internals ----------

  private create(c: LiveClip): Instance {
    const canvas = document.createElement("canvas");
    const k = captureScale(c.scale ?? 1);
    canvas.width = Math.max(1, Math.round(c.width * k));
    canvas.height = Math.max(1, Math.round(c.height * k));
    Object.assign(canvas.style, { position: "absolute", left: "0", top: "0" });
    if (this.form === "layoutsubtree") canvas.setAttribute("layoutsubtree", "");
    else canvas.setAttribute("content", "drawable");
    const iframe = document.createElement("iframe");
    Object.assign(iframe.style, { border: "0", display: "block", colorScheme: "light" });
    const box = this.place(canvas, iframe, c);
    if (this.form === "drawable") iframe.setAttribute("drawable", "");
    iframe.setAttribute("aria-hidden", "true");
    iframe.tabIndex = -1;
    const vars = varsKey(c.variables);
    iframe.src = withVars(c.url, vars);
    canvas.appendChild(iframe);
    this.box.appendChild(canvas);
    const inst: Instance = { url: c.url, vars, canvas, ctx: canvas.getContext("2d")!, iframe, box, ready: false, failed: false, captured: null, pending: null, pendingAt: 0 };
    canvas.addEventListener("paint", () => this.onPaint(inst));
    void this.waitReady(inst);
    return inst;
  }

  private async waitReady(inst: Instance): Promise<void> {
    const until = performance.now() + READY_TIMEOUT_MS;
    await new Promise<void>((r) => inst.iframe.addEventListener("load", () => r(), { once: true }));
    let noRuntimeSince = 0;
    for (;;) {
      if (!inst.iframe.isConnected) return;
      const w = inst.iframe.contentWindow as HfWindow | null;
      const timelines = w?.__timelines && Object.keys(w.__timelines).length > 0;
      if (w?.__renderReady || w?.__playerReady) break;
      // No runtime at all (blocked script): its own timelines are enough after a moment.
      if (timelines && !w?.__player) {
        noRuntimeSince ||= performance.now();
        if (performance.now() - noRuntimeSince > 1500) break;
      }
      if (performance.now() > until) {
        inst.failed = true;
        return;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    try {
      await inst.iframe.contentDocument?.fonts?.ready;
    } catch {
      /* no fonts API */
    }
    inst.ready = true;
  }

  private boxKey(c: LiveClip): string {
    return `${c.width}x${c.height}@${pageZoom()}`;
  }

  /**
   * Sizes the capture canvas and its page: the composition's size in CSS pixels, the page
   * zoomed so that it is laid out and painted at devicePixelRatio 1. Returns the key of what was set.
   */
  private place(canvas: HTMLCanvasElement, iframe: HTMLIFrameElement, c: LiveClip): string {
    const zoom = pageZoom();
    Object.assign(canvas.style, { width: `${c.width}px`, height: `${c.height}px` });
    Object.assign(iframe.style, { width: zoomedSize(c.width, zoom), height: zoomedSize(c.height, zoom), zoom: zoom === 1 ? "" : String(zoom) });
    return this.boxKey(c);
  }

  /** Follows the preview quality: a new backing size, captured again at once. */
  private resize(inst: Instance, c: LiveClip): void {
    const k = captureScale(c.scale ?? 1);
    const w = Math.max(1, Math.round(c.width * k));
    const h = Math.max(1, Math.round(c.height * k));
    // The composition's own size changed (its root's data-width/height), or the display scaling
    // did (another monitor, the app's zoom): the page follows.
    if (inst.box !== this.boxKey(c)) {
      inst.box = this.place(inst.canvas, inst.iframe, c);
      if (inst.captured !== null) inst.captured = -1;
    }
    if (inst.canvas.width === w && inst.canvas.height === h) return;
    inst.canvas.width = w;
    inst.canvas.height = h;
    if (inst.captured !== null) inst.captured = -1;
  }

  private seek(inst: Instance, t: number): void {
    const w = inst.iframe.contentWindow as HfWindow | null;
    if (!w) return;
    try {
      if (typeof w.__player?.renderSeek === "function") w.__player.renderSeek(t);
      else if (typeof w.__player?.seek === "function") w.__player.seek(t);
      else {
        const id = inst.iframe.contentDocument?.querySelector("[data-composition-id]")?.getAttribute("data-composition-id");
        const tl = (id && w.__timelines?.[id]) || Object.values(w.__timelines ?? {})[0];
        tl?.seek(t, false);
      }
    } catch (e) {
      console.warn("live animation: seek failed", e);
    }
  }

  private capture(inst: Instance, t: number): void {
    // Wait for the paint in flight (a lost one is asked again after a while).
    if (inst.pending !== null && performance.now() - inst.pendingAt < 500) return;
    if (inst.captured !== null && Math.abs(inst.captured - t) < 1e-6) return;
    this.seek(inst, t);
    inst.pending = t;
    inst.pendingAt = performance.now();
    (inst.canvas as HTMLCanvasElement & { requestPaint: () => void }).requestPaint();
  }

  private onPaint(inst: Instance): void {
    if (inst.pending === null) return;
    const t = inst.pending;
    inst.pending = null;
    const ctx = inst.ctx as CanvasRenderingContext2D & { drawElementImage: (el: Element, x: number, y: number, w?: number, h?: number) => unknown };
    try {
      const { width, height } = inst.canvas;
      ctx.clearRect(0, 0, width, height);
      // The whole page into the whole backing store, whatever the display
      // scaling or zoom (with only x, y some setups drew it at 80%).
      if (inst.sized !== false) {
        try {
          ctx.drawElementImage(inst.iframe, 0, 0, width, height);
          inst.sized = true;
        } catch (e) {
          // Only a browser that does not take a size gives that up. Anything else (the page has
          // no picture yet, right after a reload) is passing: this frame is skipped and asked
          // again; drawing it unscaled would put it at the display scaling's size (80%, up-left).
          if (!(e instanceof TypeError)) throw e;
          inst.sized = false;
        }
      }
      if (inst.sized === false) ctx.drawElementImage(inst.iframe, 0, 0);
      inst.captured = t;
      pictureChanged(inst.canvas);
    } catch (e) {
      console.warn("live animation: capture failed", e);
    }
    if (!this.pending) this.onFrame?.();
  }

  private drop(e: Entry): void {
    this.dispose(e.cur);
    if (e.old) this.dispose(e.old);
    this.entries.delete(e.clipId);
  }

  private dispose(inst: Instance): void {
    inst.pending = null;
    inst.iframe.src = "about:blank";
    inst.canvas.remove();
  }
}
