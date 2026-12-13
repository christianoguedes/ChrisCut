/**
 * One hidden <video> per clip that is on screen now or starts soon.
 *
 * - Active clips follow the master clock: while playing, small drift is
 *   corrected by nudging playbackRate, big drift by seeking; while paused, the
 *   element is seeked to the exact source time.
 * - Upcoming clips (start within LOOKAHEAD seconds) are pre-seeked to their
 *   `in` point and paused, so the cut is seamless when they become active.
 * - "HQ when paused": after the playhead rests for a moment, a second element
 *   loads the ORIGINAL file at the same instant so you can check detail/focus.
 * - "Remove background": once its copy is ready (picture + transparency, at
 *   proxy size, covering only the clip's range) it plays instead of the proxy.
 *
 * Nothing here runs by itself: `sync` is called on the frames the engine
 * composes, and the pool tells the engine (`onChange`) when an element has
 * something new to show (a seek landed, a frame was decoded, the original is
 * ready), which is what makes the engine compose again. While paused, a seek
 * in flight is not interrupted by every new target of a scrub: it lands, its
 * frame is shown, and then the newest target is asked; the clip keeps its
 * last frame meanwhile (also the original's, until the proxy has one).
 */
import { audioGainAt, sourceTimeAt, type ResolvedClip } from "../../../src/core/timeline.js";
import { volumeAt } from "../../../src/core/animation.js";
import type { CutoutStatus, VoiceStatus } from "../../../src/server/types.js";
import { duckGainAt, type ClipDuck } from "../../../src/core/ducking.js";

export const LOOKAHEAD = 2.0;
const HARD_DRIFT = 0.15;
const HQ_DELAY_MS = 350;

/** An element that follows the clock (seeks, plays, nudges its rate). */
interface Follower {
  el: HTMLVideoElement;
  /** Target of the seek in flight (null: none). */
  seekingTo: number | null;
  /** A seek landed and its frame was not composed yet: it is shown before the next seek starts. */
  fresh?: boolean;
  /** The element has shown a frame (it may be drawn while a later seek is in flight). */
  shown: boolean;
  /**
   * Target of the last seek that landed while paused. Asking for it again
   * would land on the same frame (a target past the end of the file stops at
   * the end), so it is not asked twice: otherwise each landing would cause
   * the next `sync` and the next seek, forever.
   */
  landed?: number | null;
}

type FrameVideo = HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number; cancelVideoFrameCallback?: (id: number) => void };

/** The browser says when a video presents a new frame (every Chromium the app runs in does). */
const FRAME_CALLBACKS = typeof HTMLVideoElement !== "undefined" && "requestVideoFrameCallback" in HTMLVideoElement.prototype;

/** Steps of the rate nudge that corrects small drift (a finer one would write the rate on every frame). */
const RATE_STEP = 0.005;

interface Slot extends Follower {
  clipId: string;
  url: string;
  /** Seconds the element's file starts into the source (the "remove background" copy covers only a range). */
  offset: number;
  seekingTo: number | null;
  /** `retired`: the playhead moved on; its frame stays on screen until the proxy has one. */
  hq?: { el: HTMLVideoElement; target: number; ready: boolean; retired?: boolean };

  /**
   * The proxy as it is, muted, for the blurred backdrop of a clip whose
   * background is removed: the browser does not keep the colors under
   * transparent pixels, and the backdrop is the whole picture (as in the render).
   */
  plain?: Follower;
}

export interface PoolOptions {
  container: HTMLElement;
  urlFor: (clip: ResolvedClip, variant: "proxy" | "original") => string;
  /** An element has something new to show, or `sync` is wanted again. */
  onChange?: () => void;
}

