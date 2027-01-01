
import { t } from "../../../src/i18n/index.js";/**
 * A HyperFrames composition running live in a same-origin iframe (no render).
 *
 * The server serves the animation's folder at /hf/<assetId>/… with the
 * HyperFrames runtime injected (window.__player: play/pause/seek, clip
 * windows, media sync). The editor drives the time like
 * `<hyperframes-player>` does: paused, `__player.seek(t)` on each change.
 *
 * Live edits (PoC of the sequence plan, section 5.2): `apply(html)` brings the
 * running page to a new version of the file without reloading when only the
 * timeline script (or plain text) changed: the old GSAP timelines are killed,
 * the properties they wrote are cleared, the new script runs in a block scope
 * (so `const tl` can be declared again), the runtime rebinds the timeline
 * (`__hfForceTimelineRebind`, the hook its own soft reload uses) and the page
 * is sought back to the same instant. Anything else (timing attributes,
 * variables, structure) reloads the iframe at the same time.
 *
 * Used by the sequence editor (ui/sequence.ts); meant to be shared with the
 * live engine of the main preview later.
 */

interface HfWindow extends Window {
  __player?: { play?(): void; pause?(): void; seek?(t: number): void; getTime?(): number; getDuration?(): number; isPlaying?(): boolean };
  __timelines?: Record<string, GsapTimeline | undefined>;
  __hfForceTimelineRebind?: () => void;
  gsap?: { set(targets: Element[], vars: Record<string, unknown>): void; getProperty(el: Element, prop: string): unknown };
}
interface GsapTimeline {
  kill(): void;
  getChildren(nested: boolean, tweens: boolean, timelines: boolean): { targets(): unknown[]; vars?: Record<string, unknown> }[];
}

/** GSAP properties that end up in the inline transform. */
const TRANSFORM_KEYS = new Set(["x", "y", "z", "scale", "scaleX", "scaleY", "rotation", "rotate", "rotationX", "rotationY", "skewX", "skewY", "xPercent", "yPercent", "transform", "transformOrigin"]);
const CONFIG_KEYS = new Set(["duration", "ease", "delay", "repeat", "repeatDelay", "yoyo", "stagger", "data", "id", "overwrite", "immediateRender", "lazy", "paused", "onComplete", "onStart", "onUpdate", "callbackScope", "easeEach", "modifiers", "keyframes", "startAt", "inherit"]);

/** CSS names a tween's vars write (what must be cleared before the script runs again). */
function writtenProps(vars: Record<string, unknown> | undefined, out: Set<string>): void {
  if (!vars) return;
  for (const [k, v] of Object.entries(vars)) {
    if (k === "keyframes" && v && typeof v === "object") {
      for (const step of Array.isArray(v) ? v : Object.values(v)) if (step && typeof step === "object") writtenProps(step as Record<string, unknown>, out);
      for (const key of Object.keys(v)) if (!/%$/.test(key) && !CONFIG_KEYS.has(key)) out.add(TRANSFORM_KEYS.has(key) ? "transform" : key);
      continue;
    }
    if (k === "startAt" && v && typeof v === "object") writtenProps(v as Record<string, unknown>, out);
    if (CONFIG_KEYS.has(k)) continue;
    out.add(TRANSFORM_KEYS.has(k) ? "transform" : k);
  }
}

/** Inline scripts (no src) of a document, in order. */
const inlineScripts = (doc: Document) => [...doc.querySelectorAll("script")].filter((s) => !s.src && !s.hasAttribute("data-hyperframes-preview-runtime") && !s.hasAttribute("data-chris-live"));
/** The elements of a composition, for comparing two versions of it. */
const composed = (doc: Document) => {
  const root = doc.querySelector("[data-composition-id]");
  return root ? [root, ...root.querySelectorAll("*")].filter((e) => e.localName !== "script") : [];
};
const ownText = (el: Element) => (el.children.length === 0 ? el.textContent ?? "" : null);

export class LiveComposition {
  readonly iframe: HTMLIFrameElement;
  private url = "";
  private loaded: Promise<void> = Promise.resolve();
  private source: Document | null = null;
  private wantTime = 0;
  /** Play was asked for: a page that gets ready after that starts playing. */
  private wantPlay = false;
  /** Bumped on every load: a late onload of an older load is ignored. */
  private gen = 0;
  /**
   * A load is on its way: the page still in the frame is the one being replaced. Play waits for the
   * new one (the old page would play for a moment and the clock would jump back when the new one
   * starts from the asked time), and the clock stays at the asked time meanwhile.
   */
  private loading = false;
  onReady?: () => void;
  onError?: (message: string) => void;

  constructor(private readonly host: HTMLElement) {
    this.iframe = document.createElement("iframe");
    this.iframe.className = "live-comp";
    this.iframe.setAttribute("allow", "autoplay");
    this.iframe.tabIndex = -1;
  }

  get window(): HfWindow | null {
    return (this.iframe.contentWindow as HfWindow | null) ?? null;
  }
  get document(): Document | null {
    try {
      return this.iframe.contentDocument;
    } catch {
      return null;
    }
  }
  /** The runtime is up and the page can be sought. */
  get ready(): boolean {
    return !!this.window?.__player?.seek;
  }

