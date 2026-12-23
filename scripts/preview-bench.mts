#!/usr/bin/env -S npx tsx
/**
 * Preview bench (docs/PLAN-PREVIEW-SPEED-MARKS.md, section 3): how smoothly the preview plays.
 * A developer tool, run by hand; `npm test` never runs it. It builds nothing: it drives the
 * editor already running at a URL.
 *
 *   npx tsx scripts/preview-bench.mts <editor url> [--rate 1|1.5|2|2.5|3|4] [--marks] [--chat]
 *       [--runs 3] [--seconds 8] [--json <file>]
 *
 * Each run goes to 0, plays for `--seconds` and collects, in the page: the time between animation
 * frames, the seeks of the video elements, the frames they dropped and how far the picture of
 * the bottom clip is from the clock. It prints each run and the best of them.
 * --marks: a range is marked over the whole edit (the tint is on screen while it plays).
 * --chat: the assistant's column is open.
 *
 * To compare two versions run it on both, on the same machine, with nothing else running, and
 * compare best with best: at 1x, p95 at most 5% higher, no more frames over 25 ms, no more
 * seeks, no more dropped frames.
 */
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const flag = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const url = args.find((a) => a.startsWith("http"));
if (!url) {
  console.error("usage: npx tsx scripts/preview-bench.mts <editor url> [--rate 1] [--marks] [--chat] [--runs 3] [--seconds 8] [--json <file>]");
  process.exit(1);
}
const rate = Number(flag("--rate") ?? 1);
const runs = Number(flag("--runs") ?? 3);
const seconds = Number(flag("--seconds") ?? 8);

interface Run {
  frames: number;
  p50: number;
  p95: number;
  max: number;
  over25: number;
  seeks: number;
  dropped: number;
  drift: number;
}

const browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
const results: Run[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript("window.__name = (f) => f"); // tsx names the functions it compiles, also those sent to the page
  await page.goto(url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 60_000 });
  await page.evaluate(
    ({ marks, chat }) => {
      const { store, engine } = window.chrisCut;
      store.setView({ in: marks ? 0 : undefined, out: marks ? engine.duration : undefined });
      store.select(null); // draws the timeline again, with the marks
      document.body.classList.toggle("chat-open", chat);
    },
    { marks: args.includes("--marks"), chat: args.includes("--chat") },
  );
  await page.waitForTimeout(1500);
  for (let i = 0; i < runs; i++) {
    await page.evaluate(() => window.chrisCut.seek(0));
    await page.waitForTimeout(500);
    const r = await page.evaluate(
      async ({ seconds, rate }): Promise<Run> => {
        const { engine } = window.chrisCut;
        const media = document.getElementById("media")!;
        let seeks = 0;
        const seeking = (e: Event) => e.target instanceof HTMLVideoElement && seeks++;
        media.addEventListener("seeking", seeking, true);
        // The counters of elements that leave the page meanwhile are kept.
        const dropped = new Map<HTMLVideoElement, number>();
        const before = new Map<HTMLVideoElement, number>();
        const count = () => {
          for (const v of media.querySelectorAll("video")) {
            const n = v.getVideoPlaybackQuality().droppedVideoFrames;
            if (!before.has(v)) before.set(v, n);
            dropped.set(v, n);
          }
        };
        count();
        const gaps: number[] = [];
        const drifts: number[] = [];
        engine.play();
        if (rate !== 1) (engine as unknown as { setRate(r: number): void }).setRate(rate);
        const t0 = performance.now();
        let last = t0;
        await new Promise<void>((done) => {
          const frame = (now: number) => {
            gaps.push(now - last);
            last = now;
            count();
            const t = engine.time;
            const c = engine.timeline?.clips.find((c) => c.source.kind === "video" && !c.reverse && t >= c.start && t < c.end);
            const el = c && engine["pool"].frameFor(c.clip.id);
            if (c && el && !el.seeking && !el.paused) drifts.push(Math.abs(el.currentTime - (c.srcIn + (t - c.start) * c.speed)));
            if (engine.playing && now - t0 < seconds * 1000) requestAnimationFrame(frame);
            else done();
          };
          requestAnimationFrame(frame);
        });
        engine.pause();
        media.removeEventListener("seeking", seeking, true);
        // The first frames are the start (Play waits for the sound).
        const g = gaps.slice(5).sort((a, b) => a - b);
        const at = (q: number) => g[Math.min(g.length - 1, Math.floor(q * g.length))]!;
        return {
          frames: g.length,
          p50: at(0.5),
          p95: at(0.95),
          max: g.at(-1)!,
          over25: g.filter((x) => x > 25).length,
          seeks,
          dropped: [...dropped].reduce((s, [v, n]) => s + n - before.get(v)!, 0),
          drift: drifts.reduce((s, x) => s + x, 0) / Math.max(1, drifts.length),
        };
      },
      { seconds, rate },
    );
    results.push(r);
  }
} finally {
  await browser.close();
}

const best = Object.fromEntries((Object.keys(results[0]!) as (keyof Run)[]).map((k) => [k, k === "frames" ? Math.max(...results.map((r) => r[k])) : Math.min(...results.map((r) => r[k]))])) as unknown as Run;
const show = (r: Run) => ({ frames: r.frames, "p50 ms": r.p50.toFixed(1), "p95 ms": r.p95.toFixed(1), "max ms": r.max.toFixed(1), "> 25 ms": r.over25, seeks: r.seeks, dropped: r.dropped, "drift ms": (r.drift * 1000).toFixed(1) });
console.log(`${rate}x, ${runs} runs of ${seconds} s${args.includes("--marks") ? ", range marked" : ""}${args.includes("--chat") ? ", assistant open" : ""}`);
console.table({ ...Object.fromEntries(results.map((r, i) => [`run ${i + 1}`, show(r)])), best: show(best) });
const json = flag("--json");
if (json) await writeFile(json, JSON.stringify({ rate, seconds, runs: results, best }, null, 2));
