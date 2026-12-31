/**
 * Animated subtitles in the render: the composition from src/core/captions.ts,
 * rendered by the HyperFrames CLI to a WebM with transparency that the render
 * overlays on top of everything (instead of the ASS text), animated exactly
 * as the editor shows it. Cached by content in .chris-cache/legendas/.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { captionFontFaces, captionsHtml } from "../core/captions.js";
import { readCustomCaption } from "../core/caption-custom-file.js";
import { renderHyperframes, type HyperframesRenderOptions } from "../core/hyperframes.js";
import { CACHE_DIR } from "../core/proxy.js";
import type { Project } from "../schema/project.js";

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
  const job = renderCaptionsVideo(root, key, html, faces, projFontsDir, out, project.format.fps, o).finally(() => inflight.delete(out));
  inflight.set(out, job);
  return job;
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
