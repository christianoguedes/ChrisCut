/** Measuring a file's loudness envelope with ffmpeg (src/core/audio-envelope-node.ts) and its cache. */
import { describe, expect, it } from "vitest";
import { stat } from "node:fs/promises";
import path from "node:path";
import { dbAt, decodeEnvelope, maxDb } from "../src/core/audio-envelope.js";
import { cachedEnvelope, ensureEnvelope, envelopeFile } from "../src/core/audio-envelope-node.js";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { refineEdge } from "../src/core/cut-refine.js";
import { freshDir } from "./helpers.js";

describe("audio envelope (real ffmpeg)", () => {
  it("1 s tone, 1 s silence, 1 s tone: the right length, the silence at the floor, the tones above it; cached", async () => {
    const dir = await freshDir("audio-envelope");
    const wav = path.join(dir, "tone.wav");
    // A tone with a little noise everywhere (a room is never digital silence).
    await runFfmpeg([
      "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=3",
      "-f", "lavfi", "-i", "anoisesrc=color=white:amplitude=0.001:sample_rate=48000:duration=3",
      "-filter_complex", "[0:a]volume='if(between(t,1,2),0,4)':eval=frame[s];[s][1:a]amix=inputs=2:normalize=0",
      "-c:a", "pcm_s16le", wav,
    ]);
    const s = await stat(wav);
    const info = { path: wav, size: s.size, mtimeMs: s.mtimeMs };
    const e = await ensureEnvelope(dir, info);
    expect(Math.abs(decodeEnvelope(e).length - 600)).toBeLessThanOrEqual(2);
    expect(maxDb(e, 1.05, 1.95)).toBeLessThanOrEqual(e.floor + 6);
    expect(dbAt(e, 0.5)).toBeGreaterThan(e.floor + 30);
    expect(dbAt(e, 2.5)).toBeGreaterThan(e.floor + 30);
    // A cut wanted at the end of the first tone moves into the silence.
    const r = refineEdge(e, { side: "out", wanted: 0.98, lo: 0.9, hi: 1.2, grid: { origin: 0, step: 1 / 30 } });
    expect(r.time).toBeGreaterThanOrEqual(1.03 - 1e-9);
    expect(r.quality).toBe("clean");
    // The second call reads the cache: the file is not written again.
    const f = envelopeFile(dir, info);
    const before = (await stat(f)).mtimeMs;
    expect(await ensureEnvelope(dir, info)).toEqual(e);
    expect((await stat(f)).mtimeMs).toBe(before);
    expect(await cachedEnvelope(dir, info)).toEqual(e);
  });
});
