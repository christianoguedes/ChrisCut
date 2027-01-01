/**
 * Animated subtitles in the render: the composition from src/core/captions.ts,
 * rendered by the HyperFrames CLI to a WebM with transparency that the render
 * overlays on top of everything (instead of the ASS text), animated exactly
 * as the editor shows it. Cached by content in .chris-cache/legendas/.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { captionFontFaces, captionGroups, captionsHtml, captionsHtmlParts, type CaptionGroup, type FontFace } from "../core/captions.js";
import { readCustomCaption } from "../core/caption-custom-file.js";
import { runFfmpeg, runFfprobe } from "../core/ffmpeg.js";
import { renderHyperframes, type HyperframesRenderOptions } from "../core/hyperframes.js";
import { CACHE_DIR } from "../core/proxy.js";
import type { Project } from "../schema/project.js";
import { captionBlocks, captionParts } from "./caption-blocks.js";
import { rateFraction } from "./plan.js";

const require = createRequire(import.meta.url);

/** The editor's own assets folder (fonts that come with it). */
export function bundledAssetsDir(): string {
  return fileURLToPath(new URL("../../assets/", import.meta.url));
}
export function gsapFile(): string {
  return require.resolve("gsap/dist/gsap.min.js");
}

export interface CaptionsRenderOptions {
  /** Project folder (fonts/ and the cache live there). */
  dir: string;
  /** Composition length (the whole edit). */
  duration: number;
  /** Render only this part (seconds of the edit); the video then starts at range.start. */
  range?: { start: number; end: number };
  scale?: number;
  /** false: phrases without motion (drafts and still frames, like the editor). Default true. */
  animate?: boolean;
  tarjas?: { start: number; end: number }[];
  signal?: AbortSignal;
  onLine?: (line: string) => void;
  /** How far the subtitles' own render is (0 to 1); not called when a cached video is reused. */
  onProgress?: (f: number) => void;
  performance?: HyperframesRenderOptions["performance"];
  acceleration?: HyperframesRenderOptions["acceleration"];
  /**
   * false: the whole video in one run, as before the blocks (caption-blocks.ts). By default the
   * captions of a whole edit are made of blocks; `CHRISCUT_CAPTION_BLOCKS=off` turns them off too.
   * An object sets their length (tests render a short video in several blocks).
   */
  blocks?: boolean | { seconds?: number; gap?: number };
  /** Told once per render of a whole edit made of blocks: how many there are and how many had to be rendered. */
  onBlocks?: (made: { blocks: number; rendered: number }) => void;
}

/** Renders (or reuses) the subtitles of `project` as a transparent WebM. Returns its path. */
export async function ensureCaptionsVideo(project: Project, o: CaptionsRenderOptions): Promise<string> {
  const projFontsDir = path.join(o.dir, "fonts");
  const projFonts = existsSync(projFontsDir)
    ? readdirSync(projFontsDir).filter((n) => /\.(ttf|otf|woff2?)$/i.test(n)).map((name) => ({ name, url: `fonts/${name}` }))
    : [];
  const faces = captionFontFaces(project.subtitles.style.fontFamily, "fonts/", projFonts);
  // A custom animation's code (checked, never run here): it runs in the captions page; unusable → still text.
  let customCode: string | undefined;
  if (project.subtitles.style.animation === "custom") {
    const c = readCustomCaption(o.dir, project.subtitles.style.custom);
    customCode = c.code;
    if (c.error) o.onLine?.(`captions: ${c.error}`);
  }
  const html = captionsHtml(project, { duration: o.duration, scale: o.scale, tarjas: o.tarjas, animate: o.animate, gsapUrl: "gsap.min.js", fonts: faces, customCode });
  const h = createHash("sha1").update(html);
  for (const f of faces) {
    const src = fontSource(f.url, projFontsDir);
    h.update(`${f.url}|${existsSync(src) ? statSync(src).size : 0}`);
  }
  if (o.range) h.update(`|range ${o.range.start} ${o.range.end}`);
  const key = h.digest("hex").slice(0, 16);
  const root = path.join(o.dir, CACHE_DIR, "legendas");
  const out = path.join(root, `${key}.webm`);
  if (existsSync(out)) return out;
  // Two renders at once (a screenshot while a draft runs) share one job: the
  // second must not rewrite the composition the first one is rendering.
  const running = inflight.get(out);
  if (running) return running;
  const whole = () => renderCaptionsVideo(root, key, html, faces, projFontsDir, out, project.format.fps, o);
  // The whole edit: made of blocks, so a change renders only the phrases around it. A custom
  // animation keeps one run: its code is given each phrase's number in the edit, and one
  // error turns it off for the rest of the video.
  const inBlocks = !o.range && o.blocks !== false && process.env.CHRISCUT_CAPTION_BLOCKS !== "off" && !customCode && !project.subtitles.hidden;
  const job = (
    inBlocks
      ? renderInBlocks(project, { ...o, whole: html, root, faces, projFontsDir, out }).catch((e: Error) => {
          if (o.signal?.aborted) throw e;
          // Never a render lost to the blocks: the one run that always worked.
          o.onLine?.(`captions: blocks failed (${e.message.split("\n")[0]}); rendering in one run`);
          return whole();
        })
      : whole()
  ).finally(() => inflight.delete(out));
  inflight.set(out, job);
  return job;
}

