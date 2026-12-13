/**
 * HyperFrames animations (HTML + GSAP compositions) as clips.
 *
 * An asset of type "hyperframes" points at a composition .html (usually the
 * index.html of a HyperFrames project folder). The editor renders it with the
 * HyperFrames CLI to a WebM with transparency (VP9 + alpha), which then plays
 * like any video: in the preview (Chrome decodes the alpha) and in the final
 * render (decoded with libvpx-vp9 to keep the alpha). The render is cached by
 * a fingerprint of the folder, so editing any file of the animation renders
 * it again.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";

import { createRequire } from "node:module";
import path from "node:path";
import { ffmpegPath, ffprobePath } from "./ffmpeg.js";
import { getAcceleration, type Acceleration } from "./gpu.js";
import { hyperframesWorkers, lowerPriority, type PerformanceMode } from "./performance.js";
import { unpackedPath } from "./unpacked.js";
import { t } from "../i18n/index.js";

const require = createRequire(import.meta.url);

/** Bump to re-render every cached animation (e.g. new render settings). */
const RENDER_VERSION = 1;
const SKIP_DIRS = new Set(["node_modules", ".git", "renders", ".chris-cache", ".hyperframes", "snapshots"]);

/** True for a composition: an .html file, or a folder with index.html. */
export function isHyperframesPath(p: string): boolean {
  const ext = path.extname(p).toLowerCase();
  if (ext === ".html" || ext === ".htm") return true;
  return !ext && existsSync(path.join(p, "index.html"));
}

/** The composition file of a path (folder → its index.html). */
export function compositionEntry(p: string): string {
  const abs = path.resolve(p);
  return isHtml(abs) ? abs : path.join(abs, "index.html");
}
const isHtml = (p: string) => /\.html?$/i.test(p);

export interface CompositionInfo {
  width: number;
  height: number;
  /** Seconds. */
  duration: number;
  fps: number;
}

function attr(tag: string, name: string): string | undefined {
  return tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i"))?.[1];
}

/** Size, duration and frame rate from the root element (data-composition-id with data-width/height/duration). */
export function parseComposition(html: string): CompositionInfo {
  const tags = html.match(/<[a-z][^>]*data-composition-id[^>]*>/gi) ?? [];
  const tag = tags.find((tt) => attr(tt, "data-width") && attr(tt, "data-duration")) ?? tags[0];
  if (!tag) throw new Error(t("hf.noId"));
  const width = Number(attr(tag, "data-width"));
  const height = Number(attr(tag, "data-height"));
  const duration = Number(attr(tag, "data-duration"));
  const fps = Number(attr(tag, "data-fps") ?? attr(html.match(/<html[^>]*>/i)?.[0] ?? "", "data-fps") ?? 30) || 30;
  if (!(width > 0 && height > 0)) throw new Error(t("hf.noSize"));
  if (!(duration > 0)) throw new Error(t("hf.noDuration"));
  return { width, height, duration, fps };
}

export async function readComposition(entry: string): Promise<CompositionInfo> {
  return parseComposition(await readFile(entry, "utf8"));
}

/** Counter for tests: times a composition's folder was read from disk. */
export const fingerprintStats = { reads: 0 };

export interface Fingerprint {
  key: string;
  size: number;
  mtimeMs: number;
}

/**
 * Fingerprint of the composition's folder (paths, sizes and dates of its
 * files): changes whenever the animation is edited. Always read from disk.
 */
export async function compositionFingerprint(entry: string): Promise<Fingerprint> {
  fingerprintStats.reads++;
  const root = path.dirname(entry);
  const w = watched.get(root);
  const gen = w?.gen;
  const at = Date.now();
  const h = createHash("sha1").update(`v${RENDER_VERSION}|${path.basename(entry)}`);
  let size = 0;
  let mtimeMs = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6) return;
    const items = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const it of items) {
      const full = path.join(dir, it.name);
      if (it.isDirectory()) {
        if (!SKIP_DIRS.has(it.name)) await walk(full, depth + 1);
      } else if (it.isFile()) {
        const st = await stat(full);
        size += st.size;
        mtimeMs = Math.max(mtimeMs, st.mtimeMs);
        h.update(`${path.relative(root, full)}|${st.size}|${Math.round(st.mtimeMs)}\n`);
      }
    }
  };
  await walk(root, 0);
  const fp = { key: h.digest("hex").slice(0, 16), size, mtimeMs };
  // Kept only if no change was reported while the folder was being read (the read may have missed it).
  if (w && watched.get(root) === w && w.gen === gen) w.known.set(path.basename(entry), { fp, at });
  return fp;
}

/**
 * Folders someone watches for changes (the server's fs.watch on each
 * animation of the project). While a folder is watched, the last fingerprint
 * read from disk is remembered until `fingerprintChanged` says a file changed,
 * so the per-save and periodic checks do not read the whole folder again.
 */
const watched = new Map<string, { refs: number; gen: number; known: Map<string, { fp: Fingerprint; at: number }> }>();

