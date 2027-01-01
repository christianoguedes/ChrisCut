/**
 * The preview's video elements following the clock (web/src/engine/video-pool.ts and
 * follow.ts), with scripted elements and a scripted clock: an element whose seeks take longer
 * than the drift the pool tolerates (a busy computer, a slow decoder), or that takes long to
 * run again after them (sound on a Bluetooth output), must catch the clock in a jump or two
 * and keep a frame on screen, not seek again and again without ever showing one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveTimeline, type ResolvedClip, type SourceInfo } from "../src/core/timeline.js";
import { parseProject } from "../src/schema/project.js";
import { Leads, StartGate } from "../web/src/engine/follow.js";
import { VideoPool } from "../web/src/engine/video-pool.js";
import { FakeMedia as FakeVideo } from "./fake-media.js";

const FPS = 30;
const TICK = 1 / 60;

const sources = new Map<string, SourceInfo>([
  ["v", { kind: "video", duration: 60, width: 720, height: 1280, hasAudio: true }],
  ["silent", { kind: "video", duration: 60, width: 720, height: 1280, hasAudio: false }],
]);

function timeline(list: Record<string, unknown>[]): ResolvedClip[] {
  const project = parseProject({
    format: { fps: FPS },
    assets: [
      { id: "v", type: "video", path: "v.mp4" },
      { id: "silent", type: "video", path: "silent.mp4" },
    ],
    tracks: [{ id: "v1" }, { id: "v2" }],
    clips: list,
  });
  return resolveTimeline(project, sources).clips;
}

const clips = (speed = 1): ResolvedClip[] => timeline([{ id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: 40, ...(speed !== 1 ? { speed } : {}) }]);

let pool: VideoPool;
let now = 0;

/** Runs the preview loop for `seconds` of wall time from timeline time `from`, at the preview speed `rate`; returns the time it ended at. */
function run(list: ResolvedClip[], from: number, seconds: number, playing = true, rate = 1): number {
  let t = from;
  for (let i = 0; i < Math.round(seconds / TICK); i++) {
    pool.sync(list, t, playing, FPS, undefined, undefined, undefined, undefined, undefined, rate);
    for (const v of FakeVideo.made) v.advance(TICK);
    now += TICK * 1000;
    if (playing) t += TICK * rate;
  }
  return t;
}

/**
 * Play pressed at `from`, as the engine does it: the clock is held until the gate lets it go.
 * Returns the time it ended at and how long the clock was held.
 */
function press(list: ResolvedClip[], from: number, seconds: number, rate = 1): { t: number; held: number } {
  const gate = new StartGate();
  gate.hold(now);
  let held = true;
  let waited = 0;
  let t = from;
  for (let i = 0; i < Math.round(seconds / TICK); i++) {
    const g = held ? gate.open() : undefined;
    pool.sync(list, t, true, FPS, undefined, undefined, undefined, g, undefined, rate);
    const ahead = g ? g.settle(now) : null;
    if (ahead !== null) {
      held = false;
      t += ahead * rate;
    }
    for (const v of FakeVideo.made) v.advance(TICK);
    now += TICK * 1000;
    if (held) waited += TICK;
    else t += TICK * rate;
  }
  return { t, held: waited };
}

beforeEach(() => {
  FakeVideo.reset();
  now = 0;
  vi.stubGlobal("document", { createElement: () => new FakeVideo() });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  pool = new VideoPool({ container: { appendChild: () => {} } as unknown as HTMLElement, urlFor: (c, variant) => `/media/${c.asset.id}?variant=${variant}`, leads: new Leads() });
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
    el.stall(0.5);
    el.blank = 0;
    t = run(list, t, 6);
    // Seeking to where the clock is would land 0.4 s late, every time: one seek each 0.4 s, for ever.
    expect(el.seeks - before).toBeLessThanOrEqual(2);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.1);
    // No picture only while those seeks ran.
    expect(el.blank * TICK).toBeLessThan(1);
    // What it learned stays: the next stall is caught in one jump.
    const learned = el.seeks;
    el.stall(0.5);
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
    el.stall(1);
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
    el.stall(0.5);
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
    el.stall(0.5);
    run(list, t + 1, TICK);
    expect(el.readyState).toBe(1);
    expect(pool.frameFor("c1")).toBe(el);
  });
});

