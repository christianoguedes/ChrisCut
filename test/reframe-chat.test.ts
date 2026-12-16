/**
 * Auto reframe for the assistant (src/server/reframe-chat.ts): the
 * `reframe_people` and `auto_reframe` tools, called as the model calls them
 * (test/tool-caller.ts over the fake agent), with a FAKE detector standing in
 * for YOLOX (two people side by side), and the pure review of a track
 * (`reviewTrack`, src/core/reframe.ts). The real model is never run here.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import type { ReframeDetector } from "../src/core/reframe-analyze.js";
import { crowdedFraction, REFRAME_TRACK_VERSION, reviewTrack, type ReframeTrack } from "../src/core/reframe.js";
import { t } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { freshDir } from "./helpers.js";
import { textOf, toolCaller, type ToolCaller } from "./tool-caller.js";

let srv: RunningServer;
let tools: ToolCaller;
let projFile: string;
let fakeModel: string;
let modelFile: string | null = null;
let slow = false;
let calls = 0;

/** Two people who stay where they are: LEFT and RIGHT of the picture. */
const LEFT = [0.15, 0.3, 0.35, 0.9, 0.9];
const RIGHT = [0.65, 0.25, 0.85, 0.9, 0.8];

const fakeDetector: ReframeDetector = async () => {
  calls++;
  if (slow) await new Promise((r) => setTimeout(r, 60));
  return [RIGHT, LEFT];
};

const onDisk = async (): Promise<Project> => JSON.parse(await readFile(projFile, "utf8")) as Project;

interface Person {
  n: number;
  side: string;
  height: number;
  score: number;
  target: { t: number; box: number[] };
}
interface Review {
  clip: string;
  timeline: { start: number; end: number };
  followed: number;
  target_found?: boolean;
  crowded?: number;
  cuts?: number[];
  switches?: number[];
  check: number[];
  note?: string;
}
interface Answer {
  status: string;
  clips: Review[];
  next?: string;
  progress?: number;
}

beforeAll(async () => {
  const dir = await freshDir("reframe-chat");
  const media = path.join(dir, "proj", "media");
  await mkdir(media, { recursive: true });
  // 4 s, blue then red from 2 s: one shot cut.
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x2050c0:s=320x180:r=30:d=4,drawbox=enable='gte(t,2)':x=0:y=0:w=iw:h=ih:color=0xd02020:t=fill",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "talk.mp4"),
  ]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x30a040:s=64x64", "-frames:v", "1", path.join(media, "still.png")]);
  fakeModel = path.join(dir, "fake-yolox.onnx");
  await writeFile(fakeModel, "not a model");
  modelFile = fakeModel;
  projFile = path.join(dir, "proj", "conversa.chris");
  await writeFile(
    projFile,
    JSON.stringify({
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [
        { id: "v", type: "video", path: "media/talk.mp4" },
        { id: "img", type: "image", path: "media/still.png" },
      ],
      tracks: [{ id: "v1" }, { id: "v2" }],
      clips: [
        // Timeline 1–4 plays source 0.5–3.5: the cut at source 2 is at timeline 2.5.
        { id: "c", asset: "v", track: "v1", start: 1, in: 0.5, out: 3.5 },
        { id: "d", asset: "v", track: "v2", start: 5, in: 0, out: 1.5 },
        { id: "pic", asset: "img", track: "v2", start: 8, duration: 1 },
      ],
    }),
  );
  tools = toolCaller();
  srv = await startServer({
    projectFile: projFile,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    agentQuery: tools.query,
    reframeModel: { override: () => modelFile },
    reframeDetector: () => fakeDetector,
  });
  await tools.start(srv.url);
});

afterAll(async () => {
  await srv?.close();
});

