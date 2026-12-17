/**
 * The preview's video elements following the clock (web/src/engine/video-pool.ts), with
 * scripted elements and a scripted clock: an element whose seeks take longer than the drift
 * the pool tolerates (a busy computer, a slow decoder) must catch the clock in a jump or two
 * and keep a frame on screen, not seek again and again without ever showing one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveTimeline, type ResolvedClip, type SourceInfo } from "../src/core/timeline.js";
import { parseProject } from "../src/schema/project.js";
import { VideoPool } from "../web/src/engine/video-pool.js";

const FPS = 30;
const TICK = 1 / 60;

/** A `<video>` that plays with the scripted clock and takes `latency` seconds to seek. */
class FakeVideo {
  static made: FakeVideo[] = [];
  /** Seconds a seek takes (the clock keeps running meanwhile). */
  static latency = 0;
  paused = true;
  seeking = false;
  readyState = 4;
  playbackRate = 1;
  muted = false;
  volume = 1;
  duration = 60;
  src = "";
  preload = "";
  playsInline = false;
  crossOrigin: string | null = null;
  /** Seeks asked for. */
  seeks = 0;
  /** Frames (ticks) it had no picture to give. */
  blank = 0;
  private at = 0;
  private landing: { to: number; left: number } | null = null;
  private listeners = new Map<string, (() => void)[]>();

  constructor() {
    FakeVideo.made.push(this);
  }
  /** As in the browser: while it seeks, where it is going. */
  get currentTime(): number {
    return this.landing ? this.landing.to : this.at;
  }
  set currentTime(v: number) {
    this.seeks++;
    this.seeking = true;
    this.readyState = 1;
    this.landing = { to: v, left: FakeVideo.latency };
  }
  play(): Promise<void> {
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
      for (const fn of this.listeners.get("seeked") ?? []) fn();
      return;
    }
    if (!this.paused) this.at += dt * this.playbackRate;
  }
}

const sources = new Map<string, SourceInfo>([["v", { kind: "video", duration: 60, width: 720, height: 1280, hasAudio: true }]]);

function clips(speed = 1): ResolvedClip[] {
  const project = parseProject({
    format: { fps: FPS },
    assets: [{ id: "v", type: "video", path: "v.mp4" }],
    tracks: [{ id: "v1" }],
    clips: [{ id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: 40, ...(speed !== 1 ? { speed } : {}) }],
  });
  return resolveTimeline(project, sources).clips;
}

let pool: VideoPool;
let now = 0;

/** Runs the preview loop for `seconds` from timeline time `from`; returns the time it ended at. */
function run(list: ResolvedClip[], from: number, seconds: number, playing = true): number {
  let t = from;
  for (let i = 0; i < Math.round(seconds / TICK); i++) {
    pool.sync(list, t, playing, FPS);
    for (const v of FakeVideo.made) v.advance(TICK);
    now += TICK * 1000;
    if (playing) t += TICK;
  }
  return t;
}

beforeEach(() => {
  FakeVideo.made = [];
  FakeVideo.latency = 0;
  now = 0;
  vi.stubGlobal("document", { createElement: () => new FakeVideo() });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  pool = new VideoPool({ container: { appendChild: () => {} } as unknown as HTMLElement, urlFor: (_c, variant) => `/media/v?variant=${variant}` });
  pool.hqEnabled = false;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("video pool: an element that falls behind the clock", () => {
  it("catches up with a seek that takes longer than the tolerated drift, in a jump or two", () => {
    const list = clips();
    FakeVideo.latency = 0.4;
    let t = run(list, 0, 1, false);
    const el = FakeVideo.made[0]!;
    const before = el.seeks;
    t = run(list, t, 2);
    // The computer stalls the element for half a second (it keeps the same frame).
    el.advance(-0.5 / el.playbackRate);
    el.blank = 0;
    t = run(list, t, 6);
    // Seeking to where the clock is would land 0.4 s late, every time: one seek each 0.4 s, for ever.
    expect(el.seeks - before).toBeLessThanOrEqual(2);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.1);
    // No picture only while those seeks ran.
    expect(el.blank * TICK).toBeLessThan(1);
    // What it learned stays: the next stall is caught in one jump.
    const learned = el.seeks;
    el.advance(-0.5 / el.playbackRate);
    t = run(list, t, 3);
    expect(el.seeks - learned).toBe(1);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.1);
  });

  it("does the same on a clip with speed (source seconds are not timeline seconds)", () => {
    const list = clips(2);
    FakeVideo.latency = 0.3;
    let t = run(list, 0, 1, false);
    const el = FakeVideo.made[0]!;
    const before = el.seeks;
    t = run(list, t, 1);
    el.advance(-1 / el.playbackRate);
    t = run(list, t, 6);
    expect(el.seeks - before).toBeLessThanOrEqual(2);
    expect(Math.abs(el.currentTime - 2 * t) / 2).toBeLessThan(0.1);
  });

  it("starts from the frame it rests on without seeking again", () => {
    const list = clips();
    let t = run(list, 5, 1, false);
    const el = FakeVideo.made[0]!;
    expect(el.seeks).toBe(1);
    t = run(list, t, 2);
    expect(el.seeks).toBe(1);
    expect(el.paused).toBe(false);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.05);
  });

  it("goes at once to where the person jumped, even with a seek on its way", () => {
    const list = clips();
    FakeVideo.latency = 0.4;
    let t = run(list, 0, 1, false);
    const el = FakeVideo.made[0]!;
    t = run(list, t, 1);
    el.advance(-0.5);
    // One tick: the catch-up seek starts. Then the person clicks 20 s ahead.
    t = run(list, t, TICK);
    expect(el.seeking).toBe(true);
    const asked = el.seeks;
    t = run(list, 20, TICK);
    expect(el.seeks).toBe(asked + 1);
    t = run(list, t, 4);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.1);
  });

  it("an HQ original without a picture gives way to the proxy (a rested preview never shows a kept frame)", () => {
    const list = clips();
    pool.hqEnabled = true;
    // Resting: after a moment the original is loaded at the same instant and shown.
    run(list, 5, 1, false);
    const [proxy, original] = FakeVideo.made as [FakeVideo, FakeVideo];
    expect(FakeVideo.made.length).toBe(2);
    expect(pool.frameFor("c1")).toBe(original);
    expect(pool.settled(list, 5, FPS)).toBe(true);
    original.readyState = 1;
    expect(pool.frameFor("c1")).toBe(proxy);
    expect(proxy.readyState).toBe(4);
  });

  it("keeps giving the element while it has no picture, so the last frame drawn stays", () => {
    const list = clips();
    FakeVideo.latency = 0.4;
    const t = run(list, 0, 1, false);
    const el = FakeVideo.made[0]!;
    run(list, t, 1);
    el.advance(-0.5);
    run(list, t + 1, TICK);
    expect(el.readyState).toBe(1);
    expect(pool.frameFor("c1")).toBe(el);
  });
});
