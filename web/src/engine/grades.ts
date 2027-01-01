/**
 * The preview's side of a clip's colour (clip.color): the same table of
 * colours the render hands to ffmpeg (src/core/color-grade.ts), made once per
 * distinct grade and kept for the clips on screen. A LUT file is read from the
 * server the first time it is needed; until it is there (and when it cannot be
 * read) the clip shows its look and controls alone.
 */
import { bakeLut, colorIsNeutral, colorKey, parseCube, type ColorSettings, type Cube } from "../../../src/core/color-grade.js";

interface LutFile {
  state: "loading" | "ready" | "error";
  cube?: Cube;
  /** Why it could not be read (the server's message). */
  error?: string;
}

/** How many tables are kept (each distinct grade on screen needs one; dragging a control makes one per value). */
const KEPT = 24;

export class Grades {
  private files = new Map<string, LutFile>();
  private baked = new Map<string, Cube>();
  /** Called when a LUT file arrived or failed (the inspector shows its state). */
  onFile: (() => void) | null = null;

  /** What the compositor needs to draw this colour, or undefined when it changes nothing. */
  of(color: ColorSettings | undefined): { key: string; cube: () => Cube } | undefined {
    if (!color) return undefined;
    const file = color.lut ? this.file(color.lut) : undefined;
    const cube = file?.state === "ready" ? file.cube : undefined;
    if (colorIsNeutral(color, cube)) return undefined;
    const key = colorKey(color, cube ? color.lut : "");
    return {
      key,
      cube: () => {
        let b = this.baked.get(key);
        if (!b) {
          b = bakeLut(color, cube);
          if (this.baked.size >= KEPT) this.baked.delete(this.baked.keys().next().value!);
          this.baked.set(key, b);
        }
        return b;
      },
    };
  }

  /** The state of a clip's LUT file (asked for on first use). */
  file(lut: string): LutFile {
    let f = this.files.get(lut);
    if (!f) {
      f = { state: "loading" };
      this.files.set(lut, f);
      const entry = f;
      void fetch(`/api/lut?path=${encodeURIComponent(lut)}`)
        .then(async (r) => {
          if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? String(r.status));
          entry.cube = parseCube(await r.text());
          entry.state = "ready";
        })
        .catch((e: unknown) => {
          entry.state = "error";
          entry.error = e instanceof Error ? e.message : String(e);
        })
        .finally(() => this.onFile?.());
    }
    return f;
  }

  /** A LUT file was saved again or the project changed folders: read it anew. */
  forget(lut?: string): void {
    if (lut) this.files.delete(lut);
    else this.files.clear();
    this.baked.clear();
  }
}
