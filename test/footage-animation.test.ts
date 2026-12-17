/**
 * The footage search covers the animations the assistant made: an animation is
 * indexed from its render (the editor's proxy of it), only once that exists,
 * and a new version (a new render) is a new index. A fake embedder (a frame's
 * vector is its mean colour) stands in for the model.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { probe } from "../src/core/probe.js";
import { proxyPath } from "../src/core/proxy.js";
import { canIndex, frameSource, indexedFile, indexMedia, readyToIndex, type FootageEmbedder } from "../src/server/footage-index.js";
import type { MediaInfo } from "../src/core/probe.js";
import { freshDir } from "./helpers.js";

const embedder: FootageEmbedder = {
  dim: 3,
  async images(rgb, count) {
    const out = new Float32Array(count * 3);
    for (let f = 0; f < count; f++) {
      const sum = [0, 0, 0];
      let n = 0;
      for (let p = f * 256 * 256 * 3; p < (f + 1) * 256 * 256 * 3; p += 3 * 101, n++) for (let c = 0; c < 3; c++) sum[c] += rgb[p + c]!;
      out.set(sum.map((s) => s / n / 255 - 0.5), f * 3);
    }
    return out;
  },
  async text() {
    return new Float32Array([0, 1, 0]);
  },
  releaseText() {},
  releaseImages() {},
};

describe("footage index of an animation", () => {
  let dir: string;
  let info: MediaInfo;

  beforeAll(async () => {
    dir = await freshDir("footage-animation");
    const anim = path.join(dir, "animacoes", "verde");
    await mkdir(anim, { recursive: true });
    await writeFile(path.join(anim, "index.html"), '<div data-composition-id="v" data-width="320" data-height="240" data-duration="3"></div>');
    info = await probe(anim);
  });

  it("waits for the render, then reads its pictures from it", async () => {
    expect(info.hyperframes).toBeTruthy();
    expect(canIndex(info)).toBe(true);
    expect(readyToIndex(dir, info)).toBe(false);
    const render = proxyPath(dir, info);
    expect(indexedFile(dir, info)).toBe(render);
    expect(indexedFile(dir, { ...info, hyperframes: undefined })).toBe(info.path);

    // The editor's render of it (a green WebM, as the idle render makes).
    await mkdir(path.dirname(render), { recursive: true });
    await runFfmpeg(["-y", "-f", "lavfi", "-i", "color=c=0x00ff00:s=320x240:d=3:r=10", "-c:v", "libvpx-vp9", "-b:v", "200k", "-deadline", "realtime", render]);
    expect(readyToIndex(dir, info)).toBe(true);
    const source = frameSource(dir, info);
    expect(source).toMatchObject({ file: render, image: false, keyframes: false, duration: 3 });

    const index = await indexMedia({ file: path.join(dir, "anim.ccfi"), source, embedder });
    expect(index.complete).toBe(true);
    expect(index.times.length).toBeGreaterThanOrEqual(3);
  });
});
