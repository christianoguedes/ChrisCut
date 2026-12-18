/** Measuring a file's loudness envelope with ffmpeg (src/core/audio-envelope-node.ts) and its cache. */
import { afterEach, describe, expect, it } from "vitest";
import { chmod, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dbAt, decodeEnvelope, maxDb } from "../src/core/audio-envelope.js";
import { cachedEnvelope, ensureEnvelope, envelopeFile, measureEnvelope } from "../src/core/audio-envelope-node.js";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { refineEdge } from "../src/core/cut-refine.js";
import { freshDir } from "./helpers.js";

const FAKE_DF = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-deep-filter.mjs");

/** 1 s tone, 1 s of a quiet room, 1 s tone. */
async function toneFile(dir: string, name = "tone.wav"): Promise<{ path: string; size: number; mtimeMs: number }> {
  const wav = path.join(dir, name);
  await runFfmpeg([
    "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=3",
    "-f", "lavfi", "-i", "anoisesrc=color=white:amplitude=0.001:sample_rate=48000:duration=3",
    "-filter_complex", "[0:a]volume='if(between(t,1,2),0,4)':eval=frame[s];[s][1:a]amix=inputs=2:normalize=0",
    "-c:a", "pcm_s16le", wav,
  ]);
  const s = await stat(wav);
  return { path: wav, size: s.size, mtimeMs: s.mtimeMs };
}

describe("audio envelope (real ffmpeg)", () => {
  const was = { voice: process.env.CHRISCUT_ENVELOPE_VOICE, df: process.env.CHRIS_DEEPFILTER };
  afterEach(() => {
    process.env.CHRISCUT_ENVELOPE_VOICE = was.voice;
    if (was.df === undefined) delete process.env.CHRIS_DEEPFILTER;
    else process.env.CHRIS_DEEPFILTER = was.df;
  });

  it("the voice alone: the sound is cleaned (fake deep-filter, -6 dB), measured, and the temporary files are gone", async () => {
    const dir = await freshDir("audio-envelope-voice");
    const info = await toneFile(dir);
    const mix = await measureEnvelope(info.path);
    await chmod(FAKE_DF, 0o755);
    delete process.env.CHRISCUT_ENVELOPE_VOICE;
    process.env.CHRIS_DEEPFILTER = FAKE_DF;
    const e = await ensureEnvelope(dir, info);
    expect(e.voice).toBe(true);
    expect(e.version).toBe(2);
    expect(e.cleaner).toBeUndefined();
    // The cleaned sound: the fake halves every sample.
    expect(dbAt(e, 0.5)).toBeCloseTo(dbAt(mix, 0.5) - 6, 0);
    expect(Math.abs(decodeEnvelope(e).length - decodeEnvelope(mix).length)).toBe(0);
    // Only the envelope stays in the cache folder: no temporary WAV, nothing in voice/.
    const f = envelopeFile(dir, info);
    expect(await readdir(path.dirname(f))).toEqual([path.basename(f)]);
    expect(await readdir(path.join(dir, ".chris-cache")).catch(() => [])).not.toContain("voice");
  });

  it("no deep-filter: the mix, marked as such, with no error; made again once deep-filter is there", async () => {
    const dir = await freshDir("audio-envelope-nodf");
    const info = await toneFile(dir);
    delete process.env.CHRISCUT_ENVELOPE_VOICE;
    process.env.CHRIS_DEEPFILTER = path.join(dir, "no-such-deep-filter");
    const e = await ensureEnvelope(dir, info);
    expect(e.voice).toBeUndefined();
    expect(e.cleaner).toBe("missing");
    expect(dbAt(e, 0.5)).toBeGreaterThan(e.floor + 30);
    await chmod(FAKE_DF, 0o755);
    process.env.CHRIS_DEEPFILTER = FAKE_DF;
    const again = await ensureEnvelope(dir, info);
    expect(again.voice).toBe(true);
    expect(JSON.parse(await readFile(envelopeFile(dir, info), "utf8")).voice).toBe(true);
  });

  it("a cleaner that fails: the mix, no error", async () => {
    const dir = await freshDir("audio-envelope-fail");
    const info = await toneFile(dir);
    const e = await measureEnvelope(info.path, undefined, { voice: async () => null, workDir: dir });
    expect(e.voice).toBeUndefined();
    expect(e.cleaner).toBe("failed");
    expect(await readdir(dir)).toEqual(["tone.wav"]);
  });

  it("1 s tone, 1 s silence, 1 s tone: the right length, the silence at the floor, the tones above it; cached", async () => {
    const dir = await freshDir("audio-envelope");
    // A tone with a little noise everywhere (a room is never digital silence).
    const info = await toneFile(dir);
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
