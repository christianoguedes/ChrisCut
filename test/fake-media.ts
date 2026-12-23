/**
 * A scripted `<video>`/`<audio>` for the tests of the preview's pools (test/video-pool.test.ts,
 * test/sound-pool.test.ts): it plays with a scripted clock, takes `latency` seconds to seek,
 * and, like an element with sound on a slow sound output (a Bluetooth headset), stays on the
 * same position for a while after a seek landed or `play()` was called.
 */
export class FakeMedia {
  static made: FakeMedia[] = [];
  /** Seconds a seek takes (`seeking` is true and there is no picture meanwhile). */
  static latency = 0;
  /** Seconds an element with sound stays frozen after a seek landed, `seeking` already false. */
  static resumeDelay = 0;
  /** Seconds an element with sound stays frozen after `play()`. */
  static startDelay = 0;
  /** `play()` is refused (no gesture from the person). */
  static refused = false;

  static reset(): void {
    FakeMedia.made = [];
    FakeMedia.latency = 0;
    FakeMedia.resumeDelay = 0;
    FakeMedia.startDelay = 0;
    FakeMedia.refused = false;
  }

  paused = true;
  seeking = false;
  readyState = 4;
  muted = false;
  volume = 1;
  loop = false;
  duration = 60;
  src = "";
  preload = "";
  playsInline = false;
  crossOrigin: string | null = null;
  dataset: Record<string, string> = {};
  /** Seeks asked for. */
  seeks = 0;
  /** Times the rate was written. */
  rateWrites = 0;
  /** The highest rate ever written. */
  maxRate = 0;
  /** Frames (ticks) it had no picture to give. */
  blank = 0;
  private rate = 1;
  private at = 0;
  private frozen = 0;
  private landing: { to: number; left: number } | null = null;
  private listeners = new Map<string, (() => void)[]>();

  constructor() {
    FakeMedia.made.push(this);
  }
  get playbackRate(): number {
    return this.rate;
  }
  /** As Chromium: a rate out of its range throws. */
  set playbackRate(v: number) {
    if (v > 16 || v < 0.0625) throw Object.assign(new Error(`playbackRate ${v} is out of range`), { name: "NotSupportedError" });
    this.rateWrites++;
    this.maxRate = Math.max(this.maxRate, v);
    this.rate = v;
  }
  /** As in the browser: while it seeks, where it is going. */
  get currentTime(): number {
    return this.landing ? this.landing.to : this.at;
  }
  set currentTime(v: number) {
    this.seeks++;
    this.seeking = true;
    this.readyState = 1;
    this.landing = { to: v, left: FakeMedia.latency };
  }
  play(): Promise<void> {
    if (FakeMedia.refused) return Promise.reject(Object.assign(new Error("refused"), { name: "NotAllowedError" }));
    if (this.paused && !this.muted) this.frozen = FakeMedia.startDelay;
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  addEventListener(ev: string, fn: () => void): void {
    this.listeners.set(ev, [...(this.listeners.get(ev) ?? []), fn]);
  }
  removeAttribute(): void {}
  load(): void {}
  remove(): void {}

  /** The computer stalls the element: it falls `seconds` behind. */
  stall(seconds: number): void {
    this.at -= seconds;
  }

  /** The clock moved `dt` seconds. */
  advance(dt: number): void {
    if (this.landing) {
      this.landing.left -= dt;
      if (this.landing.left > 1e-9) {
        this.blank++;
        return;
      }
      this.at = this.landing.to;
      this.landing = null;
      this.seeking = false;
      this.readyState = 4;
      if (!this.muted && !this.paused && FakeMedia.resumeDelay > 0) {
        // The position moves a little as the seek lands, then waits for the sound output.
        this.at += 0.02;
        this.frozen = FakeMedia.resumeDelay;
      }
      for (const fn of this.listeners.get("seeked") ?? []) fn();
      return;
    }
    if (this.paused) return;
    if (this.frozen > 1e-9) {
      this.frozen -= dt;
      return;
    }
    this.at += dt * this.rate;
  }
}
