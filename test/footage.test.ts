/**
 * Footage index and search on the server (src/server/footage.ts,
 * src/server/footage-index.ts): a FAKE embedder stands in for SigLIP 2 (a
 * picture's vector is its mean colour, a query's vector is the colour it
 * names), so the real model is never downloaded or run here. The videos are
 * made with ffmpeg: plain colours, one shot every few seconds.
 *
 * The last block runs only with CHRIS_SIGLIP naming a folder with the three
 * real files (never in CI): the real model on generated pictures, through the
 * same code, with its timings printed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { decodeIndex, searchIndexes, unit } from "../src/core/footage-search.js";
import { probe } from "../src/core/probe.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { t } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { fileFingerprint } from "../src/server/file-fingerprint.js";
import { FOOTAGE_MODEL_VERSION, footageFolder, footageIndexFile, frameSource, indexMedia, readFootageIndex, siglipEmbedder, thumbJpeg, type FootageEmbedder } from "../src/server/footage-index.js";
import { FOOTAGE_MODEL } from "../src/server/footage-model.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { BackgroundState, ChatState, FootageSearchRequest, FootageSearchResponse, FootageState, ProjectSnapshot } from "../src/server/types.js";
import { fakeAgent, type FakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

// ---------------------------------------------------------------------------
// The fake embedder

const COLOURS: Record<string, [number, number, number]> = {
  red: [1, 0, 0],
  green: [0, 1, 0],
  verde: [0, 1, 0],
  blue: [0, 0, 1],
  yellow: [1, 1, 0],
  white: [1, 1, 1],
  magenta: [1, 0, 1],
};
/** A colour as a direction (not unit length: the index must normalise). */
const vector = ([r, g, b]: number[], scale = 1) => [r - 0.5, g - 0.5, b - 0.5, 0.02].map((x) => x * scale);

interface EmbedderLog {
  frames: number;
  batches: number[];
  texts: string[];
  releasedText: number;
  releasedImages: number;
}
const newLog = (): EmbedderLog => ({ frames: 0, batches: [], texts: [], releasedText: 0, releasedImages: 0 });
/** How the fake behaves now. */
const mode = { slowMs: 0, fail: false };

function fakeEmbedder(log: EmbedderLog): FootageEmbedder {
  return {
    dim: 4,
    async images(rgb, count) {
      expect(rgb.length).toBe(count * 256 * 256 * 3);
      if (mode.fail) throw new Error("the fake embedder broke");
      if (mode.slowMs) await new Promise((r) => setTimeout(r, mode.slowMs));
      const out = new Float32Array(count * 4);
      for (let f = 0; f < count; f++) {
        const sum = [0, 0, 0];
        let n = 0;
        for (let p = f * 256 * 256 * 3; p < (f + 1) * 256 * 256 * 3; p += 3 * 97, n++) for (let c = 0; c < 3; c++) sum[c] += rgb[p + c];
        out.set(vector(sum.map((s) => s / n / 255), 7), f * 4);
      }
      log.frames += count;
      log.batches.push(count);
      return out;
    },
    async text(q) {
      log.texts.push(q);
      const word = Object.keys(COLOURS).find((k) => q.toLowerCase().includes(k));
      // A query that names no colour points away from every picture alike.
      return Float32Array.from(word ? vector(COLOURS[word], 3) : [0.01, 0.02, -0.01, 1]);
    },
    releaseText() {
      log.releasedText++;
    },
    releaseImages() {
      log.releasedImages++;
    },
  };
}

// ---------------------------------------------------------------------------
// The project

let dir: string;
let sources: string;
/** A folder with three (fake) model files: what a downloaded model looks like to the server. */
let modelDir: string;

const WORDS = ["today", "we", "talk", "about", "the", "purple", "elephant", "in", "the", "room"];
/** Word i of the long video's transcript, from 6 s on, half a second each. */
const wordAt = (i: number) => 6 + i * 0.5;

/**
 * shots.mp4 (12 s): red 0–3, green 3–6, blue 6–9, green 9–12.
 * long.mp4 (20 s): white 0–10, yellow 10–20; it has a transcript.
 * photo.png: magenta.
 * On the timeline: shots 2–8 at 10 s (c1) and 3–5 at 20 s (c2), long 5–15 at 30 s (c3). The photo is only in the library.
 */
async function makeProject(name: string): Promise<{ root: string; file: string }> {
  const root = path.join(dir, name);
  await mkdir(path.join(root, "media"), { recursive: true });
  for (const f of ["shots.mp4", "long.mp4", "photo.png"]) await copyFile(path.join(sources, f), path.join(root, "media", f));
  const cache = path.join(root, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(
    path.join(cache, "long.json"),
    JSON.stringify({
      transcript: { assetId: "long", language: "en", duration: 20, model: "test", createdAt: "2026-01-01T00:00:00Z", words: WORDS.map((text, i) => ({ id: i, text, start: wordAt(i), end: wordAt(i) + 0.4, type: "word" })) },
      analysis: null,
    }),
  );
  const file = path.join(root, `${name}.chris`);
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "long", type: "video", path: "media/long.mp4" },
        { id: "shots", type: "video", path: "media/shots.mp4" },
        { id: "photo", type: "image", path: "media/photo.png" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "shots", track: "v1", start: 10, in: 2, out: 8 },
        { id: "c2", asset: "shots", track: "v1", start: 20, in: 3, out: 5 },
        { id: "c3", asset: "long", track: "v1", start: 30, in: 5, out: 15 },
      ],
    }),
  );
  return { root, file };
}