export class VideoPool {
  private slots = new Map<string, Slot>();
  private restingSince = 0;
  private lastTime = -1;
  private hqBroken = new Set<string>(); // asset ids whose originals the browser cannot decode
  hqEnabled = true;
  /** Counts the pictures each element has had (see `version`). */
  private versions = new WeakMap<HTMLVideoElement, number>();
  private frameCallbacks = new WeakMap<HTMLVideoElement, number>();
  private hqTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly opts: PoolOptions) {}

  /**
   * A number that changes whenever the element may hold a new picture: the
   * compositor uploads its texture again only then.
   */
  version(el: HTMLVideoElement): number {
    if (!FRAME_CALLBACKS) {
      // No word from the browser on new frames: the element's clock moving is the sign.
      const at = el.currentTime;
      if (this.clocks.get(el) !== at) {
        this.clocks.set(el, at);
        this.versions.set(el, (this.versions.get(el) ?? 0) + 1);
      }
    }
    return this.versions.get(el) ?? 0;
  }
  private clocks = new WeakMap<HTMLVideoElement, number>();

  /**
   * Elements whose seek or load just finished, and the composed frames in
   * which they still count as new: the decoder may hand the frame over a
   * moment after it says it is there, so it is uploaded on two frames in a row.
   */
  private landing = new Map<HTMLVideoElement, number>();
  private gone = new WeakSet<HTMLVideoElement>();

  private bump(el: HTMLVideoElement, landed: boolean): void {
    // An element being let go still says "emptied": nothing to draw from it.
    if (this.gone.has(el)) return;
    this.versions.set(el, (this.versions.get(el) ?? 0) + 1);
    if (landed) this.landing.set(el, 2);
    this.opts.onChange?.();
  }

  /** Keeps the elements in step with the clock. Call once per animation frame. */
  sync(clips: ResolvedClip[], t: number, playing: boolean, fps: number, voice?: Record<string, VoiceStatus>, duck?: Map<string, ClipDuck>, cutout?: Record<string, CutoutStatus>): void {
    const wanted = new Set<string>();
    const now = performance.now();
    if (playing || Math.abs(t - this.lastTime) > 1e-6) this.restingSince = now;
    this.lastTime = t;
    let hqSoon = false;
    for (const [el, left] of this.landing) {
      this.versions.set(el, (this.versions.get(el) ?? 0) + 1);
      if (left > 1) {
        this.landing.set(el, left - 1);
        this.opts.onChange?.();
      } else this.landing.delete(el);
    }

    for (const c of clips) {
      if (c.source.kind === "image") continue;
      if (!c.visible && !c.audible) continue;
      const active = t >= c.start && t < c.end;
      const upcoming = !active && c.start > t && c.start - t <= LOOKAHEAD;
      if (!active && !upcoming) continue;
      wanted.add(c.clip.id);
      const cut = cutout?.[c.clip.id];
      const slot = this.slotFor(c, cut?.state === "ready" ? cut : undefined);
      const el = slot.el;
      // An animation's sound plays from its own files (SoundPool), never from its render.
      // "Improve voice": the cleaned sound plays from its own file (SoundPool) once it is ready.
      const muted = !c.audible || !!c.source.sounds || voice?.[c.clip.id]?.state === "ready";
      if (el.muted !== muted) el.muted = muted;
      if (!muted) {
        const d = duck?.get(c.clip.id);
        const volume = Math.max(0, Math.min(1, volumeAt(c.clip, t - c.clip.start) * audioGainAt(c, t) * (d ? duckGainAt(d.spans, t, d.settings) : 1)));
        if (el.volume !== volume) el.volume = volume;
      }

      const wantsPlain = !!c.clip.backdrop && slot.url !== this.opts.urlFor(c, "proxy");
      if (wantsPlain && !slot.plain) {
        const p = this.makeVideo(this.opts.urlFor(c, "proxy"));
        p.muted = true;
        const plain: Follower = { el: p, seekingTo: null, shown: false };
        this.follow(plain);
        slot.plain = plain;
      } else if (!wantsPlain && slot.plain) {
        this.disposeVideo(slot.plain.el);
        slot.plain = undefined;
      }

      if (!active) {
        this.drive(slot, c.srcIn - slot.offset, false, 1 / fps);
        if (slot.plain) this.drive(slot.plain, c.srcIn, false, 1 / fps);
        this.dropHq(slot);
        continue;
      }

      const target = sourceTimeAt(c, t) - slot.offset;
      // Speed: the element plays at the clip's rate (source seconds per timeline second).
      this.drive(slot, target, playing, 0.5 / fps, c.speed);
      if (slot.plain) this.drive(slot.plain, target + slot.offset, playing, 0.5 / fps, c.speed);
      if (playing) this.dropHq(slot);
      // The original has no transparency: no HQ for a clip whose background is removed.
      else if (this.hqEnabled && slot.url === this.opts.urlFor(c, "proxy")) {
        const rested = now - this.restingSince > HQ_DELAY_MS;
        // An original still on screen from the last rest waits for the proxy's frame before it seeks.
        const settling = slot.seekingTo !== null || el.seeking || el.readyState < 2;
        if (rested && !(slot.hq?.retired && settling)) this.ensureHq(slot, c, target);
        else {
          this.retireHq(slot);
          if (!rested) hqSoon = true;
        }
      } else this.dropHq(slot);
    }
    // The original loads once the playhead has rested: nothing else calls `sync` by then.
    clearTimeout(this.hqTimer);
    this.hqTimer = hqSoon ? setTimeout(() => this.opts.onChange?.(), HQ_DELAY_MS - (now - this.restingSince) + 5) : undefined;

    for (const [id, slot] of this.slots) {
      if (!wanted.has(id)) this.release(id, slot);
    }
  }

  /** Plays (following the clock, small drift nudged through the rate) or rests on `target`. */
  private drive(f: Follower, target: number, playing: boolean, tolerance: number, rate = 1): void {
    const el = f.el;
    if (!playing) {
      if (!el.paused) el.pause();
      this.seek(f, target, tolerance, true);
      return;
    }
    f.landed = null;
    f.fresh = false;
    if (el.paused) {
      this.seek(f, target, 0);
      if (el.playbackRate !== rate) el.playbackRate = rate;
      void el.play().catch(() => {
        /* autoplay blocked: the clock keeps going, frames follow by seeking */
      });
      return;
    }
    // Drift in timeline seconds (the source runs `rate` times as fast).
    const drift = (el.currentTime - target) / rate;
    if (Math.abs(drift) > HARD_DRIFT) {
      this.seek(f, target, 0);
      if (el.playbackRate !== rate) el.playbackRate = rate;
    } else {
      // In steps: drift of a few ms keeps the exact rate, so the rate is not written on every frame.
      const nudged = rate * Math.min(1.05, Math.max(0.95, Math.round((1 - drift * 0.5) / RATE_STEP) * RATE_STEP));
      if (Math.abs(el.playbackRate - nudged) > 1e-9) el.playbackRate = nudged;
    }
  }

  /** The proxy as it is, for the backdrop of a clip whose background is removed (null when not needed or not ready). */
  plainFor(clipId: string): HTMLVideoElement | null {
    const p = this.slots.get(clipId)?.plain;
    return p && this.drawable(p) ? p.el : null;
  }

  /** Element to draw for a clip: the HQ original when it is ready, else the proxy. */
  frameFor(clipId: string): HTMLVideoElement | null {
    const s = this.slots.get(clipId);
    if (!s) return null;
    if (s.hq?.ready && (s.hq.retired || Math.abs(s.hq.el.currentTime - s.hq.target) < 0.02)) return s.hq.el;
    return this.drawable(s) ? s.el : null;
  }

  /**
   * The element has a frame, or had one and is seeking: the compositor keeps
   * its last frame until the new one is there (no empty picture while scrubbing).
   */
  private drawable(f: Follower): boolean {
    if (f.el.readyState >= 2) f.shown = true;
    return f.shown;
  }

  /** True when every active element shows the frame for time t (used by ready()). */
  settled(clips: ResolvedClip[], t: number, fps: number): boolean {
    for (const c of clips) {
      if (c.source.kind === "image" || !c.visible || t < c.start || t >= c.end) continue;
      const s = this.slots.get(c.clip.id);
      if (!s) return false;
      const el = s.el;
      if (el.seeking || el.readyState < 2 || s.seekingTo !== null) return false;
      if (Math.abs(el.currentTime - (sourceTimeAt(c, t) - s.offset)) > 0.5 / fps + 0.002) return false;
      const p = s.plain?.el;
      if (p && (p.seeking || p.readyState < 2 || s.plain!.seekingTo !== null || Math.abs(p.currentTime - sourceTimeAt(c, t)) > 0.5 / fps + 0.002)) return false;
    }
    return true;
  }

  get size(): number {
    return this.slots.size;
  }

  destroy(): void {
    for (const [id, s] of this.slots) this.release(id, s);
    clearTimeout(this.hqTimer);
  }

  private slotFor(c: ResolvedClip, cut?: { url: string; start: number }): Slot {
    const url = cut ? cut.url : this.opts.urlFor(c, "proxy");
    const offset = cut ? cut.start : 0;
    let s = this.slots.get(c.clip.id);
    if (s && s.url !== url) {
      // Proxy became available, the background was removed (or put back): swap source, keep position.
      const pos = s.el.currentTime + s.offset - offset;
      s.el.src = url;
      s.url = url;
      s.offset = offset;
      s.seekingTo = null;
      s.landed = null;
      s.el.currentTime = Math.max(0, pos);
      this.dropHq(s);
    }
    if (!s) {
      const el = this.makeVideo(url);
      s = { clipId: c.clip.id, el, url, offset, seekingTo: null, shown: false };
      this.follow(s);
      this.slots.set(c.clip.id, s);
    }
    return s;
  }

  private makeVideo(url: string): HTMLVideoElement {
    const el = document.createElement("video");
    el.preload = "auto";
    el.playsInline = true;
    el.crossOrigin = "anonymous";
    el.src = url;
    this.opts.container.appendChild(el);
    return el;
  }

  /** Keeps the follower's state and the engine informed of what its element does. */
  private follow(f: Follower): void {
    const el = f.el;
    el.addEventListener("seeked", () => {
      // News of an earlier seek, arriving after a newer one started: that one will send its own.
      if (el.seeking) return;
      f.landed = f.seekingTo;
      f.seekingTo = null;
      f.fresh = true;
      this.bump(el, true);
    });
    el.addEventListener("emptied", () => (f.landed = null));
    for (const ev of ["loadeddata", "canplay", "error", "emptied"]) el.addEventListener(ev, () => this.bump(el, true));
    this.watchFrames(el);
  }

  /** Every frame the element presents (playing, or after a seek) is a new picture to upload. */
  private watchFrames(el: FrameVideo): void {
    if (!FRAME_CALLBACKS) return;
    const loop = () => {
      this.frameCallbacks.set(el, el.requestVideoFrameCallback!(loop));
      this.bump(el, false);
    };
    this.frameCallbacks.set(el, el.requestVideoFrameCallback!(loop));
  }

  /**
   * `coalesce` (paused: a scrub): a seek in flight is left to land, its frame
   * is composed once, and only then the newest target is asked. Restarting
   * the seek for every target would show no frame until the pointer stops.
   */
  private seek(s: Follower, target: number, tolerance: number, coalesce = false): void {
    const el = s.el;
    if (s.seekingTo !== null && Math.abs(s.seekingTo - target) <= tolerance + 1e-4) return;
    if (s.seekingTo === null && Math.abs(el.currentTime - target) <= tolerance + 1e-4 && el.readyState >= 1) {
      s.fresh = false;
      return;
    }
    if (coalesce) {
      if (s.seekingTo === null && s.landed === target) return;
      // `el.seeking`: the browser will say when it lands ("seeked"), which brings `sync` back here.
      if (s.seekingTo !== null && el.seeking) return;
      if (s.fresh) {
        // Just landed somewhere the scrub already left: that frame is shown first (this
        // `sync` is followed by a composed frame), and the next `sync` asks the newest.
        s.fresh = false;
        this.opts.onChange?.();
        return;
      }
    }
    s.seekingTo = target;
    // A hair past the frame start so the decoder lands on the intended frame.
    el.currentTime = target + 0.0005;
  }

  private ensureHq(s: Slot, c: ResolvedClip, target: number): void {
    // HDR originals look washed out in the browser: the proxy is tone mapped.
    // Animations (WebM with transparency) only exist as their render.
    if (this.hqBroken.has(c.asset.id) || c.source.hdr || c.source.alpha) return;
    if (s.hq && !s.hq.retired && Math.abs(s.hq.target - target) < 1e-4) return;
    if (!s.hq) {
      const el = this.makeVideo(this.opts.urlFor(c, "original"));
      el.muted = true;
      const hq = { el, target, ready: false };
      el.addEventListener("seeked", () => {
        hq.ready = el.readyState >= 2;
        this.bump(el, true);
      });
      this.watchFrames(el);
      el.addEventListener("error", () => {
        this.hqBroken.add(c.asset.id);
        this.dropHq(s);
      });
      s.hq = hq;
    }
    s.hq.target = target;
    s.hq.ready = false;
    s.hq.retired = false;
    s.hq.el.currentTime = target + 0.0005;
  }

  /**
   * The playhead left the instant the original shows. Its frame stays while
   * the proxy is seeking (the proxy's texture was let go when the original
   * took over), and goes as soon as the proxy has a frame to show.
   */
  private retireHq(s: Slot): void {
    if (!s.hq) return;
    if (!s.hq.ready || (s.el.readyState >= 2 && !s.el.seeking && s.seekingTo === null)) this.dropHq(s);
    else s.hq.retired = true;
  }

  private dropHq(s: Slot): void {
    if (!s.hq) return;
    this.disposeVideo(s.hq.el);
    s.hq = undefined;
  }

  private release(id: string, s: Slot): void {
    this.dropHq(s);
    if (s.plain) this.disposeVideo(s.plain.el);
    this.disposeVideo(s.el);
    this.slots.delete(id);
  }

  private disposeVideo(el: HTMLVideoElement): void {
    const cb = this.frameCallbacks.get(el);
    if (cb !== undefined) (el as FrameVideo).cancelVideoFrameCallback?.(cb);
    this.frameCallbacks.delete(el);
    this.landing.delete(el);
    this.gone.add(el);
    el.pause();
    el.removeAttribute("src");
    el.load();
    el.remove();
  }
}
