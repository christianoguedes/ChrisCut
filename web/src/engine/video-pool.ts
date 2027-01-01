/**
 * One hidden <video> per clip that is on screen now or starts soon.
 *
 * - Active clips follow the master clock (web/src/engine/follow.ts): while
 *   playing, small drift is corrected by nudging playbackRate, big drift by one
 *   seek that lands where the clock will be when the element runs again; while
 *   paused, the element is seeked to the exact source time.
 * - An element that is seeking or loading has no picture: the compositor keeps
 *   the last one it drew, so the preview holds a frame instead of going black.
 * - Upcoming clips (start within LOOKAHEAD seconds) are pre-seeked to their
 *   `in` point and paused, so the cut is seamless when they become active.
 * - "HQ when paused": after the playhead rests for a moment, a second element
 *   loads the ORIGINAL file at the same instant so you can check detail/focus.
 * - "Remove background": once its copy is ready (picture + transparency, at
 *   proxy size, covering only the clip's range) it plays instead of the proxy.
 * - Played in reverse: once the reversed copy of the clip's stretch is ready
 *   (src/server/reversed.ts) it plays forwards, source time p at element time `mirror − p`;
 *   until then, and where a clip widened since plays past what its copy covers, the proxy is
 *   seeked to each frame, muted.
 */
import { audioGainAt, PREVIEW_SEAM_FADE, sourceTimeAt, type ResolvedClip } from "../../../src/core/timeline.js";
import { levelFactor, volumeAt } from "../../../src/core/animation.js";
import { setElementGain } from "./element-gain.js";
import type { CutoutStatus, ReversedStatus, VoiceStatus } from "../../../src/server/types.js";
import { duckGainAt, type ClipDuck } from "../../../src/core/ducking.js";
import { canFollow, follow, follower, Leads, NUDGE, prime, reset, rest, type Follower, type StartGate } from "./follow.js";

export const LOOKAHEAD = 2.0;
const HQ_DELAY_MS = 350;

interface Slot extends Follower<HTMLVideoElement> {
  clipId: string;
  url: string;
  /** Seconds the element's file starts into the source (the "remove background" copy covers only a range). */
  offset: number;
  /** A reversed copy: element time = `mirror` − source time (else source time − offset). */
  mirror?: number;
  hq?: { el: HTMLVideoElement; target: number; ready: boolean };
  /**
   * The proxy as it is, muted, for the blurred backdrop of a clip whose
   * background is removed: the browser does not keep the colors under
   * transparent pixels, and the backdrop is the whole picture (as in the render).
   */
  plain?: Follower<HTMLVideoElement>;
}

export interface PoolOptions {
  container: HTMLElement;
  urlFor: (clip: ResolvedClip, variant: "proxy" | "original") => string;
  /** What this computer's elements need to catch the clock (shared with the SoundPool). */
  leads?: Leads;
}

export class VideoPool {
  private slots = new Map<string, Slot>();
  private restingSince = 0;
  private lastTime = -1;
  private hqBroken = new Set<string>(); // asset ids whose originals the browser cannot decode
  private readonly leads: Leads;
  hqEnabled = true;

  constructor(private readonly opts: PoolOptions) {
    this.leads = opts.leads ?? new Leads();
  }

