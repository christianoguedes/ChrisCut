/**
 * One hidden <video> per clip that is on screen now or starts soon.
 *
 * - Active clips follow the master clock: while playing, small drift is
 *   corrected by nudging playbackRate, big drift by one seek that lands where
 *   the clock will be when it is done; while paused, the element is seeked to
 *   the exact source time.
 * - An element that is seeking or loading has no picture: the compositor keeps
 *   the last one it drew, so the preview holds a frame instead of going black.
 * - Upcoming clips (start within LOOKAHEAD seconds) are pre-seeked to their
 *   `in` point and paused, so the cut is seamless when they become active.
 * - "HQ when paused": after the playhead rests for a moment, a second element
 *   loads the ORIGINAL file at the same instant so you can check detail/focus.
 * - "Remove background": once its copy is ready (picture + transparency, at
 *   proxy size, covering only the clip's range) it plays instead of the proxy.
 */
import { audioGainAt, PREVIEW_SEAM_FADE, sourceTimeAt, type ResolvedClip } from "../../../src/core/timeline.js";
import { volumeAt } from "../../../src/core/animation.js";
import type { CutoutStatus, VoiceStatus } from "../../../src/server/types.js";
import { duckGainAt, type ClipDuck } from "../../../src/core/ducking.js";

export const LOOKAHEAD = 2.0;
const HARD_DRIFT = 0.15;
/** Longest lead of a catch-up seek (timeline seconds): a slower element is left to land late. */
const MAX_LEAD = 1;
/** A hair past the frame start so the decoder lands on the intended frame. */
const NUDGE = 0.0005;
/** The clock moved this far (timeline seconds) between two frames: the person jumped on the timeline. */
const JUMP = 0.5;
const HQ_DELAY_MS = 350;

/** An element that follows the clock (seeks, plays, nudges its rate). */
interface Follower {
  el: HTMLVideoElement;
  seekingTo: number | null;
  /**
   * Timeline seconds the clock moves while this element seeks and starts again, learned from
   * how late each catch-up seek landed: the next one aims that far ahead.
   */
  lead: number;
  /** A catch-up seek is on its way: where it lands says how good `lead` was. */
  catching: boolean;
  /** Source time asked for on the last playing frame (null: it was not playing). */
  at: number | null;
}

const follower = (el: HTMLVideoElement): Follower => ({ el, seekingTo: null, lead: 0, catching: false, at: null });

interface Slot extends Follower {
  clipId: string;
  url: string;
  /** Seconds the element's file starts into the source (the "remove background" copy covers only a range). */
  offset: number;
  seekingTo: number | null;
  hq?: { el: HTMLVideoElement; target: number; ready: boolean };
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
}

export class VideoPool {
  private slots = new Map<string, Slot>();
  private restingSince = 0;
  private lastTime = -1;
  private hqBroken = new Set<string>(); // asset ids whose originals the browser cannot decode
  hqEnabled = true;

  constructor(private readonly opts: PoolOptions) {}

  /** Keeps the elements in step with the clock. Call once per animation frame. */
  sync(clips: ResolvedClip[], t: number, playing: boolean, fps: number, voice?: Record<string, VoiceStatus>, duck?: Map<string, ClipDuck>, cutout?: Record<string, CutoutStatus>): void {
    const wanted = new Set<string>();
    const now = performance.now();
    if (playing || Math.abs(t - this.lastTime) > 1e-6) this.restingSince = now;
    this.lastTime = t;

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
      el.muted = !c.audible || !!c.source.sounds || voice?.[c.clip.id]?.state === "ready";
      const d = duck?.get(c.clip.id);
      el.volume = Math.max(0, Math.min(1, volumeAt(c.clip, t - c.clip.start) * audioGainAt(c, t, PREVIEW_SEAM_FADE) * (d ? duckGainAt(d.spans, t, d.settings) : 1)));

      const wantsPlain = !!c.clip.backdrop && slot.url !== this.opts.urlFor(c, "proxy");
      if (wantsPlain && !slot.plain) {
        const p = this.makeVideo(this.opts.urlFor(c, "proxy"));
        p.muted = true;
        const plain = follower(p);
        p.addEventListener("seeked", () => (plain.seekingTo = null));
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
      else if (this.hqEnabled && slot.url === this.opts.urlFor(c, "proxy") && now - this.restingSince > HQ_DELAY_MS) this.ensureHq(slot, c, target);
      else this.dropHq(slot);
    }

    for (const [id, slot] of this.slots) {
      if (!wanted.has(id)) this.release(id, slot);
    }
  }

