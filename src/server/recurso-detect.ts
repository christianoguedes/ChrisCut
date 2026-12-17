/**
 * The background colour of a library file, measured on this computer when it
 * is added (no AI, nothing leaves the computer): ffmpeg gives one 64×64 frame
 * in yuv444p and src/core/chroma-measure.ts reads its corners. The frame goes
 * through the same colour tagging the render applies before its `chromakey`
 * (`untaggedAsBt709` for video, src/render/plan.ts), so the measure sees the
 * samples the key will see. Any failure is "nothing found".
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { measureKey } from "../core/chroma-measure.js";
import { untaggedAsBt709 } from "../core/color.js";
import { ffmpegPath, run } from "../core/ffmpeg.js";
import type { MediaInfo } from "../core/probe.js";

export async function detectChroma(file: string, info: Pick<MediaInfo, "kind" | "alpha" | "colorSpace">): Promise<{ color: string } | null> {
  if ((info.kind !== "video" && info.kind !== "image") || info.alpha) return null;
  let tmp: string | undefined;
  try {
    tmp = await mkdtemp(path.join(os.tmpdir(), "chris-detect-"));
    const out = path.join(tmp, "frame.yuv");
    const tags = info.kind === "video" ? untaggedAsBt709(info.colorSpace) : "";
    // A picture may carry its own transparency (a PNG logo): then it needs no key. Its alpha plane comes after Y, U and V.
    const pix = info.kind === "image" ? "yuva444p" : "yuv444p";
    await run(ffmpegPath(), ["-v", "error", "-y", "-i", file, "-frames:v", "1", "-vf", `${tags}scale=64:64:flags=area,format=${pix}`, "-f", "rawvideo", out]);
    const bytes = new Uint8Array(await readFile(out));
    const plane = 64 * 64;
    if (pix === "yuva444p" && bytes.length >= 4 * plane && bytes.subarray(3 * plane, 4 * plane).some((a) => a < 250)) return null;
    const m = measureKey(bytes, 64, 64);
    if (!m) return null;
    return { color: m.preset ?? m.hex };
  } catch {
    return null;
  } finally {
    if (tmp) await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