  /** Loads the composition (html: the file's text, kept to compare with later versions). */
  load(url: string, html: string, time = this.wantTime): Promise<void> {
    this.url = url;
    this.source = new DOMParser().parseFromString(html, "text/html");
    this.wantTime = time;
    const gen = ++this.gen;
    this.loading = true;
    this.loaded = new Promise<void>((resolve) => {
      const done = () => {
        if (gen !== this.gen) return resolve();
        const started = performance.now();
        const wait = () => {
          if (gen !== this.gen) return resolve();
          if (this.ready) {
            this.loading = false;
            // Play pressed while the page was still loading: it plays, it is not put back to paused.
            if (this.wantPlay) this.play(this.wantTime);
            else this.seek(this.wantTime);
            this.onReady?.();
            return resolve();
          }
          if (performance.now() - started > 8000) {
            this.loading = false;
            this.onError?.(t("engine.animationNoResponse"));
            return resolve();
          }
          setTimeout(wait, 30);
        };
        wait();
      };
      this.iframe.onload = done;
    });
    if (!this.iframe.isConnected) this.host.appendChild(this.iframe);
    this.iframe.src = `${url}${url.includes("?") ? "&" : "?"}v=${gen}`;
    return this.loaded;
  }

  whenLoaded(): Promise<void> {
    return this.loaded;
  }

  seek(t: number): void {
    this.wantTime = t;
    this.wantPlay = false;
    const p = this.window?.__player;
    if (!p?.seek) return;
    try {
      p.pause?.();
      p.seek(t);
    } catch {
      /* page mid-reload */
    }
  }
  play(from: number): void {
    this.wantTime = from;
    this.wantPlay = true;
    // The page in the frame is on its way out: the new one plays from here once it is ready.
    if (this.loading) return;
    const p = this.window?.__player;
    if (!p?.play) return;
    p.seek?.(from);
    p.play();
  }
  pause(): void {
    this.wantPlay = false;
    this.window?.__player?.pause?.();
  }
  /** The page's own clock (while playing). */
  get time(): number {
    if (this.loading) return this.wantTime;
    return this.window?.__player?.getTime?.() ?? this.wantTime;
  }

  /** The value GSAP has for `prop` on the element at the current time (null when unknown). */
  value(selector: string, prop: string): number | null {
    const w = this.window;
    if (!w?.gsap || !selector) return null;
    let el: Element | null | undefined;
    try {
      el = this.document?.querySelector(selector);
    } catch {
      return null;
    }
    if (!el) return null;
    try {
      const v = Number.parseFloat(String(w.gsap.getProperty(el, prop)));
      return Number.isFinite(v) ? v : null;
    } catch {
      return null;
    }
  }

  /**
   * Brings the page to `html` (a new version of the file) at `time`: without a
   * reload when it can (see the file comment). Returns how it was done.
   */
  apply(html: string, time: number): "soft" | "reload" | "same" {
    const next = new DOMParser().parseFromString(html, "text/html");
    const prev = this.source;
    const doc = this.document;
    const w = this.window;
    const reload = () => {
      void this.load(this.url, html, time);
      return "reload" as const;
    };
    if (!prev || !doc || !w || !this.ready) return reload();
    const a = composed(prev);
    const b = composed(next);
    const live = composed(doc);
    if (a.length !== b.length || b.length !== live.length) return reload();
    const textEdits: [Element, string][] = [];
    for (let i = 0; i < b.length; i++) {
      if (a[i].localName !== b[i].localName || live[i].localName !== b[i].localName) return reload();
      const names = new Set([...a[i].getAttributeNames(), ...b[i].getAttributeNames()]);
      for (const n of names) {
        if (a[i].getAttribute(n) === b[i].getAttribute(n)) continue;
        // The id the editor stamps on first edit changes nothing on screen.
        if (n === "data-hf-id") {
          live[i].setAttribute(n, b[i].getAttribute(n) ?? "");
          continue;
        }
        return reload();
      }
      const ta = ownText(a[i]);
      const tb = ownText(b[i]);
      if (ta !== tb) {
        if (ta === null || tb === null) return reload();
        textEdits.push([live[i], tb]);
      }
    }
    const sa = inlineScripts(prev);
    const sb = inlineScripts(next);
    const sl = inlineScripts(doc);
    if (sa.length !== sb.length || sb.length !== sl.length) return reload();
    const changed = sb.map((s, i) => s.textContent !== sa[i].textContent);
    for (const [el, text] of textEdits) el.textContent = text;
    this.source = next;
    if (!changed.some(Boolean)) {
      this.seek(time);
      return textEdits.length ? "soft" : "same";
    }
    try {
      // Kill every registered timeline and clear what its tweens wrote.
      const targets = new Map<Element, Set<string>>();
      for (const tl of Object.values(w.__timelines ?? {})) {
        if (!tl) continue;
        for (const tw of tl.getChildren(true, true, false)) {
          const props = new Set<string>();
          writtenProps(tw.vars, props);
          for (const el of tw.targets()) {
            if (!(el instanceof (w as unknown as { Element: typeof Element }).Element)) continue;
            const set = targets.get(el) ?? new Set<string>();
            for (const p of props) set.add(p);
            targets.set(el, set);
          }
        }
        tl.kill();
      }
      for (const [el, props] of targets) if (props.size) w.gsap?.set([el], { clearProps: [...props].join(",") });
      // The changed scripts run again, in a block so their top-level const/let can be declared again.
      for (let i = 0; i < sl.length; i++) {
        if (!changed[i]) continue;
        const s = doc.createElement("script");
        s.textContent = `{\n${sb[i].textContent}\n}`;
        sl[i].replaceWith(s);
      }
      w.__hfForceTimelineRebind?.();
      this.seek(time);
      return "soft";
    } catch {
      return reload();
    }
  }

  /** Takes the iframe out of the page (it comes back with the next load). */
  detach(): void {
    this.gen++;
    this.source = null;
    this.iframe.src = "about:blank";
    this.iframe.remove();
  }

  dispose(): void {
    this.gen++;
    this.iframe.remove();
  }
}
