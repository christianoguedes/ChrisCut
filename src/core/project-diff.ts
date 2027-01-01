/**
 * What changed between two versions of the project, as short English lines
 * for the assistant (the `<since-last-turn>` block of a chat message:
 * src/server/chat.ts). The strongest sign of a preference is the person fixing
 * the assistant's work in the interface; this is how the assistant sees it.
 *
 * Only what changes the video is compared: the `editor` field (playhead,
 * selection, zoom), the render settings and library files without a clip are
 * left out, and so are numeric differences under 0.005.
 *
 * Pure (no Node).
 */
import { frameSize, isAnimationAsset, type Clip, type Project } from "../schema/project.js";
import { likelyMusic } from "./auto-edit.js";

const EPS = 0.005;
const num = (n: number) => String(Math.round(n * 100) / 100);
const secs = (n: number) => `${n.toFixed(2)} s`;
const differs = (a: number | undefined, b: number | undefined) => (a === undefined || b === undefined ? a !== b : Math.abs(a - b) >= EPS);

function same(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < EPS;
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b as object).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function show(v: unknown): string {
  if (v === undefined || v === null) return "none";
  if (typeof v === "number") return num(v);
  if (typeof v === "string") return `"${v.length > 60 ? `${v.slice(0, 59)}…` : v}"`;
  if (typeof v === "boolean") return v ? "on" : "off";
  const s = JSON.stringify(v);
  return s.length > 60 ? `${s.slice(0, 59)}…` : s;
}

/** A clip's asset in a few words: `video "b-roll.mp4"`, `animation "Title"`, `music "song.mp3"`. */
function assetWords(p: Project, c: Clip): string {
  const a = p.assets.find((x) => x.id === c.asset);
  if (!a) return `asset "${c.asset}"`;
  const name = c.name ?? a.name ?? a.path.split(/[\\/]/).pop() ?? a.id;
  const kind = isAnimationAsset(a) ? "animation" : likelyMusic(p, a.id) ? "music" : a.type;
  return `${kind} "${name}"`;
}

/** A clip's length on the timeline from its own fields (no media info here); undefined when it plays to the end of its file. */
function lengthOf(c: Clip): number | undefined {
  if (c.duration !== undefined) return c.duration;
  if (c.out !== undefined) return (c.out - c.in) / (c.speed ?? 1);
  return undefined;
}

function clipSpan(c: Clip): string {
  const len = lengthOf(c);
  return len === undefined ? `from ${secs(c.start)}` : `${c.start.toFixed(2)}–${(c.start + len).toFixed(2)} s`;
}

function clipChanges(a: Clip, b: Clip): string[] {
  const out: string[] = [];
  if (a.track !== b.track) out.push(`moved to track "${b.track}"`);
  if (differs(a.start, b.start)) out.push(`moved ${num(a.start)} → ${num(b.start)} s`);
  const trim: string[] = [];
  if (differs(a.in, b.in)) trim.push(`in ${num(a.in)} → ${num(b.in)}`);
  if (differs(a.out, b.out)) trim.push(`out ${a.out === undefined ? "end" : num(a.out)} → ${b.out === undefined ? "end" : num(b.out)}`);
  if (differs(a.duration, b.duration)) trim.push(`duration ${a.duration === undefined ? "auto" : num(a.duration)} → ${b.duration === undefined ? "auto" : num(b.duration)}`);
  if (trim.length) out.push(`trimmed (${trim.join(", ")})`);
  if (differs(a.speed ?? 1, b.speed ?? 1)) out.push(`speed ${num(a.speed ?? 1)} → ${num(b.speed ?? 1)}`);
  if (!!a.reverse !== !!b.reverse) out.push(b.reverse ? "set to play in reverse" : "set to play forwards");

  const aa = a.audio;
  const ba = b.audio;
  if (differs(aa.volume, ba.volume)) out.push(`volume ${num(aa.volume)} → ${num(ba.volume)}`);
  if (aa.muted !== ba.muted) out.push(ba.muted ? "muted" : "unmuted");
  if (differs(aa.fadeIn ?? 0, ba.fadeIn ?? 0) || differs(aa.fadeOut ?? 0, ba.fadeOut ?? 0)) out.push("audio fades changed");
  if (!same(aa.voice, ba.voice)) out.push(!ba.voice ? "voice cleaning turned off" : !aa.voice ? "voice cleaning turned on" : "voice cleaning changed");
  if (!same(aa.duck, ba.duck)) out.push(!ba.duck ? "ducking turned off" : !aa.duck ? "ducking turned on" : "ducking changed");

  const tKeys = [...new Set([...Object.keys(a.transform), ...Object.keys(b.transform)])].filter((k) => !same((a.transform as Record<string, unknown>)[k], (b.transform as Record<string, unknown>)[k]));
  if (tKeys.length) out.push(`transform (${tKeys.map((k) => `${k} ${show((a.transform as Record<string, unknown>)[k])} → ${show((b.transform as Record<string, unknown>)[k])}`).join(", ")})`);

  const ak = (a.keyframes ?? {}) as Record<string, unknown>;
  const bk = (b.keyframes ?? {}) as Record<string, unknown>;
  const kKeys = [...new Set([...Object.keys(ak), ...Object.keys(bk)])].filter((k) => !same(ak[k], bk[k]));
  if (kKeys.length) out.push(`keyframes changed (${kKeys.join(", ")})`);

  if (!same(a.crop, b.crop)) out.push(!b.crop ? "crop removed" : "crop changed");
  if (!same(a.backdrop, b.backdrop)) out.push(!b.backdrop ? "backdrop off" : !a.backdrop ? "backdrop on" : "backdrop changed");
  if (!!a.cutout !== !!b.cutout) out.push(b.cutout ? "cutout on" : "cutout off");
  if (!same(a.chromaKey, b.chromaKey)) out.push(!b.chromaKey ? "chroma key off" : !a.chromaKey ? "chroma key on" : "chroma key changed");
  if (!same(a.color, b.color)) out.push(!b.color ? "colour off" : !a.color ? "colour on" : "colour changed");
  for (const side of ["transitionIn", "transitionOut"] as const) {
    if (same(a[side], b[side])) continue;
    const where = side === "transitionIn" ? "at the start" : "at the end";
    out.push(!b[side] ? `dissolve ${where} removed` : !a[side] ? `dissolve ${where} added` : `dissolve ${where} changed`);
  }
  const av = a.variables ?? {};
  const bv = b.variables ?? {};
  const vKeys = [...new Set([...Object.keys(av), ...Object.keys(bv)])].filter((k) => !same(av[k], bv[k]));
  if (vKeys.length) out.push(`variables changed (${vKeys.map((k) => `${k}: ${show(av[k])} → ${show(bv[k])}`).join(", ")})`);
  if ((a.name ?? "") !== (b.name ?? "")) out.push(`renamed to ${show(b.name ?? "")}`);
  return out;
}

