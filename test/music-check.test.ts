/**
 * Music or someone speaking (src/server/music-check.ts): the decision, the
 * measurement with scripted voice cleaners (never the real DeepFilterNet),
 * the beat on a synthesized rhythm, the kept answer, and its use: Edit with
 * AI's material and the assistant's `ensure_transcripts` leave music alone.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, readdir } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { probe } from "../src/core/probe.js";
import type { VoiceCleaner } from "../src/core/audio-envelope-node.js";
import type { JourneyStart } from "../src/core/journey.js";
import { makeSample } from "../examples/make-sample.js";
import { MUSIC_VOICE_KEPT, SPEECH_VOICE_KEPT, checkMusic, musicCheckFile, musicCheckOf, musicVerdict, voiceKept } from "../src/server/music-check.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";
import { toolCaller } from "./tool-caller.js";

let dir: string;
let tone: string;
let clicks: string;

/** Keeps everything: what a cleaner does to a voice. */
const keepsAll: VoiceCleaner = async (wav, outDir) => {
  const out = path.join(outDir, path.basename(wav));
  await copyFile(wav, out);
  return out;
};
/** Takes nearly everything out (−40 dB): what a cleaner does to instruments. */
const takesOut: VoiceCleaner = async (wav, outDir) => {
  const out = path.join(outDir, path.basename(wav));
  await runFfmpeg(["-i", wav, "-af", "volume=-40dB", "-c:a", "pcm_s16le", out]);
  return out;
};
/** Keeps a part (−12 dB every other second): a singer over a band. */
const keepsHalf: VoiceCleaner = async (wav, outDir) => {
  const out = path.join(outDir, path.basename(wav));
  await runFfmpeg(["-i", wav, "-af", "volume='if(lt(mod(t,2),1.1),1,0.01)':eval=frame", "-c:a", "pcm_s16le", out]);
  return out;
};

beforeAll(async () => {
  dir = await freshDir("music-check");
  tone = path.join(dir, "tone.wav");
  clicks = path.join(dir, "clicks.wav");
  // Steady noise: sound with no beat. A click every half second: 120 BPM.
  await runFfmpeg(["-f", "lavfi", "-i", "anoisesrc=color=pink:d=24:sample_rate=48000:amplitude=0.4:seed=7", "-ac", "1", tone]);
  await runFfmpeg(["-f", "lavfi", "-i", "aevalsrc='0.8*sin(2*PI*1000*t)*lt(mod(t,0.5),0.03)':d=24:s=48000", "-ac", "1", clicks]);
}, 60_000);

describe("the decision", () => {
  it("the cleaned voice settles it at both ends; in between, and without it, the beat does", () => {
    expect(musicVerdict(0.02, undefined)).toEqual({ music: true, by: "voice", kept: 0.02 });
    expect(musicVerdict(0.92, 0.6)).toEqual({ music: false, by: "voice", kept: 0.92, beat: 0.6 });
    expect(musicVerdict(MUSIC_VOICE_KEPT - 0.001, 0)).toMatchObject({ music: true, by: "voice" });
    expect(musicVerdict(SPEECH_VOICE_KEPT, 0.9)).toMatchObject({ music: false, by: "voice" });
    // A singer over a band: part of it is kept, the beat says music.
    expect(musicVerdict(0.55, 0.5)).toEqual({ music: true, by: "beat", kept: 0.55, beat: 0.5 });
    expect(musicVerdict(0.55, 0.05)).toMatchObject({ music: false, by: "beat" });
    expect(musicVerdict(undefined, 0.5)).toEqual({ music: true, by: "beat", beat: 0.5 });
    expect(musicVerdict(undefined, 0.1)).toEqual({ music: false, by: "beat", beat: 0.1 });
    // Nothing measured: never called music.
    expect(musicVerdict(undefined, undefined)).toEqual({ music: false, by: "none" });
  });

  it("kept is the share of the sounding time that is still there after cleaning", () => {
    const level = (db: number) => (db + 100) * 2;
    const mix = new Uint8Array(1000).fill(level(-20));
    expect(voiceKept(mix, new Uint8Array(1000).fill(level(-21)))).toBe(1);
    expect(voiceKept(mix, new Uint8Array(1000).fill(level(-60)))).toBe(0);
    const half = new Uint8Array(1000).fill(level(-60));
    half.fill(level(-22), 0, 500);
    expect(voiceKept(mix, half)).toBe(0.5);
    // The quiet moments of the mix are not counted, and under a second of sound says nothing.
    const sparse = new Uint8Array(1000).fill(level(-90));
    sparse.fill(level(-20), 0, 400);
    const cleaned = new Uint8Array(1000).fill(level(-90));
    cleaned.fill(level(-20), 0, 400);
    expect(voiceKept(sparse, cleaned)).toBe(1);
    expect(voiceKept(new Uint8Array(100).fill(level(-20)), new Uint8Array(100))).toBeUndefined();
    expect(voiceKept(new Uint8Array(0), new Uint8Array(0))).toBeUndefined();
  });
});

