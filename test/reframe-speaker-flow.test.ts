/**
 * "Who speaks" on the server, end to end (src/server/reframe.ts with
 * src/core/reframe-speaker.ts): the speech of the clip from a transcript with
 * speakers (ElevenLabs), one without (Whisper) or the voice detector's cache;
 * the mouths read by a FAKE reader on the frames of a FAKE detector (two
 * people who stay where they are); the clip cut at every change of speaker in
 * ONE edit; a piece's person changed afterwards from the cached track; and
 * the refusals (no face model, no speech, faces that cannot be read). A piece
 * where both mouths move (not sure) is covered in test/reframe-chat.test.ts.
 * Never a real model.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { probe } from "../src/core/probe.js";
import { loadProject } from "../src/core/project-io.js";
import { prepareRender } from "../src/render/render.js";
import type { ReframeDetector } from "../src/core/reframe-analyze.js";
import type { MouthReaderFactory } from "../src/core/reframe-face.js";
import { vadFile } from "../src/core/speech.js";
import { t } from "../src/i18n/index.js";
import type { Clip, Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { JobSummary, ProjectSnapshot, ReframeSpeakerResult } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let projDir: string;
let projFile: string;
let faceDir: string | null = null;
let calls = 0;
let lastTime = 0;

const LEFT = [0.1, 0.25, 0.3, 0.95, 0.9];
const RIGHT = [0.65, 0.25, 0.85, 0.95, 0.85];
const fakeDetector: ReframeDetector = async (_rgb, _w, _h, time) => {
  calls++;
  lastTime = time;
  return [LEFT, RIGHT];
};
/** Who moves the mouth at a source time ("none": no face can be read). */
let talk: (time: number) => "left" | "right" | "both" | "none" = () => "none";
const fakeMouth: MouthReaderFactory = () => ({
  read: async (_rgb, _w, _h, boxes) => {
    const who = talk(lastTime);
    if (who === "none") return boxes.map(() => null);
    const swing = Math.round(lastTime * 12) % 2 ? 0.35 : 0.05;
    return boxes.map((b) => (who === "both" || who === (b[0] < 0.5 ? "left" : "right") ? swing : 0.03));
  },
});
/** A then B then A, two seconds each. */
const turns = (time: number) => (time < 2 || time >= 4 ? "left" : "right");

/** Words of three turns (0.2–1.8, 2.2–3.8, 4.2–5.8), with or without speaker ids. */
function words(speakers: boolean) {
  const out: { id: number; text: string; start: number; end: number; type: "word"; speaker?: string }[] = [];
  for (const [k, from] of [0.2, 2.2, 4.2].entries())
    for (let i = 0; i < 5; i++) out.push({ id: out.length, text: `w${k}${i}`, start: from + i * 0.32, end: from + i * 0.32 + 0.25, type: "word", ...(speakers ? { speaker: `speaker_${k % 2}` } : {}) });
  return out;
}

