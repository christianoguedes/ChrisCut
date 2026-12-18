/**
 * The voice envelope on the server (docs/PLAN-AUDIO-CUTS-2.md, W1 and W3): the
 * envelope is measured from the sound cleaned by deep-filter (the FAKE one,
 * test/fake-deep-filter.mjs) as a quiet `envelope` job, the transcript's words
 * are then tightened to the voice once and stored, and nothing of the project
 * changes ("Improve voice" is never turned on, nothing goes to `voice/`).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript, TranscriptBundle } from "../src/core/transcript.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { JobSummary } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

const FAKE_DF = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-deep-filter.mjs");

// The voice: 0.5–1.4, 2.0–2.9 (a tone); silence elsewhere. "pra" is reported in the silence,
// "fim" starts 0.3 s before its sound.
const transcript: Transcript = {
  assetId: "fala",
  language: "pt",
  duration: 4,
  model: "test",
  createdAt: "2026-01-01T00:00:00Z",
  words: [
    { id: 0, text: "Olá", start: 0.5, end: 1.4, type: "word" },
    { id: 1, text: "pra", start: 1.5, end: 1.6, type: "word" },
    { id: 2, text: "fim", start: 1.7, end: 2.9, type: "word" },
  ],
};

let srv: RunningServer;
let dir: string;
let file: string;
let projectBefore: string;
const env0 = { envelope: process.env.CHRISCUT_ENVELOPE, voice: process.env.CHRISCUT_ENVELOPE_VOICE, df: process.env.CHRIS_DEEPFILTER };

beforeAll(async () => {
  dir = await freshDir("audio-cuts-voice");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x336699:s=160x90:r=30:d=4",
    "-f", "lavfi", "-i", "sine=f=330:d=4:sample_rate=48000",
    "-f", "lavfi", "-i", "anoisesrc=color=white:amplitude=0.0005:sample_rate=48000:duration=4",
    "-filter_complex", "[1:a]volume='if(between(t,0.5,1.4)+between(t,2,2.9),4,0)':eval=frame[s];[s][2:a]amix=inputs=2:normalize=0[a]",
    "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-shortest",
    path.join(media, "fala.mov"),
  ]);
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript, analysis: null }));
  file = path.join(dir, "Voz.chris");
  projectBefore = JSON.stringify({
    format: { aspect: "16:9", width: 160, height: 90, fps: 30 },
    assets: [{ id: "fala", type: "video", path: "media/fala.mov" }],
    tracks: [{ id: "v1" }],
    clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 4, transcript: "t1" }],
  });
  await writeFile(file, projectBefore);
  await chmod(FAKE_DF, 0o755);
  delete process.env.CHRISCUT_ENVELOPE;
  delete process.env.CHRISCUT_ENVELOPE_VOICE;
  process.env.CHRIS_DEEPFILTER = FAKE_DF;
  srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false });
});

afterAll(async () => {
  await srv?.close();
  for (const [k, v] of [["CHRISCUT_ENVELOPE", env0.envelope], ["CHRISCUT_ENVELOPE_VOICE", env0.voice], ["CHRIS_DEEPFILTER", env0.df]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("the voice envelope on the server", () => {
  it("is made as a quiet envelope job, of the voice alone", async () => {
    const r = await fetch(`${srv.url}/api/envelope/fala`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ version: 2, voice: true });
    const jobs = (await (await fetch(`${srv.url}/api/jobs`)).json()) as JobSummary[];
    expect(jobs.filter((j) => j.type === "envelope")).toEqual([expect.objectContaining({ status: "done", quiet: true, assetId: "fala" })]);
  });

  it("the transcript's words are tightened to the voice once, and stored", async () => {
    const stored = path.join(dir, CACHE_DIR, folderName("transcripts"), "fala.json");
    await expect.poll(async () => (JSON.parse(await readFile(stored, "utf8")) as TranscriptBundle).transcript.tightened).toBe(2);
    const b = (await (await fetch(`${srv.url}/api/transcripts/fala`)).json()) as TranscriptBundle;
    const [ola, pra, fim] = b.transcript.words;
    // The tone's volume changes once per audio frame (~21 ms): the voice starts within one of the times above.
    expect(ola!.start).toBeGreaterThanOrEqual(0.5);
    expect(ola!.start).toBeLessThanOrEqual(0.53);
    expect(ola!.end).toBe(1.4);
    expect(pra).toMatchObject({ start: 1.5, end: 1.6, loose: true });
    // "fim" starts where its voice does (at most TRIM_LEAD early).
    expect(fim!.start).toBeGreaterThanOrEqual(1.95);
    expect(fim!.start).toBeLessThanOrEqual(2.03);
    expect(b.transcript.words.map((w) => [w.id, w.text])).toEqual(transcript.words.map((w) => [w.id, w.text]));
  });

  it("nothing of the project changes, and nothing is written for Improve voice", async () => {
    expect(await readFile(file, "utf8")).toBe(projectBefore);
    expect(await readdir(path.join(dir, CACHE_DIR))).not.toContain("voice");
    const p = (await (await fetch(`${srv.url}/api/project`)).json()) as { project: { clips: { audio?: { voice?: unknown } }[] } };
    expect(p.project.clips.every((c) => !c.audio?.voice)).toBe(true);
  });
});
