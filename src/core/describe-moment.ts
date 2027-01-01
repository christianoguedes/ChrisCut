/**
 * Text description of one instant of the edit, sent with every message to the
 * agent: the exact time and what is on screen (clips from top to bottom,
 * subtitle, transitions). Also finds a phrase in the subtitles (for "take a
 * screenshot where she says …").
 *
 * Runs in the browser too: no Node imports.
 */
import { transformAt } from "./animation.js";
import { cleanMarks, marksRange, type Marks } from "./marks.js";
import { activeClipsAt, opacityAt, sourceTimeAt, type ResolvedClip, type ResolvedTimeline } from "./timeline.js";
import type { Project } from "../schema/project.js";

/** 83.4 → "01:23.400" */
export function timecode(t: number): string {
  const ms = Math.round(Math.max(0, t) * 1000);
  const m = Math.floor(ms / 60000);
  const s = (ms % 60000) / 1000;
  return `${String(m).padStart(2, "0")}:${s.toFixed(3).padStart(6, "0")}`;
}

const n2 = (x: number) => (Math.round(x * 100) / 100).toString();

/** What a clip is, in words. */
const kindOf = (c: ResolvedClip): string =>
  c.asset.type === "hyperframes" ? "HyperFrames animation" : c.asset.type === "remotion" ? "Remotion animation" : c.source.kind === "image" ? "image" : c.source.kind === "audio" ? "audio" : "video";

export function describeMoment(project: Project, tl: ResolvedTimeline | null, t: number): string[] {
  const fps = project.format.fps;
  const lines = [`time: ${timecode(t)} (${t.toFixed(3)} s, frame ${Math.floor(t * fps + 1e-6)} at ${fps} fps)`];
  if (!tl) return [...lines, "on screen: (timeline unavailable)"];
  const tracks = new Map(project.tracks.map((tr, i) => [tr.id, { name: tr.name ?? tr.id, i }]));
  const active = activeClipsAt(tl, t).filter((c) => c.visible || c.source.kind === "audio");
  const visual = active.filter((c) => c.source.kind !== "audio" && c.visible).reverse(); // top first
  const audio = active.filter((c) => c.audible && (c.source.kind === "audio" || c.source.hasAudio));
  if (!visual.length) lines.push("on screen: nothing (only the background)");
  else {
    lines.push("on screen (top to bottom):");
    for (const c of visual) {
      const tr = tracks.get(c.clip.track);
      const tf = transformAt(c.clip, t - c.clip.start);
      const op = opacityAt(c, t);
      const bits = [
        `clip "${c.clip.id}"`,
        `${kindOf(c)} "${c.asset.name ?? c.asset.id}"`,
        `track "${tr?.name ?? c.clip.track}"`,
        `${n2(c.clip.start)}–${n2(c.clip.start + (c.clip.duration ?? c.duration))} s`,
      ];
      if (c.source.kind !== "image") bits.push(`shows ${n2(sourceTimeAt(c, t))} s of the file`);
      if (tf.scale !== 1) bits.push(`zoom ${n2(tf.scale)}`);
      if (tf.rotation) bits.push(`rotation ${n2(tf.rotation)}°`);
      if (tf.flipH && tf.flipV) bits.push("mirrored and flipped vertically");
      else if (tf.flipH) bits.push("mirrored");
      else if (tf.flipV) bits.push("flipped vertically");
      if (tf.x !== undefined || tf.y !== undefined) bits.push(`position ${n2(tf.x ?? 0)},${n2(tf.y ?? 0)}`);
      if (op < 0.999) bits.push(`opacity ${n2(op)}`);
      if (c.clip.chromaKey?.enabled) bits.push("chroma key");
      const col = c.clip.color;
      if (col && Object.keys(col).length) {
        const parts = [col.look ? `${col.look} look` : "", ...(["exposure", "contrast", "saturation", "temperature"] as const).filter((k) => col[k]).map((k) => `${k} ${col[k]! > 0 ? "+" : ""}${n2(col[k]!)}`), col.lut ? "a LUT file" : ""];
        bits.push(`colour: ${parts.filter(Boolean).join(", ")}`);
      }
      if (c.clip.role) bits.push(`role: ${c.clip.role}`);
      if (c.dissolve && t < c.dissolve.cut + c.dissolve.after) bits.push(`coming in by dissolve (cut at ${n2(c.dissolve.cut)} s)`);
      lines.push(`- ${bits.join(", ")}`);
    }
  }
  const sub = project.subtitles.hidden ? undefined : project.subtitles.items.findIndex((s) => t >= s.start && t < s.end);
  if (sub !== undefined && sub >= 0) {
    const s = project.subtitles.items[sub];
    lines.push(`subtitle ${sub} (${n2(s.start)}–${n2(s.end)} s): "${s.text}"`);
  } else lines.push("subtitle: none at this instant");
  if (audio.length) lines.push(`audio: ${audio.map((c) => `"${c.asset.name ?? c.asset.id}" (clip ${c.clip.id})`).join(", ")}`);
  return lines;
}

