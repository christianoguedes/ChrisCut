/**
 * The preview's side of a clip's colour (clip.color): the same table of
 * colours the render hands to ffmpeg (src/core/color-grade.ts), made once per
 * distinct grade and kept for the clips on screen. A LUT file is read from the
 * server the first time it is needed; until it is there (and when it cannot be
 * read) the clip shows its look and controls alone.
 *
 * A colour that changes over time (keyframes) is two of those tables and how
 * far the picture is from the first to the second (`at`): the same row of
 * tables and the same mix the render uses (`colorSamples`, `colorMixAt`).
 */
import { bakeLut, colorAt, colorIsNeutral, colorKey, colorMixAt, colorSamples, parseCube, type ColorSettings, type Cube } from "../../../src/core/color-grade.js";
import type { Clip } from "../../../src/schema/project.js";

/** One table, as the compositor takes it: `key` tells it from another, `cube` makes it when its texture is needed. */
export interface GradeTable {
  key: string;
  cube: () => Cube;
}
/** What the compositor draws a clip's colour with: one table, or two and the share of the second (`mix`, 0 to 1). */
export interface Grade extends GradeTable {
  to?: GradeTable;
  mix?: number;
}

interface LutFile {
  state: "loading" | "ready" | "error";
  cube?: Cube;
  /** Why it could not be read (the server's message). */
  error?: string;
}

/** How many tables are kept (each distinct grade on screen needs one; dragging a control makes one per value; a colour with keyframes has a row of them). */
const KEPT = 48;

export class Grades {
  private files = new Map<string, LutFile>();
  private baked = new Map<string, Cube>();
  /** Called when a LUT file arrived or failed (the inspector shows its state). */
  onFile: (() => void) | null = null;

  /** What the compositor needs to draw this colour, or undefined when it changes nothing. */
  of(color: ColorSettings | undefined): GradeTable | undefined {
    if (!color) return undefined;
    const t = this.table(color);
    return t.neutral ? undefined : { key: t.key, cube: t.cube };
  }

  /**
   * What the compositor needs to draw a clip's colour at `local` seconds from its start:
   * the one table of a colour that does not change, or the two its keyframes put the picture between.
   */
  at(clip: Pick<Clip, "color" | "keyframes">, local: number): Grade | undefined {
    const samples = colorSamples(clip);
    if (!samples) return this.of(colorAt(clip, 0));
    const m = colorMixAt(samples, local);
    if (m.a === m.b) return this.of(samples[m.a].color);
    const a = this.table(samples[m.a].color);
    const b = this.table(samples[m.b].color);
    if (a.neutral && b.neutral) return undefined;
    // The same table twice (a control held between them): one alone.
    if (a.key === b.key) return { key: a.key, cube: a.cube };
    return { key: a.key, cube: a.cube, to: { key: b.key, cube: b.cube }, mix: m.w };
  }

  private table(color: ColorSettings): GradeTable & { neutral: boolean } {
    const file = color.lut ? this.file(color.lut) : undefined;
    const cube = file?.state === "ready" ? file.cube : undefined;
    const key = colorKey(color, cube ? color.lut : "");
    return {
      key,
      neutral: colorIsNeutral(color, cube),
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