/**
 * What changed between two versions of the project, as short English lines for the assistant.
 * At most `max` lines (default 20), most telling first: the caption style, the format, clips
 * removed, added and changed, the captions, the tracks. No difference: `[]`.
 */
export function projectChanges(before: Project, after: Project, o: { max?: number } = {}): string[] {
  const max = Math.max(2, o.max ?? 20);
  const lines: string[] = [];

  // 1. Caption style.
  const sa = before.subtitles.style as Record<string, unknown>;
  const sb = after.subtitles.style as Record<string, unknown>;
  for (const k of [...new Set([...Object.keys(sa), ...Object.keys(sb)])]) {
    if (same(sa[k], sb[k])) continue;
    if (k === "custom") {
      const { path: _pa, ...ca } = (sa.custom ?? {}) as Record<string, unknown>;
      const { path: _pb, ...cb } = (sb.custom ?? {}) as Record<string, unknown>;
      if (!same(ca, cb)) lines.push(`caption style: custom animation ${show(ca.name)} → ${show(cb.name)}`);
      continue;
    }
    lines.push(`caption style: ${k} ${show(sa[k])} → ${show(sb[k])}`);
  }

  // 2. Format.
  const fa = frameSize(before);
  const fb = frameSize(after);
  if (fa.width !== fb.width || fa.height !== fb.height) {
    const name = (p: Project, f: { width: number; height: number }) => ((p.format as { aspect?: string }).aspect && !(p.format as { width?: number }).width ? String((p.format as { aspect?: string }).aspect) : `${f.width}×${f.height}`);
    lines.push(`format: ${name(before, fa)} → ${name(after, fb)}`);
  }
  if (before.format.fps !== after.format.fps) lines.push(`frame rate: ${before.format.fps} → ${after.format.fps} fps`);

  // 3–5. Clips.
  const byId = (p: Project) => new Map(p.clips.map((c) => [c.id, c]));
  const ca = byId(before);
  const cb = byId(after);
  for (const c of before.clips) if (!cb.has(c.id)) lines.push(`removed clip "${c.id}" (${assetWords(before, c)}, ${clipSpan(c)})`);
  for (const c of after.clips) if (!ca.has(c.id)) lines.push(`added clip "${c.id}" (${assetWords(after, c)}) at ${secs(c.start)} on track "${c.track}"`);
  for (const b of after.clips) {
    const a = ca.get(b.id);
    if (!a) continue;
    const ch = clipChanges(a, b);
    if (ch.length) lines.push(`clip "${b.id}": ${ch.join("; ")}`);
  }

  // 6. Captions: counts only.
  if (before.subtitles.hidden !== after.subtitles.hidden) lines.push(after.subtitles.hidden ? "captions hidden" : "captions shown");
  const ia = before.subtitles.items;
  const ib = after.subtitles.items;
  if (!same(ia, ib)) {
    // Matched by their start time (a caption edited in place keeps it).
    const at = (s: { start: number; clip?: string }) => `${s.clip ?? ""}@${s.start.toFixed(2)}`;
    const ma = new Map(ia.map((s) => [at(s), s]));
    const mb = new Map(ib.map((s) => [at(s), s]));
    let edited = 0;
    let removed = 0;
    let added = 0;
    for (const [k, s] of ma) {
      const n = mb.get(k);
      if (!n) removed++;
      else if (n.text !== s.text) edited++;
    }
    for (const k of mb.keys()) if (!ma.has(k)) added++;
    const parts = [edited ? `${edited} ${edited === 1 ? "text" : "texts"} edited` : "", removed ? `${removed} removed` : "", added ? `${added} added` : ""].filter(Boolean);
    if (parts.length) lines.push(`captions: ${parts.join(", ")}`);
    else lines.push("captions: timing or position changed");
  }

  // 7. Tracks.
  const ta = new Map(before.tracks.map((t) => [t.id, t]));
  const tb = new Map(after.tracks.map((t) => [t.id, t]));
  for (const t of before.tracks) if (!tb.has(t.id)) lines.push(`track "${t.id}" removed`);
  for (const t of after.tracks) {
    const a = ta.get(t.id);
    if (!a) lines.push(`track "${t.id}" added`);
    else {
      if (a.hidden !== t.hidden) lines.push(`track "${t.id}" ${t.hidden ? "hidden" : "shown"}`);
      if (a.muted !== t.muted) lines.push(`track "${t.id}" ${t.muted ? "muted" : "unmuted"}`);
    }
  }

  if (lines.length <= max) return lines;
  return [...lines.slice(0, max - 1), `… and ${lines.length - (max - 1)} more changes`];
}
