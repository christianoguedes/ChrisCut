
import { t } from "../i18n/index.js";/**
 * H.264 encoder arguments: the software encoder (libx264) and the hardware
 * ones of the graphics card (Mac: VideoToolbox; Windows/Linux: NVIDIA NVENC,
 * Intel Quick Sync, AMD AMF). Pure: no Node modules (the detection of what
 * this computer has lives in gpu.ts).
 *
 * Quality is given as an x264 CRF + preset; each hardware encoder gets the
 * closest constant-quality mode it has, so a GPU render looks about the same
 * as a CPU one (a bit larger, usually much faster).
 */

export type H264Encoder = "libx264" | "h264_videotoolbox" | "h264_nvenc" | "h264_qsv" | "h264_amf";
export type HwEncoder = Exclude<H264Encoder, "libx264">;

/** Hardware encoders tried on each platform, in order of preference. */
export function hwCandidates(platform: string): HwEncoder[] {
  return platform === "darwin" ? ["h264_videotoolbox"] : ["h264_nvenc", "h264_qsv", "h264_amf"];
}

/** Name shown in Settings. */
export const ENCODER_LABEL: Record<H264Encoder, string> = {
  get libx264() { return t("encoders.cpu"); },
  h264_videotoolbox: "Apple (VideoToolbox)",
  h264_nvenc: "NVIDIA (NVENC)",
  h264_qsv: "Intel (Quick Sync)",
  h264_amf: "AMD (AMF)",
};

export interface H264Quality {
  /** x264 constant rate factor (lower = better). */
  crf: number;
  /** x264 preset (ultrafast … veryslow). */
  preset: string;
}

const FAST = new Set(["ultrafast", "superfast", "veryfast"]);
const SLOW = new Set(["slow", "slower", "veryslow", "placebo"]);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));

/** Pixel format the encoder takes (Quick Sync only reads NV12). */
export function encoderPixFmt(enc: H264Encoder): string {
  return enc === "h264_qsv" ? "nv12" : "yuv420p";
}

/**
 * `-c:v …` plus rate control for `enc` at about the quality of x264 `q`
 * (no pixel format or profile: see h264OutputArgs).
 */
export function h264CodecArgs(enc: H264Encoder, q: H264Quality): string[] {
  const speed = FAST.has(q.preset) ? "fast" : SLOW.has(q.preset) ? "slow" : "medium";
  switch (enc) {
    case "libx264":
      return ["-c:v", "libx264", "-preset", q.preset, "-crf", String(q.crf)];
    case "h264_nvenc":
      // Constant quality (VBR with a CQ target and no bitrate cap).
      return ["-c:v", "h264_nvenc", "-preset", speed === "fast" ? "p2" : speed === "slow" ? "p6" : "p4", "-rc", "vbr", "-cq", String(clamp(q.crf + 1, 1, 51)), "-b:v", "0"];
    case "h264_qsv":
      return ["-c:v", "h264_qsv", "-preset", speed === "fast" ? "veryfast" : speed === "slow" ? "slow" : "medium", "-global_quality", String(clamp(q.crf + 1, 1, 51))];
    case "h264_amf":
      return ["-c:v", "h264_amf", "-quality", speed === "fast" ? "speed" : speed === "slow" ? "quality" : "balanced", "-rc", "cqp", "-qp_i", String(clamp(q.crf, 0, 51)), "-qp_p", String(clamp(q.crf + 2, 0, 51))];
    case "h264_videotoolbox":
      // Constant quality (-q:v, 1–100, higher is better; Apple Silicon): CRF 18 → 65, 23 → 55, 28 → 45.
      return ["-c:v", "h264_videotoolbox", "-q:v", String(clamp(101 - 2 * q.crf, 1, 100))];
  }
}

/** Codec, pixel format and profile of an H.264 output. */
export function h264OutputArgs(enc: H264Encoder, q: H264Quality): string[] {
  return [...h264CodecArgs(enc, q), "-pix_fmt", encoderPixFmt(enc), "-profile:v", "high"];
}

/**
 * H.264 at an average bitrate (kbit/s, capped at 1.5× so it streams), for
 * any encoder: x264 keeps its preset; the hardware ones use their default
 * rate control for -b:v.
 */
export function h264BitrateArgs(enc: H264Encoder, preset: string, kbps: number): string[] {
  const rate = ["-b:v", `${kbps}k`, "-maxrate", `${Math.round(kbps * 1.5)}k`, "-bufsize", `${kbps * 2}k`];
  const head = enc === "libx264" ? ["-c:v", "libx264", "-preset", preset] : enc === "h264_nvenc" ? ["-c:v", enc, "-rc", "vbr"] : ["-c:v", enc];
  return [...head, ...rate, "-pix_fmt", encoderPixFmt(enc), "-profile:v", "high"];
}