describe("video pool: an element with sound on a slow sound output", () => {
  // What a Mac with a Bluetooth headset does: the seek is done in 50 ms, the position then
  // stays where it landed for 0.3 s more (0.8 s after play()) while the sound output starts.
  beforeEach(() => {
    FakeVideo.latency = 0.05;
    FakeVideo.resumeDelay = 0.3;
    FakeVideo.startDelay = 0.8;
  });

  it("is left alone until it runs again: a jump or two catch the clock, then one", () => {
    const list = clips();
    let t = run(list, 0, 1, false);
    const el = FakeVideo.made[0]!;
    const rested = el.seeks;
    // Started without the hold of Play (as at a cut): 0.8 s late, then it learns.
    t = run(list, t, 6);
    // Judged while frozen it would be seeked every 0.2 s, for ever: 30 seeks here.
    expect(el.seeks - rested).toBeLessThanOrEqual(2);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.05);
    const learned = el.seeks;
    el.stall(0.5);
    t = run(list, t, 3);
    expect(el.seeks - learned).toBe(1);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.05);
  });

  it("does the same on a clip with speed", () => {
    const list = clips(2);
    let t = run(list, 0, 1, false);
    const el = FakeVideo.made[0]!;
    const rested = el.seeks;
    t = run(list, t, 6);
    expect(el.seeks - rested).toBeLessThanOrEqual(2);
    expect(Math.abs(el.currentTime - 2 * t) / 2).toBeLessThan(0.05);
  });

  it("the next clip uses what the first one learned (one jump after its cut)", () => {
    const list = timeline([
      { id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: 4 },
      { id: "c2", asset: "v", track: "v1", start: 4, in: 10, out: 30 },
    ]);
    let t = run(list, 0, 1, false);
    t = run(list, t, 3.5);
    const second = FakeVideo.made[1]!;
    // Waiting at its `in`, paused.
    expect(second.seeks).toBe(1);
    expect(second.paused).toBe(true);
    t = run(list, t, 3);
    // It starts 0.8 s late and catches the clock with one seek aimed by the first clip's lead.
    expect(second.seeks).toBe(2);
    expect(Math.abs(second.currentTime - (10 + t - 4))).toBeLessThan(0.05);
  });

  it("a silent element keeps its own lead (it runs again at once)", () => {
    const list = timeline([
      { id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: 40 },
      { id: "c2", asset: "silent", track: "v2", start: 0, in: 0, out: 40 },
    ]);
    let t = run(list, 0, 1, false);
    const [loud, silent] = FakeVideo.made as [FakeVideo, FakeVideo];
    expect(silent.muted).toBe(true);
    t = run(list, t, 4);
    const before = silent.seeks;
    silent.stall(0.5);
    t = run(list, t, 2);
    // One seek, landing 0.05 s late at most the first time: never the 0.35 s the loud one needs.
    expect(silent.seeks - before).toBeLessThanOrEqual(2);
    expect(Math.abs(silent.currentTime - t)).toBeLessThan(0.05);
    expect(Math.abs(loud.currentTime - t)).toBeLessThan(0.05);
  });

  it("at Play the clock waits for it: nothing starts late, nothing seeks", () => {
    const list = timeline([
      { id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: 40 },
      { id: "c2", asset: "silent", track: "v2", start: 0, in: 0, out: 40 },
    ]);
    run(list, 5, 1, false);
    const [loud, silent] = FakeVideo.made as [FakeVideo, FakeVideo];
    const rested = [loud.seeks, silent.seeks];
    const { t, held } = press(list, 5, 4);
    // Held while the sound output started, and a moment more to see the element run.
    expect(held).toBeGreaterThan(0.8);
    expect(held).toBeLessThan(1);
    expect([loud.seeks, silent.seeks]).toEqual(rested);
    expect(Math.abs(loud.currentTime - t)).toBeLessThan(0.03);
    expect(Math.abs(silent.currentTime - t)).toBeLessThan(0.03);
  });

  it("the person moving the playhead while the clock is held starts it again from there", () => {
    const list = clips();
    run(list, 5, 1, false);
    const el = FakeVideo.made[0]!;
    press(list, 5, 0.4);
    expect(el.paused).toBe(false);
    const { t } = press(list, 20, 4);
    expect(el.seeks).toBe(2);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.03);
  });
});

describe("video pool: the clock at Play", () => {
  it("does not wait when nothing has sound, nor for an element the browser refuses to play", async () => {
    const silent = timeline([{ id: "c2", asset: "silent", track: "v2", start: 0, in: 0, out: 40 }]);
    run(silent, 5, 1, false);
    expect(press(silent, 5, 1).held).toBe(0);

    FakeVideo.refused = true;
    const list = clips();
    run(list, 5, 1, false);
    // The refusal comes after the frame that asked.
    press(list, 5, TICK);
    await Promise.resolve();
    expect(press(list, 5, 1).held).toBe(0);
  });

  it("gives up on an element that never runs", () => {
    FakeVideo.startDelay = 60;
    const list = clips();
    run(list, 5, 1, false);
    const { held } = press(list, 5, 3);
    expect(held).toBeGreaterThan(1);
    expect(held).toBeLessThan(2);
  });
});