  /**
   * Keeps the elements in step with the clock. Call once per animation frame. `gate`: Play was
   * just pressed and the clock is held on `t` until the elements with sound run (they are
   * started and noted there; the silent ones start with the clock). `rate`: the preview's speed,
   * timeline seconds per second of wall time.
   */
  sync(
    clips: ResolvedClip[],
    t: number,
    playing: boolean,
    fps: number,
    voice?: Record<string, VoiceStatus>,
    duck?: Map<string, ClipDuck>,
    cutout?: Record<string, CutoutStatus>,
    gate?: StartGate,
    reversed?: Record<string, ReversedStatus>,
    rate = 1,
  ): void {
    const wanted = new Set<string>();
    const now = performance.now();
    if (playing || Math.abs(t - this.lastTime) > 1e-6) this.restingSince = now;
    this.lastTime = t;

    for (const c of clips) {
      if (c.source.kind === "image") continue;
      if (!c.visible && !c.audible) continue;
      const active = t >= c.start && t < c.end;
      const upcoming = !active && c.start > t && c.start - t <= LOOKAHEAD * rate;
      if (!active && !upcoming) continue;
      wanted.add(c.clip.id);
      const rv = c.reverse ? reversed?.[c.clip.id] : undefined;
      // The copy holds a stretch of the file: a clip widened since may be playing past it (a wider copy is on its way).
      const at = sourceTimeAt(c, active ? t : c.start);
      const back = rv?.state === "ready" && at >= rv.from - 1e-6 && at <= rv.to + 1e-6 ? rv : undefined;
      // Played in reverse with no copy yet: the proxy, seeked to every frame.
      // Too fast for an element (clip speed × preview speed): shown by seeking to every frame, silent.
      const r = c.speed * rate;
      const still = (c.reverse && !back) || (playing && !canFollow(r));
      const cut = cutout?.[c.clip.id];
      const slot = this.slotFor(c, !c.reverse && cut?.state === "ready" ? cut : undefined, back);
      const el = slot.el;
      // An animation's sound plays from its own files (SoundPool), never from its render.
      // "Improve voice": the cleaned sound plays from its own file (SoundPool) once it is ready.
      el.muted = !c.audible || still || !!c.source.sounds || voice?.[c.clip.id]?.state === "ready";
      const d = duck?.get(c.clip.id);
      setElementGain(el, volumeAt(c.clip, t - c.clip.start) * levelFactor(c.clip) * audioGainAt(c, t, PREVIEW_SEAM_FADE * rate) * (d ? duckGainAt(d.spans, t, d.settings) : 1));

      const wantsPlain = !!c.clip.backdrop && !c.reverse && slot.url !== this.opts.urlFor(c, "proxy");
      if (wantsPlain && !slot.plain) {
        const p = this.makeVideo(this.opts.urlFor(c, "proxy"));
        p.muted = true;
        slot.plain = follower(p);
      } else if (!wantsPlain && slot.plain) {
        this.disposeVideo(slot.plain.el);
        slot.plain = undefined;
      }

      if (!active) {
        rest(slot, elementTime(slot, sourceTimeAt(c, c.start)), 1 / fps);
        if (slot.plain) rest(slot.plain, c.srcIn, 1 / fps);
        this.dropHq(slot);
        continue;
      }

      const target = elementTime(slot, sourceTimeAt(c, t));
      // Speed: the element plays at the clip's rate (source seconds per timeline second) times the preview's.
      if (!playing || still || (gate && el.muted)) rest(slot, target, 0.5 / fps);
      else if (gate) gate.note(prime(slot, target, 0.5 / fps, r, now));
      else follow(slot, target, 0.5 / fps, r, this.leads, now);
      if (slot.plain) {
        if (!playing || gate || still) rest(slot.plain, target + slot.offset, 0.5 / fps);
        else follow(slot.plain, target + slot.offset, 0.5 / fps, r, this.leads, now);
      }
      if (playing) this.dropHq(slot);
      // The original has no transparency: no HQ for a clip whose background is removed (nor one played in reverse).
      else if (this.hqEnabled && !c.reverse && slot.url === this.opts.urlFor(c, "proxy") && now - this.restingSince > HQ_DELAY_MS) this.ensureHq(slot, c, target);
      else this.dropHq(slot);
    }

    for (const [id, slot] of this.slots) {
      if (!wanted.has(id)) this.release(id, slot);
    }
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
      if (Math.abs(el.currentTime - elementTime(s, sourceTimeAt(c, t))) > 0.5 / fps + 0.002) return false;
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

  private slotFor(c: ResolvedClip, cut?: { url: string; start: number }, back?: { url: string; mirror: number }): Slot {
    const url = back ? back.url : cut ? cut.url : this.opts.urlFor(c, "proxy");
    const offset = cut && !back ? cut.start : 0;
    const mirror = back?.mirror;
    let s = this.slots.get(c.clip.id);
    if (s && (s.url !== url || s.mirror !== mirror)) {
      // Proxy became available, the background was removed (or put back), the clip turned around: swap source, keep position.
      const pos = sourceTime(s, s.el.currentTime);
      s.el.src = url;
      s.url = url;
      s.offset = offset;
      s.mirror = mirror;
      reset(s);
      s.el.currentTime = Math.max(0, elementTime(s, pos));
      this.dropHq(s);
    }
    if (!s) {
      s = Object.assign(follower(this.makeVideo(url)), { clipId: c.clip.id, url, offset, mirror });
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

/** The element's time for a source time (a reversed copy runs the other way). */
function elementTime(s: Pick<Slot, "offset" | "mirror">, source: number): number {
  return s.mirror !== undefined ? s.mirror - source : source - s.offset;
}

/** The source time an element's time shows. */
function sourceTime(s: Pick<Slot, "offset" | "mirror">, el: number): number {
  return s.mirror !== undefined ? s.mirror - el : el + s.offset;
}
