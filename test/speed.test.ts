/** Clip speed (slow / fast motion): edit operations, timeline, render plan and a real render. */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { setClipSpeed, splitClip, syncLinked, trimEnd, trimStart, lengthOf } from "../src/core/edit.js";
import { resolveTimeline, sourceTimeAt, type SourceInfo } from "../src/core/timeline.js";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { probe } from "../src/core/probe.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { render } from "../src/render/render.js";
import { parseProject, type ProjectInput } from "../src/schema/project.js";
import { t } from "../src/i18n/index.js";
import { freshDir, near, pixelAt } from "./helpers.js";

const sources = new Map<string, SourceInfo>([
  ["v", { kind: "video", duration: 10, width: 100, height: 100, hasAudio: true }],
  ["img", { kind: "image", duration: 0, width: 100, height: 100, hasAudio: false }],
]);
const project = (clips: ProjectInput["clips"], extra: Partial<ProjectInput> = {}) =>
  parseProject({
    format: { fps: 30 },
    assets: [
      { id: "v", type: "video", path: "v.mp4" },
      { id: "img", type: "image", path: "i.png" },
    ],
    tracks: [{ id: "v1" }],
    clips,
    ...extra,
  });

describe("clip speed: editing", () => {
  it("keeps the piece of the file and stretches the clip, pushing what follows", () => {
    const p = project([
      { id: "a", asset: "v", track: "v1", start: 0, in: 2, out: 6 },
      { id: "b", asset: "img", track: "v1", start: 4, duration: 2 },
    ]);
    const slow = setClipSpeed(p, sources, "a", 0.5);
    expect(slow.clips[0]).toMatchObject({ in: 2, out: 6, speed: 0.5 });
    expect(lengthOf(slow.clips[0]!, sources, slow.assets)).toBeCloseTo(8);
    expect(slow.clips[1]!.start).toBeCloseTo(8);
    const back = setClipSpeed(slow, sources, "a", 1);
    expect(back.clips[0]!.speed).toBeUndefined();
    expect(back.clips[1]!.start).toBeCloseTo(4);
    // Out of range is clamped; images refuse it.
    expect(setClipSpeed(p, sources, "a", 50).clips[0]!.speed).toBe(10);
    expect(() => setClipSpeed(p, sources, "b", 2)).toThrow(t("edit.speedVideoOnly"));
  });

  it("scales keyframe times and a set duration", () => {
    const p = project([{ id: "a", asset: "v", track: "v1", start: 0, in: 0, duration: 4, keyframes: { opacity: [{ t: 0, v: 0 }, { t: 2, v: 1 }] } }]);
    const fast = setClipSpeed(p, sources, "a", 2).clips[0]!;
    expect(fast.duration).toBeCloseTo(2);
    expect(fast.keyframes!.opacity![1]!.t).toBeCloseTo(1);
  });

  it("split and trims convert timeline seconds to file seconds", () => {
    const p = project([{ id: "a", asset: "v", track: "v1", start: 1, in: 2, out: 6, speed: 2 }]); // timeline 1–3
    const { project: s } = splitClip(p, sources, "a", 2); // 1 s in = 2 s of file
    const [l, r] = s.clips;
    expect(l).toMatchObject({ start: 1, in: 2, out: 4 });
    expect(r).toMatchObject({ start: 2, in: 4, out: 6, speed: 2 });
    const ts = trimStart(p, sources, "a", 1.5); // start 0.5 s later → in +1 s
    expect(ts.clips[0]).toMatchObject({ start: 1.5, in: 3 });
    const tsMax = trimStart(p, sources, "a", -10); // in cannot go below 0: start = 1 − 2/2
    expect(tsMax.clips[0]).toMatchObject({ start: 0, in: 0 });
    expect(trimEnd(p, sources, "a", 99).clips[0]!.out).toBeCloseTo(10); // (10 − 2)/2 = 4 s on the timeline
  });

  it("linked subtitles follow the source time through the speed change", () => {
    const p = project([{ id: "a", asset: "v", track: "v1", start: 0, in: 0, out: 4 }], {
      subtitles: { items: [{ id: "s1", start: 1, end: 2, text: "x", clip: "a" }] },
    });
    const q = syncLinked(p, setClipSpeed(p, sources, "a", 0.5)); // as the editor applies every edit
    expect(q.subtitles.items[0]).toMatchObject({ start: 2, end: 4 });
  });
});

