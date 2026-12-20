/**
 * Play a clip in reverse: the inspector's button goes through here, so the reframed camera
 * is recomputed from its analysis in the same undo step (as for a flip).
 */
import { setClipReverse } from "../../../src/core/edit.js";
import { applyReframe } from "../../../src/core/reframe.js";
import { reverseApplies, type Project } from "../../../src/schema/project.js";
import type { EditorStore } from "../state/store.js";
import { loadedTracks } from "./reframe-tracks.js";

/** Clips that can play in reverse: video files (not animations, photos or sound). */
export function canReverse(store: EditorStore, clipId: string): boolean {
  const c = store.project.clips.find((x) => x.id === clipId);
  const asset = c && store.project.assets.find((a) => a.id === c.asset);
  return !!asset && reverseApplies(asset.type);
}

/** The project with the clip turned around (see setClipReverse); a reframed clip gets its camera again from the analysis. */
export function reversed(store: EditorStore, clipId: string): Project {
  const c0 = store.project.clips.find((x) => x.id === clipId);
  let p = setClipReverse(store.project, store.media, clipId, !c0?.reverse);
  const c = p.clips.find((x) => x.id === clipId);
  const snap = store.snapshot.reframe?.[clipId];
  const track = snap?.state === "ready" ? loadedTracks.get(snap.track) : undefined;
  if (c?.reframe && track) p = applyReframe(p, clipId, track, c.reframe);
  return p;
}
