/**
 * The sounds inside HyperFrames animations, played by the preview as virtual
 * audio sources of their clip: one hidden <audio> per sound that is playing
 * now or starts soon, following the master clock like the VideoPool does.
 *
 * The volume is the clip's (keyframes, fades, dissolves, mute) times the
 * sound's own `data-volume` and fades. The browser caps an element's volume
 * at 1, as for any other clip in the preview; the export goes up to the real
 * gain.
 *
 * It also plays the cleaned sound of clips with "Improve voice" (their
 * video element is muted then: web/src/engine/video-pool.ts).
 *
 * The same pool plays the sounds of an open sequence (web/src/ui/sequence.ts),
 * on the composition's clock: `syncSounds` takes the sounds already placed on
 * whatever clock the caller uses.
 */
import { clipSoundGainAt, clipSounds, compositionTimeAt, soundSourceTime, type CompositionSound } from "../../../src/core/composition-audio.js";
import { audioGainAt, sourceTimeAt, type ResolvedClip } from "../../../src/core/timeline.js";
import { volumeAt } from "../../../src/core/animation.js";
import type { VoiceStatus } from "../../../src/server/types.js";
import { duckGainAt, type ClipDuck } from "../../../src/core/ducking.js";

const LOOKAHEAD = 2.0;
const HARD_DRIFT = 0.15;
/** Steps of the rate nudge that corrects small drift (as in the VideoPool). */
const RATE_STEP = 0.005;

interface Slot {
  el: HTMLAudioElement;
  url: string;
  seekingTo: number | null;
}

/**
 * One sound as the pool plays it, on the pool's clock (timeline seconds for
 * the main preview, composition seconds for an open sequence).
 */
export interface PoolSound {
  /** Stable id of the sound (an element is kept while its key stays). */
  key: string;
  url: string;
  sound: CompositionSound;
  /** Span of the clock where it sounds. */
  start: number;
  end: number;
  /** Element volume at clock time t (capped at 1 by the browser). */
  gainAt(t: number): number;
  /** Seconds into the media file at clock time t. */
  sourceTimeAt(t: number): number;
}

export class SoundPool {
  private slots = new Map<string, Slot>();
  private lengths = new Map<string, number>();
  /**
   * The sounds of a clip as last worked out, kept while what they are made
   * from is the same (a resolved clip is never changed): nothing is built per
   * frame for a clip that keeps playing.
   */
  private memo = new WeakMap<ResolvedClip, { voice: VoiceStatus | undefined; duck: Map<string, ClipDuck> | undefined; list: PoolSound[] }>();
  /** An element loaded or landed a seek: whoever drives the pool may want to `sync` again. */
  onChange: (() => void) | null = null;

  constructor(private readonly container: HTMLElement) {}

  /**
   * Keeps the elements of the animation clips' sounds in step with the timeline clock.
   * `clips`: at least the clips playing at t or starting within LOOKAHEAD seconds.
   */
  sync(clips: ResolvedClip[], t: number, playing: boolean, voice?: Record<string, VoiceStatus>, duck?: Map<string, ClipDuck>): void {
    const list: PoolSound[] = [];
    for (const c of clips) {
      if (!c.audible || c.end <= t || c.start - t > LOOKAHEAD) continue;
      const v = voice?.[c.clip.id];
      let m = this.memo.get(c);
      if (!m || m.voice !== v || m.duck !== duck) this.memo.set(c, (m = { voice: v, duck, list: this.soundsOf(c, v, duck) }));
      for (const ps of m.list) list.push(ps);
    }
    this.syncSounds(list, t, playing);
  }

  private soundsOf(c: ResolvedClip, v: VoiceStatus | undefined, duck: Map<string, ClipDuck> | undefined): PoolSound[] {
    const list: PoolSound[] = [];
    if (c.audible && v?.state === "ready" && !c.source.sounds) {
      // "Improve voice": the clip's cleaned sound (the file starts at v.start seconds of the source).
      list.push({
        key: `${c.clip.id}#voice`,
        url: v.url,
        sound: { src: v.url, kind: "audio", start: 0, duration: c.duration, mediaStart: 0, rate: c.speed, loop: false, volume: 1, fadeIn: 0, fadeOut: 0 },
        start: c.start,
        end: c.end,
        gainAt: (x) => {
          const d = duck?.get(c.clip.id);
          return volumeAt(c.clip, x - c.clip.start) * audioGainAt(c, x) * (d ? duckGainAt(d.spans, x, d.settings) : 1);
        },
        sourceTimeAt: (x) => Math.max(0, sourceTimeAt(c, x) - v.start),
      });
      return list;
    }
    if (!c.audible || !c.source.sounds?.length) return list;
    for (const cs of clipSounds(c)) {
      const url = cs.sound.url;
      if (!url) continue;
      const s = cs.sound;
      list.push({
        key: `${c.clip.id}#${cs.index}`,
        url,
        // Media seconds per clock second: the sound's own rate times the clip's speed.
        sound: c.speed !== 1 ? { ...s, rate: s.rate * c.speed } : s,
        start: cs.start,
        end: cs.end,
        gainAt: (x) => clipSoundGainAt(c, s, x),
        sourceTimeAt: (x) => soundSourceTime(s, compositionTimeAt(c, x)),
      });
    }
    return list;
  }