interface Running {
  srv: RunningServer;
  root: string;
  file: string;
  log: EmbedderLog;
  /** What the model override answers (null: not downloaded). */
  model: { dir: string | null };
  agent: FakeAgent;
}

async function start(name: string, o: { model?: boolean; auto?: boolean; reuse?: Running; idleMs?: number } = {}): Promise<Running> {
  const { root, file } = o.reuse ?? (await makeProject(name));
  // Own settings: nothing saved here reaches another test file.
  const settings = await new UserSettings(path.join(root, "user", "settings.json")).load();
  if (o.auto === false) await settings.update({ footageIndexAuto: false });
  const log = newLog();
  const model = { dir: o.model === false ? null : modelDir };
  const agent = fakeAgent();
  const srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    renderHyperframes: false,
    encoderProbe: async () => false,
    agentQuery: agent.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    footageModel: { override: () => model.dir },
    footageEmbedder: (files) => {
      expect(Object.keys(files).sort()).toEqual(["text", "tokenizer", "vision"]);
      for (const f of Object.values(files)) expect(path.dirname(f)).toBe(modelDir);
      return fakeEmbedder(log);
    },
    footageTuning: { batch: 2, saveEvery: 1, textIdleMs: 300 },
    ...(o.idleMs !== undefined ? { backgroundIdleMs: o.idleMs } : {}),
  });
  return { srv, root, file, log, model, agent };
}

const call = async <T,>(r: Running, method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const res = await fetch(r.srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : undefined) as T };
};
const state = async (r: Running) => (await call<FootageState>(r, "GET", "/api/footage")).json;
const states = async (r: Running) => Object.fromEntries(Object.entries((await state(r)).files).map(([id, s]) => [id, s.state]));
const lane = async (r: Running) => (await call<BackgroundState>(r, "GET", "/api/background")).json;
const search = async (r: Running, body: FootageSearchRequest) => {
  const res = await call<FootageSearchResponse>(r, "POST", "/api/footage/search", body);
  expect(res.status).toBe(200);
  return res.json;
};
const indexOf = async (r: Running, asset: string) => {
  const p: Project = JSON.parse(await readFile(r.file, "utf8"));
  const a = p.assets.find((x) => x.id === asset)!;
  return readFootageIndex(footageIndexFile(r.root, await fileFingerprint(path.join(r.root, a.path))));
};
const ALL_READY = { long: "ready", shots: "ready", photo: "ready" };

