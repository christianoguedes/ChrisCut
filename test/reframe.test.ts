/**
 * Auto reframe on the server (src/server/reframe.ts, src/core/reframe-analyze.ts):
 * a FAKE detector (scripted people, by the frame's time) stands in for YOLOX,
 * so the real model is never downloaded or run here. The generated video has a
 * shot cut at 2 s (blue → red), which the colour histograms must find.
 *
 * The last block runs only with CHRIS_YOLOX pointing at a real yolox_s.onnx
 * (never in CI): the real detector on a generated clip, through the server.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { probe } from "../src/core/probe.js";
import { analysisSize, analyzeClip, decodeYolox, nms, reframeFolder, type ReframeDetector } from "../src/core/reframe-analyze.js";
import { followSubject, type ReframeTrack } from "../src/core/reframe.js";
import { t } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { JobSummary, ProjectSnapshot, ReframeStatus } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

let dir: string;
let projFile: string;
let fakeModel: string;
let srv: RunningServer;
/** What the model override answers (null: not downloaded). */
let modelFile: string | null = null;
let mode: "ok" | "slow" | "fail" = "ok";
let calls = 0;

/** Person A walks from the left (centre 0.2) to the right (0.8) over 4 s; person B stands small at the top left. */
const personA = (time: number) => {
  const cx = 0.2 + 0.15 * time;
  return [cx - 0.05, 0.3, cx + 0.05, 0.9, 0.9];
};
const PERSON_B = [0.02, 0.1, 0.07, 0.3, 0.8];

const fakeDetector: ReframeDetector = async (rgb, width, height, time) => {
  calls++;
  expect(rgb.length).toBe(width * height * 3);
  if (mode === "fail") throw new Error("the fake detector broke");
  if (mode === "slow") await new Promise((r) => setTimeout(r, 60));
  return [personA(time), PERSON_B];
};

const api = async <T,>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, json: (text ? JSON.parse(text) : undefined) as T };
};
const snap = async () => (await api<ProjectSnapshot>("GET", "/api/project")).json;
const onDisk = async (): Promise<Project> => JSON.parse(await readFile(projFile, "utf8")) as Project;

async function reframeState(id: string, until: (v: ReframeStatus | undefined, s: ProjectSnapshot) => boolean): Promise<ReframeStatus | undefined> {
  for (let i = 0; i < 1200; i++) {
    const s = await snap();
    const v = s.reframe?.[id];
    if (until(v, s)) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`reframe state did not settle: ${JSON.stringify((await snap()).reframe)}`);
}

/** Removes the cached tracks (the next request analyses again). */
async function clearTracks(): Promise<void> {
  const folder = reframeFolder(path.dirname(projFile));
  for (const n of await readdir(folder).catch(() => [] as string[])) await rm(path.join(folder, n), { force: true });
}

async function jobDone(id: string): Promise<JobSummary> {
  for (let i = 0; i < 1200; i++) {
    const j = (await api<JobSummary>("GET", `/api/jobs/${id}`)).json;
    if (j.status === "done" || j.status === "error" || j.status === "canceled") return j;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("job did not finish");
}

beforeAll(async () => {
  dir = await freshDir("reframe");
  const media = path.join(dir, "proj", "media");
  await mkdir(media, { recursive: true });
  // 4 s, blue then red from 2 s: one cut.
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x2050c0:s=320x180:r=30:d=4,drawbox=enable='gte(t,2)':x=0:y=0:w=iw:h=ih:color=0xd02020:t=fill",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "walk.mp4"),
  ]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x30a040:s=64x64", "-frames:v", "1", path.join(media, "still.png")]);
  fakeModel = path.join(dir, "fake-yolox.onnx");
  await writeFile(fakeModel, "not a model");
  modelFile = fakeModel;
  projFile = path.join(dir, "proj", "enquadrar.chris");
  await writeFile(
    projFile,
    JSON.stringify({
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets: [
        { id: "v", type: "video", path: "media/walk.mp4" },
        { id: "img", type: "image", path: "media/still.png" },
      ],
      tracks: [{ id: "v1" }, { id: "v2" }],
      clips: [
        { id: "c", asset: "v", track: "v1", start: 0, in: 0, out: 4 },
        { id: "c2", asset: "v", track: "v2", start: 0, in: 0.5, out: 3.5 },
        { id: "pic", asset: "img", track: "v2", start: 4, duration: 1 },
      ],
    }),
  );
  srv = await startServer({
    projectFile: projFile,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    reframeModel: { override: () => modelFile },
    reframeDetector: (model) => {
      expect(model).toBe(fakeModel);
      return fakeDetector;
    },
  });
});

