/**
 * Auto reframe for the assistant (src/server/reframe-chat.ts): the
 * `reframe_people` and `auto_reframe` tools, called as the model calls them
 * (test/tool-caller.ts over the fake agent), with a FAKE detector standing in
 * for YOLOX (two people side by side), and the pure review of a track
 * (`reviewTrack`, src/core/reframe.ts). The real model is never run here.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { reframeFolder, type ReframeDetector } from "../src/core/reframe-analyze.js";
import type { MouthReaderFactory } from "../src/core/reframe-face.js";
import { folderName } from "../src/core/folder-names.js";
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

/** Source time of the frame the detector saw last (the mouth reader reads that same frame next). */
let lastTime = 0;
/** Who moves the mouth: before source 2 s and from it. */
let talkers: { before: ("left" | "right")[]; after: ("left" | "right")[] } = { before: ["left"], after: ["right"] };

const fakeDetector: ReframeDetector = async (_rgb, _w, _h, time) => {
  calls++;
  lastTime = time;
  if (slow) await new Promise((r) => setTimeout(r, 60));
  return [RIGHT, LEFT];
};

/** Mouths: the talkers' open and close every frame, the others stay shut. */
const fakeMouth: MouthReaderFactory = () => ({
  read: async (_rgb, _w, _h, boxes) => {
    const who = lastTime < 2 ? talkers.before : talkers.after;
    const swing = Math.round(lastTime * 12) % 2 ? 0.35 : 0.05;
    return boxes.map((b) => (who.includes(b[0] < 0.5 ? "left" : "right") ? swing : 0.03));
  },
});

async function clearTracks(): Promise<void> {
  const folder = reframeFolder(path.dirname(projFile));
  for (const n of await readdir(folder).catch(() => [] as string[])) await rm(path.join(folder, n), { force: true });
}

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
        // The same file again, for "Who speaks" (its own clips: the group of "v" stays c and d).
        { id: "w", type: "video", path: "media/talk.mp4" },
      ],
      tracks: [{ id: "v1" }, { id: "v2" }, { id: "v3" }],
      clips: [
        // Timeline 1–4 plays source 0.5–3.5: the cut at source 2 is at timeline 2.5.
        { id: "c", asset: "v", track: "v1", start: 1, in: 0.5, out: 3.5 },
        { id: "d", asset: "v", track: "v2", start: 5, in: 0, out: 1.5 },
        { id: "pic", asset: "img", track: "v2", start: 8, duration: 1 },
        { id: "s", asset: "w", track: "v3", start: 10, in: 0, out: 4 },
      ],
    }),
  );
  // Speech of "w": A says something before the cut, B after it.
  const words = [
    ...["so", "what", "do", "you", "think"].map((text, i) => ({ text, start: 0.2 + i * 0.3, end: 0.4 + i * 0.3, speaker: "speaker_0" })),
    ...["well", "I", "think", "it", "works"].map((text, i) => ({ text, start: 2.2 + i * 0.3, end: 2.4 + i * 0.3, speaker: "speaker_1" })),
  ].map((w, id) => ({ id, type: "word", ...w }));
  const trDir = path.join(dir, "proj", ".chris-cache", folderName("transcripts"));
  await mkdir(trDir, { recursive: true });
  await writeFile(
    path.join(trDir, "w.json"),
    JSON.stringify({ transcript: { assetId: "w", language: "en", duration: 4, words, model: "scribe_v1", engine: "elevenlabs", createdAt: new Date().toISOString() }, analysis: null }),
  );
  const faceDir = path.join(dir, "face");
  await mkdir(faceDir, { recursive: true });
  for (const f of ["face_detector.onnx", "face_landmarks_detector.onnx"]) await writeFile(path.join(faceDir, f), "not a model");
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
    reframeMouth: fakeMouth,
    faceModel: { override: () => faceDir },
  });
  await tools.start(srv.url);
});

afterAll(async () => {
  await srv?.close();
});