describe("video pool: the rate of an element with sound", () => {
  it("is not touched while the drift is too small to see or hear", () => {
    const list = clips();
    let t = run(list, 5, 1, false);
    const el = FakeVideo.made[0]!;
    t = run(list, t, 1);
    const writes = el.rateWrites;
    el.stall(0.02);
    t = run(list, t, 5);
    expect(el.rateWrites).toBe(writes);
    expect(el.playbackRate).toBe(1);
  });

  it("is nudged for a bigger one, in steps, and goes back to exactly 1", () => {
    const list = clips();
    let t = run(list, 5, 1, false);
    const el = FakeVideo.made[0]!;
    t = run(list, t, 1);
    const writes = el.rateWrites;
    const seeks = el.seeks;
    el.stall(0.1);
    t = run(list, t, 2 * TICK);
    expect(el.playbackRate).toBe(1.05);
    t = run(list, t, 12);
    expect(el.seeks).toBe(seeks);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.011);
    expect(el.playbackRate).toBe(1);
    // 720 frames went by: the rate was written a handful of times, not on each.
    expect(el.rateWrites - writes).toBeLessThan(15);
  });
});

describe("video pool: the preview's speed", () => {
  it("V1: an element with sound plays at the preview's speed, in step, without seeking", () => {
    const list = clips();
    let t = run(list, 0, 1, false);
    const el = FakeVideo.made[0]!;
    const rested = el.seeks;
    t = run(list, t, 3, true, 4);
    expect(el.playbackRate).toBeGreaterThan(3.8);
    expect(el.playbackRate).toBeLessThan(4.2);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.4);
    expect(el.seeks - rested).toBeLessThanOrEqual(1);
  });

  it("V2: changing the speed while playing costs no seek, and 1× is exactly 1 again", () => {
    const list = clips();
    let t = run(list, 0, 1, false);
    const el = FakeVideo.made[0]!;
    t = run(list, t, 2);
    const seeks = el.seeks;
    t = run(list, t, 2, true, 2.5);
    expect(el.seeks).toBe(seeks);
    t = run(list, t, 2);
    expect(el.seeks).toBe(seeks);
    expect(el.playbackRate).toBe(1);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.1);
  });

  it("V3: at 1× nothing is written or seeked that was not without a speed", () => {
    const list = clips();
    const play = (sync: (t: number, playing: boolean) => void): [number, number] => {
      const first = FakeVideo.made.length;
      let t = 0;
      for (let i = 0; i < 5 / TICK; i++) {
        const playing = i * TICK > 1;
        sync(t, playing);
        const el = FakeVideo.made[first]!;
        if (Math.abs(i * TICK - 3) < TICK / 2) el.stall(0.5);
        el.advance(TICK);
        now += TICK * 1000;
        if (playing) t += TICK;
      }
      const el = FakeVideo.made[first]!;
      return [el.seeks, el.rateWrites];
    };
    const without = play((t, playing) => pool.sync(list, t, playing, FPS));
    pool = new VideoPool({ container: { appendChild: () => {} } as unknown as HTMLElement, urlFor: () => "/proxy", leads: new Leads() });
    pool.hqEnabled = false;
    const at1 = play((t, playing) => pool.sync(list, t, playing, FPS, undefined, undefined, undefined, undefined, undefined, 1));
    expect(at1).toEqual(without);
  });

  it("V4: too fast for an element (clip speed × preview speed): silent, shown by seeking to each frame", () => {
    const list = clips(4);
    let t = run(list, 0, 0.5, false);
    const el = FakeVideo.made[0]!;
    t = run(list, t, 2, true, 4);
    expect(el.paused).toBe(true);
    expect(el.muted).toBe(true);
    expect(el.maxRate).toBeLessThanOrEqual(12);
    // `t` is one tick past the last one asked for.
    expect(Math.abs(el.currentTime - 4 * (t - 4 * TICK))).toBeLessThan(1 / FPS);
    // Slower again: it plays, with its sound.
    t = run(list, t, 1, true, 2);
    expect(el.paused).toBe(false);
    expect(el.muted).toBe(false);
  });

  it("V4b: the plain copy under a clip without its background never goes over the limit either", () => {
    const list = timeline([{ id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: 40, speed: 5, cutout: {}, backdrop: {} }]);
    const cut = { c1: { state: "ready", url: "/cut", start: 0 } } as unknown as Parameters<VideoPool["sync"]>[6];
    let t = 0;
    for (let i = 0; i < 60; i++) {
      pool.sync(list, t, true, FPS, undefined, undefined, cut, undefined, undefined, 4);
      for (const v of FakeVideo.made) v.advance(TICK);
      now += TICK * 1000;
      t += TICK * 4;
    }
    expect(FakeVideo.made.length).toBe(2);
    for (const v of FakeVideo.made) {
      expect(v.paused).toBe(true);
      expect(v.maxRate).toBeLessThanOrEqual(12);
    }
  });

  it("V5: an upcoming clip is loaded the same wall time ahead", () => {
    const list = timeline([{ id: "c1", asset: "v", track: "v1", start: 10, in: 0, out: 5 }]);
    pool.sync(list, 4, true, FPS, undefined, undefined, undefined, undefined, undefined, 1);
    expect(FakeVideo.made.length).toBe(0);
    pool.sync(list, 4, true, FPS, undefined, undefined, undefined, undefined, undefined, 4);
    expect(FakeVideo.made.length).toBe(1);
  });

  it("V6: Play with a speed: the clock waits for the sound, then nothing seeks", () => {
    FakeVideo.startDelay = 0.8;
    const list = clips();
    run(list, 0, 1, false);
    const el = FakeVideo.made[0]!;
    const rested = el.seeks;
    const { t, held } = press(list, 0, 2, 2);
    expect(held).toBeGreaterThan(0.8);
    expect(held).toBeLessThan(1.2);
    expect(el.playbackRate).toBeGreaterThan(1.9);
    expect(el.playbackRate).toBeLessThan(2.1);
    expect(el.seeks).toBe(rested);
    expect(Math.abs(el.currentTime - t)).toBeLessThan(0.1);
  });
});