  /** Keeps one element per sound that plays now (or starts soon) in step with clock time t. */
  syncSounds(list: PoolSound[], t: number, playing: boolean): void {
    const wanted = new Set<string>();
    for (const ps of list) {
      const active = t >= ps.start && t < ps.end;
      const upcoming = !active && ps.start > t && ps.start - t <= LOOKAHEAD;
      if (!active && !upcoming) continue;
      wanted.add(ps.key);
      const slot = this.slotFor(ps.key, ps.url);
      const el = slot.el;
      const s = ps.sound;
      if (el.loop !== s.loop) el.loop = s.loop;
      const volume = Math.max(0, Math.min(1, ps.gainAt(Math.max(t, ps.start))));
      if (el.volume !== volume) el.volume = volume;
      const target = ps.sourceTimeAt(active ? t : ps.start);
      if (!active || !playing) {
        if (!el.paused) el.pause();
        this.seek(slot, target);
        continue;
      }
      if (el.paused) {
        this.seek(slot, target);
        if (el.playbackRate !== s.rate) el.playbackRate = s.rate;
        void el.play().catch(() => {
          /* autoplay blocked: nothing to hear until the person interacts */
        });
      } else {
        const drift = el.currentTime - target;
        if (Math.abs(drift) > HARD_DRIFT * s.rate) {
          this.seek(slot, target);
          if (el.playbackRate !== s.rate) el.playbackRate = s.rate;
        } else {
          // In steps: drift of a few ms keeps the exact rate, so the rate is not written on every frame.
          const nudged = s.rate * Math.min(1.05, Math.max(0.95, Math.round((1 - drift * 0.5) / RATE_STEP) * RATE_STEP));
          if (Math.abs(el.playbackRate - nudged) > 1e-9) el.playbackRate = nudged;
        }
      }
    }
    for (const [key, slot] of this.slots) if (!wanted.has(key)) this.release(key, slot);
  }

  /** Length (seconds) of a file this pool has loaded, once the browser knows it. */
  lengthOf(url: string): number | undefined {
    return this.lengths.get(url);
  }

  /** Sounds loaded now (their keys: clip id # sound index in the main preview), for tests and debugging. */
  get keys(): string[] {
    return [...this.slots.keys()];
  }

  destroy(): void {
    for (const [key, slot] of this.slots) this.release(key, slot);
  }

  private slotFor(key: string, url: string): Slot {
    let s = this.slots.get(key);
    if (s && s.url !== url) {
      s.el.src = url;
      s.url = url;
      s.seekingTo = null;
    }
    if (!s) {
      const el = document.createElement("audio");
      el.preload = "auto";
      el.crossOrigin = "anonymous";
      el.dataset.sound = key;
      el.src = url;
      this.container.appendChild(el);
      const slot: Slot = { el, url, seekingTo: null };
      el.addEventListener("seeked", () => {
        slot.seekingTo = null;
        this.onChange?.();
      });
      el.addEventListener("loadedmetadata", () => {
        if (Number.isFinite(el.duration) && el.duration > 0) this.lengths.set(slot.url, el.duration);
        this.onChange?.();
      });
      this.slots.set(key, slot);
      s = slot;
    }
    return s;
  }

  private seek(s: Slot, target: number): void {
    const el = s.el;
    if (s.seekingTo !== null && Math.abs(s.seekingTo - target) < 0.02) return;
    if (s.seekingTo === null && Math.abs(el.currentTime - target) < 0.02 && el.readyState >= 1) return;
    s.seekingTo = target;
    el.currentTime = target;
  }

  private release(key: string, s: Slot): void {
    s.el.pause();
    s.el.removeAttribute("src");
    s.el.load();
    s.el.remove();
    this.slots.delete(key);
  }
}
