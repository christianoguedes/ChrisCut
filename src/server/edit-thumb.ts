/**
 * A picture of a finished edit, for its card on Edit with AI's Request screen: a frame of the
 * first video or image its project shows, read from that project's own file. Kept in memory
 * only: nothing about another project is written anywhere.
 */
import { assetPath, loadProject } from "../core/project-io.js";
import { probe } from "../core/probe.js";
import { frameJpeg } from "../core/reframe-analyze.js";

const KEEP = 24;
const SIDE = 200;
/** Never the first frame: recordings often start on a dark or blurred one. */
const INTO = 0.6;

export class EditThumbs {
  private made = new Map<string, Promise<Buffer | null>>();

  /** The JPEG of the project `file`; null when it is gone or shows no video or image. `key` changes when the edit is exported again. */
  get(key: string, file: string): Promise<Buffer | null> {
    let p = this.made.get(key);
    if (!p) {
      p = this.make(file).catch(() => null);
      this.made.set(key, p);
      if (this.made.size > KEEP) this.made.delete(this.made.keys().next().value!);
    }
    return p;
  }

  private async make(file: string): Promise<Buffer | null> {
    const lp = await loadProject(file);
    const type = new Map(lp.project.assets.map((a) => [a.id, a]));
    const clips = [...lp.project.clips].sort((a, b) => a.start - b.start);
    for (const want of ["video", "image"]) {
      const c = clips.find((x) => type.get(x.asset)?.type === want);
      if (!c) continue;
      const info = await probe(assetPath(lp.dir, type.get(c.asset)!.path)).catch(() => null);
      if (info) return frameJpeg(info, want === "image" ? 0 : c.in + INTO, SIDE);
    }
    return null;
  }
}
