/**
 * Cuts that respect the sound, as the assistant meets them (docs/PLAN-AUDIO-CUTS.md, L2 and L3):
 * the `word=` mark of get_script, the seams of cut_script_ranges, cut_time_ranges, and the
 * roughCuts report of patch_project. Scripted envelopes (the `envelopeOf` server option), the
 * fake agent through the tool caller: never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import type { Transcript } from "../src/core/transcript.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { fakeEnvelope, freshDir } from "./helpers.js";
import { textOf, toolCaller } from "./tool-caller.js";

const TEXTS = ["Olá", "pessoal", "hoje", "vamos", "falar", "de", "edição", "é", "muito", "fácil"];
const at = (i: number) => 0.5 + i * 0.5 + (i >= 5 ? 2 : 0);
const transcript: Transcript = {
  assetId: "fala",
  language: "pt",
  duration: 10,
  model: "test",
  createdAt: "2026-01-01T00:00:00Z",
  words: TEXTS.map((text, i) => ({ id: i, text, start: at(i), end: at(i) + 0.4, type: "word" as const })),
};
// The sound: every word apart, except "hoje" and "vamos", said in one breath (loud from 1.5 to 2.4).
const falaEnv = fakeEnvelope(10, [[0.5, 0.9], [1, 1.4], [1.5, 2.4], [2.5, 2.9], [5, 5.4], [5.5, 5.9], [6, 6.4], [6.5, 6.9], [7, 7.4]]);
// A file with no transcript: sound from 0 to 0.5 s and from 1 to 2 s.
const outraEnv = fakeEnvelope(10, [[0, 0.5], [1, 2]]);

const tc = toolCaller();
let srv: RunningServer;
let original: Project;

const project = async () => (JSON.parse(textOf(await tc.call("get_project"))) as { project: Project }).project;
const script = async () => textOf(await tc.call("get_script"));
const indexOf = (s: string, word: string) => Number(s.match(new RegExp(`(\\d+)@[\\d.]+ ${word}[=|‖]?(?:\\s|$)`))![1]);
const reset = () => tc.json("update_project", { project: original as unknown as Record<string, unknown> });

beforeAll(async () => {
  const dir = await freshDir("audio-cuts-chat");
  const media = path.join(dir, "media");
  await mkdir(media, { recursive: true });
  for (const name of ["fala", "outra"]) {
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=c=0x336699:s=160x90:r=30:d=10",
      "-f", "lavfi", "-i", "sine=f=330:d=10:sample_rate=48000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      path.join(media, `${name}.mp4`),
    ]);
  }
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(path.join(cache, "fala.json"), JSON.stringify({ transcript, analysis: null }));
  const file = path.join(dir, "Cortes.chris");
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 160, height: 90, fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "media/fala.mp4" },
        { id: "outra", type: "video", path: "media/outra.mp4" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10, transcript: "t1" },
        { id: "c2", asset: "outra", track: "v1", start: 10, in: 0, out: 2 },
      ],
    }),
  );
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    agentQuery: tc.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    envelopeOf: (id) => (id === "fala" ? falaEnv : id === "outra" ? outraEnv : undefined),
  });
  await tc.start(srv.url);
  original = await project();
});

afterAll(async () => {
  await srv?.close();
});

describe("the assistant's cuts placed by the sound", () => {
  it("get_script marks the word that runs into the next one, and says what the mark means", async () => {
    const s = await script();
    expect(s).toMatch(/\d+@[\d.]+ hoje= /);
    expect((s.match(/\d+@[\d.]+ \S+=(?:\s|$)/g) ?? []).length).toBe(1);
    expect(s).toContain("word= runs straight into the next word");
    // The joins with a silence of the voice: 100 ms after "Olá" and "pessoal" (a short pause, |).
    expect(s).toMatch(/\d+@[\d.]+ Olá\| /);
    expect(s).toMatch(/\d+@[\d.]+ pessoal\| /);
    expect(s).toContain("word‖ a clear pause");
    // Entries two spaces apart, so the marks cannot be read as separators.
    expect(s).not.toContain(" | ");
    expect(tc.prompt()).toContain("Never cut speech by writing clips[].in/out with patch_project");
  });

  it("cut_script_ranges answers how the cuts sound, with a computed wider range for a rough one", async () => {
    await reset();
    const s = await script();
    const vamos = indexOf(s, "vamos");
    const hoje = indexOf(s, "hoje");
    const r = await tc.json<{ seams: Record<string, number>; rough: { after?: number; word: string; suggest?: { from: number; to: number } }[]; note: string }>("cut_script_ranges", {
      ranges: [{ from: vamos, to: vamos }],
      revision: s.match(/revision (\w+)/)![1],
    });
    expect(r.seams).toEqual({ clean: 1, soft: 0, hard: 1 });
    expect(r.rough).toEqual([{ after: hoje, word: "hoje", suggest: { from: hoje, to: vamos } }]);
    expect(r.note).toContain('widen the range to "suggest"');
  });

  it("a cut between words with silence around is clean, and lands in the silence", async () => {
    await reset();
    const s = await script();
    const falar = indexOf(s, "falar");
    const r = await tc.json<{ seams: Record<string, number>; rough?: unknown }>("cut_script_ranges", { ranges: [{ from: falar, to: falar }] });
    expect(r.seams.hard).toBe(0);
    expect(r.rough).toBeUndefined();
    const p = await project();
    const [a, b] = p.clips.filter((c) => c.asset === "fala").sort((x, y) => x.start - y.start);
    // "vamos" ends at 2.4: the kept sound ends on a frame at least LISTEN (30 ms) after it, before "falar" at 2.5.
    expect(a!.out!).toBeGreaterThanOrEqual(2.43 - 1e-6);
    expect(a!.out!).toBeLessThanOrEqual(2.5);
    // The next kept sound (the pause, then "de") starts on a quiet frame from the end of "falar" (2.9) on.
    expect(b!.in).toBeGreaterThanOrEqual(2.9 - 1e-6);
    expect(b!.in).toBeLessThanOrEqual(5);
  });

  it("cut_time_ranges cuts a clip with no transcript at the quiet frames near the times given", async () => {
    await reset();
    const r = await tc.json<{ removedSeconds: number; seams: Record<string, number> }>("cut_time_ranges", { clip: "c2", ranges: [{ from: 10.45, to: 10.9 }] });
    expect(r.seams).toEqual({ clean: 2, soft: 0, hard: 0 });
    const p = await project();
    const [a, b] = p.clips.filter((c) => c.asset === "outra").sort((x, y) => x.start - y.start);
    // The sound before runs to 0.5: the cut moves to 16/30 s, the first quiet frame after it.
    expect(a!.out!).toBeCloseTo(16 / 30, 6);
    expect(b!.in).toBeCloseTo(0.9, 6);
    expect(b!.start).toBeCloseTo(10 + 16 / 30, 6);
    expect(r.removedSeconds).toBeCloseTo(0.9 - 16 / 30, 1);
  });

  it("cut_time_ranges refuses to cut into a word of a transcribed clip, and ranges outside the clip", async () => {
    await reset();
    const r = await tc.call("cut_time_ranges", { clip: "c1", ranges: [{ from: 1.7, to: 2.2 }] });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("cut_script_ranges");
    const out = await tc.call("cut_time_ranges", { clip: "c2", ranges: [{ from: 1, to: 2 }] });
    expect(out.isError).toBe(true);
    expect(await project()).toEqual(original);
  });

  it("patch_project that ends a speaking clip in the middle of a word answers roughCuts; one that only moves a clip does not", async () => {
    await reset();
    const rough = await tc.json<{ roughCuts?: { clip: string; side: string; at: number }[]; roughCutsNote?: string }>("patch_project", { ops: [{ op: "replace", path: "/clips/0/out", value: 1.7 }] });
    expect(rough.roughCuts).toEqual([{ clip: "c1", side: "out", at: 1.7 }]);
    expect(rough.roughCutsNote).toContain("cut_script_ranges");
    // Nothing was refused or moved.
    expect((await project()).clips[0]!.out).toBe(1.7);
    await reset();
    const moved = await tc.json<{ roughCuts?: unknown }>("patch_project", { ops: [{ op: "replace", path: "/clips/1/start", value: 11 }] });
    expect(moved.roughCuts).toBeUndefined();
  });
});