/** Frames of the empty video that fills the time with nothing on screen (repeated as often as needed). */
const EMPTY_FRAMES = 60;
/** Bump to render every block again (a change to how a block is made that its page does not show). */
const BLOCKS_VERSION = 1;

/** Blocks rendered at the same time: the start of a run is mostly waiting, and two runs share the cores well. */
export function blocksAtOnce(performance: HyperframesRenderOptions["performance"], cpus = os.availableParallelism()): number {
  const n = cpus >= 12 ? 3 : cpus >= 4 ? 2 : 1;
  return performance === "balanced" ? Math.max(1, n - 1) : n;
}

interface BlocksContext extends CaptionsRenderOptions {
  /** The page of the whole video (rendered in one run when the captions are a single block). */
  whole: string;
  root: string;
  faces: FontFace[];
  projFontsDir: string;
  out: string;
}

/**
 * The whole edit's captions from blocks (caption-blocks.ts): each block is its own small
 * composition, rendered once and kept by what it shows (`b-<hash>.webm`); the video of the edit
 * is those files joined without encoding again, each cut to its exact number of frames and every
 * frame given the time it has in a video made in one run.
 */
async function renderInBlocks(project: Project, c: BlocksContext): Promise<string> {
  const fps = project.format.fps;
  const total = Math.max(1, Math.ceil(c.duration * fps - 1e-6));
  const blocks = captionBlocks(captionGroups(project), fps, total, typeof c.blocks === "object" ? c.blocks : {});
  // One block is the whole video: the one run, with nothing to join.
  if (blocks.length < 2) return renderCaptionsVideo(c.root, path.basename(c.out, ".webm"), c.whole, c.faces, c.projFontsDir, c.out, fps, c);
  const parts = captionParts(blocks, total);
  /** A block's page and the file it is kept in. A few more frames than needed are rendered; the join takes the exact ones. */
  const fileOf = (groups: CaptionGroup[], from: number, frames: number): { file: string; html: string } => {
    const html = captionsHtmlParts(
      project,
      { duration: (frames + 0.5) / fps, scale: c.scale, tarjas: c.tarjas, animate: c.animate, gsapUrl: "gsap.min.js", fonts: c.faces, block: { origin: from / fps } },
      groups,
    ).html;
    const h = createHash("sha1").update(html);
    for (const f of c.faces) {
      const src = fontSource(f.url, c.projFontsDir);
      h.update(`${f.url}|${existsSync(src) ? statSync(src).size : 0}`);
    }
    h.update(`|block ${BLOCKS_VERSION}`);
    return { file: `b-${h.digest("hex").slice(0, 16)}.webm`, html };
  };
  const todo = new Map<string, { html: string; frames: number }>();
  const names: { file: string; frames: number }[] = [];
  const need = (p: { file: string; html: string }, frames: number): string => {
    if (!existsSync(path.join(c.root, p.file)) && !todo.has(p.file)) todo.set(p.file, { html: p.html, frames });
    return p.file;
  };
  for (const part of parts) {
    if (part.block) names.push({ file: need(fileOf(part.block.groups, part.block.from, part.block.frames), part.block.frames), frames: part.frames });
    else {
      const empty = need(fileOf([], 0, EMPTY_FRAMES), EMPTY_FRAMES);
      for (let left = part.frames; left > 0; left -= EMPTY_FRAMES) names.push({ file: empty, frames: Math.min(left, EMPTY_FRAMES) });
    }
  }
  c.onBlocks?.({ blocks: blocks.length, rendered: [...todo.keys()].length });
  await mkdir(c.root, { recursive: true });

  // The blocks not made yet, a few at a time; the progress is the frames done of the frames to render.
  const queue = [...todo];
  const all = queue.reduce((n, [, b]) => n + b.frames, 0);
  const done = new Map<string, number>();
  const tell = () => c.onProgress?.(Math.min(1, [...done.values()].reduce((a, b) => a + b, 0) / Math.max(1, all)));
  let failed = false;
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next && !failed; next = queue.shift()) {
      const [file, b] = next;
      const target = path.join(c.root, file);
      const made =
        inflight.get(target) ??
        renderBlock(c, file, b.html, fps, (f) => {
          done.set(file, f * b.frames);
          tell();
        }).finally(() => inflight.delete(target));
      inflight.set(target, made);
      await made.catch((e: Error) => {
        // No new block is started after one failed (the ones running end by themselves).
        failed = true;
        throw e;
      });
      done.set(file, b.frames);
      tell();
    }
  };
  await Promise.all(Array.from({ length: Math.min(queue.length, blocksAtOnce(c.performance)) }, worker));

  // Joined as they are (no encoding): each file up to its last frame wanted, and every frame at
  // the time a single run gives it (the n-th at n / fps, in the file's milliseconds), so the
  // render pairs it with the same picture frame.
  const [num, den] = rateFraction(fps);
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const list = path.join(c.root, `join-${tag}.txt`);
  const tmp = c.out.replace(/\.webm$/, `.part-${tag}.webm`);
  try {
    await writeFile(list, names.map((n) => `file '${n.file}'\noutpoint ${(((n.frames - 0.5) * den) / num).toFixed(6)}\n`).join(""), "utf8");
    await runFfmpeg(["-f", "concat", "-safe", "0", "-i", path.basename(list), "-map", "0:v:0", "-c", "copy", "-bsf:v", `setts=ts=round(N*${den}/(${num}*TB))`, path.basename(tmp)], { cwd: c.root, signal: c.signal });
    const seen = await runFfprobe(["-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets:stream_tags=alpha_mode", "-of", "default=nw=1", path.basename(tmp)], { cwd: c.root });
    const frames = Number(/nb_read_packets=(\d+)/.exec(seen)?.[1]);
    if (frames !== total) throw new Error(`joined ${frames} frames, expected ${total}`);
    if (!/alpha_mode=1/i.test(seen)) throw new Error("the joined video lost its transparency");
    await rename(tmp, c.out);
  } finally {
    await rm(list, { force: true });
    await rm(tmp, { force: true });
  }
  return c.out;
}

