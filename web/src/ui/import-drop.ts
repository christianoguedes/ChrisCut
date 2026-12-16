/**
 * Files dropped from the system onto the library: where each one goes.
 *
 * In the desktop app a dropped file has a place on this computer (the bridge's
 * `pathForFile`, Electron's `webUtils.getPathForFile`), so it is registered
 * where it is, exactly like the "＋" dialog does (`POST /api/assets`): nothing
 * is copied, and a 10 GB card is ready at once. The setting `importCopy` keeps
 * the old behaviour (a copy in `<project>/media/`, through the upload).
 *
 * In a browser there is no bridge, and a drag from another app may have no
 * file on disk: those are uploaded, as before.
 *
 * An animation script with a path always goes through the animation import
 * (it is copied with every file it uses, which an upload of the one script
 * cannot do). A dropped folder gives the media files inside it.
 */
import { api } from "../api.js";
import { desktop } from "../desktop.js";

/** Scripts that become an animation folder when imported, and a Remotion folder's marker. */
const ANIMATION_FILE = /(\.(html?|tsx|jsx|ts|js|mjs)|(^|[\\/])remotion\.chris\.json)$/i;
/** What the file browser's listing gives besides media (GET /api/fs). */
const LISTED_SCRIPT = /\.(html?|tsx|jsx)$/i;
/** A name with an extension: a file (a folder is asked to the server). */
const HAS_EXT = /\.[a-z0-9]{1,8}$/i;
/** Most files taken from one dropped folder, and how deep it is searched. */
export const FOLDER_MAX_FILES = 500;
const FOLDER_MAX_DEPTH = 6;

export interface DropPlan {
  /** Media files registered where they are. */
  paths: string[];
  /** Animation scripts (or folders) on this computer: the animation import copies them with what they use. */
  animations: string[];
  /** No path, no bridge, or "copy into the project": uploaded. */
  upload: File[];
  /** Dropped folders, for the messages: how many files each gave (`capped`: there were more). */
  folders: { name: string; files: number; capped: boolean }[];
}

interface Dropped {
  file: File;
  path: string;
  /** Known from the drag itself; undefined when the page cannot tell (asked to the server). */
  directory: boolean | undefined;
}

/**
 * Reads the drop. Call it inside the `drop` handler, before anything is awaited:
 * the paths and the folder marks are only there while the event is being handled.
 */
export function readDrop(dt: DataTransfer | null): Dropped[] {
  const files = [...(dt?.files ?? [])];
  const entries = [...(dt?.items ?? [])].filter((i) => i.kind === "file").map((i) => (typeof i.webkitGetAsEntry === "function" ? i.webkitGetAsEntry() : null));
  return files.map((file, i) => {
    let p = "";
    try {
      p = desktop?.pathForFile?.(file) ?? "";
    } catch {
      /* no file on disk */
    }
    const entry = entries.length === files.length ? entries[i] : null;
    return { file, path: p, directory: entry ? entry.isDirectory : undefined };
  });
}

/** The media files inside a folder of this computer (through the file browser's listing). */
async function mediaIn(dir: string): Promise<{ files: string[]; capped: boolean } | null> {
  const files: string[] = [];
  let capped = false;
  const walk = async (d: string, depth: number): Promise<boolean> => {
    let l;
    try {
      l = await api.listDir(d);
    } catch {
      return false;
    }
    const join = (n: string) => (l.path.endsWith(l.sep) ? l.path + n : l.path + l.sep + n);
    for (const f of l.files) {
      if (LISTED_SCRIPT.test(f.name)) continue;
      if (files.length >= FOLDER_MAX_FILES) {
        capped = true;
        return true;
      }
      files.push(join(f.name));
    }
    if (depth < FOLDER_MAX_DEPTH) for (const sub of l.dirs) if (!capped) await walk(join(sub), depth + 1);
    return true;
  };
  return (await walk(dir, 0)) ? { files, capped } : null;
}

/** Decides where each dropped file goes (see the top of this file). */
export async function planDrop(dropped: Dropped[]): Promise<DropPlan> {
  const plan: DropPlan = { paths: [], animations: [], upload: [], folders: [] };
  const withPath = dropped.filter((d) => d.path);
  // The setting only matters when something could be used in place.
  const copy = withPath.length ? await api.settings().then((s) => s.importCopy, () => false) : false;
  for (const d of dropped) {
    if (!d.path) plan.upload.push(d.file);
    else if (d.directory === false || (d.directory === undefined && HAS_EXT.test(d.file.name))) {
      if (ANIMATION_FILE.test(d.file.name)) plan.animations.push(d.path);
      else if (copy) plan.upload.push(d.file);
      else plan.paths.push(d.path);
    } else {
      const inside = copy ? null : await mediaIn(d.path);
      // Not a folder after all (a file without an extension), or "copy into the project": as before.
      if (!inside) plan.upload.push(d.file);
      else {
        plan.paths.push(...inside.files);
        plan.folders.push({ name: d.file.name, files: inside.files.length, capped: inside.capped });
      }
    }
  }
  return plan;
}
