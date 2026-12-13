/**
 * Reading/writing the project file and resolving asset paths (Node only).
 *
 * The project file is JSON (UTF-8, schema in src/schema/project.ts) named
 * `<name>.chris`. Older projects are a `project.json`: they still open and
 * keep that name. Everything else (media, .chris-cache, memoria.md, out/)
 * lives in the project file's folder, whatever the file is called.
 */
import { applyCaptionPreset, defaultCaptionStyle, type CaptionPreset } from "./captions.js";
import { writeCustomCaptionPreset } from "./caption-custom-file.js";
import { existsSync, readdirSync, statSync } from "node:fs";
import { readFile, rename, stat, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { safeFileName } from "./export-plan.js";
import { ASPECT_SIZES, parseProject, type Aspect, type Project, type ProjectInput } from "../schema/project.js";
import { ProbeCache, type MediaInfo } from "./probe.js";
import { resolveTimeline, type ResolvedTimeline } from "./timeline.js";
import { t } from "../i18n/index.js";

export interface LoadedProject {
  file: string;
  dir: string;
  project: Project;
}

/** Extension of project files. */
export const PROJECT_EXT = ".chris";
/** Name of project files made before the .chris extension (still opened). */
export const LEGACY_PROJECT_FILE = "project.json";

/** A project file name: `.chris`, or a legacy `.json` (project.json). */
export function isProjectFile(file: string): boolean {
  const ext = path.extname(file).toLowerCase();
  return ext === PROJECT_EXT || ext === ".json";
}

/** File name of a new project: "<name>.chris" (safe on Windows and macOS). */
export function projectFileName(name: string): string {
  return `${safeFileName(name)}${PROJECT_EXT}`;
}

/** The project file inside a folder: its .chris file (the first, by name), else a legacy project.json. */
export function findProjectFile(dir: string): string | null {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const chris = names.filter((n) => n.toLowerCase().endsWith(PROJECT_EXT) && !n.startsWith(".")).sort();
  for (const n of chris) if (statSync(path.join(dir, n)).isFile()) return path.join(dir, n);
  const legacy = path.join(dir, LEGACY_PROJECT_FILE);
  return existsSync(legacy) ? legacy : null;
}

/** A project path given by a person: a project file, or a folder that holds one. */
export function resolveProjectPath(p: string): string {
  const abs = path.resolve(p);
  try {
    if (statSync(abs).isDirectory()) {
      const found = findProjectFile(abs);
      if (!found) throw new Error(t("projectIo.none", { ext: PROJECT_EXT, legacy: LEGACY_PROJECT_FILE, dir: abs }));
      return found;
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return abs;
}

/** Loads a project file (.chris or legacy project.json), or the one inside a folder. */
export async function loadProject(file: string): Promise<LoadedProject> {
  const abs = resolveProjectPath(file);
  return projectFromText(abs, await readProjectText(abs));
}

/** The text of a project file, as it is on disk. */
export async function readProjectText(file: string): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch (e) {
    throw new Error(`cannot read ${file}: ${(e as Error).message}`);
  }
}

/** The project a file's text holds (`abs`: the file's absolute path), validated. */
export function projectFromText(abs: string, text: string): LoadedProject {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`cannot read ${abs}: ${(e as Error).message}`);
  }
  return { file: abs, dir: path.dirname(abs), project: parseProject(data) };
}

/**
 * What `stat` says about a file. The same signature later means the file was
 * not written in between, except for a write of the same size within the
 * file system's time step (callers that must not miss one compare the bytes
 * while the signature is recent: see syncFromDisk in server.ts).
 */
export interface FileSig {
  size: number;
  mtimeMs: number;
  ino: number;
}

export async function fileSig(file: string): Promise<FileSig | null> {
  try {
    const st = await stat(file);
    return { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino };
  } catch {
    return null;
  }
}

export const sameSig = (a: FileSig, b: FileSig): boolean => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino;

/**
 * Writes an already validated project atomically (temp file + rename), with
 * one serialization. Returns the text written and the file's signature,
 * taken from the temp file before the rename (same inode, and nobody else
 * writes that file), so it is the signature of exactly these bytes.
 */