afterAll(async () => {
  await srv?.close();
});

describe("YOLOX output", () => {
  it("decodes an anchor into a box in fractions of the picture, person score = objectness × class", () => {
    // 8400 anchors × 85 values; anchor 0 of stride 8 (grid 0,0) and the first anchor of stride 32.
    const out = new Float32Array(8400 * 85);
    out.set([0.5, 0.5, Math.log(4), Math.log(8), 0.9, 0.8], 0);
    const s32 = 80 * 80 + 40 * 40; // first stride-32 anchor
    out.set([1, 2, Math.log(2), Math.log(4), 0.5, 0.5], s32 * 85); // score 0.25: dropped
    const boxes = decodeYolox(out, 85, 640, 360);
    expect(boxes).toHaveLength(1);
    const [x1, y1, x2, y2, score] = boxes[0];
    // centre (0.5 × 8, 0.5 × 8) = (4, 4); size 32 × 64 px.
    expect(x1).toBeCloseTo((4 - 16) / 640, 5);
    expect(y1).toBeCloseTo((4 - 32) / 360, 5);
    expect(x2).toBeCloseTo((4 + 16) / 640, 5);
    expect(y2).toBeCloseTo((4 + 32) / 360, 5);
    expect(score).toBeCloseTo(0.72, 5);
  });

  it("non-maximum suppression keeps the best of overlapping boxes", () => {
    const kept = nms([
      [0, 0, 10, 10, 0.6],
      [1, 1, 11, 11, 0.9],
      [20, 20, 30, 30, 0.5],
    ]);
    expect(kept).toEqual([
      [1, 1, 11, 11, 0.9],
      [20, 20, 30, 30, 0.5],
    ]);
  });

  it("frames are read with their longest side at the model's 640", () => {
    expect(analysisSize(1280, 720)).toMatchObject({ width: 640, height: 360 });
    expect(analysisSize(1080, 1920)).toMatchObject({ width: 360, height: 640 });
    expect(analysisSize(320, 180)).toMatchObject({ width: 640, height: 360 });
  });
});

describe("shot cuts", () => {
  it("are placed on the first frame of the new shot, not on the 10 fps analysis grid", async () => {
    const d = await freshDir("reframe-cuts");
    const video = path.join(d, "cut.mp4");
    // 30 fps, blue then red from frame 62 (2.0667 s): the analysis sees it at 2.1 s.
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=c=0x2050c0:s=320x180:r=30:d=3,drawbox=enable='gte(n,62)':x=0:y=0:w=iw:h=ih:color=0xd02020:t=fill",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", video,
    ]);
    const info = await probe(video);
    const seen: number[] = [];
    const { track } = await analyzeClip(d, info, { start: 0, end: 3 }, {
      detector: async (_rgb, _w, _h, time) => {
        seen.push(time);
        return [];
      },
    });
    expect(seen.length).toBe(30);
    expect(track.cuts).toEqual([2.0667]);
  });
});

