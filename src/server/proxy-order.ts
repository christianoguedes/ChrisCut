/**
 * The order the proxies of a project are made in (docs/PLAN-SEMANTIC-SEARCH.md,
 * 7.5: "order of a large import"): the files on the timeline first, in the
 * order they play, then the others from the shortest to the longest, so most
 * of a large import is light to play early and a long recording does not hold
 * the short clips back.
 */
import type { MediaInfo } from "../core/probe.js";
import type { Project } from "../schema/project.js";

export function proxyOrder(project: Pick<Project, "assets" | "clips">, media: Map<string, MediaInfo>): MediaInfo[] {
  const firstUse = new Map<string, number>();
  for (const c of project.clips) firstUse.set(c.asset, Math.min(firstUse.get(c.asset) ?? Infinity, c.start));
  const rows = project.assets.flatMap((a, i) => {
    const info = media.get(a.id);
    return info ? [{ info, used: firstUse.get(a.id), i }] : [];
  });
  rows.sort((a, b) => {
    if ((a.used === undefined) !== (b.used === undefined)) return a.used === undefined ? 1 : -1;
    if (a.used !== undefined && b.used !== undefined && a.used !== b.used) return a.used - b.used;
    return (a.info.duration || 0) - (b.info.duration || 0) || a.i - b.i;
  });
  return rows.map((r) => r.info);
}
