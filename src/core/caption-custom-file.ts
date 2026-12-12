/**
 * Custom caption animations on disk (Node only): where the file lives, reading
 * it back for the render and the editor (checked, never run), and writing a
 * new one (checked and parsed by esbuild first, never run). The contract of
 * the file is in caption-custom.ts.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkCustomCaptionCode, checkCustomCaptionColors, isSafeCustomCaptionPath, MAX_CUSTOM_CAPTION_BYTES, type CustomCaption, type CustomCaptionPreset } from "./caption-custom.js";
import { folderName, folderNames } from "./folder-names.js";
import { importEsbuild } from "./unpacked.js";
import { t } from "../i18n/index.js";

export class CustomCaptionError extends Error {}

/** The absolute file of a custom animation, or null when its path is not a safe one. */
export function customCaptionFile(dir: string, rel: string): string | null {
  if (!isSafeCustomCaptionPath(rel)) return null;
  const abs = path.resolve(dir, ...rel.split(/[\\/]/));
  const rootDir = path.resolve(dir);
  return abs.startsWith(rootDir + path.sep) ? abs : null;
}

const cache = new Map<string, { key: string; out: { code?: string; error?: string } }>();

/**
 * The code of the project's custom animation, checked (pure checks; never
 * run): `code` when it may be used, else `error` (the captions then show as
 * still text). Cached by the file's size and time.
 */
export function readCustomCaption(dir: string, custom: CustomCaption | undefined): { code?: string; error?: string } {
  if (!custom) return { error: t("captionCustom.noCode") };
  const file = customCaptionFile(dir, custom.path);
  if (!file) return { error: t("captionCustom.badPath") };
  let st;
  try {
    st = statSync(file);
  } catch {
    return { error: t("captionCustom.missing", { file: custom.path }) };
  }
  if (!st.isFile()) return { error: t("captionCustom.missing", { file: custom.path }) };
  if (st.size > MAX_CUSTOM_CAPTION_BYTES * 4) return { error: t("captionCustom.tooBig", { kb: MAX_CUSTOM_CAPTION_BYTES / 1024 }) };
  const key = `${st.size}|${st.mtimeMs}`;
  const hit = cache.get(file);
  if (hit?.key === key) return hit.out;
  const code = readFileSync(file, "utf8");
  const error = checkCustomCaptionCode(code);
  const out = error ? { error } : { code };
  cache.set(file, { key, out });
  return out;
}

/** Parses the code with esbuild (it is not run): throws CustomCaptionError with the first syntax error. */
export async function parseCustomCaption(code: string): Promise<void> {
  const eb = await importEsbuild();
  try {
    await eb.transform(code, { loader: "js", format: "iife", logLevel: "silent", sourcefile: "caption.js" });
  } catch (e) {
    const first = (e as { errors?: { text: string; location?: { line: number; column: number } | null }[] }).errors?.[0];
    throw new CustomCaptionError(t("captionCustom.syntax", { error: first ? `${first.location ? `${first.location.line}:${first.location.column}: ` : ""}${first.text}` : String(e) }));
  }
}

/** A file stem from the animation's name (ASCII letters, digits, "-"). */
function stem(name: string): string {
  const s = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || "caption";
}

/** `<dir>/<animations>/<captions>`: an existing one in any language, else named in the app's language. */
function captionsDir(dir: string): string {
  const pick = (parent: string, kind: "animations" | "captions") => {
    for (const n of folderNames(kind)) if (existsSync(path.join(parent, n))) return path.join(parent, n);
    return path.join(parent, folderName(kind));
  };
  return pick(pick(dir, "animations"), "captions");
}

export interface CustomCaptionInput {
  name: string;
  /** The code; omitted: keep the current file (only the name, colors or letters change). */
  code?: string;
  colors?: Record<string, { label: string; value: string }>;
  letters?: boolean;
}

/**
 * Checks and writes a custom animation into the project (the current one's
 * file when it has the same name, else a new file), returning the value of
 * `subtitles.style.custom`. Throws CustomCaptionError with the reason; nothing
 * is written then.
 */
export async function writeCustomCaption(dir: string, input: CustomCaptionInput, current?: CustomCaption): Promise<CustomCaption> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 40) throw new CustomCaptionError(t("captionCustom.badName"));
  const colorsErr = checkCustomCaptionColors(input.colors);
  if (colorsErr) throw new CustomCaptionError(colorsErr);
  let rel: string;
  if (input.code === undefined) {
    if (!current) throw new CustomCaptionError(t("captionCustom.noCode"));
    const file = customCaptionFile(dir, current.path);
    if (!file || !existsSync(file)) throw new CustomCaptionError(t("captionCustom.missing", { file: current.path }));
    rel = current.path;
  } else {
    const err = checkCustomCaptionCode(input.code);
    if (err) throw new CustomCaptionError(err);
    await parseCustomCaption(input.code);
    const same = current && current.name === name ? customCaptionFile(dir, current.path) : null;
    let file = same;
    if (!file) {
      const folder = captionsDir(dir);
      const base = stem(name);
      file = path.join(folder, `${base}.js`);
      for (let i = 2; existsSync(file); i++) file = path.join(folder, `${base}-${i}.js`);
    }
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, input.code.endsWith("\n") ? input.code : input.code + "\n", "utf8");
    rel = path.relative(dir, file).split(path.sep).join("/");
  }
  const colors = input.colors ?? (input.code === undefined ? current?.colors : undefined);
  const letters = input.letters ?? (input.code === undefined ? current?.letters : undefined);
  return { name, path: rel, ...(colors && Object.keys(colors).length ? { colors } : {}), ...(letters ? { letters: true } : {}) };
}

/** Writes the custom animation of "my default" into a project (a new one, or "apply my default"). */
export function writeCustomCaptionPreset(dir: string, preset: CustomCaptionPreset, current?: CustomCaption): Promise<CustomCaption> {
  return writeCustomCaption(dir, { name: preset.name, code: preset.code, colors: preset.colors, letters: preset.letters }, current);
}