/** Clips named in the marked range; the rest is a count. */
const RANGE_CLIPS = 12;
const cut40 = (s: string) => {
  const one = s.replace(/\s+/g, " ").trim();
  return [...one].length > 40 ? `${[...one].slice(0, 39).join("")}…` : one;
};

/**
 * The marked range (In / Out, already cleaned) as the `<editor>` block says it: where it is, where
 * the block's own time `t` is next to it, and the clips and subtitles inside it.
 */
export function describeRange(project: Project, tl: ResolvedTimeline | null, marks: Marks, t: number): string[] {
  const fps = project.format.fps;
  const duration = tl?.duration ?? project.duration ?? undefined;
  const m = cleanMarks(marks, duration);
  const known = duration !== undefined || m.out !== undefined;
  const r = marksRange(m, duration ?? Infinity);
  if (!r) return ["marked range: none"];
  const frame = (x: number) => Math.floor(x * fps + 1e-6);
  const one = m.out === undefined ? ", only the In is marked: it runs to the end of the edit" : m.in === undefined ? ", only the Out is marked: it runs from the start of the edit" : "";
  const lines = [
    known
      ? `marked range: ${timecode(r.start)} → ${timecode(r.end)} (${r.start.toFixed(3)} s to ${r.end.toFixed(3)} s, ${(r.end - r.start).toFixed(3)} s long, frames ${frame(r.start)} to ${frame(r.end)} at ${fps} fps)${one}`
      : `marked range: ${timecode(r.start)} → the end of the edit (from ${r.start.toFixed(3)} s, frame ${frame(r.start)} at ${fps} fps)${one}`,
    `the time above is ${t < r.start ? "before" : t > r.end ? "after" : "inside"} the marked range`,
  ];
  if (!tl) return lines;

  const tracks = new Map(project.tracks.map((tr, i) => [tr.id, { name: tr.name ?? tr.id, i }]));
  const layer = (c: ResolvedClip) => tracks.get(c.clip.track)?.i ?? 0;
  const inside = tl.clips.filter((c) => c.start < r.end && c.end > r.start).sort((a, b) => layer(b) - layer(a) || a.start - b.start);
  const sound = (c: ResolvedClip) => c.source.kind === "audio";
  const clips = [...inside.filter((c) => !sound(c)), ...inside.filter(sound)]; // top first, then the audio
  if (!clips.length) lines.push("in the marked range: no clip");
  else {
    lines.push("in the marked range (top to bottom):");
    for (const c of clips.slice(0, RANGE_CLIPS))
      lines.push(`- clip "${c.clip.id}", ${kindOf(c)} "${c.asset.name ?? c.asset.id}", track "${tracks.get(c.clip.track)?.name ?? c.clip.track}", ${n2(c.start)}–${n2(c.end)} s`);
    if (clips.length > RANGE_CLIPS) lines.push(`- and ${clips.length - RANGE_CLIPS} more`);
  }
  if (project.subtitles.hidden) return lines;
  const subs = project.subtitles.items.flatMap((s, i) => (s.start < r.end && s.end > r.start ? [{ i, text: s.text }] : []));
  if (!subs.length) lines.push("subtitles in the marked range: none");
  else {
    const [a, b] = [subs[0]!, subs.at(-1)!];
    lines.push(`subtitles in the marked range: ${a.i} to ${b.i} (${subs.length}), from "${cut40(a.text)}" to "${cut40(b.text)}"`);
  }
  return lines;
}

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Subtitles containing `phrase` (accents, case and punctuation ignored): the time of the phrase inside each. */
export function findPhrase(project: Project, phrase: string): { index: number; time: number; text: string }[] {
  const q = norm(phrase);
  if (!q) return [];
  const out: { index: number; time: number; text: string }[] = [];
  project.subtitles.items.forEach((s, index) => {
    const text = norm(s.text);
    const at = text.indexOf(q);
    if (at < 0) return;
    // With word timings, the start of the first matching word; otherwise proportional to the position in the text.
    const words = s.words ?? [];
    let time = s.start + (s.end - s.start) * Math.min(0.95, (at + q.length / 2) / Math.max(1, text.length));
    if (words.length) {
      const first = q.split(" ")[0];
      const w = words.find((x) => norm(x.text).includes(first));
      if (w) time = Math.min(s.end - 0.01, w.start + Math.min(0.15, (w.end - w.start) / 2));
    }
    out.push({ index, time, text: s.text });
  });
  return out;
}