describe("listening to a file", () => {
  it("a cleaner that keeps the sound: speech; one that takes it out: music; the beat is not asked", async () => {
    const speech = await checkMusic(clicks, 24, { voice: keepsAll, workDir: dir });
    expect(speech).toMatchObject({ music: false, by: "voice" });
    expect(speech.kept).toBeGreaterThan(0.9);
    expect(speech.beat).toBeUndefined();
    const music = await checkMusic(tone, 24, { voice: takesOut, workDir: dir });
    expect(music).toMatchObject({ music: true, by: "voice" });
    expect(music.kept).toBeLessThan(0.05);
    // Nothing is left behind in the work folder.
    expect((await readdir(dir)).filter((f) => f.startsWith("music-check-"))).toEqual([]);
  }, 60_000);

  it("in between and with no cleaner the beat decides: a steady click is music, steady noise is not", async () => {
    expect(await checkMusic(clicks, 24, { voice: null, workDir: dir })).toMatchObject({ music: true, by: "beat" });
    expect(await checkMusic(tone, 24, { voice: null, workDir: dir })).toMatchObject({ music: false, by: "beat" });
    const sung = await checkMusic(clicks, 24, { voice: keepsHalf, workDir: dir });
    expect(sung.kept).toBeGreaterThanOrEqual(MUSIC_VOICE_KEPT);
    expect(sung.kept).toBeLessThan(SPEECH_VOICE_KEPT);
    expect(sung).toMatchObject({ music: true, by: "beat" });
    // A cleaner that fails, a file that is not sound: no music, no error.
    expect(await checkMusic(tone, 24, { voice: async () => null, workDir: dir })).toMatchObject({ music: false, by: "beat" });
    expect(await checkMusic(path.join(dir, "nothing.wav"), 10, { voice: null, workDir: dir })).toEqual({ music: false, by: "none" });
  }, 60_000);

  it("the answer is kept by the file's content: the second question does not listen again", async () => {
    const info = await probe(clicks);
    let runs = 0;
    const counted: VoiceCleaner = (wav, out, signal) => (runs++, takesOut(wav, out, signal));
    expect(await musicCheckOf(dir, info, { voice: counted })).toMatchObject({ music: true, by: "voice" });
    expect(runs).toBe(1);
    expect(await musicCheckOf(dir, info, { voice: counted })).toMatchObject({ music: true, by: "voice" });
    expect(runs).toBe(1);
    expect(musicCheckFile(dir, info)).toContain(path.join(".chris-cache", "speech"));
  }, 60_000);
});

describe("what the app does with it", () => {
  let srv: RunningServer;
  const tools = toolCaller();
  const asked: string[] = [];

  beforeAll(async () => {
    const pdir = await freshDir("music-check-app");
    const file = await makeSample(pdir, { long: false });
    await copyFile(clicks, path.join(pdir, "media", "trilha.wav"));
    await copyFile(tone, path.join(pdir, "media", "locucao.wav"));
    srv = await startServer({ projectFile: file, port: 0, log: false, agentQuery: tools.query, musicCheck: async (id) => (asked.push(id), id === "trilha") });
    for (const id of ["trilha", "locucao"]) {
      const r = await fetch(srv.url + "/api/assets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: path.join(pdir, "media", `${id === "trilha" ? "trilha" : "locucao"}.wav`), id }) });
      expect(r.status).toBe(201);
    }
  }, 120_000);
  afterAll(async () => srv?.close());

  it("Edit with AI: music is material with no speech to transcribe; only sound files are asked about", async () => {
    const st = (await (await fetch(srv.url + "/api/journey/start")).json()) as JourneyStart;
    const of = (id: string) => st.material.find((m) => m.id === id)!;
    expect(of("trilha")).toMatchObject({ type: "audio", speech: "no", music: true, transcript: false });
    expect(of("locucao").music).toBeUndefined();
    expect(of("bruto").music).toBeUndefined();
    expect(asked.sort()).toEqual(["locucao", "trilha"]);
  });

  it("ensure_transcripts leaves music alone unless it is named", async () => {
    // On the timeline, so the tool's default list has both.
    const snap = (await (await fetch(srv.url + "/api/project")).json()) as { project: { tracks: { id: string; kind: string }[]; clips: unknown[] } };
    const track = snap.project.tracks.find((x) => x.kind === "audio")?.id ?? snap.project.tracks[0]!.id;
    const project = { ...snap.project, clips: [...snap.project.clips, { id: "m1", asset: "trilha", track, start: 0, in: 0, out: 5 }, { id: "m2", asset: "locucao", track, start: 6, in: 0, out: 5 }] };
    expect((await fetch(srv.url + "/api/project", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(project) })).status).toBe(200);
    await tools.start(srv.url);
    type Out = { assets: { asset: string; status: string; reason?: string }[] };
    const byDefault = await tools.json<Out>("ensure_transcripts", {});
    expect(byDefault.assets.find((a) => a.asset === "trilha")).toMatchObject({ status: "skipped", reason: expect.stringContaining("music") });
    expect(byDefault.assets.find((a) => a.asset === "locucao")!.status).not.toBe("skipped");
    const named = await tools.json<Out>("ensure_transcripts", { assets: ["trilha"] });
    expect(named.assets[0]!.status).not.toBe("skipped");
  });
});
