/**
 * The text on screen on the server (src/server/screen-text.ts,
 * src/server/screen-text-index.ts, its part in the footage search and the
 * visual log): a FAKE reader stands in for PP-OCRv6 (it knows a frame's
 * second by its brightness, test/helpers.ts), and the model's files are three
 * small fakes behind the override, so the real model is never downloaded or
 * run here.
 *
 * The last block runs only with CHRIS_OCR_REAL naming a folder with the three
 * real files (never in CI).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { ppocrReader } from "../src/server/screen-text-reader.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { BackgroundState, CacheUsage, FootageSearchRequest, FootageSearchResponse, ProjectSnapshot } from "../src/server/types.js";
import { fakeScreenReader, fakeScreenTextModel, freshDir, screenTextVideo, type ScreenReaderLog } from "./helpers.js";
import { textOf, toolCaller, type ToolCaller } from "./tool-caller.js";

/** What is written on each second of the 12 s test video. */
const WRITTEN = (s: number) => [
  ...(s <= 3 ? [{ text: "INSCRIÇÕES ABERTAS", box: [0.2, 0.08, 0.6, 0.08] as [number, number, number, number] }] : []),
  ...(s >= 5 && s <= 8 ? [{ text: "Bruna Costa", box: [0.05, 0.82, 0.3, 0.05] as [number, number, number, number] }] : []),
];
/** What is said: "inscrições" at 1 s (so the title and the speech are one moment). */
const SAID = ["as", "inscrições", "estão", "abertas", "pessoal"];

let dir: string;
let sources: string;
let model: Awaited<ReturnType<typeof fakeScreenTextModel>>;

interface Running {
  srv: RunningServer;
  root: string;
  log: ScreenReaderLog;
  tools: ToolCaller;
  close(): Promise<void>;
}

async function start(name: string, o: { model?: boolean; auto?: boolean } = {}): Promise<Running> {
  const root = path.join(dir, name);
  await mkdir(path.join(root, "media"), { recursive: true });
  await copyFile(path.join(sources, "title.mp4"), path.join(root, "media", "title.mp4"));
  const cache = path.join(root, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(
    path.join(cache, "title.json"),
    JSON.stringify({
      transcript: { assetId: "title", language: "pt", duration: 12, model: "test", createdAt: "2026-01-01T00:00:00Z", words: SAID.map((text, i) => ({ id: i, text, start: 0.5 + i * 0.4, end: 0.8 + i * 0.4, type: "word" })) },
      analysis: null,
    }),
  );
  const file = path.join(root, `${name}.chris`);
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [{ id: "title", type: "video", path: "media/title.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "title", track: "v1", start: 0, in: 0, out: 12 }],
    }),
  );
  const settings = await new UserSettings(path.join(root, "user", "settings.json")).load();
  if (o.auto === false) await settings.update({ footageIndexAuto: false });
  const log: ScreenReaderLog = { seconds: [], made: 0, released: 0 };
  model.box.dir = o.model === false ? null : path.join(dir, "model");
  const tools = toolCaller();
  const srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    renderHyperframes: false,
    encoderProbe: async () => false,
    agentQuery: tools.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    footageModel: { override: () => null },
    meaningModel: { override: () => null },
    screenTextModel: model.options,
    screenTextReader: fakeScreenReader(log, WRITTEN),
    screenTextTuning: { saveEvery: 2, idleMs: 300 },
  });
  await tools.start(srv.url);
  return { srv, root, log, tools, close: () => srv.close() };
}

const call = async <T,>(r: Running, method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const res = await fetch(r.srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : undefined) as T };
};
const search = async (r: Running, body: FootageSearchRequest) => {
  const res = await call<FootageSearchResponse>(r, "POST", "/api/footage/search", body);
  expect(res.status).toBe(200);
  return res.json;
};
const state = async (r: Running) => (await call<ProjectSnapshot>(r, "GET", "/api/project")).json.screenText?.title?.state;
const indexFiles = async (r: Running) => (await readdir(path.join(r.root, CACHE_DIR, folderName("screenText"))).catch(() => [] as string[])).filter((f) => f.endsWith(".json"));

