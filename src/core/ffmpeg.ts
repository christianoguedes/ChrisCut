/**
 * Locating and running ffmpeg/ffprobe. Works on Windows and Linux/macOS.
 *
 * Lookup order:
 *   1. CHRIS_FFMPEG / CHRIS_FFPROBE environment variables (full path to the exe)
 *   2. <repo>/bin/ffmpeg(.exe) and <repo>/bin/ffprobe(.exe)
 *   3. macOS: Homebrew's `ffmpeg-full` (keg-only, never on the PATH; the plain
 *      `ffmpeg` formula lacks libass and zimg), then /opt/homebrew/bin and
 *      /usr/local/bin — an app opened from the Finder does not get the shell's PATH
 *   4. ffmpeg / ffprobe on the PATH
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lowerPriority } from "./performance.js";

const exe = process.platform === "win32" ? ".exe" : "";
/** Homebrew's bin folders: Apple Silicon first, then Intel. */
export const HOMEBREW_BIN = ["/opt/homebrew/bin", "/usr/local/bin"];
const HOMEBREW_FFMPEG = ["/opt/homebrew/opt/ffmpeg-full/bin", "/usr/local/opt/ffmpeg-full/bin", ...HOMEBREW_BIN];
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function locate(name: "ffmpeg" | "ffprobe"): string {
  const env = process.env[name === "ffmpeg" ? "CHRIS_FFMPEG" : "CHRIS_FFPROBE"];
  if (env) return env;
  const local = path.join(repoRoot, "bin", name + exe);
  if (existsSync(local)) return local;
  if (process.platform === "darwin") {
    for (const dir of HOMEBREW_FFMPEG) if (existsSync(path.join(dir, name))) return path.join(dir, name);
  }
  return name;
}

export const ffmpegPath = (): string => locate("ffmpeg");
export const ffprobePath = (): string => locate("ffprobe");

export class FfmpegError extends Error {
  constructor(
    message: string,
    public readonly stderr: string,
  ) {
    super(message);
    this.name = "FfmpegError";
  }
}

export interface RunOptions {
  cwd?: string;
  /** Called with 0..1 when `totalSeconds` is known (ffmpeg only). */
  onProgress?: (fraction: number) => void;
  totalSeconds?: number;
  signal?: AbortSignal;
  /** Lower OS priority for the process (render performance "Equilibrado"). */
  lowPriority?: boolean;
  /**
   * Gets what the run wrote to stderr when it ends well (its last 100,000
   * characters at least). With ffmpeg the log is then at level "info": what
   * a filter reports at the end (`ebur128`'s summary) is in it.
   */
  onLog?: (stderr: string) => void;
}

/** Runs a binary and returns stdout. Rejects with the tail of stderr on failure. */
export function run(bin: string, args: string[], opts: RunOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: opts.cwd, windowsHide: true, signal: opts.signal });
    if (opts.lowPriority) lowerPriority(child.pid);
    let stdout = "";
    let stderr = "";
    let progressBuf = "";
    child.stdout.on("data", (d: Buffer) => {
      const s = d.toString();
      if (opts.onProgress) {
        // `-progress pipe:1` writes key=value lines to stdout.
        progressBuf += s;
        const lines = progressBuf.split(/\r?\n/);
        progressBuf = lines.pop() ?? "";
        for (const line of lines) {
          const m = /^out_time_us=(\d+)/.exec(line);
          if (m && opts.totalSeconds) {
            opts.onProgress(Math.min(1, Number(m[1]) / 1e6 / opts.totalSeconds));
          }
        }
      } else {
        stdout += s;
      }
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        reject(
          new FfmpegError(
            `"${bin}" not found. Install ffmpeg and add it to the PATH, or set CHRIS_FFMPEG / CHRIS_FFPROBE.`,
            "",
          ),
        );
      } else reject(err);
    });
    child.on("close", (code) => {
      if (code === 0) {
        opts.onProgress?.(1);
        opts.onLog?.(stderr);
        resolve(stdout);
      } else {
        const tail = stderr.trim().split(/\r?\n/).slice(-15).join("\n");
        reject(new FfmpegError(`${path.basename(bin)} exited with code ${code}:\n${tail}`, stderr));
      }
    });
  });
}

export function runFfmpeg(args: string[], opts: RunOptions = {}): Promise<string> {
  const base = ["-hide_banner", "-nostdin", "-y"];
  const progress = opts.onProgress ? ["-progress", "pipe:1", "-nostats"] : opts.onLog ? ["-loglevel", "info", "-nostats"] : ["-loglevel", "error"];
  return run(ffmpegPath(), [...base, ...progress, ...args], opts);
}

export function runFfprobe(args: string[], opts: RunOptions = {}): Promise<string> {
  return run(ffprobePath(), ["-hide_banner", "-v", "error", ...args], opts);
}

let versionPromise: Promise<number> | undefined;

/** Major version of the ffmpeg in use (e.g. 6, 7, 8). 0 if unknown (git builds). */
export function ffmpegMajorVersion(): Promise<number> {
  versionPromise ??= run(ffmpegPath(), ["-hide_banner", "-version"])
    .then((out) => {
      const m = /ffmpeg version (?:n)?(\d+)\./.exec(out);
      return m ? Number(m[1]) : 0;
    })
    .catch(() => 0);
  return versionPromise;
}

/**
 * Arguments that load a filter graph from a file. ffmpeg 7+ uses
 * `-/filter_complex <file>`; older versions only know `-filter_complex_script`.
 * Unknown versions (git builds report a date) are assumed to be recent.
 */
export async function filterScriptArgs(file: string): Promise<string[]> {
  const v = await ffmpegMajorVersion();
  return v > 0 && v < 7 ? ["-filter_complex_script", file] : ["-/filter_complex", file];
}

/** Quotes an argument for display only (copy-pasteable command line). */
export function shellQuote(a: string): string {
  return /^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`;
}
