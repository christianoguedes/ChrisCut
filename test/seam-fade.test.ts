/**
 * Seam fades: every cut of an audible clip fades over SEAM_FADE, so a join never clicks.
 * Pure part (the ramps) and a real render of a sine cut in two (the samples at the join).
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { spawn } from "node:child_process";
import { ffmpegPath, runFfmpeg } from "../src/core/ffmpeg.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { audioGainAt, continuousJoin, PREVIEW_SEAM_FADE, resolveTimeline, SEAM_FADE, seamGainAt, type SourceInfo } from "../src/core/timeline.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { render } from "../src/render/render.js";
import { parseProject } from "../src/schema/project.js";
import { freshDir } from "./helpers.js";

const src = (duration: number): SourceInfo => ({ kind: "video", duration, width: 100, height: 100, hasAudio: true });
const sources = new Map([["a", src(20)]]);
const two = (b: Record<string, unknown>, a: Record<string, unknown> = {}) =>
  parseProject({
    assets: [{ id: "a", type: "video", path: "a.mp4" }],
    tracks: [{ id: "v1" }],
    clips: [
      { id: "A", asset: "a", track: "v1", start: 0, in: 0, out: 2, ...a },
      { id: "B", asset: "a", track: "v1", start: 2, in: 5, out: 7, ...b },
    ],
  });
const byId = (p: ReturnType<typeof two>) => {
  const tl = resolveTimeline(p, sources);
  return { A: tl.clips.find((c) => c.clip.id === "A")!, B: tl.clips.find((c) => c.clip.id === "B")! };
};

describe("seam fade (timeline)", () => {
  it("a butt cut between different source times fades both sides", () => {
    const { A, B } = byId(two({}));
    expect(A.seamIn).toEqual({ start: 0, duration: SEAM_FADE });
    expect(A.seamOut!.start).toBeCloseTo(2 - SEAM_FADE, 9);
    expect(B.seamIn).toEqual({ start: 2, duration: SEAM_FADE });
    expect(continuousJoin(A, B)).toBe(false);
    expect(audioGainAt(A, 2 - SEAM_FADE / 2)).toBeCloseTo(0.5, 6);
    expect(audioGainAt(B, 2 + SEAM_FADE / 4)).toBeCloseTo(0.25, 6);
    expect(audioGainAt(B, 3)).toBe(1);
  });

  it("a split with nothing removed has no seam between the two halves", () => {
    const { A, B } = byId(two({ in: 2, out: 4 }));
    expect(continuousJoin(A, B)).toBe(true);
    expect(A.seamOut).toBeUndefined();
    expect(B.seamIn).toBeUndefined();
    expect(A.seamIn).toBeDefined();
    expect(B.seamOut).toBeDefined();
    expect(audioGainAt(A, 2 - 1e-4)).toBe(1);
    expect(audioGainAt(B, 2)).toBe(1);
  });

  it("a split at another speed, or on another file, is a real cut", () => {
    expect(byId(two({ in: 2, out: 4, speed: 1.5 })).B.seamIn).toBeDefined();
    const p = two({ in: 2, out: 4 });
    p.assets.push({ ...p.assets[0]!, id: "b" });
    p.clips[1]!.asset = "b";
    const tl = resolveTimeline(p, new Map([...sources, ["b", src(20)]]));
    expect(tl.clips.find((c) => c.clip.id === "B")!.seamIn).toBeDefined();
  });

  it("a side a dissolve fades gets no seam fade", () => {
    const { A, B } = byId(two({ transitionIn: { duration: 0.5 } }));
    expect(B.audioIn).toBeDefined();
    expect(B.seamIn).toBeUndefined();
    expect(A.audioOut).toBeDefined();
    expect(A.seamOut).toBeUndefined();
    expect(A.seamIn).toBeDefined();
  });

  it("a clip shorter than two fades fades over half its length on each side", () => {
    const p = parseProject({
      assets: [{ id: "a", type: "video", path: "a.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "A", asset: "a", track: "v1", start: 1, in: 0, out: 0.01 }],
    });
    const [A] = resolveTimeline(p, sources).clips;
    expect(A!.seamIn!.duration).toBeCloseTo(0.005, 9);
    expect(A!.seamOut!.duration).toBeCloseTo(0.005, 9);
    expect(audioGainAt(A!, 1.005)).toBeCloseTo(1, 6);
  });

  it("a muted clip gets no seam", () => {
    const { A } = byId(two({}, { audio: { muted: true } }));
    expect(A.seamIn).toBeUndefined();
    expect(A.seamOut).toBeUndefined();
  });

  it("the seam multiplies the clip's own fades, and the preview uses a wider ramp", () => {
    const { A } = byId(two({}, { audio: { fadeIn: 1 } }));
    expect(audioGainAt(A, 0.006)).toBeCloseTo(0.006 * 0.5, 6);
    expect(seamGainAt(A, 2 - PREVIEW_SEAM_FADE / 2, PREVIEW_SEAM_FADE)).toBeCloseTo(0.5, 6);
    expect(seamGainAt(A, 2 - PREVIEW_SEAM_FADE / 2)).toBe(1);
  });

  it("the render applies the seams with afade, outside the volume expression", () => {
    const p = two({});
    const plan = buildRenderPlan(p, resolveTimeline(p, sources), { inputFor: () => "a.mp4", output: "out.mp4" });
    expect(plan.filterGraph.match(/afade=t=in:st=0:d=0\.012/g)).toHaveLength(2);
    expect(plan.filterGraph.match(/afade=t=out:st=1\.988:d=0\.012/g)).toHaveLength(2);
    expect(plan.filterGraph).not.toContain("eval=frame");
    // A split: the two halves join without fades.
    const s = two({ in: 2, out: 4 });
    const split = buildRenderPlan(s, resolveTimeline(s, sources), { inputFor: () => "a.mp4", output: "out.mp4" });
    expect(split.filterGraph.match(/afade/g)).toHaveLength(2);
  });

  it("a render range that starts or ends inside a clip has no seam there", () => {
    const p = two({});
    const plan = buildRenderPlan(p, resolveTimeline(p, sources), { inputFor: () => "a.mp4", output: "out.mp4", range: { start: 1, end: 3 } });
    expect(plan.filterGraph.match(/afade=t=in/g)).toHaveLength(1);
    expect(plan.filterGraph.match(/afade=t=out/g)).toHaveLength(1);
  });
});

/** Mono float samples of a file's first audio stream at 48 kHz. */
function samples(file: string): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"]);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code}`));
      const b = Buffer.concat(chunks);
      resolve(new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4)));
    });
  });
}

