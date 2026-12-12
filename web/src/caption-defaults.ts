/**
 * The person's own default caption look: the font chosen in the settings and
 * the style saved with "save as my default" (a `CaptionPreset`, kept in the
 * user settings). Used by the "default style" button of the inspector and the
 * transcription screen, and by new projects (on the server).
 */
import { api } from "./api.js";
import { applyCaptionPreset, captionPreset, defaultCaptionStyle, type CaptionPreset } from "../../src/core/captions.js";
import type { SubtitleStyle } from "../../src/schema/project.js";
import type { SettingsView } from "../../src/server/types.js";

let font: string | undefined;
let preset: CaptionPreset | undefined;

/** Keeps the defaults of the settings (at start and after the settings change). */
export function setCaptionDefaults(v: Pick<SettingsView, "captionFont" | "captionStyle">): void {
  font = v.captionFont;
  preset = v.captionStyle as CaptionPreset | undefined;
}

/** True once the person saved a look of their own. */
export const hasMyCaptionStyle = (): boolean => !!preset;

/** The custom animation "my default" carries (its code is written into the project when applied). */
export const myCustomCaption = (): CaptionPreset["custom"] => preset?.custom;

/**
 * The style fields of "my default" for a frame size: the built-in look, the
 * settings' font, then the saved look. An `undefined` value removes the field.
 */
export function myCaptionStyle(width: number, height: number): Partial<Record<keyof SubtitleStyle, unknown>> {
  const out: Record<string, unknown> = { ...defaultCaptionStyle(width, height), ...(font ? { fontFamily: font } : {}) };
  if (preset) for (const [k, v] of Object.entries(applyCaptionPreset(preset, width, height))) out[k] = v === null ? undefined : v;
  // A custom animation needs its file in the project: `applyMyCaptionStyle` writes it.
  if (out.animation === "custom" && !preset?.custom) out.animation = defaultCaptionStyle(width, height).animation;
  return out as Partial<Record<keyof SubtitleStyle, unknown>>;
}

/**
 * Applies "my default" to the project through `change` (one undo step). When
 * it carries a custom animation, the server first writes the animation's file
 * into the project, then the style points at it.
 */
export async function applyMyCaptionStyle(width: number, height: number, change: (patch: Partial<SubtitleStyle>) => void): Promise<void> {
  const style = myCaptionStyle(width, height) as Partial<SubtitleStyle>;
  const custom = preset?.custom;
  if (!custom || style.animation !== "custom") return change(style);
  const r = await api.writeCaptionAnimation(custom);
  change({ ...style, custom: r.custom });
}

/**
 * Saves a style as "my default" (and its font as the settings' caption font).
 * A custom animation goes with its code (`customCode`: the checked code the
 * server gave the preview), so it can be written into other projects.
 */
export async function saveMyCaptionStyle(style: SubtitleStyle, width: number, height: number, customCode?: string): Promise<void> {
  const p = captionPreset(style, width, height, customCode);
  await api.saveSettings({ captionStyle: p as SettingsView["captionStyle"], captionFont: style.fontFamily });
  preset = p;
  font = style.fontFamily;
}
