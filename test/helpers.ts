import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run, ffmpegPath } from "../src/core/ffmpeg.js";
import { spawn } from "node:child_process";
import type { Page } from "playwright";

export const TMP = path.join(path.dirname(fileURLToPath(import.meta.url)), ".tmp");

export async function freshDir(name: string): Promise<string> {
  const dir = path.join(TMP, name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  return dir;
}

/** RGB of pixel (x, y) of the frame at time t, decoded as BT.709 (like players and the browser). */
export function pixelAt(file: string, t: number, x: number, y: number): Promise<[number, number, number]> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), [
      "-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1",
      "-vf", `crop=2:2:${x - (x % 2)}:${y - (y % 2)},scale=1:1:flags=area:in_color_matrix=bt709:in_range=tv,format=rgb24`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => {
      const b = Buffer.concat(chunks);
      if (code !== 0 || b.length < 3) reject(new Error(`pixelAt failed (${code})`));
      else resolve([b[0], b[1], b[2]]);
    });
  });
}

export const near = (a: number[], b: number[], tol = 40) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

export { run };

/** Enters Text mode with the top bar's switch (Timeline | Text) and waits for its layout. */
export async function openTextMode(page: Page): Promise<void> {
  if (!(await page.locator("#textMode").isVisible())) await page.locator('[data-act="mode-text"]').click();
  await page.locator("#textMode").waitFor({ state: "visible" });
}

/** Leaves Text mode with its green "Finish and go to the timeline" button (nothing happens when it is closed). */
export async function closeTextMode(page: Page): Promise<void> {
  if (await page.locator("#textMode").isVisible()) await page.locator('[data-act="text-finish"]').click();
  // Captions whose look was not shown yet: the look comes first, as the last step; its button finishes.
  // (Clicked in the page: a test's own fixed panels may cover the footer.)
  if (await page.locator('#textMode [data-act="journey-next"]').isVisible()) await page.locator('#textMode [data-act="journey-next"]').evaluate((b: HTMLElement) => b.click());
  await page.locator("#textMode").waitFor({ state: "hidden" });
}