beforeAll(async () => {
  dir = await freshDir("screen-text");
  sources = path.join(dir, "sources");
  await mkdir(sources, { recursive: true });
  await runFfmpeg(screenTextVideo(path.join(sources, "title.mp4"), 12));
  model = await fakeScreenTextModel(path.join(dir, "model"));
}, 120_000);

describe("with the model", () => {
  let r: Running;
  beforeAll(async () => {
    r = await start("ready");
  }, 60_000);
  afterAll(async () => {
    await r?.close();
  });

  it("reads the timeline's video in the background, one frame a second, into one index in the cache", async () => {
    await expect.poll(() => state(r)).toBe("ready");
    expect(await indexFiles(r)).toHaveLength(1);
    expect([...new Set(r.log.seconds)].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const usage = (await call<CacheUsage>(r, "GET", "/api/cache")).json;
    expect(usage.kinds.find((k) => k.id === "screenText")).toMatchObject({ files: 1 });
  });

  it("a title found on screen alone is a row of its own that says where it is", async () => {
    const res = await search(r, { q: "Bruna Costa" });
    expect(res.screenText).toEqual({ model: "ready", files: 1, indexed: 1 });
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0]).toMatchObject({ asset: "title", source: "screen", start: 5, end: 9, score: 1, text: "Bruna Costa", box: [0.05, 0.82, 0.3, 0.05], timeline: [{ clip: "c1" }] });
    expect(res.hits[0].peak).toBeGreaterThanOrEqual(5);
    expect(res.hits[0].peak).toBeLessThan(9);
  });

  it("written where it is said: one row, the speech's, marked as also on screen", async () => {
    const res = await search(r, { q: "inscrições abertas" });
    expect(res.hits[0]).toMatchObject({ source: "speech", also: ["screen"] });
    expect(res.hits.filter((h) => h.source === "screen")).toEqual([]);
  });

  it("the assistant reads the lines with their times and places, and its search says where a hit is written", async () => {
    const out = await r.tools.json<{ asset: string; file: string; read: string; lines: string[]; note?: string }>("read_screen_text", { asset: "title" });
    expect(out).toMatchObject({ asset: "title", file: "title.mp4", read: "all" });
    expect(out.lines).toEqual(["[0.0-4.0 s, top] INSCRIÇÕES ABERTAS", "[5.0-9.0 s, bottom left] Bruna Costa"]);
    expect(out.note).toBeUndefined();
    const part = await r.tools.json<{ lines: string[] }>("read_screen_text", { asset: "title", from: 4.5, to: 12 });
    expect(part.lines).toEqual(["[5.0-9.0 s, bottom left] Bruna Costa"]);
    const none = await r.tools.json<{ lines: string[]; note: string }>("read_screen_text", { asset: "title", from: 10 });
    expect(none.lines).toEqual([]);
    expect(none.note).toContain("No text was read");
    expect(textOf(await r.tools.call("read_screen_text", { asset: "nope" }))).toContain("No asset");
    const found = await r.tools.json<{ hits: { by: string; where?: string; text?: string }[] }>("search_footage", { query: "Bruna Costa" });
    expect(found.hits[0]).toMatchObject({ by: "screen", where: "bottom left", text: "Bruna Costa" });
    expect(await r.tools.tools()).toContain("read_screen_text");
    expect(r.tools.prompt()).toContain("read_screen_text");
    const caps = await r.tools.json<{ capabilities: { id: string; ready?: boolean; ways?: { name?: string; ready: boolean }[] }[] }>("get_capabilities", { ids: ["screenText", "footageSearch"] });
    expect(caps.capabilities.find((c) => c.id === "footageSearch")!.ways).toContainEqual(expect.objectContaining({ name: "by the text written on screen", ready: true }));
  });

  it("the visual log's scenes say what is written during them", async () => {
    const res = await r.tools.call("make_visual_log", { asset: "title" });
    const text = textOf(res);
    expect(text).toContain('written: "INSCRIÇÕES ABERTAS');
    expect(text).toContain("as read by OCR");
  });

  it("cleaning the cache reads the file again", async () => {
    const before = r.log.seconds.length;
    expect((await call(r, "POST", "/api/cache/clean", { kinds: ["screenText"] })).status).toBe(200);
    await expect.poll(async () => r.log.seconds.length).toBeGreaterThanOrEqual(before + 12);
    await expect.poll(() => state(r)).toBe("ready");
    await expect.poll(() => indexFiles(r)).toHaveLength(1);
  });
});

