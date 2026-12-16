import { describe, expect, it } from "vitest";
import { BackgroundLane, LaneCanceled } from "../src/server/background-lane.js";

describe("background lane", () => {
  it("runs one task at a time, in order, and shares a task with the same key", async () => {
    const lane = new BackgroundLane({ pollMs: 5 });
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a = lane.add("a", "footage", "A", async () => {
      order.push("a:start");
      await gate;
      order.push("a:end");
      return 1;
    });
    const again = lane.add("a", "footage", "A", async () => 99);
    const b = lane.add("b", "visual-log", "B", async () => {
      order.push("b");
      return 2;
    });
    await expect.poll(() => lane.state().running?.key).toBe("a");
    expect(lane.state().queued).toBe(1);
    expect(order).toEqual(["a:start"]);
    release();
    expect(await a).toBe(1);
    expect(await again).toBe(1);
    expect(await b).toBe(2);
    expect(order).toEqual(["a:start", "a:end", "b"]);
    expect(lane.state()).toMatchObject({ running: null, queued: 0, hold: null });
  });

  it("holds at a turn while the person's work runs, on battery or paused, and says why", async () => {
    let busy = true;
    let battery = false;
    const lane = new BackgroundLane({ pollMs: 5, busy: () => busy, onBattery: () => battery });
    let steps = 0;
    const done = lane.add("x", "footage", "X", async (ctx) => {
      for (let i = 0; i < 3; i++) {
        await ctx.turn();
        steps++;
        ctx.progress((i + 1) / 3);
      }
    });
    await expect.poll(() => lane.state().hold).toBe("busy");
    expect(steps).toBe(0);
    busy = false;
    battery = true;
    await expect.poll(() => lane.state().hold).toBe("battery");
    battery = false;
    lane.setPaused(true);
    await expect.poll(() => lane.state().hold).toBe("user");
    const before = steps;
    lane.setPaused(false);
    await done;
    expect(steps).toBe(3);
    expect(before).toBeLessThan(3);
  });

  it("puts a task asked for now in front of what waits, after the one that runs", async () => {
    const lane = new BackgroundLane({ pollMs: 5 });
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a = lane.add("a", "footage", "A", async () => {
      await gate;
      order.push("a");
    });
    const b = lane.add("b", "visual-log", "B", async () => void order.push("b"));
    const c = lane.add("c", "footage", "C", async () => void order.push("c"), { front: true });
    await expect.poll(() => lane.state().running?.key).toBe("a");
    expect(lane.state().queued).toBe(2);
    release();
    await Promise.all([a, b, c]);
    expect(order).toEqual(["a", "c", "b"]);
  });

  it("cancels a queued task and stops a running one at its next turn", async () => {
    const lane = new BackgroundLane({ pollMs: 5 });
    let turns = 0;
    const running = lane.add("run", "footage", "R", async (ctx) => {
      for (;;) {
        await ctx.turn();
        turns++;
        await new Promise((r) => setTimeout(r, 5));
      }
    });
    const queued = lane.add("q", "footage", "Q", async () => 1);
    expect(lane.cancel("q")).toBe(true);
    await expect(queued).rejects.toBeInstanceOf(LaneCanceled);
    await expect.poll(() => turns).toBeGreaterThan(0);
    expect(lane.cancel("run")).toBe(true);
    await expect(running).rejects.toBeInstanceOf(LaneCanceled);
    expect(lane.cancel("nothing")).toBe(false);
  });

  it("puts a task asked for in front before the ones that wait, and moves a waiting one there", async () => {
    const lane = new BackgroundLane({ pollMs: 5 });
    lane.setPaused(true);
    const order: string[] = [];
    const task = (name: string) => async () => void order.push(name);
    // The first is already the lane's task (holding at its first turn); the others wait.
    const all = [lane.add("a", "footage", "A", task("a")), lane.add("b", "footage", "B", task("b")), lane.add("c", "footage", "C", task("c"))];
    all.push(lane.add("d", "visual-log", "D", task("d"), { front: true }));
    // Asked for again in front: the same task, moved; one that is running stays where it is.
    all.push(lane.add("c", "footage", "C", task("never"), { front: true }), lane.add("a", "footage", "A", task("never"), { front: true }));
    expect(lane.state()).toMatchObject({ queued: 3, running: { key: "a" } });
    lane.setPaused(false);
    await Promise.all(all);
    expect(order).toEqual(["a", "c", "d", "b"]);
  });
});

describe("file fingerprint", () => {
  it("follows the content, not the name, and changes when the content does", async () => {
    const { mkdir, writeFile, rename } = await import("node:fs/promises");
    const path = await import("node:path");
    const { fileFingerprint } = await import("../src/server/file-fingerprint.js");
    const { freshDir } = await import("./helpers.js");
    const dir = await freshDir("background-lane");
    await mkdir(dir, { recursive: true });
    const big = Buffer.alloc(5 * (1 << 20), 7);
    const a = path.join(dir, "a.bin");
    await writeFile(a, big);
    const first = await fileFingerprint(a);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    const b = path.join(dir, "moved.bin");
    await rename(a, b);
    expect(await fileFingerprint(b)).toBe(first);
    big[big.length - 10] = 9;
    await writeFile(b, big);
    expect(await fileFingerprint(b)).not.toBe(first);
    const small = path.join(dir, "small.bin");
    await writeFile(small, "abc");
    expect(await fileFingerprint(small)).not.toBe(first);
  });
});
