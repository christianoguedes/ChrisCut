/**
 * Advanced render options (src/core/render-format.ts): format (MP4 H.264,
 * MP4 H.265, MOV ProRes, WebM VP9, sound only M4A), frame rate, size and
 * bitrates. Each format is really rendered from a small project and read
 * back with ffprobe; the server refuses bad options.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ffmpegPath, runFfmpeg } from "../src/core/ffmpeg.js";
import { cleanAdvanced, withFormatExt } from "../src/core/render-format.js";
import { loadProject } from "../src/core/project-io.js";
import { render } from "../src/render/render.js";
import { startServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";

let dir: string;
let projFile: string;

const ffprobe = () => ffmpegPath().replace(/ffmpeg(\.exe)?$/, "ffprobe$1");
function streams(file: string): { codec_type: string; codec_name: string; width?: number; height?: number; r_frame_rate?: string; bit_rate?: string }[] {
  const out = execFileSync(ffprobe(), ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate,bit_rate", "-of", "json", file]).toString();
  return JSON.parse(out).streams;
}
const sizeOf = (file: string) => Number(execFileSync(ffprobe(), ["-v", "error", "-show_entries", "format=size", "-of", "csv=p=0", file]).toString().trim());

beforeAll(async () => {
  dir = await freshDir("render-format");
  const media = path.join(dir, "proj", "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2",
    "-f", "lavfi", "-i", "sine=f=440:d=2",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    path.join(media, "clip.mp4"),
  ]);
  projFile = path.join(dir, "proj", "fmt.chris");
  await writeFile(
    projFile,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [{ id: "a", type: "video", path: "media/clip.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c", asset: "a", track: "v1", start: 0, in: 0, out: 2 }],
    }),
  );
});

describe("advanced render options", () => {
  it("checks the options and names the file after the format", () => {
    expect(cleanAdvanced(undefined)).toEqual({});
    expect(cleanAdvanced({ format: "webm", fps: 24, shortSide: 720.4, videoKbps: 8000, audioKbps: 192, extra: 1 })).toEqual({ format: "webm", fps: 24, shortSide: 720, videoKbps: 8000, audioKbps: 192 });
    expect(cleanAdvanced({ format: "avi" })).toEqual({ error: expect.stringContaining("advanced.format") });
    expect(cleanAdvanced({ fps: 0 })).toEqual({ error: expect.stringContaining("advanced.fps") });
    expect(cleanAdvanced({ videoKbps: "8M" })).toEqual({ error: expect.stringContaining("advanced.videoKbps") });
    expect(withFormatExt("render.mp4", "prores")).toBe("render.mov");
    expect(withFormatExt("Meu vídeo", "webm")).toBe("Meu vídeo.webm");
    expect(withFormatExt("a.mov", "audio")).toBe("a.m4a");
  });

  it("H.264 at another frame rate, size and a set bitrate", async () => {
    const lp = await loadProject(projFile);
    const out = path.join(dir, "out", "h264.mp4");
    const r = await render(lp, { output: out, encoder: "libx264", advanced: { fps: 24, shortSide: 120, videoKbps: 300, audioKbps: 96 } });
    expect([r.width, r.height]).toEqual([214, 120]);
    const [v, a] = [streams(out).find((s) => s.codec_type === "video")!, streams(out).find((s) => s.codec_type === "audio")!];
    expect(v).toMatchObject({ codec_name: "h264", width: 214, height: 120, r_frame_rate: "24/1" });
    expect(a.codec_name).toBe("aac");
    // About 300 + 96 kbit/s over 2 s (well under the CRF render of a busy test pattern).
    expect(sizeOf(out)).toBeLessThan(160_000);
  });

  it("H.265 in MP4, ProRes in MOV, VP9 + Opus in WebM", async () => {
    const lp = await loadProject(projFile);
    const cases = [
      { format: "hevc", ext: ".mp4", video: "hevc", audio: "aac" },
      { format: "prores", ext: ".mov", video: "prores", audio: "pcm_s16le" },
      { format: "webm", ext: ".webm", video: "vp9", audio: "opus" },
    ] as const;
    for (const c of cases) {
      const out = path.join(dir, "out", `f-${c.format}${c.ext}`);
      const r = await render(lp, { output: out, advanced: { format: c.format, shortSide: 90 } });
      expect(r.encoder).toBe("libx264");
      const s = streams(out);
      expect(s.find((x) => x.codec_type === "video")).toMatchObject({ codec_name: c.video, height: 90 });
      expect(s.find((x) => x.codec_type === "audio")?.codec_name).toBe(c.audio);
    }
  });

  it("sound only: an M4A with no picture; the default name follows the format", async () => {
    const lp = await loadProject(projFile);
    const r = await render(lp, { advanced: { format: "audio", audioKbps: 128 } });
    expect(path.basename(r.output)).toBe("render.m4a");
    const s = streams(r.output);
    expect(s.map((x) => x.codec_type)).toEqual(["audio"]);
    expect(s[0].codec_name).toBe("aac");
  });

  it("the server takes the options and refuses bad ones", async () => {
    const srv = await startServer({ projectFile: projFile, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false });
    try {
      const post = (body: unknown) => fetch(srv.url + "/api/render", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const bad = await post({ advanced: { format: "gif" } });
      expect(bad.status).toBe(400);
      expect((await bad.json()).error).toContain("advanced.format");
      const out = path.join(dir, "out", "srv.webm");
      const job = (await (await post({ output: out, advanced: { format: "webm", fps: 25, shortSide: 90 } })).json()) as { id: string };
      let st = "";
      for (let i = 0; i < 1200 && st !== "done" && st !== "error"; i++) {
        await new Promise((r) => setTimeout(r, 50));
        st = ((await (await fetch(`${srv.url}/api/jobs/${job.id}`)).json()) as { status: string }).status;
      }
      expect(st).toBe("done");
      expect(streams(out).find((x) => x.codec_type === "video")).toMatchObject({ codec_name: "vp9", r_frame_rate: "25/1", height: 90 });
    } finally {
      await srv.close();
    }
  });
});