/** Loudest absolute sample in [t0, t1) seconds. */
const peak = (s: Float32Array, t0: number, t1: number) => {
  let m = 0;
  for (let i = Math.max(0, Math.round(t0 * 48000)); i < Math.min(s.length, Math.round(t1 * 48000)); i++) m = Math.max(m, Math.abs(s[i]!));
  return m;
};

describe("seam fade (real render)", () => {
  it("the level falls to silence at a cut and rises over SEAM_FADE; a split does not dip", async () => {
    const dir = await freshDir("seam-fade");
    const wav = path.join(dir, "sine.wav");
    await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=6", "-af", "volume=4", "-c:a", "pcm_s16le", wav]);
    const base = (b: Record<string, unknown>) => ({
      format: { aspect: "16:9" as const, width: 160, height: 90, fps: 25 },
      assets: [{ id: "s", type: "audio" as const, path: "sine.wav" }],
      tracks: [{ id: "a1" }],
      // 1.0013 s into the sine: not a multiple of its period, so B starts far from zero.
      clips: [
        { id: "A", asset: "s", track: "a1", start: 0, in: 0, out: 1 },
        { id: "B", asset: "s", track: "a1", start: 1, ...b },
      ],
    });
    const renderOf = async (name: string, b: Record<string, unknown>) => {
      const file = path.join(dir, `${name}.chris`);
      await saveProject(file, base(b));
      const r = await render(await loadProject(file), { output: path.join(dir, `${name}.mov`), advanced: { format: "prores" } });
      return samples(r.output);
    };

    const cut = await renderOf("cut", { in: 2.0013, out: 3.0013 });
    const full = peak(cut, 0.3, 0.7);
    expect(full).toBeGreaterThan(0.3);
    // At the join itself: silence (both sides faded).
    expect(peak(cut, 1 - 0.0005, 1 + 0.0005)).toBeLessThan(0.05 * full);
    // The envelope falls over the last SEAM_FADE of A and rises over the first of B, not in one step.
    const at = (t: number) => peak(cut, t - 0.0012, t + 0.0012) / full;
    expect(at(1 - SEAM_FADE * 0.75)).toBeGreaterThan(0.6);
    expect(at(1 - SEAM_FADE * 0.75)).toBeLessThan(0.9);
    expect(at(1 - SEAM_FADE * 0.25)).toBeGreaterThan(0.15);
    expect(at(1 - SEAM_FADE * 0.25)).toBeLessThan(0.4);
    expect(at(1 + SEAM_FADE * 0.25)).toBeGreaterThan(0.15);
    expect(at(1 + SEAM_FADE * 0.25)).toBeLessThan(0.4);
    expect(at(1 + SEAM_FADE * 0.75)).toBeGreaterThan(0.6);
    expect(at(1 + SEAM_FADE * 2)).toBeGreaterThan(0.97);

    // A split (B continues A in the source): no dip at the join.
    const split = await renderOf("split", { in: 1, out: 2 });
    expect(peak(split, 1 - 0.003, 1 + 0.003)).toBeGreaterThan(0.98 * peak(split, 0.3, 0.7));
  });
});
