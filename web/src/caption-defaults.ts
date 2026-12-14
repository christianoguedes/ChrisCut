/**
 * The person's caption looks, kept in the user settings:
 *
 * - the saved styles (S3 "My styles", `captionStyles`) and the default one
 *   (`captionStyleDefault`): used by Automatic and by new projects;
 * - "my default" (`captionStyle`, with the settings' `captionFont`): the look
 *   of the default style, also read and written by older versions and by the
 *   inspector's ☆ / ↺ buttons;
 * - the last look used (`captionStyleLast`, docs/TEXT-JOURNEY.md 9.1 D2),
 *   saved or not: written (debounced) whenever `subtitles.style` changes, and
 *   the look new projects and the Text workspace start from.
 *
 * Every look is a `CaptionPreset` (src/core/captions.ts): a custom animation
 * travels with its code and is written into the project when applied.
 */
import { api } from "./api.js";
import {
  applyCaptionPreset,
  captionPreset,
  captionPresetMatches,
  defaultCaptionStyle,
  type CaptionPreset,
  type SavedCaptionStyle,
} from "../../src/core/captions.js";
import { frameSize, type Project, type SubtitleStyle } from "../../src/schema/project.js";
import type { SettingsView } from "../../src/server/types.js";
import { customCaptionState } from "./engine/subtitles.js";

type StyleFields = Partial<Record<keyof SubtitleStyle, unknown>>;
type Change = (patch: Partial<SubtitleStyle>) => void;
type CaptionSettings = Pick<SettingsView, "captionFont" | "captionStyle" | "captionStyles" | "captionStyleDefault" | "captionStyleLast">;
type SettingsPatch = Partial<CaptionSettings>;

let font: string | undefined;
let preset: CaptionPreset | undefined;
let styles: SavedCaptionStyle[] = [];
let defaultId: string | undefined;
let last: CaptionPreset | undefined;
const listeners = new Set<() => void>();

/** Keeps the looks of the settings (at start and after the settings change). */
export function setCaptionDefaults(v: CaptionSettings): void {
  font = v.captionFont;
  preset = v.captionStyle as CaptionPreset | undefined;
  styles = (v.captionStyles ?? []).map((s) => ({ id: s.id, name: s.name, style: s.style as CaptionPreset }));
  defaultId = v.captionStyleDefault ?? styles[0]?.id;
  last = v.captionStyleLast as CaptionPreset | undefined;
  for (const fn of listeners) fn();
}