describe("video pool: a clip played in reverse", () => {
  // Source 5..25 s played from the top down: timeline t shows source 25 − t.
  const list = () => timeline([{ id: "c1", asset: "v", track: "v1", start: 0, in: 5, out: 25, reverse: true }]);
  const sync = (t: number, reversed: Parameters<VideoPool["sync"]>[8], playing = false) => {
    for (let i = 0; i < 30; i++) {
      pool.sync(list(), t, playing, FPS, undefined, undefined, undefined, undefined, reversed, 1);
      for (const v of FakeVideo.made) v.advance(TICK);
      now += TICK * 1000;
    }
    return FakeVideo.made[0]!;
  };

  it("R1: with no copy yet the proxy is shown frame by frame, silent; the copy plays once it is there", () => {
    const el = sync(3, { c1: { state: "working", progress: 0.2 } }, true);
    expect(el.src).toBe("/media/v?variant=proxy");
    expect(el.paused).toBe(true);
    expect(el.muted).toBe(true);
    expect(Math.abs(el.currentTime - 22)).toBeLessThan(1 / FPS);
    // The copy holds 0..40 s last first: source p is at 40 − p.
    sync(3, { c1: { state: "ready", url: "/reversed/v_0_1199.mp4", mirror: 40, from: 0, to: 40 } });
    expect(el.src).toBe("/reversed/v_0_1199.mp4");
    expect(Math.abs(el.currentTime - 18)).toBeLessThan(1 / FPS);
    expect(el.muted).toBe(false);
  });

  it("R2: a copy of a stretch plays what it covers; past it (the clip was widened) the proxy is shown, and the wider copy takes over", () => {
    // The copy holds source 10..20 s (the clip played 11..19 before it was widened to 5..25).
    const part = { c1: { state: "ready" as const, url: "/reversed/v_300_599.mp4", mirror: 20, from: 10, to: 20, more: 0.4 } };
    const el = sync(8, part);
    expect(el.src).toBe("/reversed/v_300_599.mp4");
    expect(Math.abs(el.currentTime - 3)).toBeLessThan(1 / FPS);
    // Source 23 s is not in it: the proxy, at that frame, silent.
    sync(2, part);
    expect(el.src).toBe("/media/v?variant=proxy");
    expect(Math.abs(el.currentTime - 23)).toBeLessThan(1 / FPS);
    expect(el.muted).toBe(true);
    // The wider copy is ready: the same moment from it.
    sync(2, { c1: { state: "ready", url: "/reversed/v_0_1199.mp4", mirror: 40, from: 0, to: 40 } });
    expect(el.src).toBe("/reversed/v_0_1199.mp4");
    expect(Math.abs(el.currentTime - 17)).toBeLessThan(1 / FPS);
    expect(el.muted).toBe(false);
    expect(FakeVideo.made).toHaveLength(1);
  });
});