describe("clip speed: timeline and render plan", () => {
  it("resolves the timeline length and maps source time", () => {
    const p = project([{ id: "a", asset: "v", track: "v1", start: 1, in: 2, out: 6, speed: 0.5 }]);
    const [c] = resolveTimeline(p, sources).clips;
    expect(c).toMatchObject({ start: 1, duration: 8, speed: 0.5, srcIn: 2 });
    expect(sourceTimeAt(c!, 5)).toBeCloseTo(4);
  });

  it("images ignore it", () => {
    const p = project([{ id: "a", asset: "img", track: "v1", start: 0, duration: 2, speed: 2 }]);
    expect(resolveTimeline(p, sources).clips[0]).toMatchObject({ duration: 2, speed: 1 });
  });

  it("dissolve handles are measured in timeline time", () => {
    const p = project([
      { id: "a", asset: "v", track: "v1", start: 0, in: 0, out: 4, speed: 2 }, // 0–2, 6 s of file after
      { id: "b", asset: "v", track: "v1", start: 2, in: 1, out: 3, speed: 2, transitionIn: { duration: 1, cross: true } }, // handle 0.5 s
    ]);
    const tl = resolveTimeline(p, sources);
    const b = tl.clips.find((c) => c.clip.id === "b")!;
    expect(b.start).toBeCloseTo(1.5);
    expect(b.srcIn).toBeCloseTo(0);
  });

  it("the render retimes picture (setpts) and sound (atempo), reading the right piece", () => {
    const p = project([{ id: "a", asset: "v", track: "v1", start: 0, in: 2, out: 6, speed: 0.5 }]);
    const plan = buildRenderPlan(p, resolveTimeline(p, sources), { inputFor: () => "v.mp4", output: "o.mp4" });
    // The file is opened 0.5 s early (the frame under `in` begins before it); the picture puts `in` at 0
    // and is slowed (÷ 0.5); the sound skips the lead and is slowed too.
    expect(plan.filterGraph).toContain("settb=AVTB,setpts=(PTS-0.5001/TB)/0.5,fps=30:start_time=0:round=up,trim=end_frame=240,");
    expect(plan.filterGraph).toMatch(/\[0:a\]atrim=start=0\.5,asetpts=PTS-STARTPTS,[^\n]*atempo=0\.5/);
    expect(plan.args.join(" ")).toMatch(/-ss 1\.5 -t 4\.5 -i v\.mp4/);
    // A partial render 2–4 s on the timeline reads 1 s of file from 3 s (and the lead before it).
    const part = buildRenderPlan(p, resolveTimeline(p, sources), { inputFor: () => "v.mp4", output: "o.mp4", range: { start: 2, end: 4 } });
    expect(part.args.join(" ")).toMatch(/-ss 2\.5 -t 1\.5 -i v\.mp4/);
    expect(part.filterGraph).toContain("settb=AVTB,setpts=(PTS-0.5001/TB)/0.5,fps=30:start_time=0:round=up,trim=end_frame=60,");
  });
});

describe("clip speed: real render", () => {
  it("plays the file faster and slower, keeping its sound", async () => {
    const dir = await freshDir("speed");
    // 3 s: red, then blue, then green, one second each, with a tone.
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=red:s=320x240:r=30:d=1", "-f", "lavfi", "-i", "color=blue:s=320x240:r=30:d=1", "-f", "lavfi", "-i", "color=0x00ff00:s=320x240:r=30:d=1",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3",
      "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]", "-map", "[v]", "-map", "3:a",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "rgb.mp4"),
    ]);
    const file = path.join(dir, "speed.chris");
    await saveProject(file, {
      format: { aspect: "16:9", fps: 30 },
      assets: [{ id: "v", type: "video", path: "rgb.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "fast", asset: "v", track: "v1", start: 0, in: 0, out: 3, speed: 2 }, // 0–1.5
        { id: "slow", asset: "v", track: "v1", start: 1.5, in: 1, out: 2, speed: 0.5 }, // 1.5–3.5, all blue
      ],
    });
    const r = await render(await loadProject(file), { draft: true });
    const info = await probe(r.output);
    expect(info.duration).toBeCloseTo(3.5, 1);
    expect(info.hasAudio).toBe(true);
    const at = (s: number) => pixelAt(r.output, s, 240, 427);
    expect(near(await at(0.25), [255, 0, 0])).toBe(true); // file 0.5
    expect(near(await at(0.75), [0, 0, 255])).toBe(true); // file 1.5
    expect(near(await at(1.25), [0, 255, 0])).toBe(true); // file 2.5
    expect(near(await at(1.7), [0, 0, 255])).toBe(true); // file 1.1
    expect(near(await at(3.3), [0, 0, 255])).toBe(true); // file 1.9
  }, 120_000);
});
