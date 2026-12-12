/**
 * Ready-made caption looks: one click sets the look of the subtitles (colors,
 * outline, box, shadow, capitals, size, animation and how much shows at once)
 * and keeps the placement and the font (the person's brand font stays).
 * Sizes are for a 1080 px short side and scale with the frame, like "my
 * default" look (`CaptionPreset`).
 *
 * Runs in the browser too: no Node imports.
 */
import type { SubtitleStyle } from "../schema/project.js";
import { t } from "../i18n/index.js";
import { applyCaptionPreset, type CaptionPreset } from "./captions.js";

export type CaptionLookId = "destaque" | "limpa" | "karaoke" | "jornal" | "marca" | "pop";

export interface CaptionLook {
  id: CaptionLookId;
  readonly label: string;
  /** Every look field, so applying one never keeps a part of the previous look (null: remove). */
  preset: CaptionPreset;
}

type LookStyle = Omit<Partial<SubtitleStyle>, "backgroundColor"> & { backgroundColor: string | null };

const BASE = {
  bold: true,
  italic: false,
  color: "#FFFFFF",
  outlineColor: "#000000",
  backgroundOpacity: 0.6,
  highlightColor: "#FC831E",
  boxColor: "#FC831E",
  dimOpacity: 0.45,
  emphasisScale: 1.3,
  wordsPerGroup: 5,
  letterSpacing: -0.5,
  lines: "one",
  uppercase: false,
  shadow: true,
} satisfies Partial<SubtitleStyle>;

const look = (id: CaptionLookId, key: Parameters<typeof t>[0], style: LookStyle): CaptionLook => ({
  id,
  get label() {
    return t(key);
  },
  preset: { ref: 1080, style: { ...BASE, ...style } as Partial<SubtitleStyle> },
});

/** The looks offered, in gallery order. */
export const CAPTION_LOOKS: CaptionLook[] = [
  // The default look: white with a dark outline, the spoken word in orange.
  look("destaque", "captionStyle.look_destaque", { fontSize: 76, outlineColor: "#0D2428", outlineWidth: 6, backgroundColor: null, animation: "palavra" }),
  // Clean: thin outline and a soft shadow, words rise in, up to two lines.
  look("limpa", "captionStyle.look_limpa", { fontSize: 64, outlineWidth: 3, backgroundColor: null, animation: "subir", lines: "two", letterSpacing: 0 }),
  // Yellow karaoke: the phrase fills with yellow as it is said.
  look("karaoke", "captionStyle.look_karaoke", { fontSize: 76, outlineWidth: 6, backgroundColor: null, animation: "karaoke", highlightColor: "#FFD400" }),
  // News box: capitals on a dark box, the spoken word in yellow.
  look("jornal", "captionStyle.look_jornal", { fontSize: 58, outlineWidth: 0, backgroundColor: "#101418", backgroundOpacity: 0.85, animation: "cor", highlightColor: "#FFD400", lines: "two", letterSpacing: 0.5, uppercase: true, shadow: false }),
  // Word marker: capitals, a purple box behind the spoken word.
  look("marca", "captionStyle.look_marca", { fontSize: 78, outlineWidth: 4, backgroundColor: null, animation: "caixa", boxColor: "#7C3AED", uppercase: true, wordsPerGroup: 4 }),
  // Word pop: one big word at a time, popping in.
  look("pop", "captionStyle.look_pop", { fontSize: 112, outlineWidth: 8, backgroundColor: null, animation: "palavra", highlightColor: "#FFE14D", lines: "word", uppercase: true }),
];

/** The style fields of a look for a frame size (an `undefined` value removes the field). */
export function captionLookStyle(lookId: CaptionLookId, width: number, height: number): Partial<Record<keyof SubtitleStyle, unknown>> {
  const l = CAPTION_LOOKS.find((x) => x.id === lookId);
  if (!l) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(applyCaptionPreset(l.preset, width, height))) out[k] = v === null ? undefined : v;
  return out as Partial<Record<keyof SubtitleStyle, unknown>>;
}

/** The look a style is in (its colors, box, capitals, animation and line mode), if any. */
export function currentCaptionLook(style: SubtitleStyle): CaptionLookId | undefined {
  const keys = ["color", "outlineColor", "animation", "lines", "uppercase"] as const;
  return CAPTION_LOOKS.find((l) => {
    const p = l.preset.style as Record<string, unknown>;
    if (!keys.every((k) => p[k] === style[k])) return false;
    if ((p.backgroundColor ?? undefined) !== style.backgroundColor) return false;
    if (p.animation === "caixa" && p.boxColor !== style.boxColor) return false;
    if (["palavra", "karaoke", "cor", "negrito", "foco"].includes(String(p.animation)) && p.highlightColor !== style.highlightColor) return false;
    return true;
  })?.id;
}
