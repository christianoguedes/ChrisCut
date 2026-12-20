/**
 * Time links: how the assistant points at a moment in the chat so that one
 * click puts the playhead there. A Markdown link whose target is a fragment:
 *
 *  - `[0:04.4](#t=4.4)`              seconds on the timeline;
 *  - `[frame 132](#f=132)`           a frame on the timeline (project fps);
 *  - `[4.4 s](#t=4.4&clip=<clipId>)` seconds inside a clip's own source
 *    (an animation's composition time, a video's file time): the playhead
 *    goes where the timeline shows that moment of the clip, or, with that
 *    animation open in the sequence editor, to that time of the sequence.
 *
 * Pure (no DOM, no Node): the chat's markdown and the editor use it.
 */
import { clipReversed, clipSpeed, type Project } from "../schema/project.js";

export interface TimeLink {
  /** Seconds (`t=`), on the timeline or, with `clip`, in the clip's source. */
  time?: number;
  /** A frame number (`f=`), at the project's frame rate. */
  frame?: number;
  /** The clip whose own time this is. */
  clip?: string;
}

/** The fragment of a time link, strict: anything else is not one. */
export const TIME_LINK = /^#([tf])=(\d{1,6}(?:\.\d{1,6})?)(?:&clip=([\w.:-]{1,80}))?$/;

/** `#t=4.4&clip=c3` → { time: 4.4, clip: "c3" }; null when it is not a time link. */
export function parseTimeLink(href: string): TimeLink | null {
  const m = TIME_LINK.exec(href.trim());
  if (!m) return null;
  const n = Number(m[2]);
  if (!Number.isFinite(n)) return null;
  const link: TimeLink = m[1] === "t" ? { time: n } : { frame: Math.round(n) };
  if (m[3]) link.clip = m[3];
  return link;
}

/** The link's seconds (a frame becomes seconds at `fps`). */
export function linkSeconds(link: TimeLink, fps: number): number {
  return link.time ?? (link.frame ?? 0) / (fps > 0 ? fps : 30);
}

/**
 * The timeline time a link points at. A clip-relative time maps through the
 * clip's in point and speed and stays inside the clip; a clip that is no longer
 * in the project gives null.
 */
export function timeLinkTarget(project: Project, link: TimeLink, clipLength?: (clipId: string) => number | undefined): number | null {
  const s = linkSeconds(link, project.format.fps);
  if (!link.clip) return Math.max(0, s);
  const c = project.clips.find((x) => x.id === link.clip);
  if (!c) return null;
  const asset = project.assets.find((a) => a.id === c.asset);
  const speed = asset?.type === "image" ? 1 : clipSpeed(c);
  const len = clipLength?.(c.id) ?? c.duration ?? (c.out !== undefined ? (c.out - (c.in ?? 0)) / speed : undefined);
  // A reversed clip shows the top of its range at its start.
  const at =
    clipReversed(c, asset?.type) && len !== undefined
      ? c.start + ((c.in ?? 0) + len * speed - s) / speed
      : c.start + (s - (asset?.type === "image" ? 0 : c.in ?? 0)) / speed;
  const end = len !== undefined ? c.start + Math.max(0, len - 1e-3) : Infinity;
  return Math.max(c.start, Math.min(end, at));
}