describe("reviewTrack (pure)", () => {
  const box = (cx: number): [number, number, number, number] => [cx - 0.05, 0.3, cx + 0.05, 0.9];
  const track = (samples: ReframeTrack["samples"], cuts: number[] = []): ReframeTrack => ({
    version: REFRAME_TRACK_VERSION,
    source: { width: 320, height: 180 },
    range: { start: 0, end: samples.length / 10 },
    fps: 10,
    samples,
    cuts,
  });
  const at = (i: number) => Math.round(i * 100) / 1000;

  it("a person followed all the way: nothing to report", () => {
    const r = reviewTrack(track(Array.from({ length: 30 }, (_, i) => ({ t: at(i), box: box(0.2 + i * 0.01) }))));
    expect(r).toEqual({ followed: 1, switches: [], empty: [], cuts: [] });
  });

  it("the camera leaving for another place inside a shot is a switch; across a cut it is not", () => {
    const samples = Array.from({ length: 30 }, (_, i) => ({ t: at(i), box: box(i < 12 ? 0.2 : 0.8) }));
    expect(reviewTrack(track(samples)).switches).toEqual([1.2]);
    expect(reviewTrack(track(samples, [1.2]))).toMatchObject({ switches: [], cuts: [1.2] });
    // Lost for a moment, then someone else: still a switch, where the camera lands.
    const lost = samples.map((s, i) => (i >= 12 && i < 15 ? { t: s.t, box: null } : s));
    expect(reviewTrack(track(lost))).toMatchObject({ switches: [1.5], empty: [] });
  });

  it("frames with nobody: the share followed and the ranges of half a second or more, inside the asked range", () => {
    const samples = Array.from({ length: 40 }, (_, i) => ({ t: at(i), box: i >= 10 && i < 20 ? null : box(0.5) }));
    const r = reviewTrack(track(samples));
    expect(r.followed).toBe(0.75);
    expect(r.empty).toEqual([{ from: 1, to: 2 }]);
    expect(reviewTrack(track(samples), { start: 2, end: 4 })).toEqual({ followed: 1, switches: [], empty: [], cuts: [] });
  });

  it("crowdedFraction counts the frames with two confident people or more", () => {
    expect(crowdedFraction([])).toBe(0);
    expect(
      crowdedFraction([
        { t: 0, boxes: [LEFT, RIGHT] },
        { t: 0.1, boxes: [LEFT] },
        { t: 0.2, boxes: [LEFT, [0.5, 0.1, 0.6, 0.3, 0.35]] },
        { t: 0.3, boxes: [] },
      ]),
    ).toBe(0.25);
  });
});

