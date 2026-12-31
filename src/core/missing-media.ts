/**
 * Files that are not where they were: what the preview says of them. Pure (no
 * Node, no DOM): the editor's page and the tests use it.
 */
import type { Clip, Project } from "../schema/project.js";
import { lengthOf } from "./edit.js";

/**
 * The missing clip whose picture would be on top at `time` (the tracks as listed: the last is
 * on top), and whether nothing else is on screen then (`alone`: the card takes the whole frame;
 * otherwise it is a strip, so the rest of the picture stays in view).
 */
export function missingAt(p: Project, missing: readonly string[], time: number, media: Parameters<typeof lengthOf>[1] = {}): { clip: Clip; alone: boolean } | null {
  if (!missing.length) return null;
  const gone = new Set(missing);
  const order = new Map(p.tracks.map((tr, i) => [tr.id, i]));
  let top: Clip | null = null;
  let others = false;
  for (const c of p.clips) {
    if (time < c.start) continue;
    const tr = p.tracks.find((x) => x.id === c.track);
    const a = p.assets.find((x) => x.id === c.asset);
    if (!tr || tr.hidden || !a || a.type === "audio") continue;
    let len: number;
    try {
      len = lengthOf(c, media, p.assets);
    } catch {
      /* a clip with no `out`: its file would say how long it is */
      len = Infinity;
    }
    if (time >= c.start + len) continue;
    if (!gone.has(c.asset)) others = true;
    else if (!top || (order.get(c.track) ?? 0) >= (order.get(top.track) ?? 0)) top = c;
  }
  return top ? { clip: top, alone: !others } : null;
}
