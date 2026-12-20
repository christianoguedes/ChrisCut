/**
 * The style profile (docs/PLAN-AI-JOURNEY-MEMORY.md 7.2, 8.3): what the person usually chooses,
 * per kind of edit and field, as a PURE function of the observations of `learning.json`.
 * Nothing derived is stored. The decay is by rank (the last edits), not by date: someone who
 * edits once a month keeps their habits; the date only matters for the one-year limit.
 *
 * Browser-safe: no Node imports.
 */
import type { EditKind } from "./edit-digest.js";
import { OBS_DAYS, styleKey, type Forgotten, type Learning, type StyleObs } from "./learning.js";

export const HOW_WEIGHT = { asked: 1.5, chose: 1.25, kept: 1, result: 0.75 } as const;
export const HALF_LIFE_EDITS = 4;
export const PROFILE_MIN_SUPPORT = 2;
export const PROFILE_MIN_CONF = 0.6;
export const STRONG_SUPPORT = 3;
export const STRONG_CONF = 0.75;
/** The `<style-profile>` block's limit (characters). */
export const STYLE_PROFILE_MAX = 1500;
const DAY = 86_400_000;

export interface StyleDefault {
  value: string;
  /** Observations with this value. */
  support: number;
  /** Observations looked at. */
  of: number;
  conf: number;
  strength: "strong" | "likely";
  /** The newest edit that has this value (for the tooltip). */
  edit: string;
}

export interface ProfileOptions {
  crossKind: boolean;
  now: number;
  /** Tombstones: a forgotten (kind, field, value) is never returned. */
  forgotten?: readonly Forgotten[];
}

/** Step 1 of 7.2: the observations looked at, newest first. */
function looked(obs: readonly StyleObs[], kind: EditKind, field: string, o: ProfileOptions): StyleObs[] {
  const gone = new Set((o.forgotten ?? []).filter((f) => f.what === "style").map((f) => f.key));
  const usable = (x: StyleObs) => x.field === field && o.now - x.at <= OBS_DAYS * DAY && !gone.has(styleKey(kind, field, x.value));
  const byDate = (a: StyleObs, b: StyleObs) => b.at - a.at;
  let list = obs.filter((x) => x.kind === kind && usable(x)).sort(byDate);
  if (list.length < 2 && o.crossKind) list = obs.filter(usable).sort(byDate);
  return list;
}

/** What the person usually chooses for a field (null below the thresholds). */
export function styleDefault(obs: readonly StyleObs[], kind: EditKind, field: string, o: ProfileOptions): StyleDefault | null {
  const list = looked(obs, kind, field, o);
  if (!list.length) return null;
  const sums = new Map<string, { w: number; n: number; newest: number; edit: string }>();
  let total = 0;
  list.forEach((x, r) => {
    const w = HOW_WEIGHT[x.how] * 0.5 ** (r / HALF_LIFE_EDITS);
    total += w;
    const s = sums.get(x.value) ?? { w: 0, n: 0, newest: r, edit: x.edit };
    s.w += w;
    s.n++;
    sums.set(x.value, s);
  });
  let top: [string, { w: number; n: number; newest: number; edit: string }] | null = null;
  for (const e of sums) if (!top || e[1].w > top[1].w + 1e-12 || (Math.abs(e[1].w - top[1].w) <= 1e-12 && e[1].newest < top[1].newest)) top = e;
  const [value, s] = top!;
  const conf = s.w / total;
  if (s.n < PROFILE_MIN_SUPPORT || conf < PROFILE_MIN_CONF) return null;
  return { value, support: s.n, of: list.length, conf, strength: s.n >= STRONG_SUPPORT && conf >= STRONG_CONF ? "strong" : "likely", edit: s.edit };
}

/** What the last edit of that kind had. */
export function lastValue(obs: readonly StyleObs[], kind: EditKind, field: string, o: ProfileOptions): { value: string; edit: string; how: StyleObs["how"] } | null {
  const first = looked(obs, kind, field, o)[0];
  return first ? { value: first.value, edit: first.edit, how: first.how } : null;
}

/**
 * The lines of `<style-profile>` (and the digest request's `<habits>`): one per kind with at
 * least one default, fields in `order` (the registry's), then "in words" when the summary exists.
 * Within STYLE_PROFILE_MAX with the head sentence and the tags around.
 */
export function profileLines(l: Learning, now: number, order: readonly string[] = [], crossKind: (field: string) => boolean = () => false): string[] {
  const out: string[] = [];
  const fields = [...new Set([...order, ...l.style.obs.map((o) => o.field).filter((f) => !order.includes(f)).sort()])];
  for (const kind of ["talk", "footage", "animated"] as const) {
    const parts: string[] = [];
    const edits = new Set(l.style.obs.filter((o) => o.kind === kind).map((o) => o.edit)).size;
    if (!edits) continue;
    for (const f of fields) {
      const d = styleDefault(l.style.obs, kind, f, { crossKind: crossKind(f), now, forgotten: l.forgotten });
      if (d && l.style.obs.some((o) => o.kind === kind && o.field === f)) parts.push(`${f} ${d.value} ${d.support}/${d.of}`);
    }
    if (parts.length) out.push(`${kind} (${edits} ${edits === 1 ? "edit" : "edits"}): ${parts.join(" · ")}`);
  }
  if (out.length && l.style.summary?.text) out.push(`in words: ${l.style.summary.text}`);
  // Fit the block: the longest lines are cut first.
  const budget = STYLE_PROFILE_MAX - 260;
  while (out.join("\n").length > budget) {
    let i = 0;
    out.forEach((x, k) => {
      if (x.length > out[i].length) i = k;
    });
    const over = out.join("\n").length - budget;
    const cut = out[i].lastIndexOf(" · ", out[i].length - over - 1);
    if (cut <= 0) out[i] = out[i].slice(0, Math.max(0, out[i].length - over - 1)) + "…";
    else out[i] = out[i].slice(0, cut);
  }
  return out;
}

/** The `<style-profile>` block; "" when no field has a default. */
export function styleProfileBlock(lines: string[]): string {
  if (!lines.length || lines.every((x) => x.startsWith("in words:"))) return "";
  return [
    "<style-profile>",
    "What this person usually chooses, counted by the editor over their latest edits (value, in how many of the edits counted). A habit, not a rule: this conversation and the memories win over it.",
    ...lines,
    "</style-profile>",
  ].join("\n");
}
