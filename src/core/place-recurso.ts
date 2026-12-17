/**
 * Putting a library file on the timeline. "Use" (or a drop, or the
 * assistant's `use_recurso`) makes ONE clip at the playhead (or where it was
 * dropped / asked), on a new track, with the preset the file carries
 * (src/core/resource-preset.ts). No placement rules: nothing here looks for a
 * cut, the start, the end or the whole video, and no other clip moves.
 *
 * `placeMusic` is the Music tab's own behaviour (and `use_music`): a
 * background track for the whole video.
 */
import { addClip, addTrack, lengthOf, nextId } from "./edit.js";
import { applyPreset, clampFades, type PresetKind, type ResolvedPreset } from "./resource-preset.js";
import { frameSize, type Project } from "../schema/project.js";
import type { ProjectSnapshot } from "../server/types.js";
import { t } from "../i18n/index.js";

type Sources = ProjectSnapshot["media"];

export interface PlaceOptions {
  assetId: string;
  /** Where the clip starts when `start` is not given. */
  playhead: number;
  /** What the item carries (RecursoItem.preset). */
  preset?: ResolvedPreset;
  /** Name for the new track (the item's folder name); undefined: unnamed. */
  trackName?: string;
  /** Explicit track / time (a drop on the timeline, or the assistant's choice). */
  trackId?: string;
  start?: number;
  /** A sound of the library that plays together: a second clip at the same start, on a new track at the bottom. */
  with?: { assetId: string; preset?: ResolvedPreset };
}

/** A new track at the bottom (under everything: tracks later in the list are drawn on top). */
function bottomTrack(p: Project, name?: string): { project: Project; trackId: string } {
  const next = structuredClone(p);
  const id = nextId("v", next.tracks.map((tt) => tt.id));
  next.tracks.unshift({ id, name: name ?? t("edit.trackN", { n: next.tracks.length + 1 }), hidden: false, muted: false, locked: false });
  return { project: next, trackId: id };
}

function kindOf(p: Project, sources: Sources, assetId: string): PresetKind {
  const a = p.assets.find((x) => x.id === assetId);
  if (a?.type === "hyperframes" || a?.type === "remotion") return "animation";
  const k = sources[assetId]?.kind ?? a?.type;
  return k === "image" || k === "audio" ? k : "video";
}

/** One clip of `assetId` at `start` on a new (or the given) track, with `preset` applied. */
function placeOne(p0: Project, sources: Sources, o: { assetId: string; start: number; preset?: ResolvedPreset; trackName?: string; trackId?: string; bottom?: boolean }): { project: Project; clipId: string } {
  let p = p0;
  const kind = kindOf(p, sources, o.assetId);
  let trackId = o.trackId;
  if (trackId) {
    if (!p.tracks.some((tt) => tt.id === trackId)) throw new Error(t("server.noTrack", { trackId }));
  } else ({ project: p, trackId } = kind === "audio" || o.bottom ? bottomTrack(p, o.trackName) : addTrack(p, o.trackName));
  const imageDuration = kind === "image" ? o.preset?.duration : undefined;
  const r = addClip(p, sources, { assetId: o.assetId, trackId: trackId!, start: o.start, duration: imageDuration });
  const i = r.project.clips.findIndex((c) => c.id === r.clipId);
  const info = sources[o.assetId];
  const clip = applyPreset(r.project.clips[i], o.preset ?? {}, { source: { width: info?.width ?? 0, height: info?.height ?? 0 }, frame: frameSize(r.project), kind });
  try {
    clampFades(clip, lengthOf(clip, sources, r.project.assets));
  } catch {
    /* no length known: leave the fades */
  }
  r.project.clips[i] = clip;
  return r;
}

/** One clip at the playhead (or where it was dropped), with the preset applied; and its sound, if it brings one. */
export function placeRecurso(p0: Project, sources: Sources, o: PlaceOptions): { project: Project; clipId: string; also?: string } {
  const start = Math.max(0, o.start ?? o.playhead);
  const r = placeOne(p0, sources, { assetId: o.assetId, start, preset: o.preset, trackName: o.trackName, trackId: o.trackId });
  if (!o.with) return r;
  const clip = r.project.clips.find((c) => c.id === r.clipId)!;
  const w = placeOne(r.project, sources, { assetId: o.with.assetId, start: clip.start, preset: o.with.preset, bottom: true });
  return { project: w.project, clipId: r.clipId, also: w.clipId };
}

/** The Music tab and `use_music`: a background track for the whole video (30 %, ducking, 2 s fade out). */
export function placeMusic(p0: Project, sources: Sources, o: { assetId: string; duration: number }): { project: Project; clipId: string } {
  const name = t("cat.music");
  let p = p0;
  let trackId = p.tracks.find((tt) => tt.name === name)?.id;
  if (!trackId) ({ project: p, trackId } = bottomTrack(p, name));
  const info = sources[o.assetId];
  const len = info?.duration ?? 5;
  const fullLength = o.duration > 0.5 ? o.duration : undefined;
  const dur = fullLength ? Math.min(len, fullLength) : undefined;
  const r = addClip(p, sources, { assetId: o.assetId, trackId, start: 0, duration: dur && dur > 0 ? dur : undefined });
  const c = r.project.clips.find((x) => x.id === r.clipId)!;
  // Background music goes down by itself while someone speaks (core/ducking.ts).
  c.audio = { ...c.audio, volume: 0.3, duck: {} };
  c.transitionOut = { type: "dissolve", duration: 2 };
  return r;
}