describe("auto reframe on the server", () => {
  it("answers 409 model-missing when the model is not downloaded", async () => {
    modelFile = null;
    try {
      const d = await api<{ code: string; error: string }>("POST", "/api/reframe/c/detect", { t: 1 });
      expect(d.status).toBe(409);
      expect(d.json).toEqual({ code: "model-missing", error: t("reframe.modelMissing") });
      const s = await api<{ code: string }>("POST", "/api/reframe/c", {});
      expect(s.status).toBe(409);
      expect(s.json.code).toBe("model-missing");
      // The frame itself needs no model.
      const f = await fetch(`${srv.url}/api/reframe/c/frame?t=1`);
      expect(f.status).toBe(200);
    } finally {
      modelFile = fakeModel;
    }
  });

  it("refuses clips that are not videos, and unknown clips", async () => {
    const pic = await api<{ error: string }>("POST", "/api/reframe/pic/detect", { t: 0 });
    expect(pic.status).toBe(400);
    expect(pic.json.error).toBe(t("reframe.notVideo"));
    const none = await api<{ error: string }>("POST", "/api/reframe/nope", {});
    expect(none.status).toBe(404);
    expect(none.json.error).toBe(t("reframe.noClip"));
    expect((await api("POST", "/api/reframe/c/detect", { t: "soon" })).status).toBe(400);
  });

  it("serves the frame as a JPEG for the dialog", async () => {
    const r = await fetch(`${srv.url}/api/reframe/c/frame?t=2.5`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/image\/jpeg/);
    const b = Buffer.from(await r.arrayBuffer());
    expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
  });

  it("detects the people of one frame (source size, boxes in fractions, best first)", async () => {
    const r = await api<{ t: number; width: number; height: number; people: { box: number[]; score: number }[] }>("POST", "/api/reframe/c/detect", { t: 1 });
    expect(r.status).toBe(200);
    expect(r.json.width).toBe(320);
    expect(r.json.height).toBe(180);
    expect(r.json.t).toBeCloseTo(1, 3);
    expect(r.json.people).toHaveLength(2);
    expect(r.json.people[0].score).toBe(0.9);
    const a = personA(1);
    r.json.people[0].box.forEach((v, i) => expect(v).toBeCloseTo(a[i], 3));
    // No time: the middle of the clip.
    const mid = await api<{ t: number }>("POST", "/api/reframe/c2/detect", {});
    expect(mid.json.t).toBeCloseTo(2, 3);
  });

  it("by file (the journey's Framing step): the frame and the people of a file, with no clip", async () => {
    const f = await fetch(`${srv.url}/api/reframe/asset/v/frame?t=1`);
    expect(f.status).toBe(200);
    expect(f.headers.get("content-type")).toMatch(/image\/jpeg/);
    const r = await api<{ t: number; width: number; height: number; people: { box: number[]; score: number }[] }>("POST", "/api/reframe/asset/v/detect", { t: 1 });
    expect(r.status).toBe(200);
    expect([r.json.width, r.json.height]).toEqual([320, 180]);
    expect(r.json.people).toHaveLength(2);
    const a = personA(1);
    r.json.people[0].box.forEach((v, i) => expect(v).toBeCloseTo(a[i], 3));
    // A picture or an unknown file is refused.
    expect((await api("POST", "/api/reframe/asset/img/detect", {})).status).toBeGreaterThanOrEqual(400);
    expect((await api("POST", "/api/reframe/asset/nope/detect", {})).status).toBeGreaterThanOrEqual(400);
  });

  let trackUrl = "";

  it("analyses the clip and writes its keyframes on the project", async () => {
    calls = 0;
    const target = { t: 1, box: personA(1).slice(0, 4) };
    const r = await api<{ job: JobSummary }>("POST", "/api/reframe/c", { target, smoothness: 0.3, framing: "medium" });
    expect(r.status).toBe(202);
    expect(r.json.job.type).toBe("reframe");
    expect(r.json.job.label).toBe("walk.mp4");
    const j = await jobDone(r.json.job.id);
    expect(j.error ?? "").toBe("");
    expect(j.status).toBe("done");
    const st = await reframeState("c", (v) => v?.state === "ready");
    expect(st).toMatchObject({ state: "ready" });
    trackUrl = (st as { track: string }).track;
    expect(trackUrl).toMatch(/^\/reframe\/[0-9a-f]+_0_4000\.json$/);
    // 4 s at 10 frames a second.
    expect(calls).toBe(40);

    const clip = (await onDisk()).clips.find((c) => c.id === "c")!;
    expect(clip.reframe).toEqual({ target: { t: 1, box: target.box }, smoothness: 0.3, framing: "medium" });
    expect(clip.transform).toMatchObject({ fit: "cover", scale: 1.3 });
    const xs = clip.keyframes!.x!;
    expect(xs.length).toBeGreaterThan(2);
    expect(clip.transform!.x).toBe(xs[0].v);
    // The subject walks to the right: the picture moves left.
    expect(xs[xs.length - 1].v).toBeLessThan(xs[0].v - 50);
    // The cut at 2 s: a hold, then a key exactly at the cut.
    const hold = xs.findIndex((k) => k.ease === "hold");
    expect(hold).toBeGreaterThanOrEqual(0);
    expect(xs[hold + 1].t).toBeGreaterThanOrEqual(1.9);
    expect(xs[hold + 1].t).toBeLessThanOrEqual(2.1);
    // The other clips are untouched.
    expect((await onDisk()).clips.find((c) => c.id === "c2")!.keyframes).toBeUndefined();
  });

  it("serves the cached track", async () => {
    const r = await fetch(srv.url + trackUrl);
    expect(r.status).toBe(200);
    const track = (await r.json()) as ReframeTrack;
    expect(track.source).toEqual({ width: 320, height: 180 });
    expect(track.range).toEqual({ start: 0, end: 4 });
    expect(track.fps).toBe(10);
    expect(track.version).toBe(2);
    // Every analysed frame with every person found (no mouth read: -1).
    expect(track.frames).toHaveLength(40);
    expect(track.frames.every((f) => f.boxes.length === 2 && f.boxes.every((b) => b.length === 6 && b[5] === -1))).toBe(true);
    expect(track.cuts).toHaveLength(1);
    expect(track.cuts[0]).toBeGreaterThanOrEqual(1.9);
    expect(track.cuts[0]).toBeLessThanOrEqual(2.1);
    // The clip's target is found, and followed: person A, never the small one.
    const follow = followSubject(track.frames, track.cuts, { t: 1, box: personA(1).slice(0, 4) as [number, number, number, number] });
    expect(follow.targetFound).toBe(true);
    expect(follow.samples.every((s) => s.box && s.box[0] > 0.1)).toBe(true);
    expect((await fetch(`${srv.url}/reframe/..%2Fsecret.json`)).status).toBe(404);
    expect((await fetch(`${srv.url}/reframe/abc_0_1.json`)).status).toBe(404);
  });

  it("reuses the cached analysis when only the smoothness or framing change", async () => {
    calls = 0;
    const target = { t: 1, box: personA(1).slice(0, 4) };
    const r = await api<{ job: JobSummary }>("POST", "/api/reframe/c", { target, smoothness: 0.8, framing: "wide" });
    expect((await jobDone(r.json.job.id)).status).toBe("done");
    expect(calls).toBe(0);
    const clip = (await onDisk()).clips.find((c) => c.id === "c")!;
    expect(clip.reframe).toMatchObject({ smoothness: 0.8, framing: "wide" });
    expect(clip.transform!.scale).toBe(1);
    expect((await reframeState("c", (v) => v?.state === "ready"))).toEqual({ state: "ready", track: trackUrl });
    // c2 plays [0.5, 3.5] of the same file: the track of c covers it (a track holds every person: no target in its tag).
    calls = 0;
    const r2 = await api<{ job: JobSummary }>("POST", "/api/reframe/c2", { target });
    expect((await jobDone(r2.json.job.id)).status).toBe("done");
    expect(calls).toBe(0);
    expect(await reframeState("c2", (v) => v?.state === "ready")).toEqual({ state: "ready", track: trackUrl });
    const c2 = (await onDisk()).clips.find((c) => c.id === "c2")!;
    expect(c2.reframe).toMatchObject({ smoothness: 0.5, framing: "medium" });
    expect(c2.keyframes?.x?.[0].t).toBe(0);
  });

  it("shows the progress, and cancels", async () => {
    // A new analysis: the cached tracks go first.
    await clearTracks();
    mode = "slow";
    try {
      const r = await api<{ job: JobSummary }>("POST", "/api/reframe/c2", {});
      expect(r.status).toBe(202);
      const w = await reframeState("c2", (v) => v?.state === "working" && v.progress > 0.1);
      expect(w).toMatchObject({ state: "working" });
      const job = (await api<JobSummary>("GET", `/api/jobs/${r.json.job.id}`)).json;
      expect(job.status).toBe("running");
      expect(job.progress).toBeGreaterThan(0);
      expect((await api("DELETE", "/api/reframe/c2")).status).toBe(200);
      expect((await jobDone(r.json.job.id)).status).toBe("canceled");
      // Back to what the clip had: its earlier reframe (its track was cleaned, so no state).
      expect(await reframeState("c2", (v) => v?.state !== "working")).toBeUndefined();
      // Nothing written by the canceled job.
      expect((await onDisk()).clips.find((c) => c.id === "c2")!.reframe).toMatchObject({ target: { t: 1 } });
    } finally {
      mode = "ok";
    }
    // No unfinished files left in the cache.
    expect((await readdir(reframeFolder(path.dirname(projFile)))).filter((n) => !n.endsWith(".json"))).toEqual([]);
  });

  it("keeps a failure on the clip until it is cleared or started again", async () => {
    mode = "fail";
    try {
      const r = await api<{ job: JobSummary }>("POST", "/api/reframe/c2", { target: { t: 3, box: [0.6, 0.3, 0.7, 0.9] } });
      expect((await jobDone(r.json.job.id)).status).toBe("error");
      expect(await reframeState("c2", (v) => v?.state === "error")).toEqual({ state: "error", error: "the fake detector broke" });
      // It stays.
      await new Promise((res) => setTimeout(res, 200));
      expect((await snap()).reframe?.c2).toEqual({ state: "error", error: "the fake detector broke" });
    } finally {
      mode = "ok";
    }
    expect((await api("DELETE", "/api/reframe/c2")).status).toBe(200);
    expect((await snap()).reframe?.c2).toBeUndefined();
    // Started again: works.
    const again = await api<{ job: JobSummary }>("POST", "/api/reframe/c2", { target: { t: 3, box: [0.6, 0.3, 0.7, 0.9] } });
    expect((await jobDone(again.json.job.id)).status).toBe("done");
    const st = await reframeState("c2", (v) => v?.state === "ready" && v.track !== trackUrl);
    expect((st as { track: string }).track).toMatch(/_500_3500\.json$/);
  });

  it("all: every clip of the file from one analysis over the span they play, the same settings on each, one edit", async () => {
    calls = 0;
    const target = { t: 1.5, box: personA(1.5).slice(0, 4) };
    const r = await api<{ job: JobSummary }>("POST", "/api/reframe/c2", { target, smoothness: 0.6, framing: "tight", all: true });
    expect(r.status).toBe(202);
    // Both clips show the job.
    const s0 = await snap();
    expect(s0.reframe?.c?.state === "working" || s0.reframe?.c?.state === "ready").toBe(true);
    expect((await jobDone(r.json.job.id)).status).toBe("done");
    // c plays [0, 4] and c2 [0.5, 3.5]: one analysis of [0, 4] (10 frames a second).
    expect(calls).toBe(40);
    // c's state is the new track; c2 keeps the shortest track that covers it (its own, from before).
    await reframeState("c", (v) => v?.state === "ready" && /_0_4000\.json$/.test(v.track));
    expect((await reframeState("c2", (v) => v?.state === "ready"))?.state).toBe("ready");
    const clips = (await onDisk()).clips;
    for (const id of ["c", "c2"]) {
      const c = clips.find((x) => x.id === id)!;
      expect(c.reframe).toEqual({ target: { t: 1.5, box: target.box }, smoothness: 0.6, framing: "tight" });
      expect(c.transform).toMatchObject({ fit: "cover", scale: 1.75 });
      expect(c.keyframes?.x?.length).toBeGreaterThan(1);
    }
    // c2 starts 0.5 s into the file: its keys are the same camera, half a second earlier.
    expect(clips.find((x) => x.id === "c2")!.keyframes!.x![0].t).toBe(0);
    // The photo is untouched.
    expect(clips.find((x) => x.id === "pic")!.reframe).toBeUndefined();
  });

  it("all: stopping it on one clip stops it for every clip; a clip started on its own leaves it to the others", async () => {
    await clearTracks();
    mode = "slow";
    try {
      const target = { t: 2.5, box: personA(2.5).slice(0, 4) };
      const r = await api<{ job: JobSummary }>("POST", "/api/reframe/c", { target, all: true });
      await reframeState("c2", (v) => v?.state === "working");
      expect((await snap()).reframe?.c?.state).toBe("working");
      expect((await api("DELETE", "/api/reframe/c")).status).toBe(200);
      expect((await jobDone(r.json.job.id)).status).toBe("canceled");
      // No track is cached any more: no state (the clips keep their keyframes).
      expect(await reframeState("c2", (v) => v?.state !== "working")).toBeUndefined();
      expect((await snap()).reframe?.c?.state).toBeUndefined();

      // Again, then c on its own: the shared job goes on for c2 only.
      const all = await api<{ job: JobSummary }>("POST", "/api/reframe/c", { target, all: true });
      await reframeState("c2", (v) => v?.state === "working");
      const one = await api<{ job: JobSummary }>("POST", "/api/reframe/c", { target: { t: 1.5, box: personA(1.5).slice(0, 4) }, framing: "wide" });
      expect((await jobDone(one.json.job.id)).status).toBe("done");
      expect((await jobDone(all.json.job.id)).status).toBe("done");
      await reframeState("c2", (v) => v?.state === "ready");
      const clips = (await onDisk()).clips;
      expect(clips.find((x) => x.id === "c2")!.reframe).toMatchObject({ target: { t: 2.5 }, framing: "medium" });
      expect(clips.find((x) => x.id === "c")!.reframe).toMatchObject({ target: { t: 1.5 }, framing: "wide" });
    } finally {
      mode = "ok";
    }
  });

  it("a clip without reframe (or removed) has no state", async () => {
    const p = structuredClone((await snap()).project);
    p.clips = p.clips.filter((c) => c.id !== "c2");
    const c = p.clips.find((x) => x.id === "c")!;
    delete c.reframe;
    expect((await api("PUT", "/api/project", p)).status).toBe(200);
    const s = await snap();
    expect(s.reframe?.c).toBeUndefined();
    expect(s.reframe?.c2).toBeUndefined();
  });

  it("opening another project stops this one's analyses and shows none of its states (clip ids repeat)", async () => {
    // Another project with a clip of the same id ("c").
    const other = path.join(dir, "other");
    await mkdir(other, { recursive: true });
    await copyFile(path.join(dir, "proj", "media", "walk.mp4"), path.join(other, "walk.mp4"));
    const otherFile = path.join(other, "outro.chris");
    await writeFile(
      otherFile,
      JSON.stringify({ format: { aspect: "9:16", width: 180, height: 320, fps: 30 }, assets: [{ id: "v", type: "video", path: "walk.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c", asset: "v", track: "v1", start: 0, in: 0, out: 4 }] }),
    );
    await clearTracks();
    mode = "slow";
    try {
      const r = await api<{ job: JobSummary }>("POST", "/api/reframe/c", {});
      expect(r.status).toBe(202);
      await reframeState("c", (v) => v?.state === "working");
      expect((await api("POST", "/api/project/open", { file: otherFile })).status).toBe(200);
      expect((await snap()).reframe?.c).toBeUndefined();
      expect((await jobDone(r.json.job.id)).status).toBe("canceled");
      expect((await snap()).reframe ?? {}).toEqual({});
      // Nothing was written on either project.
      expect((JSON.parse(await readFile(otherFile, "utf8")) as Project).clips[0].reframe).toBeUndefined();
      expect((await onDisk()).clips.find((c) => c.id === "c")!.reframe).toBeUndefined();
    } finally {
      mode = "ok";
      await api("POST", "/api/project/open", { file: projFile });
    }
  });
});

