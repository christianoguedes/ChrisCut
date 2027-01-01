/**
 * The animated captions of a whole edit, cut into blocks (pure).
 *
 * One transparent video of the whole edit was rendered again from its first frame whenever
 * anything in the captions changed: one corrected word cost minutes. The phrases are drawn one
 * by one, each from its own words alone (`frame` in CAPTION_RUNTIME), so the video can be made
 * of blocks: a run of phrases rendered as its own small video, with its times counted from its
 * own first frame, cached by what it shows. A change to one phrase renders its block again; the
 * others, and the same phrases anywhere else in the edit, are the files already made. Between
 * blocks nothing is on screen: those frames come from one short empty video, repeated.
 *
 * Measured with the HyperFrames CLI on four cores, 1080×1920 at 30 fps: a run costs about 7 s
 * before its first frame and about 1 s per second of video (56 s whole: 70 s; a block of 10 s:
 * 16 s; two blocks of 10 s at once: 21 s). So blocks of about BLOCK_SECONDS, two or three at a
 * time, cost a first render no more than one run did, and a correction about a quarter of a
 * minute whatever the length of the edit.
 *
 * A block is cut only where none of its phrases is on screen any more, at a whole frame.
 *
 * Checked against the one run: the renderer seeks frame n to n / fps whatever the page's
 * length, and a block's page draws the very same picture as the whole page at every frame
 * (screenshots). The two files still differ by the encoder's own loss, a frame in the middle
 * of a word's entrance the most (5.6 of mean squared error between them at 1080×1920, with
 * each 14 and 20 away from the exact picture).
 */
import { captionGroupTimes, type CaptionGroup } from "../core/captions.js";

/** A block ends at the first moment with nothing on screen once it is this long (s). */
export const BLOCK_SECONDS = 12;
/** Nothing on screen for this long (s) ends a block of any length: empty frames are not rendered. */
export const BLOCK_GAP_SECONDS = 1;

export interface CaptionBlock {
  /** The block's first frame in the edit. */
  from: number;
  /** How many frames it has. */
  frames: number;
  /** Its phrases (times of the edit). */
  groups: CaptionGroup[];
}

/** A part of the whole video: a block, or frames with nothing on screen. */
export type CaptionPart = { block: CaptionBlock; frames: number } | { block: null; frames: number };

/** The first frame a phrase is on screen at: frame f is drawn at the time f / fps. */
function firstFrame(g: CaptionGroup, fps: number): number {
  return Math.max(0, Math.ceil(Math.max(0, g.words[0]!.start - 0.02) * fps - 1e-6));
}

/** Frames a block that starts at the frame `from` needs until none of its phrases is on screen (its own times, as its page gets them). */
function framesOf(groups: CaptionGroup[], from: number, fps: number): number {
  let n = 1;
  for (const g of groups) n = Math.max(n, Math.ceil(captionGroupTimes(g, from / fps).e * fps - 1e-6));
  return n;
}

/**
 * The blocks of the phrases, in order, none over another, inside the `total` frames of the edit.
 */
export function captionBlocks(groups: CaptionGroup[], fps: number, total: number, o: { seconds?: number; gap?: number } = {}): CaptionBlock[] {
  const target = Math.round((o.seconds ?? BLOCK_SECONDS) * fps);
  const gap = Math.max(1, Math.round((o.gap ?? BLOCK_GAP_SECONDS) * fps));
  const sorted = groups.filter((g) => g.words.length > 0).sort((a, b) => a.words[0]!.start - b.words[0]!.start);
  const out: CaptionBlock[] = [];
  let cur: CaptionBlock | null = null;
  for (const g of sorted) {
    const a = firstFrame(g, fps);
    if (a >= total) break;
    if (cur) {
      const end: number = cur.from + cur.frames;
      // Nothing of the block is on screen from here on, and it is long enough or a silence follows.
      if (end <= a && (a - cur.from >= target || a - end >= gap)) {
        out.push(cur);
        cur = null;
      }
    }
    if (!cur) cur = { from: a, frames: 1, groups: [] };
    cur.groups.push(g);
    cur.frames = framesOf(cur.groups, cur.from, fps);
  }
  if (cur) out.push(cur);
  for (const b of out) b.frames = Math.min(b.frames, total - b.from);
  return out;
}

/** The whole video as parts in order: blocks with the empty frames between them, `total` frames in all. */
export function captionParts(blocks: CaptionBlock[], total: number): CaptionPart[] {
  const parts: CaptionPart[] = [];
  let at = 0;
  for (const block of blocks) {
    if (block.from > at) parts.push({ block: null, frames: block.from - at });
    parts.push({ block, frames: block.frames });
    at = block.from + block.frames;
  }
  if (total > at) parts.push({ block: null, frames: total - at });
  return parts;
}
