/**
 * Flip (mirror) a clip: the inspector's two buttons and Shift + H / Shift + V
 * go through here, so both do the same thing in one undo step.
 */
import { flipClip } from "../../../src/core/edit.js";
import { applyReframe } from "../../../src/core/reframe.js";
import { isAnimationAsset, type Project } from "../../../src/schema/project.js";
import type { EditorStore } from "../state/store.js";
import { loadedTracks } from "./reframe-tracks.js";

/** Clips that can be flipped: anything with a picture (not audio). */
export function canFlip(store: EditorStore, clipId: string): boolean {
  const c = store.project.clips.find((x) => x.id === clipId);
  if (!c) return false;
  const asset = store.project.assets.find((a) => a.id === c.asset);
  if (!asset) return false;
  const kind = store.media[asset.id]?.kind ?? asset.type;
  return kind !== "audio" || isAnimationAsset(asset);
}

/**
 * The project with the clip mirrored on one axis (see flipClip). A reframed
 * clip whose analysed track is at hand gets its exact camera again from the
 * track (the mirrored camera of flipClip is only close when the frame was
 * moved by hand), in the same step.
 */
export function flipped(store: EditorStore, clipId: string, axis: "h" | "v"): Project {
  let p = flipClip(store.project, clipId, axis, store.media);
  const c = p.clips.find((x) => x.id === clipId);
  const snap = store.snapshot.reframe?.[clipId];
  const track = snap?.state === "ready" ? loadedTracks.get(snap.track) : undefined;
  if (c?.reframe && track) p = applyReframe(p, clipId, track, c.reframe);
  return p;
}

/** Flips a clip (one undo step). Nothing on an audio clip or a locked track. */
export function flipSelected(store: EditorStore, clipId: string, axis: "h" | "v"): boolean {
  const c = store.project.clips.find((x) => x.id === clipId);
  if (!c || !canFlip(store, clipId)) return false;
  if (store.project.tracks.find((tr) => tr.id === c.track)?.locked) return false;
  return store.apply(flipped(store, clipId, axis));
}
