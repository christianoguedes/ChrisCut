/**
 * Shared by the performance benches (docs/PLAN-PERFORMANCE.md): where they work, how ffmpeg is
 * timed, and the settings a bench server runs with.
 *
 * The work folder is test/.tmp/perf (PERF_DIR picks another): `media/` (make-media.mts),
 * `proj/` (scenarios.mts: one folder, one .chris per scenario, so the proxies are shared) and
 * the `*-results.jsonl` files each bench appends to.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ffmpegPath } from "../../src/core/ffmpeg.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const WORK = path.resolve(process.env.PERF_DIR ?? path.join(ROOT, "test", ".tmp", "perf"));
export const MEDIA = path.join(WORK, "media");
export const PROJ = path.join(WORK, "proj");

export interface Bench {
  /** Seconds on the clock. */
  wall: number;
  /** Processor seconds (user, system). */
  utime: number;
  stime: number;
  /** The most memory the process held (MB). */
  maxrssMB: number;
}

/**
 * Runs ffmpeg and measures it. The memory is ffmpeg's own report (`-benchmark`) or, when the
 * system stopped it first, the most seen while it ran (Linux: /proc; elsewhere only the report).
 */
export function runBench(args: string[], cwd: string, bin = ffmpegPath()): Promise<Bench> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const p = spawn(bin, ["-hide_banner", "-nostdin", "-y", "-benchmark", "-loglevel", "info", "-nostats", ...args], { cwd });
    let err = "";
    let peak = 0;
    const poll = setInterval(() => {
      try {
        const m = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${p.pid}/status`, "utf8"));
        if (m) peak = Math.max(peak, Number(m[1]) / 1024);
      } catch {
        /* not Linux, or already gone */
      }
    }, 250);
    const keep = (d: Buffer) => {
      err = (err + d).slice(-20_000);
    };
    p.stderr.on("data", keep);
    p.stdout.on("data", keep);
    p.on("error", reject);
    p.on("close", (code, sig) => {
      clearInterval(poll);
      const wall = (performance.now() - t0) / 1000;
      const m = /utime=([\d.]+)s stime=([\d.]+)s/.exec(err);
      const r = /maxrss=(\d+)\s*[kK]i?B/.exec(err);
      if (code !== 0) return reject(new Error(`ffmpeg ended with ${sig ?? code} after ${wall.toFixed(0)} s, memory seen ${Math.round(peak)} MB: ${err.slice(-300)}`));
      resolve({ wall, utime: Number(m?.[1] ?? 0), stime: Number(m?.[2] ?? 0), maxrssMB: Math.max(Math.round(peak), Math.round(Number(r?.[1] ?? 0) / 1024)) });
    });
  });
}

/**
 * A bench server never touches the person's settings, never looks for an assistant, never
 * downloads a model and never starts the work that needs one (as the tests: test/setup-env.ts).
 */
export async function benchEnv(): Promise<void> {
  const settings = path.join(WORK, "settings");
  await rm(settings, { recursive: true, force: true });
  await mkdir(settings, { recursive: true });
  Object.assign(process.env, {
    CHRISCUT_SETTINGS: path.join(settings, "settings.json"),
    CHRISCUT_RECURSOS: path.join(settings, "recursos"),
    CHRISCUT_AGENTS_SYSTEM: "0",
    CHRISCUT_MODEL_DOWNLOADS: "off",
    CHRISCUT_VISUAL_LOG_AUTO: "off",
    CHRISCUT_MEMORY_REFLECT: "off",
    CHRISCUT_EDIT_DIGEST: "off",
    CHRISCUT_JOURNEY_AI: "off",
    CHRISCUT_UPDATE: "off",
    CHRISCUT_LOCALE: "en-US",
    CHRISCUT_HF_FONTS: "offline",
  });
}
