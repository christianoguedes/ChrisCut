/**
 * Advanced render options, chosen per render (never stored in the project):
 * the output format, frame rate, resolution and bitrates. Every field is
 * optional: left out, the project's settings apply (`project.render` and
 * `project.format`). Pure: the render dialog in `web/` reuses it.
 */

/** mp4: H.264 · hevc: H.265 in MP4 · prores: ProRes 422 HQ in MOV · webm: VP9 + Opus · audio: AAC in M4A (no picture). */
export type RenderFormat = "mp4" | "hevc" | "prores" | "webm" | "audio";

export const RENDER_FORMATS: readonly RenderFormat[] = ["mp4", "hevc", "prores", "webm", "audio"];

/** File extension of each format. */
export const FORMAT_EXT: Record<RenderFormat, string> = { mp4: ".mp4", hevc: ".mp4", prores: ".mov", webm: ".webm", audio: ".m4a" };

/** Frame rates offered (the project's own is always offered too). */
export const RENDER_FPS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const;
/** Short sides offered (the project's own is always offered too). */
export const RENDER_SHORT_SIDES = [2160, 1440, 1080, 720, 480] as const;
/** Audio bitrates offered (kbit/s). */
export const RENDER_AUDIO_KBPS = [96, 128, 192, 256, 320] as const;

export interface RenderAdvanced {
  format?: RenderFormat;
  /** Output frame rate. Default: the project's. */
  fps?: number;
  /** Short side of the output in pixels (the aspect stays). Default: the project's size. */
  shortSide?: number;
  /** Video bitrate in kbit/s (average, capped at 1.5×). Default: constant quality (CRF). Not for ProRes. */
  videoKbps?: number;
  /** Audio bitrate in kbit/s. Default: the project's (192). Not for ProRes (PCM). */
  audioKbps?: number;
}

/** The format the project's settings give (`render.videoCodec`) when none is chosen. */
export function projectFormat(videoCodec: "h264" | "prores"): RenderFormat {
  return videoCodec === "prores" ? "prores" : "mp4";
}

/**
 * Checks options from a request: the cleaned options, or an error message
 * (in English: it names the field). Unknown fields are dropped.
 */
export function cleanAdvanced(x: unknown): RenderAdvanced | { error: string } {
  if (x === undefined || x === null) return {};
  if (typeof x !== "object") return { error: "advanced: expected an object" };
  const o = x as Record<string, unknown>;
  const out: RenderAdvanced = {};
  if (o.format !== undefined) {
    if (!RENDER_FORMATS.includes(o.format as RenderFormat)) return { error: `advanced.format: unknown format ${String(o.format)}` };
    out.format = o.format as RenderFormat;
  }
  const num = (k: string, lo: number, hi: number): number | undefined | { error: string } => {
    const v = o[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) return { error: `advanced.${k}: expected a number from ${lo} to ${hi}` };
    return v;
  };
  for (const [k, lo, hi] of [
    ["fps", 1, 120],
    ["shortSide", 64, 4320],
    ["videoKbps", 100, 200000],
    ["audioKbps", 32, 512],
  ] as const) {
    const v = num(k, lo, hi);
    if (typeof v === "object") return v;
    if (v !== undefined) out[k] = k === "fps" ? Number(v.toFixed(3)) : Math.round(v);
  }
  return out;
}

/** The output's file name with the extension of `format` (any other video/audio extension is replaced). */
export function withFormatExt(name: string, format: RenderFormat): string {
  const base = name.replace(/\.(mp4|mov|webm|m4a|mkv|m4v)$/i, "");
  return base + FORMAT_EXT[format];
}