/** Called after the saved looks change (a style saved, renamed, deleted, made default). Returns the unsubscribe. */
export function onCaptionDefaults(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The settings route takes these keys (the shared client type lists only the older ones). */
async function save(patch: SettingsPatch): Promise<void> {
  const v = await api.saveSettings(patch as Parameters<typeof api.saveSettings>[0]);
  setCaptionDefaults(v);
}

/** True once the person saved a look of their own. */
export const hasMyCaptionStyle = (): boolean => !!preset;

/** The custom animation "my default" carries (its code is written into the project when applied). */
export const myCustomCaption = (): CaptionPreset["custom"] => preset?.custom;

/** The saved styles, in order. */
export const savedCaptionStyles = (): SavedCaptionStyle[] => styles;

/** Id of the default saved style. */
export const defaultCaptionStyleId = (): string | undefined => defaultId;

/** The last look used (D2), if one was kept. */
export const lastCaptionPreset = (): CaptionPreset | undefined => last;

/**
 * The style fields of a look for a frame size: the built-in look, the
 * settings' font, then the look itself. An `undefined` value removes the field.
 * A custom animation needs its file in the project: without it, the default animation.
 */
export function captionPresetFields(p: CaptionPreset | undefined, width: number, height: number): StyleFields {
  const out: Record<string, unknown> = { ...defaultCaptionStyle(width, height), ...(font ? { fontFamily: font } : {}) };
  if (p) for (const [k, v] of Object.entries(applyCaptionPreset(p, width, height))) out[k] = v === null ? undefined : v;
  if (out.animation === "custom" && !p?.custom) out.animation = defaultCaptionStyle(width, height).animation;
  return out as StyleFields;
}

/**
 * Applies a look to the project through `change` (one undo step). When it
 * carries a custom animation, the server first writes the animation's file
 * into the project, then the style points at it.
 */
export async function applyCaptionLook(p: CaptionPreset | undefined, width: number, height: number, change: Change): Promise<void> {
  const style = captionPresetFields(p, width, height) as Partial<SubtitleStyle>;
  const custom = p?.custom;
  if (!custom || style.animation !== "custom") return change(style);
  const r = await api.writeCaptionAnimation(custom);
  change({ ...style, custom: r.custom });
}

/**
 * The style fields of "my default" for a frame size: the built-in look, the
 * settings' font, then the saved look. An `undefined` value removes the field.
 */
export function myCaptionStyle(width: number, height: number): StyleFields {
  return captionPresetFields(preset, width, height);
}

/** Applies "my default" to the project through `change` (one undo step). */
export function applyMyCaptionStyle(width: number, height: number, change: Change): Promise<void> {
  return applyCaptionLook(preset, width, height, change);
}

/** The default saved style's look (else "my default"). */
export function defaultCaptionPreset(): CaptionPreset | undefined {
  return styles.find((s) => s.id === defaultId)?.style ?? preset;
}

/** The look the Text workspace (Automatic, S3) and new projects start from: the last one used (D2), else the default style. */
export function lastOrDefaultCaptionPreset(): CaptionPreset | undefined {
  return last ?? defaultCaptionPreset();
}

/** The style fields of `lastOrDefaultCaptionPreset()` for a frame size. */
export function lastOrDefaultCaptionStyle(width: number, height: number): StyleFields {
  return captionPresetFields(lastOrDefaultCaptionPreset(), width, height);
}

/** Applies `lastOrDefaultCaptionPreset()` through `change` (one undo step; a custom animation is written into the project first). */
export function applyLastOrDefaultCaptionStyle(width: number, height: number, change: Change): Promise<void> {
  return applyCaptionLook(lastOrDefaultCaptionPreset(), width, height, change);
}

/** The id of the saved style the look in use is in (the first that matches), or undefined ("Custom"). */
export function matchingCaptionStyle(st: SubtitleStyle, width: number, height: number): string | undefined {
  return styles.find((s) => captionPresetMatches(st, s.style, width, height))?.id;
}

/** The checked code of the project's custom animation, when the preview has it (so the look can travel). */
function customCode(st: SubtitleStyle): string | undefined {
  if (st.animation !== "custom" || !st.custom) return undefined;
  const c = customCaptionState();
  return c?.code && (!c.path || !st.custom.path || c.path === st.custom.path) ? c.code : undefined;
}

/** The look in use as a preset with its position and width (and a custom animation's code). */
export function currentCaptionPreset(st: SubtitleStyle, width: number, height: number): CaptionPreset {
  return captionPreset(st, width, height, customCode(st), { place: true });
}

/**
 * Saves a style as "my default" (and its font as the settings' caption font).
 * A custom animation goes with its code (`customCode`: the checked code the
 * server gave the preview), so it can be written into other projects.
 */
export async function saveMyCaptionStyle(style: SubtitleStyle, width: number, height: number, code?: string): Promise<void> {
  const p = captionPreset(style, width, height, code);
  await save({ captionStyle: p as SettingsView["captionStyle"], captionFont: style.fontFamily });
}

/** Saves the list of styles (and the default). */
export function saveCaptionStyles(list: SavedCaptionStyle[], def?: string): Promise<void> {
  return save({
    captionStyles: list.map((s) => ({ id: s.id, name: s.name, style: s.style as NonNullable<SettingsView["captionStyle"]> })),
    ...(def ? { captionStyleDefault: def } : {}),
  });
}

/** Adds the look in use as a new named style; returns its id. */
export async function addCaptionStyle(name: string, st: SubtitleStyle, width: number, height: number): Promise<string> {
  const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  await saveCaptionStyles([...styles, { id, name: name.trim(), style: currentCaptionPreset(st, width, height) }]);
  return id;
}

/** Makes a saved style the default one. */
export function makeDefaultCaptionStyle(id: string): Promise<void> {
  return save({ captionStyleDefault: id });
}

/** Renames a saved style. */
export function renameCaptionStyle(id: string, name: string): Promise<void> {
  return saveCaptionStyles(styles.map((s) => (s.id === id ? { ...s, name: name.trim() } : s)));
}

/** Deletes a saved style (never the last one); the default moves to the first when it was the default. */
export function deleteCaptionStyle(id: string): Promise<void> {
  const rest = styles.filter((s) => s.id !== id);
  if (!rest.length || rest.length === styles.length) return Promise.resolve();
  return saveCaptionStyles(rest, defaultId === id ? rest[0].id : defaultId);
}

// ---- The last look used (D2)

/** Milliseconds a change waits before it is written (a drag or a burst of clicks writes once). */
const REMEMBER_DELAY = 800;
let seenKey: string | null = null;
let seenStyle: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let pending: { st: SubtitleStyle; width: number; height: number; tries: number } | null = null;

async function writeLast(): Promise<void> {
  timer = null;
  const job = pending;
  if (!job) return;
  // A custom animation travels with its code: wait (a little) for the preview to have it.
  if (job.st.animation === "custom" && job.st.custom && !customCode(job.st)) {
    if (job.tries < 10) {
      job.tries++;
      timer = setTimeout(() => void writeLast(), REMEMBER_DELAY);
    } else pending = null;
    return;
  }
  pending = null;
  const p = currentCaptionPreset(job.st, job.width, job.height);
  if (last && JSON.stringify(last) === JSON.stringify(p)) return;
  last = p;
  try {
    await api.saveSettings({ captionStyleLast: p } as Parameters<typeof api.saveSettings>[0]);
  } catch {
    /* not saved now: the next change tries again */
  }
}

/**
 * Remembers the look in use as the last one (D2) when `subtitles.style`
 * changes. The first look seen of a project only sets the starting point
 * (opening a project changes nothing).
 */
export function rememberCaptionStyle(p: Project | undefined | null): void {
  if (!p) return;
  const { width, height } = frameSize(p);
  const key = `${p.name ?? ""}|${width}x${height}`;
  const sig = JSON.stringify(p.subtitles.style);
  if (key !== seenKey) {
    seenKey = key;
    seenStyle = sig;
    return;
  }
  if (sig === seenStyle) return;
  seenStyle = sig;
  pending = { st: p.subtitles.style, width, height, tries: 0 };
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void writeLast(), REMEMBER_DELAY);
}