const api = async <T,>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, json: (text ? JSON.parse(text) : undefined) as T };
};
const onDisk = async (): Promise<Project> => JSON.parse(await readFile(projFile, "utf8")) as Project;
const piecesOf = async (asset: string): Promise<Clip[]> => (await onDisk()).clips.filter((c) => c.asset === asset).sort((a, b) => a.start - b.start);
async function jobDone(id: string): Promise<JobSummary> {
  for (let i = 0; i < 1200; i++) {
    const j = (await api<JobSummary>("GET", `/api/jobs/${id}`)).json;
    if (j.status === "done" || j.status === "error" || j.status === "canceled") return j;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("job did not finish");
}
const whoSpeaks = async (clip: string, body: Record<string, unknown> = {}) => {
  const r = await api<{ job: JobSummary; error?: string; code?: string }>("POST", `/api/reframe/${clip}`, { follow: "speaker", ...body });
  return r.status === 202 ? { status: r.status, job: await jobDone(r.json.job.id) } : { status: r.status, error: r.json.error, code: r.json.code };
};
/** Where the camera is pointed in a piece (the mean of its x keys: lower is further right). */
const meanX = (c: Clip) => {
  const k = c.keyframes?.x ?? [];
  return k.length ? k.reduce((n, v) => n + v.v, 0) / k.length : (c.transform?.x ?? 0);
};

beforeAll(async () => {
  const dir = await freshDir("reframe-speaker-flow");
  projDir = path.join(dir, "proj");
  const media = path.join(projDir, "media");
  await mkdir(media, { recursive: true });
  // 6 s, one colour (no shot cut); one copy per way of knowing the speech.
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x2050c0:s=320x180:r=30:d=6", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "a.mp4")]);
  for (const n of ["c", "d", "e"]) await copyFile(path.join(media, "a.mp4"), path.join(media, `${n}.mp4`));
  projFile = path.join(projDir, "talk.chris");
  const assets = [
    { id: "a", type: "video", path: "media/a.mp4" }, // transcript with speakers
    { id: "b", type: "video", path: "media/a.mp4" }, // transcript without speakers (same file)
    { id: "c", type: "video", path: "media/c.mp4" }, // the voice detector's cache only
    { id: "d", type: "video", path: "media/d.mp4" }, // no speech at all
    { id: "e", type: "video", path: "media/e.mp4" }, // faces that cannot be read
  ];
  await writeFile(
    projFile,
    JSON.stringify({
      format: { aspect: "9:16", width: 180, height: 320, fps: 30 },
      assets,
      tracks: assets.map((a) => ({ id: `t${a.id}` })),
      clips: assets.map((a) => ({ id: a.id, asset: a.id, track: `t${a.id}`, start: 0, in: 0, out: 6 })),
    }),
  );
  const trDir = path.join(projDir, ".chris-cache", folderName("transcripts"));
  await mkdir(trDir, { recursive: true });
  const transcript = (assetId: string, speakers: boolean) =>
    JSON.stringify({
      transcript: { assetId, language: "en", duration: 6, words: words(speakers), model: speakers ? "scribe_v1" : "whisper", engine: speakers ? "elevenlabs" : "local", trimmed: true, createdAt: new Date().toISOString() },
      analysis: null,
    });
  await writeFile(path.join(trDir, "a.json"), transcript("a", true));
  await writeFile(path.join(trDir, "b.json"), transcript("b", false));
  // e: speech nearly all along (5.8 s): enough for "the faces cannot be read" to be a verdict.
  const long = Array.from({ length: 19 }, (_, i) => ({ id: i, text: `l${i}`, start: 0.1 + i * 0.305, end: 0.1 + i * 0.305 + 0.29, type: "word", speaker: `speaker_${i < 9 ? 0 : 1}` }));
  await writeFile(
    path.join(trDir, "e.json"),
    JSON.stringify({ transcript: { assetId: "e", language: "en", duration: 6, words: long, model: "scribe_v1", engine: "elevenlabs", createdAt: new Date().toISOString() }, analysis: null }),
  );
  // The voice detector already ran on c.mp4: its cache.
  const vad = vadFile(projDir, await probe(path.join(media, "c.mp4")));
  await mkdir(path.dirname(vad), { recursive: true });
  await writeFile(vad, JSON.stringify({ speech: [[0.2, 1.8], [2.2, 3.8]] }));
  const face = path.join(dir, "face");
  await mkdir(face, { recursive: true });
  for (const f of ["face_detector.onnx", "face_landmarks_detector.onnx"]) await writeFile(path.join(face, f), "not a model");
  faceDir = face;
  const fakeModel = path.join(dir, "fake-yolox.onnx");
  await writeFile(fakeModel, "not a model");
  srv = await startServer({
    projectFile: projFile,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    reframeModel: { override: () => fakeModel },
    reframeDetector: () => fakeDetector,
    reframeMouth: fakeMouth,
    faceModel: { override: () => faceDir },
  });
});

afterAll(async () => {
  await srv?.close();
});

describe("Who speaks on the server", () => {
  it("speakers in the transcript: the clip cut at each change, each piece on its speaker, in one edit", async () => {
    talk = turns;
    const ws = new WebSocket(srv.url.replace("http", "ws") + "/api/events");
    const counts: number[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("no events socket"));
    });
    ws.onmessage = (m) => {
      const ev = JSON.parse(String(m.data)) as { type: string; reason?: string; snapshot?: ProjectSnapshot };
      if (ev.type === "project" && ev.reason !== "hello") counts.push(ev.snapshot!.project.clips.filter((c) => c.asset === "a").length);
    };
    try {
      const r = await whoSpeaks("a", { transition: "smooth" });
      expect(r.job?.status).toBe("done");
      const res = r.job!.result as ReframeSpeakerResult;
      const pieces = await piecesOf("a");
      expect(pieces).toHaveLength(3);
      expect(res.pieces).toEqual(pieces.map((c) => c.id));
      expect(res.unsure).toEqual([]);
      // Contiguous, covering the clip; the changes in the pauses (1.8–2.2 and 3.8–4.2).
      expect(pieces[0].in).toBe(0);
      for (let i = 1; i < 3; i++) expect(pieces[i].in).toBeCloseTo(pieces[i - 1].out!, 6);
      expect(pieces[2].out).toBe(6);
      expect(pieces[0].out).toBeGreaterThan(1.7);
      expect(pieces[0].out).toBeLessThan(2.25);
      expect(pieces[1].out).toBeGreaterThan(3.7);
      expect(pieces[1].out).toBeLessThan(4.25);
      for (const c of pieces) expect(c.reframe).toMatchObject({ by: "speaker" });
      // A smooth entry from the piece before (the first one has none to glide from).
      expect(pieces.map((c) => c.reframe!.enter)).toEqual([undefined, "smooth", "smooth"]);
      // Left, right, left.
      const sides = pieces.map((c) => ((c.reframe!.target!.box[0] + c.reframe!.target!.box[2]) / 2 < 0.5 ? "left" : "right"));
      expect(sides).toEqual(["left", "right", "left"]);
      expect(meanX(pieces[1])).toBeLessThan(meanX(pieces[0]));
      // One edit: the clip became three pieces at once, never two on the way.
      await expect.poll(() => counts.includes(3)).toBe(true);
      expect(counts.filter((n) => n !== 1 && n !== 3)).toEqual([]);
    } finally {
      ws.close();
    }
  });

  it("the render plays every piece on the cheap covering pan (no perspective canvas)", async () => {
    const p = await onDisk();
    const pieces = p.clips.filter((c) => c.asset === "a");
    const only = { ...p, assets: p.assets.filter((a) => a.id === "a"), tracks: p.tracks.filter((tr) => pieces.some((c) => c.track === tr.id)), clips: pieces, render: { output: "out/pieces.mp4" } };
    const file = path.join(projDir, "pieces.chris");
    await writeFile(file, JSON.stringify(only));
    const { plan } = await prepareRender(await loadProject(file));
    expect(plan.filterGraph).not.toContain("perspective");
    // The pieces that glide in from the one before move (x keyframes): those pan with the exact crop.
    const moving = pieces.filter((c) => (c.keyframes?.x?.length ?? 0) > 1).length;
    expect(moving).toBeGreaterThanOrEqual(2);
    expect(plan.filterGraph.split(":exact=1").length - 1).toBeGreaterThanOrEqual(moving);
  });

  it("another person for a piece: from the cached track, no new analysis; it is no longer 'by speaker'", async () => {
    const pieces = await piecesOf("a");
    calls = 0;
    const r = await api<{ job: JobSummary }>("POST", `/api/reframe/${pieces[1].id}`, { target: { t: 3, box: LEFT.slice(0, 4) } });
    expect(r.status).toBe(202);
    expect((await jobDone(r.json.job.id)).status).toBe("done");
    expect(calls).toBe(0);
    const after = (await piecesOf("a"))[1];
    expect(after.reframe!.target!.box[0]).toBeCloseTo(LEFT[0], 4);
    expect(after.reframe!.by).toBeUndefined();
    expect(after.reframe!.unsure).toBeUndefined();
    // The smooth entry stays a choice of the piece.
    expect(after.reframe!.enter).toBe("smooth");
  });

  it("no speakers in the transcript: the mouths alone find the same three turns", async () => {
    talk = turns;
    const r = await whoSpeaks("b");
    expect(r.job?.status).toBe("done");
    const pieces = await piecesOf("b");
    expect(pieces.map((c) => ((c.reframe!.target!.box[0] + c.reframe!.target!.box[2]) / 2 < 0.5 ? "left" : "right"))).toEqual(["left", "right", "left"]);
    for (const c of pieces) expect(c.reframe!.enter).toBeUndefined();
  });

  it("no transcript: the voice detector's speech", async () => {
    talk = turns;
    const r = await whoSpeaks("c");
    expect(r.job?.status).toBe("done");
    const pieces = await piecesOf("c");
    expect(pieces).toHaveLength(2);
    expect(pieces.map((c) => ((c.reframe!.target!.box[0] + c.reframe!.target!.box[2]) / 2 < 0.5 ? "left" : "right"))).toEqual(["left", "right"]);
  });

  it("no speech at all: the job fails with a sentence, and nothing changes", async () => {
    talk = turns;
    const before = await onDisk();
    const r = await whoSpeaks("d");
    expect(r.job?.status).toBe("error");
    expect(r.job?.error).toContain(t("reframe.noSpeech"));
    expect((await onDisk()).clips).toEqual(before.clips);
  });

  it("faces that cannot be read: the job fails and says to use One person; nothing changes", async () => {
    talk = () => "none";
    const before = await onDisk();
    const r = await whoSpeaks("e");
    expect(r.job?.status).toBe("error");
    expect(r.job?.error).toContain(t("reframe.facesUnreadable"));
    expect((await onDisk()).clips).toEqual(before.clips);
  });

  it("without the face model: refused at once (409, face-model-missing)", async () => {
    faceDir = null;
    try {
      const r = await whoSpeaks("e");
      expect(r.status).toBe(409);
      expect(r.code).toBe("face-model-missing");
      expect(r.error).toBe(t("reframe.faceModelMissing"));
    } finally {
      faceDir = path.join(path.dirname(projDir), "face");
    }
  });
});