describe("the assistant's auto reframe tools", () => {
  it("are tools of the editor and of the catalog; without the model they say what the person must do", async () => {
    expect(await tools.tools()).toEqual(expect.arrayContaining(["reframe_people", "auto_reframe"]));
    expect(tools.prompt()).toMatch(/\(reframe\): [^\n]*reframe_people, auto_reframe/);
    modelFile = null;
    try {
      for (const name of ["reframe_people", "auto_reframe"]) {
        const r = await tools.call(name, { clip: "c" });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain("not downloaded");
        expect(textOf(r)).toContain("Settings");
      }
      expect((await onDisk()).clips.find((c) => c.id === "c")!.reframe).toBeUndefined();
    } finally {
      modelFile = fakeModel;
    }
  });

  it("refuses what cannot be reframed, in words the model can act on", async () => {
    const none = await tools.call("reframe_people", { clip: "nope" });
    expect(none.isError).toBe(true);
    expect(textOf(none)).toContain("Clips: c, d, pic");
    const pic = await tools.call("auto_reframe", { clip: "pic" });
    expect(pic.isError).toBe(true);
    expect(textOf(pic)).toBe(t("reframe.notVideo"));
    const out = await tools.call("reframe_people", { clip: "c", time: 0.2 });
    expect(out.isError).toBe(true);
    expect(textOf(out)).toContain("from 1 to 4 s");
  });

  it("reframe_people: the frame as a picture, the people numbered left to right, each with its target", async () => {
    const r = await tools.call("reframe_people", { clip: "c", time: 2 });
    expect(r.isError).toBeFalsy();
    const image = r.content.find((c) => c.type === "image") as { data: string; mimeType: string };
    expect(image.mimeType).toBe("image/jpeg");
    const jpeg = Buffer.from(image.data, "base64");
    expect([jpeg[0], jpeg[1]]).toEqual([0xff, 0xd8]);
    const body = JSON.parse(textOf(r)) as { clip: string; time: number; people: Person[] };
    expect(body.clip).toBe("c");
    // Timeline 2 s is source 1.5 s; the answer speaks timeline, the target source.
    expect(body.time).toBeCloseTo(2, 1);
    expect(body.people.map((p) => [p.n, p.side])).toEqual([[1, "left"], [2, "right"]]);
    expect(body.people[0].target.t).toBeCloseTo(1.5, 1);
    body.people[0].target.box.forEach((v, i) => expect(v).toBeCloseTo(LEFT[i], 3));
    body.people[1].target.box.forEach((v, i) => expect(v).toBeCloseTo(RIGHT[i], 3));
    // No time: the middle of the clip (source 2 → timeline 2.5).
    const mid = JSON.parse(textOf(await tools.call("reframe_people", { clip: "c" }))) as { time: number };
    expect(mid.time).toBeCloseTo(2.5, 1);
  });

  it("auto_reframe: follows the chosen person, writes the keyframes and says where to look", async () => {
    const people = (JSON.parse(textOf(await tools.call("reframe_people", { clip: "c", time: 2 }))) as { people: Person[] }).people;
    const right = people[1].target;
    const a = await tools.json<Answer>("auto_reframe", { clip: "c", target: right, framing: "wide" });
    expect(a.status).toBe("done");
    expect(a.next).toContain("screenshot");
    expect(a.clips).toHaveLength(1);
    const c = a.clips[0];
    expect(c).toMatchObject({ clip: "c", timeline: { start: 1, end: 4 }, followed: 1, target_found: true, crowded: 1 });
    // The cut at source 2 s, in timeline seconds; no switch: the same person all along.
    expect(c.cuts).toHaveLength(1);
    expect(c.cuts![0]).toBeGreaterThan(2.4);
    expect(c.cuts![0]).toBeLessThan(2.6);
    expect(c.switches).toBeUndefined();
    // Start, middle, end and just after the cut, inside the clip, in order.
    expect(c.check.length).toBeGreaterThanOrEqual(4);
    expect(c.check[0]).toBeCloseTo(1.3, 2);
    expect(c.check.at(-1)).toBeCloseTo(3.7, 2);
    expect(c.check.some((v) => v > c.cuts![0] && v < c.cuts![0] + 0.3)).toBe(true);
    expect([...c.check].sort((x, y) => x - y)).toEqual(c.check);
    // Two people in the picture: the model is told to check who is framed.
    expect(c.note).toContain("Other people");

    const clip = (await onDisk()).clips.find((x) => x.id === "c")!;
    expect(clip.reframe).toEqual({ target: right, smoothness: 0.5, framing: "wide" });
    expect(clip.transform).toMatchObject({ fit: "cover", scale: 1 });
    // The person on the right: the picture is pushed left of where the left person would put it.
    const forRight = clip.transform!.x!;
    await tools.json<Answer>("auto_reframe", { clip: "c", target: people[0].target, framing: "wide" });
    const forLeft = (await onDisk()).clips.find((x) => x.id === "c")!.transform!.x!;
    expect(forRight).toBeLessThan(forLeft - 50);
  });

  it("a target that matches nobody is told, never silently replaced", async () => {
    const a = await tools.json<Answer>("auto_reframe", { clip: "d", target: { t: 0.5, box: [0.45, 0.02, 0.5, 0.1] } });
    expect(a.clips[0].target_found).toBe(false);
    expect(a.clips[0].note).toContain("NOT found");
    expect(a.clips[0].note).toContain("reframe_people");
  });

  it("all: every clip of the file with the same person, each with its own review", async () => {
    const a = await tools.json<Answer>("auto_reframe", { clip: "c", target: { t: 1.5, box: LEFT.slice(0, 4) }, all: true });
    expect(a.clips.map((c) => c.clip)).toEqual(["c", "d"]);
    expect(a.clips[1].timeline).toEqual({ start: 5, end: 6.5 });
    for (const id of ["c", "d"]) expect((await onDisk()).clips.find((x) => x.id === id)!.reframe?.target?.t).toBe(1.5);
  });

  it("a wait that ends says so, and the same call goes on waiting for the same analysis", async () => {
    slow = true;
    calls = 0;
    try {
      // A person nobody asked for yet: a new analysis (40 frames, 60 ms each).
      const args = { clip: "c", target: { t: 1.5, box: [0.64, 0.25, 0.86, 0.9] } };
      const first = await tools.json<Answer>("auto_reframe", { ...args, wait_seconds: 1 });
      expect(first.status).toBe("running");
      const then = await tools.json<Answer>("auto_reframe", args);
      expect(then.status).toBe("done");
      // One analysis: 3 s of source at 10 frames a second, not started twice.
      expect(calls).toBe(30);
    } finally {
      slow = false;
    }
  });

  it("the chat names the tools in the interface's language", async () => {
    const { reframeChatExtension } = await import("../src/server/reframe-chat.js");
    const project = await onDisk();
    const ext = reframeChatExtension(null as never, { project: () => project, jobs: null as never });
    expect(ext.label!("reframe_people", { clip: "c" })).toBe(t("reframe.toolPeople", { name: "talk.mp4" }));
    expect(ext.label!("auto_reframe", { clip: "c" })).toBe(t("reframe.toolStart", { name: "talk.mp4" }));
  });
});
