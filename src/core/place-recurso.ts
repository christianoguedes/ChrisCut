/**
 * Where a recurso goes when the user clicks "Usar" (or drops it on the
 * timeline without choosing a track): each category has sensible defaults.
 *
 *  - transição: on a "Transições" track (under the logos), green chroma key,
 *    filling the frame, centered on the nearest cut (or at the playhead).
 *  - logo: on a "Logos" track on top, native size scaled to ~22% of the frame
 *    width, top-right corner, during the whole video.
 *  - vinheta: at the start (pushing the edit later) or at the end, on the base track.
 *  - música: on a "Música" track, from 0 to the end of the video, volume 30%, 2 s fade out.
 *  - efeito sonoro: on an "Efeitos" track (a second one when the first is busy there),
 *    at the playhead (or at `start`), whole, volume 70%.
 */
import { addClip, insertGap, lengthOf } from "./edit.js";
import { frameSize, type Project } from "../schema/project.js";
import type { ProjectSnapshot, RecursoCategory } from "../server/types.js";
import { t } from "../i18n/index.js";

type Sources = ProjectSnapshot["media"];

export interface PlaceOptions {
  category: RecursoCategory;
  assetId: string;
  playhead: number;
  /** Duration of the edit (end of the last clip or subtitle). */
  duration: number;
  /** For vinhetas. */
  where?: "start" | "end";
  /** Explicit track/time (drop on the timeline). A sound effect takes `start` alone too (its track is found). */
  trackId?: string;
  start?: number;
}

/** How loud a sound effect goes in: under the voice, over the music. */
export const EFFECT_VOLUME = 0.7;

// A function, so the name follows the interface language.
const trackNames = (): Partial<Record<RecursoCategory, string>> => ({ transicoes: t("cat.transitions"), logos: t("cat.logos"), musicas: t("cat.music"), efeitos: t("cat.effectsTrack") });

/**
 * The track of a sound effect: an "Effects" track with nothing playing during the effect
 * (effects often overlap: a riser under a pop), else a new one at the bottom, with the others.
 */
function effectsTrack(p: Project, sources: Sources, start: number, len: number): { project: Project; trackId: string } {
  const name = trackNames().efeitos!;
  const mine = p.tracks.filter((tt) => tt.name === name || !!tt.name?.startsWith(`${name} `));
  const busy = (trackId: string) =>
    p.clips.some((c) => {
      if (c.track !== trackId) return false;
      try {
        return c.start < start + len - 1e-6 && c.start + lengthOf(c, sources, p.assets) > start + 1e-6;
      } catch {
        return true;
      }
    });
  const free = mine.find((tt) => !tt.locked && !busy(tt.id));
  if (free) return { project: p, trackId: free.id };
  const next = structuredClone(p);
  let n = 1;
  while (next.tracks.some((tt) => tt.id === `r${n}`)) n++;
  next.tracks.unshift({ id: `r${n}`, name: mine.length ? `${name} ${mine.length + 1}` : name, hidden: false, muted: false, locked: false });
  return { project: next, trackId: `r${n}` };
}

function trackFor(p: Project, category: RecursoCategory): { project: Project; trackId: string } {
  const name = trackNames()[category]!;
  const existing = p.tracks.find((tt) => tt.name === name);
  if (existing) return { project: p, trackId: existing.id };
  const next = structuredClone(p);
  let n = 1;
  while (next.tracks.some((tt) => tt.id === `r${n}`)) n++;
  const track = { id: `r${n}`, name, hidden: false, muted: false, locked: false };
  if (category === "musicas") next.tracks.unshift(track); // audio: at the bottom, out of the way
  else if (category === "transicoes") {
    // Under the logos (if any), above the video.
    const logos = next.tracks.findIndex((tt) => tt.name === "Logos" || tt.name === "Logo");
    next.tracks.splice(logos >= 0 ? logos : next.tracks.length, 0, track);
  } else next.tracks.push(track);
  return { project: next, trackId: track.id };
}

/** The clip edge (cut) nearest to t, within `range` seconds. */
function nearestCut(p: Project, sources: Sources, tt: number, range: number): number | undefined {
  let best: number | undefined;
  for (const c of p.clips) {
    if (sources[c.asset]?.kind === "audio") continue;
    let end: number;
    try {
      end = c.start + lengthOf(c, sources, p.assets);
    } catch {
      continue;
    }
    for (const e of [c.start, end]) if (e > 0.01 && Math.abs(e - tt) <= range && (best === undefined || Math.abs(e - tt) < Math.abs(best - tt))) best = e;
  }
  return best;
}

export function placeRecurso(p0: Project, sources: Sources, o: PlaceOptions): { project: Project; clipId: string } {
  const info = sources[o.assetId];
  const len = info?.kind === "image" ? 5 : (info?.duration ?? 5);
  const frame = frameSize(p0);
  let p = p0;
  let trackId = o.trackId;
  let start = o.start ?? o.playhead;

  if (!trackId) {
    if (o.category === "vinhetas") {
      trackId = p.tracks[0]?.id;
      if (!trackId) ({ project: p, trackId } = trackFor(p, "logos"));
      if (o.where === "start") {
        p = insertGap(p, 0, len);
        start = 0;
      } else start = o.duration;
    } else if (o.category === "efeitos") {
      start = Math.max(0, o.start ?? o.playhead);
      ({ project: p, trackId } = effectsTrack(p, sources, start, len));
    } else {
      ({ project: p, trackId } = trackFor(p, o.category));
      if (o.category === "transicoes") {
        const cut = nearestCut(p, sources, o.playhead, 3);
        start = Math.max(0, (cut ?? o.playhead) - len / 2);
      } else start = 0;
    }
  }

  const fullLength = o.duration > 0.5 ? o.duration : undefined;
  const dur = o.category === "logos" ? (fullLength ?? 5) : o.category === "musicas" && fullLength ? Math.min(len, fullLength - start) : undefined;
  const r = addClip(p, sources, { assetId: o.assetId, trackId: trackId!, start, duration: dur && dur > 0 ? dur : undefined });
  const c = r.project.clips.find((x) => x.id === r.clipId)!;
  switch (o.category) {
    case "transicoes": {
      const name = (p.assets.find((a) => a.id === o.assetId)?.name ?? "").toLowerCase();
      const color = /azul|blue/.test(name) ? "blue" : /magenta|rosa/.test(name) ? "magenta" : "green";
      c.chromaKey = { color, similarity: 0.15, blend: 0.08, enabled: true };
      c.transform = { ...c.transform, fit: "cover" };
      break;
    }
    case "logos": {
      const w = info?.width || 400;
      const h = info?.height || 200;
      const scale = Math.min(1, (frame.width * 0.22) / w);
      const margin = Math.round(frame.width * 0.04);
      c.transform = { ...c.transform, fit: "none", scale: Number(scale.toFixed(3)), x: Math.round(frame.width - margin - (w * scale) / 2), y: Math.round(margin + (h * scale) / 2), opacity: 0.9 };
      break;
    }
    case "vinhetas":
      c.transform = { ...c.transform, fit: "cover" };
      break;
    case "musicas":
      // Background music goes down by itself while someone speaks (core/ducking.ts).
      c.audio = { ...c.audio, volume: 0.3, duck: {} };
      c.transitionOut = { type: "dissolve", duration: 2 };
      break;
    case "efeitos":
      c.audio = { ...c.audio, volume: EFFECT_VOLUME };
      break;
  }
  return r;
}