export async function writeProjectFile(file: string, project: Project): Promise<{ text: string; sig: FileSig | null }> {
  const abs = path.resolve(file);
  await mkdir(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.tmp`;
  const text = JSON.stringify(project, null, 2) + "\n";
  await writeFile(tmp, text, "utf8");
  const sig = await fileSig(tmp);
  await rename(tmp, abs);
  return { text, sig };
}

/** Validates, then writes atomically (temp file + rename). */
export async function saveProject(file: string, project: Project | ProjectInput): Promise<Project> {
  const parsed = parseProject(project);
  await writeProjectFile(file, parsed);
  return parsed;
}

export function assetPath(dir: string, p: string): string {
  return path.resolve(dir, p);
}

/** Path to store in the project file: relative (with "/") when inside the project folder. */
export function portablePath(dir: string, file: string): string {
  const rel = path.relative(dir, path.resolve(file));
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/");
  return path.resolve(file);
}

/** Probes every asset of the project. */
export async function probeAssets(lp: LoadedProject, cache = new ProbeCache()): Promise<Map<string, MediaInfo>> {
  const out = new Map<string, MediaInfo>();
  await Promise.all(
    lp.project.assets.map(async (a) => {
      const file = assetPath(lp.dir, a.path);
      try {
        out.set(a.id, await cache.get(file));
      } catch (e) {
        throw new Error(`asset "${a.id}" (${file}): ${(e as Error).message}`);
      }
    }),
  );
  return out;
}

export async function resolveLoaded(lp: LoadedProject, cache?: ProbeCache): Promise<{ timeline: ResolvedTimeline; media: Map<string, MediaInfo> }> {
  const media = await probeAssets(lp, cache);
  return { timeline: resolveTimeline(lp.project, media), media };
}

/** Makes a safe, unique asset id from a file name. */
export function assetIdFor(file: string, taken: Set<string>): string {
  const base =
    path
      .basename(file, path.extname(file))
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9_.-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || "asset";
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
  return id;
}

/** A new empty project with three tracks (CLI `init` and the desktop app). */
/**
 * "New project": a folder named after the project inside `parent` (made if
 * needed) that becomes the project's place, with `<name>.chris` in it. A
 * folder that already has a project is left alone: its file is returned as
 * `existing`.
 */
export async function createProjectFolder(
  parent: string,
  name: string,
  aspect: Aspect = "9:16",
  o: { captionFont?: string; captionStyle?: CaptionPreset; size?: { width: number; height: number } } = {},
): Promise<{ file: string; dir: string } | { existing: string; dir: string }> {
  const title = name.trim().replace(/\s+/g, " ");
  const dir = path.join(path.resolve(parent), safeFileName(title, "ChrisCut"));
  const existing = findProjectFile(dir);
  if (existing) return { existing, dir };
  const file = path.join(dir, projectFileName(title));
  const p = newProject(title, aspect, 30, o);
  // A custom resolution: the nearest preset's layout, at the size asked for.
  if (o.size) p.format = { ...p.format, width: o.size.width, height: o.size.height };
  // "My default" with a custom caption animation: its file goes into the new project.
  if (o.captionStyle?.custom) {
    try {
      const custom = await writeCustomCaptionPreset(dir, o.captionStyle.custom);
      const style = (p.subtitles as { style: Record<string, unknown> }).style;
      style.custom = custom;
      style.animation = "custom";
    } catch {
      /* an unusable preset: the project keeps the default animation */
    }
  }
  await saveProject(file, p);
  return { file, dir };
}

export function newProject(name: string, aspect: Aspect = "9:16", fps = 30, o: { captionFont?: string; captionStyle?: CaptionPreset } = {}): ProjectInput {
  const { width, height } = ASPECT_SIZES[aspect];
  // The person's own default look ("save as my default"), over the built-in one.
  const preset = o.captionStyle ? Object.entries(applyCaptionPreset(o.captionStyle, width, height)) : [];
  const style: Record<string, unknown> = { ...defaultCaptionStyle(width, height), ...(o.captionFont ? { fontFamily: o.captionFont } : {}) };
  for (const [k, v] of preset) {
    if (v === null) delete style[k];
    else style[k] = v;
  }
  // A custom animation needs its file in the project (createProjectFolder writes it): until then, the default one.
  if (style.animation === "custom") style.animation = defaultCaptionStyle(width, height).animation;
  return {
    $schema: "https://raw.githubusercontent.com/christianoguedes/chriscut/main/schema/project.schema.json",
    name,
    format: { aspect, fps },
    // New projects start with the UFCAT animated subtitles (word by word, made with HyperFrames on export).
    subtitles: { style },
    tracks: [
      { id: "v1", name: "Base" },
      { id: "v2", name: "Meio" },
      { id: "v3", name: "Topo" },
    ],
  };
}