describe("reviewTrack (pure)", () => {
  const box = (cx: number): [number, number, number, number] => [cx - 0.05, 0.3, cx + 0.05, 0.9];
  /** A track of one person per frame (`box` null: nobody in that frame). */
  const track = (samples: { t: number; box: number[] | null }[], cuts: number[] = []): ReframeTrack => ({
    version: REFRAME_TRACK_VERSION,
    source: { width: 320, height: 180 },
    range: { start: 0, end: samples.length / 10 },
    fps: 10,
    frames: samples.map((s) => ({ t: s.t, boxes: s.box ? [[...s.box, 0.9, -1]] : [] })),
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
    // Gone for 2.5 s (longer than the tracker bridges), then back at the same place.
    const samples = Array.from({ length: 40 }, (_, i) => ({ t: at(i), box: i >= 10 && i < 35 ? null : box(0.5) }));
    const r = reviewTrack(track(samples));
    expect(r.followed).toBe(0.375);
    expect(r.empty).toEqual([{ from: 1, to: 3.5 }]);
    expect(reviewTrack(track(samples), { start: 3.5, end: 4 })).toEqual({ followed: 1, switches: [], empty: [], cuts: [] });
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
    expect(textOf(none)).toContain("Clips: c, d, pic, s");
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
    await clearTracks();
    slow = true;
    calls = 0;
    try {
      // Nothing analysed yet: a new analysis (40 frames, 60 ms each).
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

  it("a new person on a clip already analysed: at once, no new analysis", async () => {
    await tools.json<Answer>("auto_reframe", { clip: "c", target: { t: 1.5, box: RIGHT.slice(0, 4) } });
    calls = 0;
    const a = await tools.json<Answer>("auto_reframe", { clip: "c", target: { t: 1.5, box: LEFT.slice(0, 4) }, wait_seconds: 1 });
    expect(a.status).toBe("done");
    expect(a.clips[0].target_found).toBe(true);
    expect(calls).toBe(0);
    expect((await onDisk()).clips.find((x) => x.id === "c")!.reframe?.target?.box[0]).toBeCloseTo(LEFT[0], 3);
  });

  it("where the person sits in the frame: center, or an offset, kept when the person changes", async () => {
    const right = { t: 1.5, box: RIGHT.slice(0, 4) };
    await tools.json<Answer>("auto_reframe", { clip: "c", target: right, framing: "tight" });
    const plain = (await onDisk()).clips.find((x) => x.id === "c")!;
    expect(plain.reframe?.center).toBeUndefined();
    expect(plain.reframe?.offset).toBeUndefined();
    // The frame a tenth lower: the picture sits higher by a tenth of the frame.
    await tools.json<Answer>("auto_reframe", { clip: "c", target: right, framing: "tight", offset: { y: 0.1 } });
    const lower = (await onDisk()).clips.find((x) => x.id === "c")!;
    expect(lower.reframe?.offset).toEqual({ x: 0, y: 0.1 });
    expect(lower.transform!.y!).toBeLessThan(plain.transform!.y! - 10);
    // Another person on the analysed clip: at once, the offset stays.
    calls = 0;
    await tools.json<Answer>("auto_reframe", { clip: "c", target: { t: 1.5, box: LEFT.slice(0, 4) } });
    expect(calls).toBe(0);
    expect((await onDisk()).clips.find((x) => x.id === "c")!.reframe).toMatchObject({ framing: "tight", offset: { x: 0, y: 0.1 } });
    // Automatic centring replaces the offset.
    await tools.json<Answer>("auto_reframe", { clip: "c", target: right, framing: "tight", center: true });
    const centred = (await onDisk()).clips.find((x) => x.id === "c")!;
    expect(centred.reframe?.center).toBe(true);
    expect(centred.reframe?.offset).toBeUndefined();
  });

  it("reframe_people with spread: several frames in one picture, each with its people and how much each mouth moves", async () => {
    const r = await tools.call("reframe_people", { clip: "c", spread: 4 });
    expect(r.isError).toBeFalsy();
    expect(r.content.filter((c) => c.type === "image")).toHaveLength(1);
    const body = JSON.parse(textOf(r)) as { frames: { time: number; people: (Person & { mouth?: number })[] }[] };
    expect(body.frames).toHaveLength(4);
    const times = body.frames.map((f) => f.time);
    expect([...times].sort((x, y) => x - y)).toEqual(times);
    expect(times[0]).toBeGreaterThan(1.2 - 1e-6);
    expect(times.at(-1)!).toBeLessThan(3.8 + 1e-6);
    for (const f of body.frames) expect(f.people.map((p) => p.side)).toEqual(["left", "right"]);
  });

  describe("Who speaks", () => {
    interface Piece {
      clip: string;
      timeline: { start: number; end: number };
      followed?: string;
      sure: boolean;
      doubt?: string;
      said?: string;
    }
    const pieces = async () => (await onDisk()).clips.filter((x) => x.asset === "w").sort((a, b) => a.start - b.start);

    it("cuts the clip where the speaker changes, each piece on the one who speaks", async () => {
      talkers = { before: ["left"], after: ["right"] };
      const a = await tools.json<{ status: string; pieces: Piece[]; next: string }>("auto_reframe", { clip: "s", follow: "speaker" });
      expect(a.status).toBe("done");
      expect(a.pieces.map((p) => [p.followed, p.sure])).toEqual([
        ["left", true],
        ["right", true],
      ]);
      expect(a.pieces[0].said).toContain("what do you think");
      expect(a.pieces[0].timeline.start).toBeCloseTo(10, 2);
      expect(a.pieces[1].timeline.end).toBeCloseTo(14, 2);
      expect(a.next).toContain("screenshot");
      const clips = await pieces();
      expect(clips.map((c) => c.id)).toEqual(a.pieces.map((p) => p.clip));
      for (const c of clips) expect(c.reframe).toMatchObject({ by: "speaker" });
    });

    it("a piece where both mouths move is not sure; the assistant's choice is instant and marks it checked", async () => {
      // Back to one clip, nothing cached: both talk after the cut.
      await clearTracks();
      const p = await onDisk();
      const first = p.clips.find((c) => c.id === "s")!;
      const others = p.clips.filter((c) => c.asset !== "w");
      await fetch(srv.url + "/api/project", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...p, clips: [...others, { id: "s", asset: "w", track: "v3", start: 10, in: 0, out: 4 }] }),
      });
      talkers = { before: ["left"], after: ["left", "right"] };
      const a = await tools.json<{ status: string; pieces: Piece[]; next: string }>("auto_reframe", { clip: "s", follow: "speaker", transition: "smooth" });
      const unsure = a.pieces.filter((x) => !x.sure);
      expect(unsure).toHaveLength(1);
      expect(unsure[0].doubt).toBe("close");
      expect(a.next).toContain("reframe_people");
      const id = unsure[0].clip;
      expect((await onDisk()).clips.find((c) => c.id === id)!.reframe?.unsure).toBe(true);

      // The <speaker-check> block of a chat message names that piece.
      const n = tools.agent.calls.length;
      const r = await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "", speakerCheck: { clips: [id] } }) });
      expect(r.status).toBe(202);
      await expect.poll(() => tools.agent.calls.length).toBeGreaterThan(n);
      const prompt = tools.agent.calls.at(-1)!.prompt;
      expect(prompt).toContain("<speaker-check>");
      expect(prompt).toContain(`clip "${id}"`);
      expect(prompt).toContain("both mouths move");
      await expect.poll(async () => ((await (await fetch(srv.url + "/api/chat")).json()) as { busy: boolean }).busy).toBe(false);
      const items = ((await (await fetch(srv.url + "/api/chat")).json()) as { items: { kind: string; speakerCheck?: { clips: string[] } }[] }).items;
      expect(items.filter((x) => x.kind === "user").at(-1)!.speakerCheck).toEqual({ clips: [id] });
      // A clip that is not reframed cannot be checked.
      const bad = await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "", speakerCheck: { clips: ["pic"] } }) });
      expect(bad.status).toBe(400);

      calls = 0;
      const fix = await tools.json<Answer>("auto_reframe", { clip: id, target: { t: 3, box: RIGHT.slice(0, 4) } });
      expect(fix.status).toBe("done");
      expect(calls).toBe(0);
      const fixed = (await onDisk()).clips.find((c) => c.id === id)!.reframe!;
      expect(fixed.unsure).toBeUndefined();
      expect(fixed.by).toBeUndefined();
      expect(fixed.target?.box[0]).toBeCloseTo(RIGHT[0], 3);
    });
  });

  it("the chat names the tools in the interface's language", async () => {
    const { reframeChatExtension } = await import("../src/server/reframe-chat.js");
    const project = await onDisk();
    const ext = reframeChatExtension(null as never, { project: () => project, jobs: null as never });
    expect(ext.label!("reframe_people", { clip: "c" })).toBe(t("reframe.toolPeople", { name: "talk.mp4" }));
    expect(ext.label!("auto_reframe", { clip: "c" })).toBe(t("reframe.toolStart", { name: "talk.mp4" }));
  });
});
