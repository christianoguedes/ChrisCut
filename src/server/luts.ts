/**
 * LUT files of the clips' colour (`clips[].color.lut`).
 *
 * A `.cube` the person chooses is copied into the project, in the folder named
 * by `folderName("luts")` (project content, not cache), so the project still
 * renders the same on another computer. The page reads a LUT back through
 * `GET /api/lut`, which answers only with a file that really is a LUT (it is
 * read with `parseCube` first): the route never serves another kind of file.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { CubeError, MAX_CUBE_TEXT, parseCube } from "../core/color-grade.js";
import { t } from "../i18n/index.js";
import { localizedPath } from "./localized-paths.js";

/** A LUT problem the person must read (`status` for the route). */
export class LutError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "LutError";
  }
}

const cubeMessage = (e: unknown): string => t(`color.cube.${e instanceof CubeError ? e.reason : "number"}`);

/** A file name that is safe on every system, without its extension. */
function stemOf(name: string): string {
  const stem = path
    .basename(name.replace(/\\/g, "/"))
    .replace(/\.cube$/i, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 80);
  return stem || "lut";
}

/**
 * Saves a LUT in the project (checked first) and returns its path relative to
 * the project folder, with "/" as in every path of the project file. The same
 * contents under the same name are saved once; another LUT with that name
 * gets `<name>-2.cube`.
 */
export async function saveLut(projectDir: string, name: string, text: string): Promise<string> {
  if (typeof text !== "string" || !text.trim()) throw new LutError(t("color.cube.empty"));
  if (text.length > MAX_CUBE_TEXT) throw new LutError(t("color.cube.tooLarge"));
  try {
    parseCube(text);
  } catch (e) {
    throw new LutError(cubeMessage(e));
  }
  const folder = localizedPath(projectDir, "luts");
  const stem = stemOf(name);
  let file = "";
  for (let n = 1; ; n++) {
    file = path.join(folder, n === 1 ? `${stem}.cube` : `${stem}-${n}.cube`);
    if (!existsSync(file)) break;
    if ((await readFile(file, "utf8").catch(() => null)) === text) return path.relative(projectDir, file).split(path.sep).join("/");
  }
  await mkdir(folder, { recursive: true });
  await writeFile(file, text, "utf8");
  return path.relative(projectDir, file).split(path.sep).join("/");
}

/** The text of a clip's LUT file (`lut`: relative to the project folder, or absolute). Only a real `.cube`. */
export async function readLut(projectDir: string, lut: string): Promise<string> {
  if (!/\.cube$/i.test(lut)) throw new LutError(t("color.cube.number"));
  const file = path.resolve(projectDir, lut);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new LutError(t("color.lutMissing", { file: lut }), 404);
  if (info.size > MAX_CUBE_TEXT) throw new LutError(t("color.cube.tooLarge"));
  const text = await readFile(file, "utf8");
  try {
    parseCube(text);
  } catch (e) {
    throw new LutError(cubeMessage(e));
  }
  return text;
}
