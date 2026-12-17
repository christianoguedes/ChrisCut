/**
 * The cached auto reframe tracks the browser fetched (GET of the snapshot's
 * `reframe[clipId].track` URL), shared by the inspector and the reframe
 * window: recomputing keyframes (smoothness, framing, another person) needs
 * the track, never a new analysis.
 */
import type { ReframeTrack } from "../../../src/core/reframe.js";

export const loadedTracks = new Map<string, ReframeTrack>();
const pendingTracks = new Map<string, Promise<ReframeTrack>>();

export function fetchReframeTrack(url: string): Promise<ReframeTrack> {
  let p = pendingTracks.get(url);
  if (!p) {
    p = fetch(url).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const track = (await r.json()) as ReframeTrack;
      loadedTracks.set(url, track);
      return track;
    });
    pendingTracks.set(url, p);
    p.catch(() => pendingTracks.delete(url));
  }
  return p;
}

/** The track if already here; else starts fetching it and calls `loaded` when it arrives. */
export function loadReframeTrack(url: string, loaded: () => void): ReframeTrack | undefined {
  const tr = loadedTracks.get(url);
  if (tr) return tr;
  const first = !pendingTracks.has(url);
  const p = fetchReframeTrack(url);
  if (first) p.then(loaded, () => undefined);
  return undefined;
}