beforeAll(async () => {
  dir = await freshDir("footage");
  sources = path.join(dir, "sources");
  await mkdir(sources, { recursive: true });
  const box = (from: number, colour: string) => `drawbox=enable='gte(t,${from})':x=0:y=0:w=iw:h=ih:color=${colour}:t=fill`;
  await runFfmpeg([
    "-f", "lavfi", "-i", `color=c=0xff0000:s=320x180:r=30:d=12,${box(3, "0x00ff00")},${box(6, "0x0000ff")},${box(9, "0x00ff00")}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(sources, "shots.mp4"),
  ]);
  await runFfmpeg([
    "-f", "lavfi", "-i", `color=c=0xffffff:s=320x180:r=30:d=20,${box(10, "0xffff00")}`,
    "-f", "lavfi", "-i", "sine=f=330:d=20:sample_rate=48000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(sources, "long.mp4"),
  ]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0xff00ff:s=200x300", "-frames:v", "1", path.join(sources, "photo.png")]);
  modelDir = path.join(dir, "model");
  await mkdir(modelDir, { recursive: true });
  for (const f of FOOTAGE_MODEL.files) await writeFile(path.join(modelDir, path.basename(f.path)), "not a model");
}, 120_000);

// ---------------------------------------------------------------------------

describe("without the model", () => {
  let r: Running;
  beforeAll(async () => {
    r = await start("no-model", { model: false });
  }, 60_000);
  afterAll(async () => {
    await r?.srv.close();
  });

  it("indexes nothing and says the model is missing", async () => {
    expect(await state(r)).toEqual({ model: "missing", files: {} });
    expect((await call<ProjectSnapshot>(r, "GET", "/api/project")).json.footage).toBeUndefined();
    const res = await call<{ error: string; code: string }>(r, "POST", "/api/footage/index", { assets: ["shots"] });
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: t("footage.modelMissing"), code: "model-missing" });
    expect(r.log.frames).toBe(0);
    expect(existsSync(footageFolder(r.root))).toBe(false);
  });

  it("still finds what is said, with the file time and the timeline time", async () => {
    const res = await search(r, { q: "purple elephant" });
    expect(res.model).toBe("missing");
    expect(res.looked).toEqual({ files: 3, indexed: 0, seconds: 0, total: 32 });
    expect(res.hits).toHaveLength(1);
    const [hit] = res.hits;
    // "purple" is word 5: 8.5 s of the file; the clip shows 5–15 of the file from 30 s on.
    expect(hit).toMatchObject({ asset: "long", source: "speech", score: 1, peak: 8.5, timeline: [{ clip: "c3", time: 33.5 }] });
    expect(hit.text).toContain("purple elephant");
    expect(hit.weak).toBeUndefined();
    // Nothing of the model ran.
    expect(r.log.texts).toEqual([]);
    // Outside the timeline's part of the file there is nothing in the "timeline" scope.
    expect((await search(r, { q: "room", scope: "timeline" })).hits.map((h) => h.peak)).toEqual([wordAt(9)]);
    expect((await search(r, { q: "today", scope: "library" })).hits).toHaveLength(1);
    expect((await search(r, { q: "purple elephant", assets: ["shots"] })).hits).toEqual([]);
  });

  it("refuses a search with nothing to look for, and a moment it has no way to look at", async () => {
    expect((await call(r, "POST", "/api/footage/search", {})).status).toBe(400);
    expect((await call<{ error: string }>(r, "POST", "/api/footage/search", { q: "   " })).json.error).toBe(t("footage.badQuery"));
    expect((await call<{ error: string }>(r, "POST", "/api/footage/search", { like: { asset: "shots", time: "x" } })).json.error).toBe(t("footage.badTime"));
    expect((await call(r, "POST", "/api/footage/search", { like: { asset: "nothing", time: 1 } })).status).toBe(404);
    const res = await call<{ code: string }>(r, "POST", "/api/footage/search", { like: { asset: "shots", time: 4 } });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("model-missing");
  });

  it("the assistant's tool says semantic search is not downloaded and still gives the spoken hits", async () => {
    r.agent.script.push([{ tools: [{ name: "search_footage", input: { query: "purple elephant" } }, { name: "find_similar", input: { asset: "shots", time: 4 } }] }, { text: "ok" }]);
    await call(r, "POST", "/api/chat", { text: "where is the elephant?" });
    await expect.poll(async () => (await call<ChatState>(r, "GET", "/api/chat")).json.busy, { timeout: 30_000 }).toBe(false);
    const [found, similar] = r.agent.results.at(-1)!.map((x) => x.result as { content: { text: string }[]; isError?: boolean });
    const out = JSON.parse(found.content[0].text);
    expect(out.hits).toEqual([expect.objectContaining({ asset: "long", file: "long.mp4", at: 8.5, by: "speech", timeline: [{ clip: "c3", at: 33.5 }] })]);
    expect(out.note).toContain("Semantic search is not downloaded");
    expect(similar.isError).toBe(true);
    expect(similar.content[0].text).toBe(t("footage.modelMissing"));
    // The prompt tells the assistant about the tools.
    const sys = (r.agent.calls.at(-1)!.options.systemPrompt as { append: string }).append;
    expect(sys).toContain("## Finding moments in the footage");
    expect(sys).toContain("search_footage");
  });
});

// ---------------------------------------------------------------------------

describe("the index in the background lane", () => {
  let r: Running;
  /** Samples of the long video on disk when the server was closed half way. */
  let partial = 0;

  beforeAll(async () => {
    // The model "arrives" only after the lane is paused, so nothing starts before the test looks.
    r = await start("lane", { model: false });
    mode.slowMs = 250;
  }, 60_000);
  afterAll(async () => {
    mode.slowMs = 0;
    await r?.srv.close();
  });

  it("queues every file when the model is ready, the timeline's first, and waits while the lane is paused", async () => {
    expect((await call<BackgroundState>(r, "POST", "/api/background", { paused: true })).json.paused).toBe(true);
    r.model.dir = modelDir;
    expect(await state(r)).toEqual({ model: "ready", files: { long: { state: "queued" }, shots: { state: "queued" }, photo: { state: "queued" } } });
    // One file at a time in the lane: the first clip's file.
    await expect.poll(async () => (await lane(r)).running).toMatchObject({ kind: "footage", label: "shots.mp4" });
    expect(await lane(r)).toMatchObject({ hold: "user", paused: true });
    expect((await call<ProjectSnapshot>(r, "GET", "/api/project")).json.footage).toEqual({ long: { state: "queued" }, shots: { state: "queued" }, photo: { state: "queued" } });
    await new Promise((res) => setTimeout(res, 400));
    expect(r.log.frames).toBe(0);
  });

  it("a file asked for goes in front", async () => {
    const res = await call<FootageState>(r, "POST", "/api/footage/index", { assets: ["long"] });
    expect(res.status).toBe(202);
    await expect.poll(async () => (await lane(r)).running?.label).toBe("long.mp4");
    expect(r.log.frames).toBe(0);
    expect((await call(r, "POST", "/api/footage/index", { assets: ["nothing"] })).status).toBe(404);
  });

  it("works when the lane is free, holds when it is paused, and keeps what it has", async () => {
    await call(r, "POST", "/api/background", { paused: false });
    await expect
      .poll(async () => {
        const s = (await state(r)).files.long;
        return s.state === "running" && s.progress! > 0.15 && s.progress! < 0.7;
      })
      .toBe(true);
    await call(r, "POST", "/api/background", { paused: true });
    // The batch in flight ends; then nothing moves.
    let frames = -1;
    await expect
      .poll(
        async () => {
          const before = frames;
          frames = r.log.frames;
          return (await lane(r)).hold === "user" && before === frames;
        },
        { interval: 500 },
      )
      .toBe(true);
    expect(frames).toBeGreaterThan(0);
    expect(frames).toBeLessThan(20);
    expect(frames % 2).toBe(0);
    // What was done is on disk (a partial index), named in the app's language and by the file's content.
    await expect.poll(async () => (await indexOf(r, "long"))?.times.length).toBe(frames);
    const index = (await indexOf(r, "long"))!;
    expect(index).toMatchObject({ model: FOOTAGE_MODEL_VERSION, dim: 4, complete: false, duration: 20 });
    expect([...index.times]).toEqual(Array.from({ length: frames }, (_, i) => i));
    expect(path.basename(footageFolder(r.root))).toBe(folderName("footageIndex"));
    expect(await readdir(footageFolder(r.root))).toEqual([`${await fileFingerprint(path.join(r.root, "media", "long.mp4"))}.ccfi`]);
    const s = await state(r);
    expect(s.files.long).toEqual({ state: "running", progress: frames / 20, seconds: frames });
    expect(s.files.shots).toEqual({ state: "queued" });
    // A search already reads the part that is there, and says how much that is.
    const res = await search(r, { q: "white" });
    expect(res.looked).toEqual({ files: 3, indexed: 1, seconds: frames, total: 32 });
    expect(res.hits[0]).toMatchObject({ asset: "long", source: "visual", start: 0 });
    partial = frames;
    expect(r.log.frames).toBe(frames);
  });

  it("goes on from the partial index after the app is closed and opened again", async () => {
    await r.srv.close();
    expect((await indexOf(r, "long"))!.times.length).toBe(partial);
    mode.slowMs = 5;
    r = await start("lane", { reuse: r });
    await expect.poll(() => states(r), { timeout: 60_000 }).toEqual(ALL_READY);
    // Only the frames that were missing went through the model: the rest of the long video, the shots, the photo.
    expect(r.log.frames).toBe(20 - partial + 12 + 1);
    const long = (await indexOf(r, "long"))!;
    expect(long.complete).toBe(true);
    expect([...long.times]).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect((await indexOf(r, "shots"))!.times.length).toBe(12);
    expect((await indexOf(r, "photo"))!).toMatchObject({ complete: true, duration: 0 });
    expect((await state(r)).files).toEqual({ long: { state: "ready", seconds: 20 }, shots: { state: "ready", seconds: 12 }, photo: { state: "ready", seconds: 0 } });
    expect((await call<ProjectSnapshot>(r, "GET", "/api/project")).json.footage).toEqual((await state(r)).files);
    // Nothing left to index: the picture side of the model is let go, and the lane is empty.
    await expect.poll(() => r.log.releasedImages).toBeGreaterThan(0);
    expect(await lane(r)).toMatchObject({ running: null, queued: 0 });
  });

  it("finds a shot by what it shows, with its range in the file and its place on the timeline", async () => {
    const res = await search(r, { q: "a green screen" });
    expect(res.model).toBe("ready");
    expect(res.looked).toEqual({ files: 3, indexed: 3, seconds: 32, total: 32 });
    // The two green shots of shots.mp4 (3–6 and 9–12) on top; then what is less like it.
    // (The fake model's cosines are far above a real one's: every clear picture is at the top of the scale.)
    const green = res.hits.filter((h) => (h.similarity ?? 0) > 0.9);
    expect(res.hits.slice(0, 2)).toEqual(green);
    expect(green.every((h) => !h.weak)).toBe(true);
    expect(green.map((h) => [h.asset, h.source])).toEqual([["shots", "visual"], ["shots", "visual"]]);
    const [first, second] = [...green].sort((a, b) => a.start - b.start);
    expect(first).toMatchObject({ start: 2.5, end: 5.5 });
    expect(second).toMatchObject({ start: 8.5, end: 12 });
    expect(first.peak).toBeGreaterThanOrEqual(3);
    expect(first.peak).toBeLessThanOrEqual(5);
    expect(green.map((h) => h.score)).toEqual([0.9, 0.9]);
    // c1 shows 2–8 of the file from 10 s; c2 shows 3–5 from 20 s.
    const places = [{ clip: "c1", time: 10 + first.peak - 2 }, ...(first.peak < 5 ? [{ clip: "c2", time: 20 + first.peak - 3 }] : [])];
    expect(first.timeline).toEqual(places);
    // 9–12 is not in the edit.
    expect(second.timeline).toBeUndefined();
    // In another language, and other files.
    expect((await search(r, { q: "tela verde" })).hits[0]).toMatchObject({ asset: "shots", score: 0.9 });
    expect((await search(r, { q: "yellow" })).hits[0]).toMatchObject({ asset: "long", start: 9.5, end: 20, source: "visual" });
    expect((await search(r, { q: "magenta" })).hits[0]).toMatchObject({ asset: "photo", peak: 0, source: "visual" });
    expect((await search(r, { q: "magenta" })).hits[0].timeline).toBeUndefined();
  });

  it("searches only the timeline's parts, or only some files, when asked", async () => {
    // Red is 0–3 of the file; the edit shows the file from 2 s: one second of red, at 10 s.
    const red = await search(r, { q: "red", scope: "timeline" });
    expect(red.looked).toEqual({ files: 2, indexed: 2, seconds: 16, total: 16 });
    expect(red.hits[0]).toMatchObject({ asset: "shots", peak: 2, timeline: [{ clip: "c1", time: 10 }] });
    // Yellow is in the library, not in the files asked for.
    const only = await search(r, { q: "yellow", assets: ["shots", "photo"] });
    expect(only.looked).toMatchObject({ files: 2, indexed: 2, total: 12 });
    expect(only.hits.every((h) => h.asset !== "long")).toBe(true);
    // The second green shot (9–12) is not on the timeline.
    const greens = (await search(r, { q: "green", scope: "timeline" })).hits.filter((h) => (h.similarity ?? 0) > 0.9);
    expect(greens).toHaveLength(1);
    expect(greens[0].peak).toBeLessThan(6);
    expect((await search(r, { q: "green", limit: 1 })).hits).toHaveLength(1);
  });

  it("puts what is said first and marks pictures that only might match as weak", async () => {
    const res = await search(r, { q: "purple elephant" });
    expect(res.hits[0]).toMatchObject({ asset: "long", source: "speech", score: 1, peak: 8.5 });
    const rest = res.hits.slice(1);
    expect(rest.length).toBeGreaterThan(0);
    expect(rest.every((h) => h.source === "visual" && h.weak === true)).toBe(true);
  });

  it("finds more moments like one, leaving the moment itself out", async () => {
    const before = r.log.frames;
    const res = await search(r, { like: { asset: "shots", time: 4 } });
    // The other green shot; nothing around 4 s.
    expect(res.hits[0]).toMatchObject({ asset: "shots", source: "visual", start: 8.5, end: 12, score: 1 });
    expect(res.hits.some((h) => h.asset === "shots" && h.start <= 4 && h.end >= 4)).toBe(false);
    // A photo too: its own vector, from the index (the model is not run).
    const photo = await search(r, { like: { asset: "photo", time: 0 } });
    expect(photo.hits.some((h) => h.asset === "photo")).toBe(false);
    expect(r.log.frames).toBe(before);
  });

  it("asks the model once for the same query and lets its text side go after a while", async () => {
    const before = r.log.texts.length;
    await search(r, { q: "blue" });
    await search(r, { q: "blue" });
    await search(r, { q: " blue " });
    expect(r.log.texts.slice(before)).toEqual(["blue"]);
    const released = r.log.releasedText;
    await expect.poll(() => r.log.releasedText).toBeGreaterThan(released);
  });

  it("a small picture of a moment", async () => {
    const res = await fetch(`${r.srv.url}/api/footage/thumb/shots?t=4`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    const jpeg = Buffer.from(await res.arrayBuffer());
    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const shot = path.join(r.root, "thumb.jpg");
    await writeFile(shot, jpeg);
    expect(await probe(shot)).toMatchObject({ width: 320, height: 180 });
    const photo = await fetch(`${r.srv.url}/api/footage/thumb/photo`);
    expect(photo.status).toBe(200);
    await writeFile(shot, Buffer.from(await photo.arrayBuffer()));
    // The longer side at most 320 px.
    expect(await probe(shot)).toMatchObject({ width: 200, height: 300 });
    expect((await fetch(`${r.srv.url}/api/footage/thumb/nothing?t=1`)).status).toBe(404);
    expect((await fetch(`${r.srv.url}/api/footage/thumb/shots?t=x`)).status).toBe(400);
  });

  it("a file whose sound outlasts its picture: the moment after the last frame shows the last frame", async () => {
    // A phone's video often ends like this: 2 s of picture, 3 s of sound (the file's length is the longer of the two).
    const file = path.join(r.root, "tail.mp4");
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=c=0x00ff00:s=320x180:r=30:d=2",
      "-f", "lavfi", "-i", "sine=f=330:d=3:sample_rate=48000",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", file,
    ]);
    const info = await probe(file);
    expect(info.duration).toBeGreaterThan(2.5);
    // Where a clip's last frame is asked for (its end), there is sound and no picture.
    const jpeg = await thumbJpeg(frameSource(r.root, info), info.duration - 0.05);
    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const shot = path.join(r.root, "tail.jpg");
    await writeFile(shot, jpeg);
    expect(await probe(shot)).toMatchObject({ width: 320, height: 180 });
  });

  it("a timeline full of clips asks for many pictures at once: each is answered, the same one made once", async () => {
    // Many moments at the same time (only a few are made at once, the others wait their turn), the same one asked three times.
    const times = [0.3, 0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.4, 2.7, 3.3, 3.3, 3.3];
    const all = await Promise.all(times.map(async (x) => {
      const res = await fetch(`${r.srv.url}/api/footage/thumb/shots?t=${x}`);
      return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
    }));
    for (const a of all) {
      expect(a.status).toBe(200);
      expect(a.bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    }
    expect(all[10]!.bytes.equals(all[9]!.bytes)).toBe(true);
    expect(all[11]!.bytes.equals(all[9]!.bytes)).toBe(true);
    // One that fails does not hold the others' turn.
    const mixed = await Promise.all([fetch(`${r.srv.url}/api/footage/thumb/nothing?t=1`), fetch(`${r.srv.url}/api/footage/thumb/shots?t=5.1`), fetch(`${r.srv.url}/api/footage/thumb/shots?t=5.4`)]);
    expect(mixed.map((m) => m.status)).toEqual([404, 200, 200]);
  });

  it("the assistant's tools give compact hits with file and timeline times", async () => {
    r.agent.script.push([{ tools: [{ name: "search_footage", input: { query: "green", scope: "timeline", limit: 3 } }, { name: "find_similar", input: { asset: "shots", time: 4 } }] }, { text: "ok" }]);
    await call(r, "POST", "/api/chat", { text: "find the green shot" });
    await expect.poll(async () => (await call<ChatState>(r, "GET", "/api/chat")).json.busy, { timeout: 30_000 }).toBe(false);
    const [found, similar] = r.agent.results.at(-1)!.map((x) => JSON.parse((x.result as { content: { text: string }[] }).content[0].text));
    expect(found.hits[0]).toMatchObject({ asset: "shots", file: "shots.mp4", by: "visual", score: 0.9, range: [2.5, 5.5] });
    expect(found.hits[0].timeline[0]).toEqual({ clip: "c1", at: 10 + found.hits[0].at - 2 });
    expect(found.hits.length).toBeLessThanOrEqual(3);
    expect(found.searched).toEqual({ files: 2, indexed: 2, seconds: 16, of: 16 });
    // Every picture was searched; what is said only by its words (no meaning model in this test), and not what is written.
    expect(found.note).toBe(
      "What is said was searched by its words only: the model that finds it by meaning is not downloaded (the person can download it in Settings › Performance). The text written on screen was not searched: the model that reads it is not downloaded (the person can download it in Settings › Performance).",
    );
    expect(similar.hits[0]).toMatchObject({ asset: "shots", by: "visual", range: [8.5, 12], timeline: [] });
    // "More like this" stays relative to its best hit.
    expect(similar.hits[0].score).toBe(1);
    // The chat shows what the tools are doing, in the interface's language.
    const chat = JSON.stringify((await call<ChatState>(r, "GET", "/api/chat")).json);
    expect(chat).toContain(t("footage.toolSearch", { query: "green" }));
    expect(chat).toContain(t("footage.toolSimilar"));
  });

  it("the same moment found by its picture and by what is said there is one row, and the assistant is told both ways", async () => {
    // "room" is said at 10.5–10.9 s of long.mp4, where its pictures are yellow.
    const res = await search(r, { q: "yellow room" });
    const joined = res.hits.filter((h) => h.also?.length);
    expect(joined).toHaveLength(1);
    expect(joined[0]).toMatchObject({ asset: "long", source: "speech", also: ["visual"] });
    expect(joined[0]).toMatchObject({ start: 10.5, end: 10.9 });
    // The frame that matched is where the person lands; both findings count.
    expect(joined[0].peak).toBeGreaterThanOrEqual(10);
    expect(joined[0].score).toBeGreaterThan(0.9);
    r.agent.script.push([{ tools: [{ name: "search_footage", input: { query: "yellow room" } }] }, { text: "ok" }]);
    await call(r, "POST", "/api/chat", { text: "find the elephant" });
    await expect.poll(async () => (await call<ChatState>(r, "GET", "/api/chat")).json.busy, { timeout: 30_000 }).toBe(false);
    const [found] = r.agent.results.at(-1)!.map((x) => JSON.parse((x.result as { content: { text: string }[] }).content[0].text));
    expect(found.hits.find((h: { also?: string[] }) => h.also)).toMatchObject({ by: "speech", also: ["visual"] });
  });

  it("a renamed file keeps its index", async () => {
    const before = r.log.frames;
    await rename(path.join(r.root, "media", "shots.mp4"), path.join(r.root, "media", "renamed.mp4"));
    const project: Project = JSON.parse(await readFile(r.file, "utf8"));
    project.assets.find((a) => a.id === "shots")!.path = "media/renamed.mp4";
    expect((await call(r, "PUT", "/api/project", project)).status).toBe(200);
    expect(await states(r)).toEqual(ALL_READY);
    expect((await search(r, { q: "green" })).hits[0]).toMatchObject({ asset: "shots", start: 2.5 });
    expect(r.log.frames).toBe(before);
    expect((await readdir(footageFolder(r.root))).filter((f) => f.endsWith(".ccfi"))).toHaveLength(3);
  });

  it("forgets a file's index and leaves it alone until it is asked for again", async () => {
    const before = r.log.frames;
    const fp = await fileFingerprint(path.join(r.root, "media", "photo.png"));
    const gone = await call<FootageState>(r, "DELETE", "/api/footage/index/photo");
    expect(gone.status).toBe(200);
    expect(gone.json.files).toEqual({ long: { state: "ready", seconds: 20 }, shots: { state: "ready", seconds: 12 } });
    expect(existsSync(footageIndexFile(r.root, fp))).toBe(false);
    expect((await search(r, { q: "magenta" })).looked).toMatchObject({ files: 3, indexed: 2 });
    expect(await states(r)).toEqual({ long: "ready", shots: "ready" });
    expect(r.log.frames).toBe(before);
    expect((await call(r, "DELETE", "/api/footage/index/nothing")).status).toBe(404);
    // Asked for again: indexed again.
    expect((await call(r, "POST", "/api/footage/index", { assets: ["photo"] })).status).toBe(202);
    await expect.poll(() => states(r)).toEqual(ALL_READY);
    expect(r.log.frames).toBe(before + 1);
  });

  it("a file that fails says why, and is tried again when asked", async () => {
    await call(r, "DELETE", "/api/footage/index/photo");
    mode.fail = true;
    try {
      await call(r, "POST", "/api/footage/index", { assets: ["photo"] });
      await expect.poll(async () => (await state(r)).files.photo).toEqual({ state: "error", error: "the fake embedder broke" });
      expect((await call<ProjectSnapshot>(r, "GET", "/api/project")).json.footage?.photo.state).toBe("error");
      // It is not tried again by itself.
      expect((await lane(r)).running).toBeNull();
    } finally {
      mode.fail = false;
    }
    await call(r, "POST", "/api/footage/index");
    await expect.poll(() => states(r)).toEqual(ALL_READY);
  });

  it("a removed model stops the picture search but not the indexes", async () => {
    r.model.dir = null;
    expect((await state(r)).model).toBe("missing");
    expect(await states(r)).toEqual(ALL_READY);
    const res = await search(r, { q: "green" });
    expect(res.hits).toEqual([]);
    expect(res.looked).toMatchObject({ indexed: 3, seconds: 0 });
    // "More like this" needs only the index.
    expect((await search(r, { like: { asset: "shots", time: 4 } })).hits[0]).toMatchObject({ asset: "shots", start: 8.5 });
    r.model.dir = modelDir;
    expect((await search(r, { q: "green" })).hits[0]).toMatchObject({ asset: "shots" });
  });
});

// ---------------------------------------------------------------------------

describe("with footageIndexAuto off", () => {
  let r: Running;
  beforeAll(async () => {
    r = await start("manual", { auto: false });
  }, 60_000);
  afterAll(async () => {
    await r?.srv.close();
  });

  it("indexes nothing by itself, only what is asked for", async () => {
    expect(await state(r)).toEqual({ model: "ready", files: {} });
    expect((await lane(r)).running).toBeNull();
    expect((await call<{ footageIndexAuto: boolean }>(r, "GET", "/api/settings")).json.footageIndexAuto).toBe(false);
    expect((await call(r, "POST", "/api/footage/index", { assets: ["photo"] })).status).toBe(202);
    await expect.poll(() => states(r)).toEqual({ photo: "ready" });
    expect(r.log.frames).toBe(1);
    expect((await search(r, { q: "magenta" })).looked).toMatchObject({ files: 3, indexed: 1 });
    // Turned on: the rest follows.
    expect((await call(r, "PUT", "/api/settings", { footageIndexAuto: true })).status).toBe(200);
    await expect.poll(() => states(r), { timeout: 60_000 }).toEqual(ALL_READY);
    expect(r.log.frames).toBe(33);
  });
});

describe("while the person is working", () => {
  let r: Running;
  let busy: ReturnType<typeof setInterval>;
  beforeAll(async () => {
    r = await start("quiet", { idleMs: 1500 });
  }, 60_000);
  afterAll(async () => {
    clearInterval(busy);
    await r?.srv.close();
  });

  it("the index waits for a quiet moment: nothing runs while the interface reports activity, then it goes on", async () => {
    // The page reports activity (playback, edits, clicks) again and again.
    const act = () => call(r, "POST", "/api/activity", {}).catch(() => {});
    await act();
    busy = setInterval(() => void act(), 300);
    await expect.poll(async () => (await lane(r)).hold).toBe("busy");
    const frames = r.log.frames;
    // Three times the quiet moment it waits for, and still nothing.
    await new Promise((res) => setTimeout(res, 4500));
    expect(r.log.frames).toBe(frames);
    expect((await lane(r)).hold).toBe("busy");
    // The person stops: the work goes on by itself.
    clearInterval(busy);
    await expect.poll(() => states(r), { timeout: 60_000 }).toEqual(ALL_READY);
  });
});

// ---------------------------------------------------------------------------
// The real model: only when CHRIS_SIGLIP names a folder with its three files (never in CI).

// (test/setup-env.ts keeps it away from every test server, as CHRIS_SIGLIP_REAL.)
const REAL_DIR = process.env.CHRIS_SIGLIP_REAL ?? "";
const REAL = REAL_DIR && FOOTAGE_MODEL.files.every((f) => existsSync(path.join(REAL_DIR, path.basename(f.path)))) ? REAL_DIR : "";

describe.skipIf(!REAL)("with the real SigLIP 2 model (CHRIS_SIGLIP)", () => {
  it("indexes a generated video and ranks the matching picture first", async () => {
    const d = path.join(dir, "real");
    await mkdir(d, { recursive: true });
    // Four pictures a text can tell apart, 2 s each: TV colour bars, a fractal, a plain red picture, a black and white checkerboard.
    const video = path.join(d, "real.mp4");
    await runFfmpeg([
      "-f", "lavfi", "-i", "smptebars=s=640x360:r=10:d=2",
      "-f", "lavfi", "-i", "mandelbrot=s=640x360:r=10",
      "-f", "lavfi", "-i", "color=c=0xe01010:s=640x360:r=10:d=2",
      "-f", "lavfi", "-i", "color=c=white:s=640x360:r=10:d=2,geq=lum='255*mod(floor(X/60)+floor(Y/60),2)':cb=128:cr=128",
      "-filter_complex",
      "[0:v]format=yuv420p[a];[1:v]trim=duration=2,setpts=PTS-STARTPTS,format=yuv420p[m];[2:v]format=yuv420p[c];[3:v]format=yuv420p[d];[a][m][c][d]concat=n=4:v=1:a=0[v]",
      "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", video,
    ]);
    const info = await probe(video);
    const files = Object.fromEntries(FOOTAGE_MODEL.files.map((f) => [f.part, path.join(REAL!, path.basename(f.path))])) as Record<"tokenizer" | "vision" | "text", string>;
    const embedder = siglipEmbedder(files);
    const started = Date.now();
    const index = await indexMedia({ file: path.join(d, "real.ccfi"), source: frameSource(d, info), embedder });
    const perFrame = (Date.now() - started) / index.times.length;
    // The model alone, loaded: one batch of four pictures.
    const warmStart = Date.now();
    await embedder.images(new Uint8Array(4 * 256 * 256 * 3).fill(90), 4);
    const warm = (Date.now() - warmStart) / 4;
    expect(index).toMatchObject({ complete: true, dim: 768, model: FOOTAGE_MODEL_VERSION });
    expect(index.times.length).toBe(8);
    expect(decodeIndex(await readFile(path.join(d, "real.ccfi")))!.times.length).toBe(8);
    const queries: [string, number][] = [
      ["tv color bars test pattern", 0],
      ["barras de cores de teste da televisão", 0],
      ["a fractal", 2],
      ["um fractal", 2],
      ["a plain red picture", 4],
      ["uma imagem toda vermelha", 4],
      ["a black and white checkerboard", 6],
      ["um tabuleiro de xadrez preto e branco", 6],
    ];
    const lines: string[] = [];
    let queryMs = 0;
    const loadStart = Date.now();
    await embedder.text("warm up");
    const loadMs = Date.now() - loadStart;
    for (const [q, shot] of queries) {
      const t0 = Date.now();
      const v = unit(await embedder.text(q));
      queryMs += Date.now() - t0;
      const found = searchIndexes([{ asset: "real", index }], v, { limit: 3 });
      lines.push(`  "${q}" → ${found.hits.map((h) => `${h.start}-${h.end} (cos ${h.similarity}${h.weak ? ", weak" : ""})`).join(" | ")}`);
      expect(found.hits[0].peak, q).toBeGreaterThanOrEqual(shot);
      expect(found.hits[0].peak, q).toBeLessThan(shot + 2);
    }
    await embedder.releaseText?.();
    await embedder.releaseImages?.();
    console.log(
      `real SigLIP 2: ${perFrame.toFixed(0)} ms per frame indexing 8 frames (decode, resize, loading the picture side and running it), ${warm.toFixed(0)} ms per frame once loaded, text side loaded in ${loadMs} ms, ${(queryMs / queries.length).toFixed(0)} ms per query\n${lines.join("\n")}`,
    );
  }, 300_000);
});