// A real analysis with the real YOLOX model: only when CHRIS_YOLOX names one (never in CI).
const REAL_MODEL = process.env.CHRIS_YOLOX && existsSync(process.env.CHRIS_YOLOX) ? process.env.CHRIS_YOLOX : "";

describe.skipIf(!REAL_MODEL)("auto reframe with the real YOLOX model (CHRIS_YOLOX)", () => {
  let real: RunningServer;
  let realProj: string;

  beforeAll(async () => {
    const d = await freshDir("reframe-real");
    await mkdir(path.join(d, "media"), { recursive: true });
    // A real video with a walking person when given (CHRIS_REFRAME_VIDEO), else a generated one with nobody in it.
    const video = process.env.CHRIS_REFRAME_VIDEO ?? path.join(d, "media", "plain.mp4");
    if (!process.env.CHRIS_REFRAME_VIDEO) {
      await runFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", video]);
    }
    const info = await probe(video);
    realProj = path.join(d, "real.chris");
    await writeFile(
      realProj,
      JSON.stringify({
        format: { aspect: "9:16", width: 1080, height: 1920, fps: 30 },
        assets: [{ id: "v", type: "video", path: video }],
        tracks: [{ id: "v1" }],
        clips: [{ id: "c", asset: "v", track: "v1", start: 0, in: 0, out: Math.min(3, info.duration) }],
      }),
    );
    real = await startServer({ projectFile: realProj, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, reframeModel: { override: () => REAL_MODEL } });
  });

  afterAll(async () => {
    await real?.close();
  });

  it("finds people and reframes the clip", async () => {
    const call = async <T,>(method: string, url: string, body?: unknown) => {
      const r = await fetch(real.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as T };
    };
    const d = await call<{ people: { box: number[]; score: number }[] }>("POST", "/api/reframe/c/detect", { t: 1 });
    expect(d.status).toBe(200);
    for (const p of d.json.people) {
      expect(p.score).toBeGreaterThan(0.3);
      expect(p.box.every((v) => v >= 0 && v <= 1)).toBe(true);
    }
    if (process.env.CHRIS_REFRAME_VIDEO) expect(d.json.people.length).toBeGreaterThan(0);
    const target = d.json.people[0] ? { t: 1, box: d.json.people[0].box } : undefined;
    const r = await call<{ job: JobSummary }>("POST", "/api/reframe/c", { target, framing: "wide" });
    expect(r.status).toBe(202);
    let job: JobSummary = r.json.job;
    for (let i = 0; i < 2400 && job.status !== "done" && job.status !== "error"; i++) {
      await new Promise((res) => setTimeout(res, 100));
      job = (await call<JobSummary>("GET", `/api/jobs/${job.id}`)).json;
    }
    expect(job.error ?? "").toBe("");
    expect(job.status).toBe("done");
    const clip = (JSON.parse(await readFile(realProj, "utf8")) as Project).clips[0];
    expect(clip.reframe).toMatchObject({ framing: "wide" });
    expect(clip.transform).toMatchObject({ fit: "cover", scale: 1 });
  }, 300_000);
});
