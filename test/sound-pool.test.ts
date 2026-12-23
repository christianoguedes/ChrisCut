/**
 * The preview's sounds following the clock (web/src/engine/sound-pool.ts over follow.ts), with
 * scripted elements and a scripted clock: a sound that takes long to run again after a seek
 * (a Bluetooth output) catches the clock in a jump or two instead of being seeked for ever,
 * and its rate is left alone while it is in step.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompositionSound } from "../src/core/composition-audio.js";
import { Leads, StartGate } from "../web/src/engine/follow.js";
import { SoundPool, type PoolSound } from "../web/src/engine/sound-pool.js";
import { FakeMedia } from "./fake-media.js";

const TICK = 1 / 60;

/** A sound of `duration` seconds that starts at clock time `start`, `rate` media seconds per clock second. */
function sound(key: string, start: number, duration: number, rate = 1): PoolSound {
  const s: CompositionSound = { src: `${key}.mp3`, kind: "audio", start: 0, duration, mediaStart: 0, rate, loop: false, volume: 1, fadeIn: 0, fadeOut: 0 };
  return { key, url: `/${key}.mp3`, sound: s, start, end: start + duration, gainAt: () => 1, sourceTimeAt: (t) => Math.max(0, t - start) * rate };
}

let pool: SoundPool;
let now = 0;

function run(list: PoolSound[], from: number, seconds: number, playing = true, rate?: number): number {
  let t = from;
  for (let i = 0; i < Math.round(seconds / TICK); i++) {
    if (rate === undefined) pool.syncSounds(list, t, playing);
    else pool.syncSounds(list, t, playing, undefined, rate);
    for (const m of FakeMedia.made) m.advance(TICK);
    now += TICK * 1000;
    if (playing) t += TICK * (rate ?? 1);
  }
  return t;
}

beforeEach(() => {
  FakeMedia.reset();
  now = 0;
  vi.stubGlobal("document", { createElement: () => new FakeMedia() });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  pool = new SoundPool({ appendChild: () => {} } as unknown as HTMLElement, new Leads());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sound pool: a sound on a slow sound output", () => {
  beforeEach(() => {
    FakeMedia.latency = 0.05;
    FakeMedia.resumeDelay = 0.3;
    FakeMedia.startDelay = 0.8;
  });

  it("catches the clock in a jump or two, then in one", () => {
    const list = [sound("a", 0, 40)];
    let t = run(list, 0, 1, false);
    const el = FakeMedia.made[0]!;
    const rested = el.seeks;
    t = run(list, t, 6);
    expect(el.seeks - rested).toBeLessThanOrEqual(2);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.05);
    const learned = el.seeks;
    el.stall(0.5);
    t = run(list, t, 3);
    expect(el.seeks - learned).toBe(1);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.05);
  });

  it("does the same at another rate, and the next sound uses what was learned", () => {
    const list = [sound("a", 0, 5, 2), sound("b", 5, 30)];
    let t = run(list, 0, 1, false);
    t = run(list, t, 4.5);
    const [a, b] = FakeMedia.made as [FakeMedia, FakeMedia];
    expect(a.seeks).toBeLessThanOrEqual(3);
    expect(Math.abs(a.currentTime - 2 * t) / 2).toBeLessThan(0.05);
    const rested = b.seeks;
    t = run(list, t, 3);
    expect(b.seeks - rested).toBe(1);
    expect(Math.abs(b.currentTime - (t - 5))).toBeLessThan(0.05);
  });

  it("at Play the clock waits for it", () => {
    const list = [sound("a", 0, 40)];
    run(list, 5, 1, false);
    const el = FakeMedia.made[0]!;
    const rested = el.seeks;
    const gate = new StartGate();
    gate.hold(now);
    let t = 5;
    let held = 0;
    for (;;) {
      pool.syncSounds(list, t, true, gate.open());
      const ahead = gate.settle(now);
      for (const m of FakeMedia.made) m.advance(TICK);
      now += TICK * 1000;
      if (ahead !== null) {
        t += ahead + TICK;
        break;
      }
      held += TICK;
    }
    t = run(list, t, 3);
    expect(held).toBeGreaterThan(0.8);
    expect(el.seeks).toBe(rested);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.03);
  });
});

describe("sound pool: the rate", () => {
  it("is written when the sound starts and left alone while it is in step", () => {
    const list = [sound("a", 0, 40)];
    let t = run(list, 5, 1, false);
    const el = FakeMedia.made[0]!;
    t = run(list, t, 1);
    const writes = el.rateWrites;
    el.stall(0.02);
    run(list, t, 5);
    expect(el.rateWrites).toBe(writes);
    expect(el.playbackRate).toBe(1);
  });
});

describe("sound pool: the preview's speed", () => {
  it("S1: a sound follows at the preview's speed without seeking", () => {
    const list = [sound("a", 0, 40)];
    let t = run(list, 5, 1, false);
    const el = FakeMedia.made[0]!;
    const rested = el.seeks;
    t = run(list, t, 4, true, 2);
    expect(Math.abs(el.playbackRate - 2)).toBeLessThanOrEqual(0.1);
    expect(el.seeks).toBe(rested);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.1);
  });

  it("S2: one too fast to sound is kept silent near its place", () => {
    const list = [sound("a", 0, 15, 4)];
    let t = run(list, 0, 0.5, false);
    const el = FakeMedia.made[0]!;
    t = run(list, t, 2, true, 4);
    expect(el.paused).toBe(true);
    expect(el.maxRate).toBeLessThanOrEqual(12);
    expect(Math.abs(el.currentTime - 4 * t)).toBeLessThan(1.5);
  });

  it("S3: without a speed (the sequence editor) it is as at 1×", () => {
    const play = (rate?: number): [number, number, number] => {
      pool = new SoundPool({ appendChild: () => {} } as unknown as HTMLElement, new Leads());
      const list = [sound("a", 0, 40)];
      const el = () => FakeMedia.made.at(-1)!;
      let t = run(list, 5, 1, false, rate);
      t = run(list, t, 2, true, rate);
      el().stall(0.4);
      run(list, t, 2, true, rate);
      return [el().seeks, el().rateWrites, el().playbackRate];
    };
    expect(play()).toEqual(play(1));
  });
});
