/** Preview (Chrome canvas) vs render (ffmpeg) pixel comparison, shared by the browser tests. */
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import type { Page } from "playwright";
import { ffmpegPath } from "../src/core/ffmpeg.js";

function rawRgb(args: string[], w: number, h: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", ...args, "-frames:v", "1", "-vf", `scale=${w}:${h}:flags=area${args.includes("-ss") ? ":in_color_matrix=bt709:in_range=tv" : ""},format=rgb24`, "-f", "rawvideo", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg ${code}`))));
  });
}

/**
 * Compares the preview at t with the rendered frame at t, both reduced to
 * 90x160 by default (so the proxy's lower sharpness does not count, only placement,
 * timing and color). Returns the mean absolute difference (0..255) and the
 * share of pixels that differ by more than 48.
 */
export async function comparePreview(page: Page, renderFile: string, t: number, shot: string, size: [number, number] = [90, 160]): Promise<{ mean: number; bad: number }> {
  await page.evaluate((t) => window.chrisCut.seek(t), t);
  // Every clip at its frame for `t` first: a video still seeking keeps its last picture on screen, and two
  // equal shots of that would pass for a settled frame (seen in CI as one same wrong difference, again and again).
  await page.evaluate(() => window.chrisCut.engine.ready(30_000)).catch(() => undefined);
  // Wait for a settled frame (on a slow machine the seek or the switch from the
  // proxy to the original can land after the first screenshot): two equal shots in a row.
  let prev = await page.locator("#preview").screenshot();
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(150);
    const cur = await page.locator("#preview").screenshot();
    if (cur.equals(prev)) break;
    prev = cur;
  }
  await writeFile(shot, prev);
  const [w, h] = size;
  // The render is decoded the way the browser decodes video (BT.709).
  const a = await rawRgb(["-ss", String(t), "-i", renderFile], w, h);
  const b = await rawRgb(["-i", shot], w, h);
  let sum = 0;
  let bad = 0;
  let n = 0;
  // Skip a 2px frame: the screenshot's last row can catch the page edge.
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = (y * w + x) * 3;
      const d = (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
      sum += d;
      n++;
      if (d > 48) bad++;
    }
  }
  return { mean: sum / n, bad: bad / n };
}
