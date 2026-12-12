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

/**
 * The style fields of "my default" for a frame size: the built-in look, the
 * settings' font, then the saved look. An `undefined` value removes the field.
 */
export function myCaptionStyle(width: number, height: number): Partial<Record<keyof SubtitleStyle, unknown>> {
  const out: Record<string, unknown> = { ...defaultCaptionStyle(width, height), ...(font ? { fontFamily: font } : {}) };
  if (preset) for (const [k, v] of Object.entries(applyCaptionPreset(preset, width, height))) out[k] = v === null ? undefined : v;
  return out as Partial<Record<keyof SubtitleStyle, unknown>>;
}

/** Saves a style as "my default" (and its font as the settings' caption font). */
export async function saveMyCaptionStyle(style: SubtitleStyle, width: number, height: number): Promise<void> {
  const p = captionPreset(style, width, height);
  await api.saveSettings({ captionStyle: p as SettingsView["captionStyle"], captionFont: style.fontFamily });
  preset = p;
  font = style.fontFamily;
}