/**
 * A remembered fingerprint is trusted this long without news from the
 * watcher: fs.watch can miss changes (a file written into a folder created a
 * moment before, network drives), so the folder is still read now and then.
 */
export const FINGERPRINT_MAX_AGE_MS = 10_000;

/** Starts remembering the fingerprints of a watched folder. Returns the function that stops it (the watcher closed). */
export function watchingFingerprints(root: string): () => void {
  const w = watched.get(root) ?? { refs: 0, gen: 0, known: new Map() };
  w.refs++;
  // Only reads that start after the watcher exists are remembered: earlier changes were not seen by it.
  w.gen++;
  w.known.clear();
  watched.set(root, w);
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    if (--w.refs <= 0 && watched.get(root) === w) watched.delete(root);
    w.gen++;
    w.known.clear();
  };
}

/** A file of a watched folder changed: its fingerprint is read from disk the next time. */
export function fingerprintChanged(root: string): void {
  const w = watched.get(root);
  if (!w) return;
  w.gen++;
  w.known.clear();
}

/**
 * The fingerprint of a watched folder as last read, when nothing changed
 * since; undefined when it has to be read (not watched, changed, or too old).
 * The watcher's news can arrive a moment after a file changed: use this where
 * a check that runs again fixes a late answer (the periodic check, a save),
 * and `compositionFingerprint` where the answer must be exact now.
 */
export function rememberedFingerprint(entry: string, now = Date.now(), maxAgeMs = FINGERPRINT_MAX_AGE_MS): Fingerprint | undefined {
  const k = watched.get(path.dirname(entry))?.known.get(path.basename(entry));
  return k && now - k.at < maxAgeMs ? k.fp : undefined;
}

export interface HyperframesRunner {
  /** Command + args prefix that runs the HyperFrames CLI (e.g. [node, hyperframes.mjs]). */
  command: string;
  args: string[];
  env: Record<string, string>;
}

let runner: HyperframesRunner | null = null;
/** Set by the server (it knows how to run Node in the desktop app, where Chrome is, etc.). */
export function setHyperframesRunner(r: HyperframesRunner): void {
  runner = r;
}
/**
 * The runner set by the server, or the HyperFrames CLI bundled with the
 * editor run by this same Node/Electron binary (command line renders).
 */
export function getHyperframesRunner(): HyperframesRunner | null {
  if (runner) return runner;
  try {
    const cli = unpackedPath(path.join(path.dirname(require.resolve("hyperframes/package.json")), "bin", "hyperframes.mjs"));
    const env: Record<string, string> = { HYPERFRAMES_NO_TELEMETRY: "1" };
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    return { command: process.execPath, args: [cli], env };
  } catch {
    return null;
  }
}

export interface HyperframesRenderOptions {
  fps?: number;
  /** Render only this part (composition seconds). */
  range?: { start: number; end: number };
  /** Values of the composition's variables (a clip's `variables`), merged over the declared defaults. */
  variables?: Record<string, unknown>;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
  /** Progress 0–1 (from the CLI's `@hf-progress` lines; without it the CLI runs with --json). */
  onProgress?: (f: number) => void;
  /** "balanced": about half the workers and a lower OS priority. Default "max". */
  performance?: PerformanceMode;
  /** "cpu": Chrome draws without the graphics card. Default: the user's choice (setAcceleration). */
  acceleration?: Acceleration;
}

/**
 * Performance and graphics card flags of a render. `--gpu` (HyperFrames'
 * hardware encoding) is never passed: it only applies to MP4/H.265 output,
 * and the editor renders WebM with transparency (VP9). With the graphics
 * card, Chrome's capture uses it when it works (HyperFrames' default probes
 * it and falls back to software); with the processor, it is turned off.
 */
export function hyperframesPerfArgs(o: Pick<HyperframesRenderOptions, "performance" | "acceleration">): string[] {
  const args = ["-w", hyperframesWorkers(o.performance)];
  if ((o.acceleration ?? getAcceleration()) === "cpu") args.push("--no-browser-gpu");
  return args;
}