/** One block: its composition in a folder of its own (removed once the video is made), rendered whole. */
async function renderBlock(c: BlocksContext, file: string, html: string, fps: number, onProgress: (f: number) => void): Promise<string> {
  const out = path.join(c.root, file);
  const comp = path.join(c.root, file.replace(/\.webm$/, ""));
  try {
    await mkdir(path.join(comp, "fonts"), { recursive: true });
    await writeFile(path.join(comp, "index.html"), html, "utf8");
    await copyFile(gsapFile(), path.join(comp, "gsap.min.js"));
    for (const f of c.faces) {
      const src = fontSource(f.url, c.projFontsDir);
      if (existsSync(src)) await copyFile(src, path.join(comp, f.url));
    }
    await renderHyperframes(path.join(comp, "index.html"), out, {
      fps,
      signal: c.signal,
      onLine: c.onLine,
      ...(c.onProgress ? { onProgress } : {}),
      performance: c.performance,
      acceleration: c.acceleration,
    });
  } finally {
    await rm(comp, { recursive: true, force: true });
  }
  return out;
}

/** Caption videos being rendered, by output file. */
const inflight = new Map<string, Promise<string>>();

async function renderCaptionsVideo(
  root: string,
  key: string,
  html: string,
  faces: { url: string }[],
  projFontsDir: string,
  out: string,
  fps: number,
  o: Pick<CaptionsRenderOptions, "range" | "signal" | "onLine" | "onProgress" | "performance" | "acceleration">,
): Promise<string> {
  const comp = path.join(root, key);
  await mkdir(path.join(comp, "fonts"), { recursive: true });
  await writeFile(path.join(comp, "index.html"), html, "utf8");
  await copyFile(gsapFile(), path.join(comp, "gsap.min.js"));
  for (const f of faces) {
    const src = fontSource(f.url, projFontsDir);
    if (existsSync(src)) await copyFile(src, path.join(comp, f.url));
  }
  await renderHyperframes(path.join(comp, "index.html"), out, {
    fps,
    range: o.range,
    signal: o.signal,
    onLine: o.onLine,
    ...(o.onProgress ? { onProgress: o.onProgress } : {}),
    performance: o.performance,
    acceleration: o.acceleration,
  });
  return out;
}

/** "fonts/X.ttf" → the project's fonts/X.ttf, else the bundled one. */
function fontSource(url: string, projFontsDir: string): string {
  const name = path.basename(url);
  const p = path.join(projFontsDir, name);
  return existsSync(p) ? p : path.join(bundledAssetsDir(), "fonts", name);
}