  /** Plays (following the clock, small drift nudged through the rate) or rests on `target`. */
  private drive(f: Follower, target: number, playing: boolean, tolerance: number, rate = 1): void {
    const el = f.el;
    if (!playing) {
      f.catching = false;
      f.at = null;
      if (!el.paused) el.pause();
      this.seek(f, target, tolerance);
      return;
    }
    const jumped = f.at !== null && Math.abs(target - f.at) / rate > JUMP;
    f.at = target;
    if (el.paused) {
      // Resting on this frame already (the paused preview put it there): it starts as it is.
      this.seek(f, target, tolerance);
      el.playbackRate = rate;
      void el.play().catch(() => {
        /* autoplay blocked: the clock keeps going, frames follow by seeking */
      });
      return;
    }
    // A seek on its way lands first: asking again would start it over, and an element that
    // seeks slower than the clock runs would never show a frame. Unless the person jumped:
    // then where it was going is no longer wanted.
    if (el.seeking || el.readyState < 1) {
      if (jumped) this.catchUp(f, target, rate);
      return;
    }
    // Drift in timeline seconds (the source runs `rate` times as fast).
    const drift = (el.currentTime - target) / rate;
    if (f.catching) {
      // The catch-up seek landed `drift` away from the clock: aim that much better next time.
      f.catching = false;
      if (!jumped) f.lead = Math.min(MAX_LEAD, Math.max(0, f.lead - drift));
    }
    if (Math.abs(drift) > HARD_DRIFT) this.catchUp(f, target, rate);
    else el.playbackRate = rate * Math.min(1.05, Math.max(0.95, 1 - drift * 0.5));
  }

  /**
   * One jump, while playing, to where the clock will be when the seek is done (`lead`): seeking
   * to where the clock is now lands late by the time the seek took, and when that is more than
   * HARD_DRIFT the element would seek again and again without ever showing a frame.
   */
  private catchUp(f: Follower, target: number, rate: number): void {
    const el = f.el;
    const end = Number.isFinite(el.duration) ? el.duration : Infinity;
    f.catching = true;
    f.seekingTo = Math.min(target + f.lead * rate, Math.max(target, end - NUDGE));
    el.currentTime = f.seekingTo + NUDGE;
    el.playbackRate = rate;
  }

  /** The proxy as it is, for the backdrop of a clip whose background is removed (null when not needed); held like `frameFor`. */
  plainFor(clipId: string): HTMLVideoElement | null {
    return this.slots.get(clipId)?.plain?.el ?? null;
  }

  /**
   * Element to draw for a clip: the HQ original when it is ready, else the proxy. While the proxy
   * seeks or loads (`readyState` under 2) it has no picture, and the compositor keeps the last
   * one it drew of the clip: a late element holds a frame, it never blinks to the background.
   * Only the proxy is held that way: `settled` is true only once it has its picture, so a rested
   * preview never shows a kept one. An HQ original without a picture gives way to the proxy.
   */
  frameFor(clipId: string): HTMLVideoElement | null {
    const s = this.slots.get(clipId);
    if (!s) return null;
    if (s.hq?.ready && s.hq.el.readyState >= 2 && Math.abs(s.hq.el.currentTime - s.hq.target) < 0.02) return s.hq.el;
    return s.el;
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
      s.catching = false;
      s.el.currentTime = Math.max(0, pos);
      this.dropHq(s);
    }
    if (!s) {
      const el = this.makeVideo(url);
      s = { ...follower(el), clipId: c.clip.id, url, offset };
      const slot = s;
      el.addEventListener("seeked", () => {
        slot.seekingTo = null;
      });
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

  private seek(s: Follower, target: number, tolerance: number): void {
    const el = s.el;
    if (s.seekingTo !== null && Math.abs(s.seekingTo - target) <= tolerance + 1e-4) return;
    // `currentTime` reads back with the nudge of the seek that put it there.
    if (s.seekingTo === null && Math.abs(el.currentTime - target) <= tolerance + NUDGE + 1e-4 && el.readyState >= 1) return;
    s.seekingTo = target;
    el.currentTime = target + NUDGE;
  }

  private ensureHq(s: Slot, c: ResolvedClip, target: number): void {
    // HDR originals look washed out in the browser: the proxy is tone mapped.
    // Animations (WebM with transparency) only exist as their render.
    if (this.hqBroken.has(c.asset.id) || c.source.hdr || c.source.alpha) return;
    if (s.hq && Math.abs(s.hq.target - target) < 1e-4) return;
    if (!s.hq) {
      const el = this.makeVideo(this.opts.urlFor(c, "original"));
      el.muted = true;
      const hq = { el, target, ready: false };
      el.addEventListener("seeked", () => {
        hq.ready = el.readyState >= 2;
      });
      el.addEventListener("error", () => {
        this.hqBroken.add(c.asset.id);
        this.dropHq(s);
      });
      s.hq = hq;
    }
    s.hq.target = target;
    s.hq.ready = false;
    s.hq.el.currentTime = target + NUDGE;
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
    el.pause();
    el.removeAttribute("src");
    el.load();
    el.remove();
  }
}