describe("without the model", () => {
  let r: Running;
  beforeAll(async () => {
    r = await start("none", { model: false });
  }, 60_000);
  afterAll(async () => {
    await r?.close();
  });

  it("the search answers by the words alone and says the model is missing; nothing is read", async () => {
    const res = await search(r, { q: "Bruna Costa" });
    expect(res.screenText).toEqual({ model: "missing", files: 1, indexed: 0 });
    expect(res.hits).toEqual([]);
    const found = await r.tools.json<{ note: string }>("search_footage", { query: "Bruna Costa" });
    expect(found.note).toContain("text written on screen was not searched");
    const out = await r.tools.json<{ lines: string[]; note: string }>("read_screen_text", { asset: "title" });
    expect(out.lines).toEqual([]);
    expect(out.note).toContain("not downloaded");
    expect(r.log.made).toBe(0);
    expect(await state(r)).toBeUndefined();
  });
});

describe("with the automatic reading off", () => {
  let r: Running;
  beforeAll(async () => {
    r = await start("asked", { auto: false });
  }, 60_000);
  afterAll(async () => {
    await r?.close();
  });

  it("reads nothing by itself, and a file asked for (the tool) is read", async () => {
    // The lane is free and has nothing waiting (no other model here: only the text on screen could be queued).
    await expect.poll(async () => (await call<BackgroundState>(r, "GET", "/api/background")).json).toMatchObject({ running: null, queued: 0 });
    expect(await state(r)).toBeUndefined();
    expect(r.log.seconds).toEqual([]);
    const first = await r.tools.json<{ read: string; note?: string }>("read_screen_text", { asset: "title" });
    expect(first.read).not.toBe("all");
    expect(first.note).toContain("being read in the background");
    await expect.poll(() => state(r)).toBe("ready");
    const after = await r.tools.json<{ read: string; lines: string[] }>("read_screen_text", { asset: "title" });
    expect(after.read).toBe("all");
    expect(after.lines).toHaveLength(2);
  });
});

describe.runIf(process.env.CHRIS_OCR_REAL)("the real model (CHRIS_OCR_REAL)", () => {
  it("reads a title drawn on a frame of any size", async () => {
    const folder = process.env.CHRIS_OCR_REAL!;
    const reader = ppocrReader({ det: path.join(folder, "det.onnx"), rec: path.join(folder, "rec.onnx"), dict: path.join(folder, "rec.yml") });
    const raw = path.join(dir, "real.rgb");
    // drawtext needs an ffmpeg built with freetype and fontconfig (the development machines' is).
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=c=white:s=1280x720:d=1",
      "-vf", "drawtext=text='PREVENIR PARA PROGREDIR':fontsize=64:fontcolor=black:x=(w-tw)/2:y=(h-th)/2",
      "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-y", raw,
    ]);
    const { readFile } = await import("node:fs/promises");
    const lines = await reader.read(new Uint8Array(await readFile(raw)), 1280, 720);
    expect(lines.map((l) => l.text.toUpperCase()).join(" ")).toContain("PREVENIR PARA PROGREDIR");
    expect(lines[0].score).toBeGreaterThan(0.8);
    expect(lines[0].box[1]).toBeGreaterThan(0.4);
    expect(lines[0].box[1]).toBeLessThan(0.55);
    await reader.release?.();
  }, 60_000);
});
