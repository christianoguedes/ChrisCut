/**
 * Static subtitles for the final render as an ASS file (drawn by libass via
 * ffmpeg's `ass` filter). Coordinates are output pixels: PlayRes = frame size.
 *
 * Positioning rule (same in the preview): the text block is anchored at its
 * BOTTOM; `x` is its center (align=center), left edge (left) or right edge
 * (right); `y` is the bottom of the block.
 *
 * Phase 4 replaces this with animated subtitles rendered by headless Chrome.
 */
import { frameSize, type Project, type SubtitleItem } from "../schema/project.js";
import { STATIC_SHADOW, STATIC_SHADOW_OPACITY } from "../core/captions.js";

/** "#RRGGBB" + opacity (0..1) → ASS "&HAABBGGRR" (AA: 00 = opaque). */
function assColor(hex: string, opacity = 1): string {
  const r = hex.slice(1, 3);
  const g = hex.slice(3, 5);
  const b = hex.slice(5, 7);
  const a = Math.round((1 - opacity) * 255)
    .toString(16)
    .padStart(2, "0");
  return `&H${a}${b}${g}${r}`.toUpperCase();
}

function assTime(t: number): string {
  const cs = Math.round(t * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const r = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(r).padStart(2, "0")}`;
}

function assText(t: string): string {
  return t.replace(/\\/g, "\\\\").replace(/\{/g, "(").replace(/\}/g, ")").replace(/\r?\n/g, "\\N");
}

/**
 * A subtitle's limit as written in the file, for a render at `fps`. A phrase shows on the
 * frames whose time is inside it (`start <= t < end`, as in the editor), so the limit is
 * written in the middle of the frame before the first one it holds: ffmpeg hands libass each
 * frame's time cut to whole milliseconds from a floating-point product, and a limit written
 * exactly on a frame's time fell on either side of it (a phrase one frame late, and a render
 * made in pieces different from one made in one go). The file counts in hundredths of a
 * second; above about 80 frames a second no hundredth is safely inside a frame, and the
 * limit is written as it is.
 */
function frameLimit(t: number, fps: number): number {
  const first = Math.ceil(t * fps - 1e-6);
  if (first <= 0) return 0;
  const middle = (first - 0.5) / fps;
  const written = Math.round(middle * 100) / 100;
  return Math.abs(written - middle) <= 0.5 / fps - 0.001 ? written : t;
}

/**
 * Builds the .ass file. `k` scales every pixel value (draft renders). `fps`: the render's
 * frame rate (the phrases start and end on the frames the editor shows them on).
 */
export function buildAss(project: Project, W: number, H: number, k = 1, fps?: number): string {
  const at = (t: number) => assTime(fps ? frameLimit(t, fps) : t);
  const s = project.subtitles.style;
  const full = frameSize(project);
  const maxWidth = (s.maxWidth ?? full.width * 0.85) * k;
  const margin = Math.max(0, Math.round((W - maxWidth) / 2));
  const an = s.align === "left" ? 1 : s.align === "right" ? 3 : 2;
  const box = !!s.backgroundColor;
  const fontSize = Math.round(s.fontSize * k);
  // Drop shadow (static subtitles: only when asked): straight down, like the animated ones, in `shadowColor` (BackColour).
  const shadow = !box && s.shadow === true ? Math.max(1, Math.round(s.fontSize * STATIC_SHADOW * k)) : 0;

  const style = [
    "Default",
    s.fontFamily,
    fontSize,
    assColor(s.color),
    assColor(s.color),
    box ? assColor(s.backgroundColor!, s.backgroundOpacity) : assColor(s.outlineColor),
    box ? assColor(s.backgroundColor!, s.backgroundOpacity) : assColor(s.shadowColor ?? "#000000", STATIC_SHADOW_OPACITY),
    s.bold ? -1 : 0,
    s.italic ? -1 : 0,
    0,
    0,
    100,
    100,
    +((s.letterSpacing ?? 0) * k).toFixed(2),
    0,
    box ? 3 : 1,
    box ? Math.round(fontSize * 0.25) : +(s.outlineWidth * k).toFixed(2),
    shadow,
    an,
    margin,
    margin,
    0,
    1,
  ].join(",");

  const pos = (it: SubtitleItem) => {
    const x = (it.x ?? s.x ?? full.width / 2) * k;
    const y = (it.y ?? s.y ?? full.height * 0.8) * k;
    return `{\\an${an}\\pos(${Math.round(x)},${Math.round(y)})${shadow ? `\\xshad0\\yshad${shadow}` : ""}}`;
  };

  const events = project.subtitles.items
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((it) => `Dialogue: 0,${at(it.start)},${at(it.end)},Default,,0,0,0,,${pos(it)}${assText(s.uppercase ? it.text.toUpperCase() : it.text)}`);

  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: ${style}`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events,
    "",
  ].join("\n");
}