/** Renders a composition to a WebM with transparency. */
export async function renderHyperframes(entry: string, out: string, o: HyperframesRenderOptions = {}): Promise<void> {
  const r = getHyperframesRunner();
  if (!r) throw new Error(t("hf.notConfigured"));
  const dir = path.dirname(entry);
  await mkdir(path.dirname(out), { recursive: true });
  const tmp = out.replace(/\.webm$/, `.part-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.webm`);
  // --json silences the progress lines: kept only when nobody follows the progress.
  const args = [...r.args, "render", dir, "--format", "webm", "-o", tmp, ...(o.onProgress ? [] : ["--json"]), "--no-wait"];
  if (path.basename(entry).toLowerCase() !== "index.html") args.push("-c", path.relative(dir, entry).replace(/\\/g, "/"));
  if (o.fps) args.push("-f", String(o.fps));
  if (o.range) args.push("--start", String(o.range.start), "--end", String(o.range.end));
  // Variables go in a JSON file next to the output (absolute path: the CLI runs in the composition's folder).
  const varsFile = o.variables && Object.keys(o.variables).length ? `${tmp}.vars.json` : null;
  if (varsFile) {
    await writeFile(varsFile, JSON.stringify(o.variables), "utf8");
    args.push("--variables-file", path.resolve(varsFile));
  }
  args.push(...hyperframesPerfArgs(o));
  const env = { ...r.env };
  // The editor queues its own renders; HyperFrames' per-user lock would make a
  // render fail (--no-wait) whenever another one (another window, a test) runs.
  env.HYPERFRAMES_RENDER_LOCK ??= "off";
  // ffmpeg for HyperFrames' own encode: the same one the editor uses.
  const ff = path.dirname(ffmpegPath());
  if (ff && ff !== ".") {
    const sep = process.platform === "win32" ? ";" : ":";
    const k = Object.keys(env).find((x) => x.toUpperCase() === "PATH") ?? "PATH";
    env[k] = `${ff}${sep}${env[k] ?? ""}`;
  }
  // HyperFrames ignores PATH folders inside the composition's project (e.g. a
  // repo's vendor/ffmpeg); explicit paths are always used.
  if (path.isAbsolute(ffmpegPath())) env.HYPERFRAMES_FFMPEG_PATH = ffmpegPath();
  if (path.isAbsolute(ffprobePath())) env.HYPERFRAMES_FFPROBE_PATH = ffprobePath();
  // HyperFrames runs one render per user account at a time (--no-wait makes a
  // second one fail at once): wait for the slot here, so a cancel still stops it.
  const until = Date.now() + LOCK_WAIT_MS;
  try {
    for (;;) {
      try {
        await runOnce(r.command, args, dir, env, tmp, o);
        break;
      } catch (e) {
        const busy = /another render is running/i.test((e as Error).message);
        if (!busy || o.signal?.aborted || Date.now() > until) throw e;
        await new Promise((res) => setTimeout(res, 3000));
        if (o.signal?.aborted) throw new Error("cancelado");
      }
    }
  } finally {
    if (varsFile) await rm(varsFile, { force: true });
  }
  await rename(tmp, out);
}

/** Longest wait for another HyperFrames render to finish (ms). */
const LOCK_WAIT_MS = 15 * 60_000;

function runOnce(command: string, args: string[], dir: string, env: Record<string, string>, tmp: string, o: HyperframesRenderOptions): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    // Own process group (POSIX): a cancel must also stop the Chrome processes the CLI started.
    const p = spawn(command, args, { cwd: dir, env, windowsHide: true, detached: process.platform !== "win32" });
    // Chrome and ffmpeg, started by the CLI later, inherit the priority.
    if (o.performance === "balanced") lowerPriority(p.pid);
    let log = "";
    const onData = (d: Buffer) => {
      const s = d.toString();
      log = (log + s).slice(-8000);
      for (const raw of s.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const pct = hfProgress(line);
        if (pct !== null) o.onProgress?.(pct);
        else o.onLine?.(line);
      }
    };
    p.stdout.on("data", onData);
    p.stderr.on("data", onData);
    const abort = () => killTree(p.pid, () => p.kill("SIGKILL"));
    o.signal?.addEventListener("abort", abort, { once: true });
    p.on("error", (e) => reject(e));
    p.on("close", (code) => {
      o.signal?.removeEventListener("abort", abort);
      if (o.signal?.aborted) return reject(new Error("cancelado"));
      if (code === 0 && existsSync(tmp)) return resolve();
      reject(new Error(t("hf.failed", { code: code, message: errorMessage(log) })));
    });
  }).catch(async (e) => {
    await rm(tmp, { force: true });
    throw e;
  });
}

/**
 * Stops a render at once, with every process it started (the idle renderer
 * cancels it at the first interaction): the process group on macOS/Linux,
 * `taskkill /T` on Windows; SIGKILL if it is still there after a moment.
 */
function killTree(pid: number | undefined, fallback: () => void): void {
  if (!pid) return fallback();
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }).on("error", fallback);
      return;
    }
    process.kill(-pid, "SIGTERM");
    setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }, 1500).unref();
  } catch {
    fallback();
  }
}

/** The useful part of a failed render's output (its --json error envelope when present). */
/** The fraction of a `@hf-progress {"pct":N}` line, else null. */
export function hfProgress(line: string): number | null {
  const m = /^@hf-progress\s+(\{.*\})\s*$/.exec(line);
  if (!m) return null;
  try {
    const pct = (JSON.parse(m[1]) as { pct?: unknown }).pct;
    return typeof pct === "number" && Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : null;
  } catch {
    return null;
  }
}

function errorMessage(log: string): string {
  const j = log.match(/\{[\s\S]*"error"[\s\S]*\}/);
  if (j) {
    try {
      const e = JSON.parse(j[0]) as { error?: { message?: string } | string; message?: string };
      const m = typeof e.error === "string" ? e.error : e.error?.message ?? e.message;
      if (m) return m;
    } catch {
      /* not JSON after all */
    }
  }
  const lines = log
    .split(/\r?\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("@hf-progress") && !/[█░]/.test(l));
  return lines.slice(-6).join("\n");
}
