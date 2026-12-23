/**
 * Performance bench, step 1: the media, made once into <work>/media (a file already there is kept).
 * Synthetic, but shaped like what people bring: noisy pictures at camera bitrates, a phone's
 * 4K HEVC 10-bit HLG (HDR) recording, a 1080p60 screen recording, a 12 MP photo, music.
 *   npx tsx scripts/perf/make-media.mts
 */
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../../src/core/ffmpeg.js";
import { MEDIA } from "./lib.mts";

await mkdir(MEDIA, { recursive: true });
const lavfi = (spec: string) => ["-f", "lavfi", "-i", spec];
const tone = (hz: number, d: number, rate = 48000) => lavfi(`sine=frequency=${hz}:sample_rate=${rate}:duration=${d}`);
const noisy = (size: string, d: number) => lavfi(`testsrc2=s=${size}:r=30:d=${d},noise=alls=6:allf=t`);

const files: Record<string, string[]> = {
  // A camera's 1080p30 H.264, 2 minutes.
  "cam_1080.mp4": [...noisy("1920x1080", 120), ...tone(440, 120), "-c:v", "libx264", "-preset", "veryfast", "-b:v", "12M", "-g", "60", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"],
  // A screen recording, 1080p60, 1 minute.
  "screen_1080p60.mp4": [...lavfi("testsrc=s=1920x1080:r=60:d=60"), ...tone(300, 60), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "120", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"],
  "music.mp3": [...tone(220, 180, 44100), "-c:a", "libmp3lame", "-b:a", "192k"],
  "photo.jpg": [...lavfi("testsrc2=s=4000x3000"), "-frames:v", "1"],
  // A camera's 4K30 H.264, 1 minute.
  "cam_4k_h264.mp4": [...noisy("3840x2160", 60), ...tone(550, 60), "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "45M", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"],
  // A phone's 4K30 HEVC 10-bit HLG, 1 minute.
  "phone_4k_hlg.mov": [
    ...noisy("3840x2160", 60), ...tone(660, 60),
    "-c:v", "libx265", "-preset", "ultrafast", "-b:v", "25M", "-x265-params", "log-level=error:keyint=30:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc",
    "-pix_fmt", "yuv420p10le", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc", "-tag:v", "hvc1", "-c:a", "aac", "-shortest",
  ],
};

for (const [name, args] of Object.entries(files)) {
  const out = path.join(MEDIA, name);
  if (existsSync(out)) continue;
  const t0 = Date.now();
  await runFfmpeg([...args, out]);
  console.log(`${name}  ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
