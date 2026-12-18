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
import { audioGainAt, PREVIEW_SEAM_FADE, sourceTimeAt, type ResolvedClip } from "../../../src/core/timeline.js";
import { volumeAt } from "../../../src/core/animation.js";
import type { VoiceStatus } from "../../../src/server/types.js";
import { duckGainAt, type ClipDuck } from "../../../src/core/ducking.js";

const LOOKAHEAD = 2.0;
const HARD_DRIFT = 0.15;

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

  constructor(private readonly container: HTMLElement) {}

  /** Keeps the elements of the animation clips' sounds in step with the timeline clock. Call once per animation frame. */
  sync(clips: ResolvedClip[], t: number, playing: boolean, voice?: Record<string, VoiceStatus>, duck?: Map<string, ClipDuck>): void {
    const list: PoolSound[] = [];
    for (const c of clips) {
      const v = voice?.[c.clip.id];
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
            return volumeAt(c.clip, x - c.clip.start) * audioGainAt(c, x, PREVIEW_SEAM_FADE) * (d ? duckGainAt(d.spans, x, d.settings) : 1);
          },
          sourceTimeAt: (x) => Math.max(0, sourceTimeAt(c, x) - v.start),
        });
        continue;
      }
      if (!c.audible || !c.source.sounds?.length) continue;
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
          gainAt: (x) => clipSoundGainAt(c, s, x, PREVIEW_SEAM_FADE),
          sourceTimeAt: (x) => soundSourceTime(s, compositionTimeAt(c, x)),
        });
      }
    }
    this.syncSounds(list, t, playing);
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
      el.loop = s.loop;
      el.volume = Math.max(0, Math.min(1, ps.gainAt(Math.max(t, ps.start))));
      const target = ps.sourceTimeAt(active ? t : ps.start);
      if (!active || !playing) {
        if (!el.paused) el.pause();
        this.seek(slot, target);
        continue;
      }
      if (el.paused) {
        this.seek(slot, target);
        el.playbackRate = s.rate;
        void el.play().catch(() => {
          /* autoplay blocked: nothing to hear until the person interacts */
        });
      } else {
        const drift = el.currentTime - target;
        if (Math.abs(drift) > HARD_DRIFT * s.rate) {
          this.seek(slot, target);
          el.playbackRate = s.rate;
        } else {
          el.playbackRate = s.rate * Math.min(1.05, Math.max(0.95, 1 - drift * 0.5));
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
      el.addEventListener("seeked", () => (slot.seekingTo = null));
      el.addEventListener("loadedmetadata", () => {
        if (Number.isFinite(el.duration) && el.duration > 0) this.lengths.set(slot.url, el.duration);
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
