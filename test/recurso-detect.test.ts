/**
 * The key colour of a file on a solid background, measured without AI when it
 * is added to the library (src/core/chroma-measure.ts, src/server/recurso-detect.ts).
 * What matters is the end-to-end test: the measured colour, used as a clip's
 * chroma key, must remove the background in the real render, BT.601 and
 * BT.709 files alike.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { keyColorUV } from "../src/core/chroma.js";
import { hexForUV, measureKey } from "../src/core/chroma-measure.js";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { probe, ProbeCache } from "../src/core/probe.js";
import { loadProject } from "../src/core/project-io.js";
import { render } from "../src/render/render.js";
import { detectChroma } from "../src/server/recurso-detect.js";
import { freshDir, near, pixelAt } from "./helpers.js";

/** A 64×64 yuv444p frame: every pixel (u, v), except the given corners. */
function frame(u: number, v: number, corners: Partial<Record<0 | 1 | 2 | 3, [number, number] | "noise">> = {}): Uint8Array {
  const n = 64 * 64;
  const b = new Uint8Array(n * 3).fill(128);
  for (let i = 0; i < n; i++) {
    b[n + i] = u;
    b[2 * n + i] = v;
  }
  const origin = [
    [0, 0],
    [56, 0],
    [0, 56],
    [56, 56],
  ];
  for (const [k, c] of Object.entries(corners)) {
    const [x0, y0] = origin[Number(k)];
    for (let y = y0; y < y0 + 8; y++)
      for (let x = x0; x < x0 + 8; x++) {
        const i = y * 64 + x;
        if (c === "noise") {
          b[n + i] = (x * 37 + y * 91) % 256;
          b[2 * n + i] = (x * 53 + y * 17) % 256;
        } else {
          b[n + i] = c![0];
          b[2 * n + i] = c![1];
        }
      }
  }
  return b;
}

describe("measuring the key (pure)", () => {
  const [gu, gv] = keyColorUV("#00FF00");
  const [bu, bv] = keyColorUV("#0000FF");

  it("four equal saturated corners give the colour; the presets by name", () => {
    expect(measureKey(frame(gu, gv))?.preset).toBe("green");
    expect(measureKey(frame(bu, bv))?.preset).toBe("blue");
    const odd = measureKey(frame(90, 200));
    expect(odd?.preset).toBeUndefined();
    expect(odd?.hex).toMatch(/^#[0-9A-F]{6}$/);
  });

  it("grey, two colours, or noise: nothing", () => {
    expect(measureKey(frame(128, 128))).toBeNull();
    expect(measureKey(frame(gu, gv, { 0: [bu, bv], 1: [bu, bv] }))).toBeNull();
    expect(measureKey(frame(gu, gv, { 0: "noise", 1: "noise" }))).toBeNull();
  });

  it("a logo in one corner: the other three still agree", () => {
    expect(measureKey(frame(bu, bv, { 3: [128, 128] }))?.preset).toBe("blue");
  });

  it("hexForUV is the inverse of keyColorUV", () => {
    const pairs: [number, number][] = [keyColorUV("#00FF00"), keyColorUV("#0000FF"), keyColorUV("#FF00FF")];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    // Saturated colours that exist in RGB (not every U, V pair does).
    while (pairs.length < 23) {
      const hex = "#" + [rnd(), rnd(), rnd()].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
      const [u, v] = keyColorUV(hex);
      if (Math.hypot(u - 128, v - 128) >= 40) pairs.push([u, v]);
    }
    for (const [u, v] of pairs) {
      const [u2, v2] = keyColorUV(hexForUV(u, v));
      expect(Math.abs(u2 - u), `${u},${v}`).toBeLessThanOrEqual(2);
      expect(Math.abs(v2 - v), `${u},${v}`).toBeLessThanOrEqual(2);
    }
  });
});

describe("measuring a real file", () => {
  let dir: string;
  const media = () => path.join(dir, "media");
  const box = "drawbox=x=100:y=80:w=120:h=80:color=white:t=fill";
  const video = (name: string, color: string, tags: string[] = []) =>
    runFfmpeg(["-f", "lavfi", "-i", `color=c=${color}:s=320x240:r=30:d=1`, "-vf", box, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", ...tags, path.join(media(), name)]);
  const bt709 = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"];

  beforeAll(async () => {
    dir = await freshDir("recurso-detect");
    await mkdir(media(), { recursive: true });
    await video("green.mp4", "0x00FF00");
    await video("blue.mp4", "0x0000FF");
    await video("magenta709.mp4", "0xFF00FF", bt709);
    await video("blue709.mp4", "0x0000FF", bt709);
    await runFfmpeg(["-f", "lavfi", "-i", "testsrc=s=320x240:r=30:d=1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media(), "pattern.mp4")]);
    await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x00FF00@0.0:s=200x200,format=rgba", "-frames:v", "1", path.join(media(), "alpha.png")]);
    await runFfmpeg(["-f", "lavfi", "-i", "color=c=0xFF0000:s=320x240", "-frames:v", "1", path.join(media(), "red.png")]);
  });

  const detect = async (name: string) => detectChroma(path.join(media(), name), await probe(path.join(media(), name)));

  it("a solid background gives a colour; a pattern or a transparent picture gives none", async () => {
    // The colour as the file holds it (limited range: less saturated than the RGB it was made from), in the right direction.
    const uv = (c: string) => keyColorUV(c.startsWith("#") ? c : ({ green: "#00FF00", blue: "#0000FF", magenta: "#FF00FF" } as Record<string, string>)[c]);
    const [gu, gv] = uv((await detect("green.mp4"))!.color);
    expect(gu < 100 && gv < 100).toBe(true);
    const [bu, bv] = uv((await detect("blue.mp4"))!.color);
    expect(bu > 180 && bv < 128).toBe(true);
    expect((await detect("magenta709.mp4"))?.color).toBeDefined();
    expect((await detect("blue709.mp4"))?.color).toBeDefined();
    expect(await detect("pattern.mp4")).toBeNull();
    expect(await detect("alpha.png")).toBeNull();
  });

  for (const name of ["blue.mp4", "blue709.mp4", "magenta709.mp4"])
    it(`end to end: the measured colour removes the background of ${name} in the render`, async () => {
      const found = await detect(name);
      expect(found).not.toBeNull();
      const file = path.join(dir, `key-${name}.chris`);
      await writeFile(
        file,
        JSON.stringify({
          format: { aspect: "4:5", width: 320, height: 240, fps: 30 },
          assets: [
            { id: "bg", type: "image", path: "media/red.png" },
            { id: "fg", type: "video", path: `media/${name}` },
          ],
          tracks: [{ id: "v1" }, { id: "v2" }],
          clips: [
            { id: "b", asset: "bg", track: "v1", start: 0, duration: 1, transform: { fit: "cover" } },
            { id: "f", asset: "fg", track: "v2", start: 0, out: 1, transform: { fit: "cover" }, chromaKey: { enabled: true, color: found!.color, similarity: 0.15, blend: 0.08 } },
          ],
        }),
      );
      const still = path.join(dir, `still-${name}.png`);
      await render(await loadProject(file), { still: true, range: { start: 0.5, end: 0.6 }, output: still, probeCache: new ProbeCache() });
      // The corner shows the red picture under it; the white box stayed.
      expect(near(await pixelAt(still, 0, 20, 20), [255, 0, 0], 60), `corner of ${name}`).toBe(true);
      expect(near(await pixelAt(still, 0, 160, 120), [255, 255, 255], 40), `centre of ${name}`).toBe(true);
    });
});
