import { describe, expect, it, vi } from "vitest";
import { JobQueue, timeLeft, type Job } from "../src/server/jobs.js";

describe("the time a job still takes", () => {
  const marks = (list: [number, number][]) => list.map(([s, f]) => ({ at: s * 1000, f }));

  it("nothing is said in the first seconds, with one mark only, nor at the end", () => {
    expect(timeLeft(marks([[0, 0]]), 30_000)).toBeUndefined();
    expect(timeLeft(marks([[0, 0], [1, 0.02], [2, 0.04]]), 2000)).toBeUndefined();
    expect(timeLeft(marks([[0, 0], [10, 1]]), 10_000)).toBeUndefined();
  });

  it("a steady pace: what is left at that pace", () => {
    // 1% a second: at 20% there are 80 s to go.
    const steady = marks(Array.from({ length: 21 }, (_, s) => [s, s / 100] as [number, number]));
    expect(timeLeft(steady, 20_000)).toBe(80);
  });

  it("only the last 45 seconds count: a slower stage shows soon", () => {
    // Fast to 50% in 50 s, then 0.1% a second for 60 s: the pace is the slow one's.
    const list: [number, number][] = [];
    for (let s = 0; s <= 50; s++) list.push([s, s / 100]);
    for (let s = 51; s <= 110; s++) list.push([s, 0.5 + (s - 50) / 1000]);
    const left = timeLeft(marks(list), 110_000)!;
    expect(left).toBeGreaterThan(400);
    expect(left).toBeLessThan(460);
  });

  it("progress in rare steps (one every minute): the pace of the last step", () => {
    // 4% a minute: at 12% there are 22 minutes to go.
    expect(timeLeft(marks([[0, 0], [60, 0.04], [120, 0.08], [180, 0.12]]), 180_000)).toBe(22 * 60);
  });

  /** Runs a job on a clock the test moves; gives every state told while it ran and the last one. */
  const run = async (task: (progress: (f: number, stage?: string) => void, wait: (ms: number) => Promise<unknown>) => Promise<void>) => {
    vi.useFakeTimers();
    try {
      const q = new JobQueue(1);
      const seen: Job[] = [];
      const ended = new Promise<Job>((done) =>
        q.on("job", (j: Job) => {
          if (j.status === "running") seen.push({ ...j });
          else if (j.status !== "queued") done({ ...j });
        }),
      );
      q.add("transcribe", "talk", ({ progress }) => task(progress, (ms) => vi.advanceTimersByTimeAsync(ms)));
      return { seen, last: await ended };
    } finally {
      vi.useRealTimers();
    }
  };

  it("progress written in bursts (a stretch's words together, a minute apart): each burst is one step, at where it ended", async () => {
    const { seen, last } = await run(async (progress, wait) => {
      // Every minute, 4% in ten quick steps.
      for (let step = 0; step < 5; step++) {
        await wait(60_000);
        for (let i = 1; i <= 10; i++) {
          await wait(10);
          progress(step * 0.04 + i * 0.004);
        }
      }
      await wait(2000);
    });
    const lefts = seen.map((j) => j.left).filter((x): x is number => x !== undefined);
    // 4% a minute: never the hours a burst's first word would give (its 0.4% after a whole minute).
    expect(lefts.length).toBeGreaterThan(0);
    for (const left of lefts) expect(left).toBeLessThan(26 * 60);
    expect(lefts[lefts.length - 1]).toBeGreaterThan(19 * 60);
    expect(lefts[lefts.length - 1]).toBeLessThan(21 * 60);
    // What is told last is where the burst ended, not its first word.
    expect(seen[seen.length - 1]!.progress).toBeCloseTo(0.2, 5);
    expect(last.status).toBe("done");
    expect(last.left).toBeUndefined();
  });

  it("the queue starts the count again at a new stage, tells that stage at once, and takes the time away at the end", async () => {
    const { seen, last } = await run(async (progress, wait) => {
      // A quick first stage (10% in two seconds), then 1% a second.
      await wait(1000);
      progress(0.05, "sound");
      await wait(1000);
      progress(0.1, "sound");
      await wait(50);
      progress(0.1, "words");
      for (let s = 1; s <= 20; s++) {
        await wait(1000);
        progress(0.1 + s / 100, "words");
      }
      await wait(1500);
    });
    // (a new stage is told even right after the last thing said)
    expect(seen.some((x) => x.stage === "words" && x.progress === 0.1)).toBe(true);
    // The quick stage's pace is never used for the slow one: nothing for five seconds into it, then 1% a second.
    const words = seen.filter((x) => x.stage === "words");
    expect(words.slice(0, 4).every((x) => x.left === undefined)).toBe(true);
    const lefts = seen.map((j) => j.left).filter((x): x is number => x !== undefined);
    expect(lefts.length).toBeGreaterThan(5);
    for (const left of lefts) expect(left).toBeGreaterThanOrEqual(60);
    expect(lefts[lefts.length - 1]).toBeGreaterThanOrEqual(68);
    expect(lefts[lefts.length - 1]).toBeLessThanOrEqual(76);
    expect(last.left).toBeUndefined();
  });
});
