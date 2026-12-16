/**
 * The visual log on the server (src/server/visual-log.ts): shot detection and
 * contact sheets with the real ffmpeg on a small generated video, the
 * assistant's tools through a scripted agent, the cache by file fingerprint,
 * the snapshot's states, the routes, and the automatic logs with a scripted
 * one-shot runtime (the `visualLog.query` server option) and a fake ACP agent
 * that accepts images. Never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { ffmpegPath, run, runFfmpeg, runFfprobe } from "../src/core/ffmpeg.js";
import type { VisualLog } from "../src/core/visual-log.js";
import { t } from "../src/i18n/index.js";
import type { AgentQuery, ToolResult } from "../src/server/chat.js";
import type { LaneState } from "../src/server/background-lane.js";
import { fileFingerprint } from "../src/server/file-fingerprint.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ChatState, ProjectSnapshot, SettingsView, VisualLogStatus } from "../src/server/types.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { freshDir } from "./helpers.js";

let root: string;

const msg = (m: unknown) => m as SDKMessage;

/** A scripted Claude that calls the editor's tools it is told to, one chat message per entry of `script`. */
function toolAgent() {
  const a = {
    script: [] as { name: string; input: Record<string, unknown> }[][],
    results: [] as ToolResult[],
    options: [] as Options[],
    query: null as unknown as AgentQuery,
  };
  a.query = (params, helpers) => {
    a.options.push(params.options);
    const calls = a.script.shift() ?? [];
    return (async function* () {
      yield msg({ type: "system", subtype: "init", session_id: "s1" });
      for (const [i, c] of calls.entries()) {
        const id = `tu_${a.results.length}_${i}`;
        yield msg({ type: "assistant", parent_tool_use_id: null, message: { id: `m_${id}`, role: "assistant", content: [{ type: "tool_use", id, name: `mcp__editor__${c.name}`, input: c.input }] } });
        const r = await helpers.callTool(c.name, c.input);
        a.results.push(r);
        yield msg({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: !!r.isError, content: [{ type: "text", text: "ok" }] }] } });
      }
      yield msg({ type: "assistant", parent_tool_use_id: null, message: { id: "m_end", role: "assistant", content: [{ type: "text", text: "done" }] } });
      yield msg({ type: "result", subtype: "success", is_error: false, result: "", session_id: "s1" });
    })();
  };
  return a;
}

const client = (srv: () => RunningServer) => {
  const api = async <T,>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
    const r = await fetch(srv().url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, json: (text ? JSON.parse(text) : undefined) as T };
  };
  const snap = async () => (await api<ProjectSnapshot>("GET", "/api/project")).json;
  const state = async (id: string) => (await snap()).visualLog?.[id];
  return { api, snap, state };
};

/** Size and RGB pixels of a JPEG. */
async function decode(jpeg: Buffer, name: string): Promise<{ width: number; height: number; at(x: number, y: number): number[] }> {
  const file = path.join(root, `${name}.jpg`);
  await writeFile(file, jpeg);
  const [width, height] = (await runFfprobe(["-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file])).trim().split(",").map(Number);
  const raw = path.join(root, `${name}.rgb`);
  await run(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", raw]);
  const px = await readFile(raw);
  expect(px.length).toBe(width * height * 3);
  return { width, height, at: (x, y) => [...px.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)] };
}

const near = (a: number[], b: number[], tol = 45) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const textOf = (r: ToolResult) => r.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
const imagesOf = (r: ToolResult) => r.content.filter((c) => c.type === "image") as { type: "image"; data: string; mimeType: string }[];

/** Media every project of this file uses: a video of four shots, two short ones, an image and a sound. */
async function makeMedia(media: string): Promise<void> {
  await mkdir(media, { recursive: true });
  // 12 s: blue (2 s), a test pattern (3 s), red (2.5 s), colour bars (4.5 s): cuts at 2, 5 and 7.5 s.
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x2050c0:s=320x180:r=30:d=2",
    "-f", "lavfi", "-i", "testsrc=s=320x180:r=30:d=3",
    "-f", "lavfi", "-i", "color=c=0xd02020:s=320x180:r=30:d=2.5",
    "-f", "lavfi", "-i", "smptebars=s=320x180:r=30:d=4.5",
    "-filter_complex", "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0,format=yuv420p",
    "-c:v", "libx264", "-preset", "ultrafast", path.join(media, "shots.mp4"),
  ]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x30a040:s=160x90:r=30:d=1.5", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "green.mp4")]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0xc0a020:s=160x90:r=30:d=1.5", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "yellow.mp4")]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x8040c0:s=160x90:r=30:d=1.5", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(media, "purple.mp4")]);
  await runFfmpeg(["-f", "lavfi", "-i", "color=c=0x30a0c0:s=400x300", "-frames:v", "1", path.join(media, "still.png")]);
  await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=1", path.join(media, "beep.wav")]);
}

const FORMAT = { aspect: "16:9", width: 320, height: 180, fps: 30 };

beforeAll(async () => {
  root = await freshDir("visual-log");
  await makeMedia(path.join(root, "media"));
});

// ------------------------------------------------------------------ the assistant's tools, the cache, the routes

describe("visual log: the assistant's tools", () => {
  let srv: RunningServer;
  let dir: string;
  let projFile: string;
  const agent = toolAgent();
  const { api, snap, state } = client(() => srv);

  /** One chat message whose turn calls these tools; returns their results. */
  async function call(...calls: { name: string; input: Record<string, unknown> }[]): Promise<ToolResult[]> {
    const before = agent.results.length;
    agent.script.push(calls);
    expect((await api("POST", "/api/chat", { text: "go" })).status).toBe(202);
    await expect.poll(() => agent.results.length, { timeout: 60_000 }).toBe(before + calls.length);
    await expect.poll(async () => (await api<ChatState>("GET", "/api/chat")).json.busy).toBe(false);
    return agent.results.slice(before);
  }
  const cacheOf = async (file: string) => path.join(dir, ".chris-cache", "visual-log", await fileFingerprint(file));

  beforeAll(async () => {
    dir = path.join(root, "tools");
    await mkdir(path.join(dir, "media"), { recursive: true });
    for (const f of ["shots.mp4", "still.png", "beep.wav"]) await copyFile(path.join(root, "media", f), path.join(dir, "media", f));
    projFile = path.join(dir, "log.chris");
    await writeFile(
      projFile,
      JSON.stringify({
        format: FORMAT,
        assets: [
          { id: "a1", type: "video", path: "media/shots.mp4" },
          { id: "img", type: "image", path: "media/still.png" },
          { id: "snd", type: "audio", path: "media/beep.wav" },
        ],
        tracks: [{ id: "v1" }],
        clips: [{ id: "c1", asset: "a1", track: "v1", start: 0, in: 0, out: 12 }],
      }),
    );
    // What is said in the video, as a cached transcript: the tools put it next to what is seen.
    const tr = path.join(dir, ".chris-cache", "transcripts");
    await mkdir(tr, { recursive: true });
    const words = [["Hello", 0.2, 0.6], ["there", 0.7, 1.1], ["this", 2.4, 2.7], ["is", 2.8, 2.9], ["a", 3, 3.1], ["pattern", 3.2, 3.9], ["red", 5.5, 5.9], ["bars", 8, 8.5]] as const;
    await writeFile(
      path.join(tr, "a1.json"),
      JSON.stringify({ transcript: { assetId: "a1", language: "en", duration: 12, model: "fake", createdAt: "2026-12-16T00:00:00.000Z", words: words.map(([text, start, end], id) => ({ id, text, start, end, type: "word" })) }, analysis: null }),
    );
    // `agentQuery` (a scripted assistant) and no `visualLog.query`: nothing is made automatically here.
    srv = await startServer({ projectFile: projFile, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, agentQuery: agent.query });
  });

  afterAll(async () => {
    await srv?.close();
  });

  it("make_visual_log returns the contact sheet as a JPEG and the scenes of the four shots, with what is said", async () => {
    expect((await snap()).visualLog).toBeUndefined();
    const [r] = await call({ name: "make_visual_log", input: { asset: "a1" } });
    expect(r.isError).toBeFalsy();
    const images = imagesOf(r);
    expect(images).toHaveLength(1);
    expect(images[0].mimeType).toBe("image/jpeg");
    // Four frames, three to a row: two rows of 424×238 cells with a 4 px gap.
    const sheet = await decode(Buffer.from(images[0].data, "base64"), "sheet");
    expect([sheet.width, sheet.height]).toEqual([1280, 480]);
    // The cells show the shots, in order: blue, the pattern, red, then the bars on the second row.
    expect(near(sheet.at(212, 150), [0x20, 0x50, 0xc0])).toBe(true);
    expect(near(sheet.at(428 * 2 + 212, 150), [0xd0, 0x20, 0x20])).toBe(true);
    expect(near(sheet.at(30, 242 + 100), [180, 180, 180], 30)).toBe(true); // the bars' grey column
    // An empty cell is the sheet's dark background; a label is white on black in a cell's corner.
    expect(near(sheet.at(428 + 212, 242 + 120), [22, 23, 26], 12)).toBe(true);
    expect(near(sheet.at(2, 2), [0, 0, 0], 30)).toBe(true);
    const white = Array.from({ length: 120 }, (_, x) => sheet.at(x, 15)).filter((p) => near(p, [255, 255, 255], 60)).length;
    expect(white).toBeGreaterThan(8);
    const text = textOf(r);
    expect(text).toContain('Contact sheets of asset "a1" (shots.mp4, 12.0 s): page 1 of 1, sheet 1 of 1; the file has 4 scenes.');
    expect(text.split("\n")).toEqual(expect.arrayContaining(['0: 0.0–2.0 s — said: "Hello there"', '1: 2.0–5.0 s — said: "this is a pattern"', '2: 5.0–7.5 s — said: "red"', '3: 7.5–12.0 s — said: "bars"']));
    expect(text).toContain('language code "en"');
    expect(text).toContain('save_visual_log({ asset: "a1", page: 1, scenes: [{ index, caption, tags? }, …], summary })');
    // The sheets are cached under the file's fingerprint, in the folder named in the app's language.
    const cache = await cacheOf(path.join(dir, "media", "shots.mp4"));
    expect((await readdir(cache)).sort()).toEqual(["plan.json", "sheet-001.jpg"]);
    const plan = JSON.parse(await readFile(path.join(cache, "plan.json"), "utf8"));
    expect(plan.scenes).toEqual([
      { index: 0, start: 0, end: 2 },
      { index: 1, start: 2, end: 5 },
      { index: 2, start: 5, end: 7.5 },
      { index: 3, start: 7.5, end: 12 },
    ]);
    expect(plan.sheets[0].cells.map((c: { scene: number }) => c.scene)).toEqual([0, 1, 2, 3]);
    // Nothing is described yet: the snapshot says nothing about the file.
    expect(await state("a1")).toBeUndefined();
    // The chat shows the tool by its label, and the assistant knows what a visual log is.
    const items = (await api<ChatState>("GET", "/api/chat")).json.items;
    expect(items.some((i) => i.kind === "tool" && i.summary === t("visualLog.toolMake", { name: "shots.mp4" }))).toBe(true);
    expect(String((agent.options[0].systemPrompt as { append?: string })?.append ?? agent.options[0].systemPrompt)).toContain("## Visual log (what is seen in the footage)");
  });

  it("making it again costs ffmpeg nothing: the plan and the sheets come from the cache", async () => {
    const cache = await cacheOf(path.join(dir, "media", "shots.mp4"));
    const before = [await stat(path.join(cache, "plan.json")), await stat(path.join(cache, "sheet-001.jpg"))].map((s) => s.mtimeMs);
    const first = agent.results.at(-1)!;
    const [again] = await call({ name: "make_visual_log", input: { asset: "a1" } });
    expect(imagesOf(again)[0].data).toBe(imagesOf(first)[0].data);
    expect([await stat(path.join(cache, "plan.json")), await stat(path.join(cache, "sheet-001.jpg"))].map((s) => s.mtimeMs)).toEqual(before);
    // A page that does not exist.
    const [bad] = await call({ name: "make_visual_log", input: { asset: "a1", page: 2 } });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toContain("page must be 1–1");
  });

  it("save_visual_log refuses what is wrong, merges pages and finishes with the summary", async () => {
    const [unknown, empty, early] = await call(
      { name: "save_visual_log", input: { asset: "a1", scenes: [{ index: 0, caption: "A blue screen." }, { index: 9, caption: "Nothing." }] } },
      { name: "save_visual_log", input: { asset: "a1", scenes: [{ index: 0, caption: "  " }] } },
      { name: "save_visual_log", input: { asset: "img", scenes: [{ index: 0, caption: "A picture." }] } },
    );
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toBe("Refused, nothing was saved:\n- scene 9 does not exist (the scenes are 0–3)");
    expect(textOf(empty)).toContain("scenes.0.caption: empty caption");
    expect(early.isError).toBe(true);
    expect(textOf(early)).toContain("call make_visual_log first");
    const cache = await cacheOf(path.join(dir, "media", "shots.mp4"));
    expect(existsSync(path.join(cache, "log.json"))).toBe(false);

    const [first] = await call({ name: "save_visual_log", input: { asset: "a1", page: 1, scenes: [{ index: 0, caption: "A plain blue screen.", tags: ["blue", "plain"] }, { index: 1, caption: "A test pattern with colour bars and a gradient." }] } });
    expect(textOf(first)).toBe('Saved 2 scene descriptions of asset "a1".\nStill without a description: scenes 2, 3 (make_visual_log page 1).\nThe summary is missing too (give it with the last page).');
    expect(await state("a1")).toBeUndefined();
    expect((await api("GET", "/api/visual-log/a1")).status).toBe(404);

    const [rest] = await call({ name: "save_visual_log", input: { asset: "a1", scenes: [{ index: 2, caption: "A plain red screen." }, { index: 3, caption: "SMPTE colour bars." }] } });
    expect(textOf(rest)).toContain('Every scene is described. To finish, save the summary: save_visual_log({ asset: "a1", summary }).');
    expect(await state("a1")).toBeUndefined();

    const [done] = await call({ name: "save_visual_log", input: { asset: "a1", summary: "Test footage: blue, a pattern at 2 s, red at 5 s and colour bars from 7.5 s." } });
    expect(textOf(done)).toBe('Saved 0 scene descriptions and the summary of asset "a1".\nThe visual log is complete (4 scenes).');
    await expect.poll(() => state("a1")).toEqual({ state: "ready", scenes: 4 });
    const got = await api<VisualLog>("GET", "/api/visual-log/a1");
    expect(got.status).toBe(200);
    expect(got.json).toMatchObject({ version: 1, duration: 12, by: "claude", summary: expect.stringContaining("Test footage"), fingerprint: await fileFingerprint(path.join(dir, "media", "shots.mp4")) });
    expect(got.json.scenes.map((s) => s.caption)).toEqual(["A plain blue screen.", "A test pattern with colour bars and a gradient.", "A plain red screen.", "SMPTE colour bars."]);
    expect(got.json.scenes[0].tags).toEqual(["blue", "plain"]);
    // With a finished log, make says so instead of sending the pictures again.
    const [made] = await call({ name: "make_visual_log", input: { asset: "a1" } });
    expect(imagesOf(made)).toHaveLength(0);
    expect(textOf(made)).toContain("already has a visual log (4 scenes, described by claude)");
  });

  it("read_visual_log gives the text: scenes with times, what is seen and what is said; several files; how to make a missing one", async () => {
    const [one, many, timeline, none] = await call(
      { name: "read_visual_log", input: { asset: "a1" } },
      { name: "read_visual_log", input: { assets: ["a1", "img", "snd", "ghost"] } },
      { name: "read_visual_log", input: {} },
      { name: "read_visual_log", input: { asset: "img" } },
    );
    const text = textOf(one);
    expect(text.split("\n")[0]).toMatch(/^Visual log of asset "a1" \(shots\.mp4\): 12\.0 s, 4 scenes \(described by claude, \d{4}-\d\d-\d\d\)\. It says what is SEEN, not what is said\.$/);
    expect(text).toContain("Summary: Test footage: blue");
    expect(text.split("\n")).toEqual(expect.arrayContaining(['0: 0.0–2.0: A plain blue screen. [blue, plain] — said: "Hello there"', '3: 7.5–12.0: SMPTE colour bars. — said: "bars"']));
    const parts = textOf(many).split("\n\n---\n\n");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toContain("0: 0.0–2.0: A plain blue screen.");
    expect(parts[1]).toBe('Asset "img" (still.png) has no visual log yet. Make it: call make_visual_log({ asset: "img" }), describe the scenes on the contact sheets it returns and save them with save_visual_log.');
    expect(parts[2]).toBe(`Asset "snd": ${t("visualLog.notVisual")}`);
    expect(parts[3]).toBe(`Asset "ghost": ${t("visualLog.noAsset", { assetId: "ghost" })}`);
    // No file named: the ones on the timeline (only the video here).
    expect(textOf(timeline)).toBe(text);
    expect(none.isError).toBeFalsy();
    expect(textOf(none)).toBe(parts[1]);
  });

  it("an image is one frame: its own picture, one scene", async () => {
    const [bad, r] = await call({ name: "make_visual_log", input: { asset: "snd" } }, { name: "make_visual_log", input: { asset: "img" } });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toBe(t("visualLog.notVisual"));
    const images = imagesOf(r);
    expect(images).toHaveLength(1);
    const pic = await decode(Buffer.from(images[0].data, "base64"), "image");
    expect([pic.width, pic.height]).toEqual([400, 300]);
    expect(near(pic.at(200, 150), [0x30, 0xa0, 0xc0])).toBe(true);
    // No label is drawn on an image.
    expect(near(pic.at(3, 3), [0x30, 0xa0, 0xc0])).toBe(true);
    expect(textOf(r)).toContain("an image): page 1 of 1, sheet 1 of 1; the file has 1 scene.");
    expect(textOf(r)).toContain("The picture above is the whole image: it is scene 0.");
    expect(textOf(r)).toContain("0: 0.0–0.0 s");
    const [saved] = await call({ name: "save_visual_log", input: { asset: "img", scenes: [{ index: 0, caption: "A plain teal picture." }], summary: "A teal card." } });
    expect(textOf(saved)).toContain("The visual log is complete (1 scene).");
    await expect.poll(() => state("img")).toEqual({ state: "ready", scenes: 1 });
    const [read] = await call({ name: "read_visual_log", input: { asset: "img" } });
    expect(textOf(read)).toContain("an image, 1 scene");
    expect(textOf(read)).toContain("0: 0.0–0.0: A plain teal picture.");
  });

  it("a renamed file keeps its log: the cache follows the content, not the name", async () => {
    const cache = await cacheOf(path.join(dir, "media", "shots.mp4"));
    const before = (await stat(path.join(cache, "plan.json"))).mtimeMs;
    await rename(path.join(dir, "media", "shots.mp4"), path.join(dir, "media", "interview take 2.mp4"));
    const project = (await snap()).project;
    project.assets.find((a) => a.id === "a1")!.path = "media/interview take 2.mp4";
    expect((await api("PUT", "/api/project", project)).status).toBe(200);
    await expect.poll(() => state("a1")).toEqual({ state: "ready", scenes: 4 });
    expect(await cacheOf(path.join(dir, "media", "interview take 2.mp4"))).toBe(cache);
    const [read, made] = await call({ name: "read_visual_log", input: { asset: "a1" } }, { name: "make_visual_log", input: { asset: "a1" } });
    expect(textOf(read)).toContain('Visual log of asset "a1" (interview take 2.mp4)');
    expect(textOf(read)).toContain("2: 5.0–7.5: A plain red screen.");
    expect(textOf(made)).toContain("already has a visual log");
    expect((await stat(path.join(cache, "plan.json"))).mtimeMs).toBe(before);
    expect((await readdir(path.dirname(cache))).length).toBe(2); // the video and the image, nothing new
  });

  it("redo starts over; the routes read, refuse and remove", async () => {
    const cache = await cacheOf(path.join(dir, "media", "interview take 2.mp4"));
    const before = (await stat(path.join(cache, "plan.json"))).mtimeMs;
    const [redo] = await call({ name: "make_visual_log", input: { asset: "a1", redo: true } });
    expect(imagesOf(redo)).toHaveLength(1);
    expect((await stat(path.join(cache, "plan.json"))).mtimeMs).toBeGreaterThan(before);
    expect(existsSync(path.join(cache, "log.json"))).toBe(false);
    await expect.poll(() => state("a1")).toBeUndefined();
    expect((await api("GET", "/api/visual-log/a1")).status).toBe(404);
    // Unknown files, files that are not pictures, and no assistant for the automatic way here.
    expect((await api<{ error: string }>("GET", "/api/visual-log/ghost")).json.error).toBe(t("visualLog.none"));
    expect(await api("POST", "/api/visual-log/ghost", {})).toMatchObject({ status: 404, json: { error: t("visualLog.noAsset", { assetId: "ghost" }) } });
    expect(await api("POST", "/api/visual-log/snd", {})).toMatchObject({ status: 400, json: { error: t("visualLog.notVisual") } });
    expect(await api("POST", "/api/visual-log/a1", {})).toMatchObject({ status: 409, json: { error: t("visualLog.noAssistant"), code: "no-assistant" } });
    // A finished one is simply there.
    expect(await api("POST", "/api/visual-log/img", {})).toMatchObject({ status: 202, json: { state: "ready", scenes: 1 } });
    // Removing: the log and its sheets go, the snapshot forgets it.
    const imgCache = await cacheOf(path.join(dir, "media", "still.png"));
    expect(await api("DELETE", "/api/visual-log/img")).toMatchObject({ status: 200, json: { ok: true } });
    await expect.poll(() => state("img")).toBeUndefined();
    expect((await api("GET", "/api/visual-log/img")).status).toBe(404);
    expect(await readdir(imgCache)).toEqual(["removed"]);
    expect((await api("DELETE", "/api/visual-log/ghost")).status).toBe(404);
  });
});

// ------------------------------------------------------------------ the automatic logs

/** A scripted one-shot runtime: answers with a caption for every scene the prompt lists, and remembers what it was sent. */
function fakeVision() {
  const v = {
    calls: [] as { images: { mediaType: string; jpeg: boolean }[]; text: string; system: string; options: Options }[],
    /** ok: a good answer. fail: the request fails. bad: an answer that leaves scenes out. bad-once: bad, then good. */
    mode: "ok" as "ok" | "fail" | "bad" | "bad-once",
    query: null as unknown as VisionQuery,
    files: () => v.calls.map((c) => /^File: (.+?) \(/.exec(c.text)?.[1]),
  };
  v.query = ({ prompt, options }) =>
    (async function* () {
      let content: { type: string; text?: string; source?: { type: string; media_type: string; data: string } }[] = [];
      for await (const m of prompt) content = m.message.content as typeof content;
      const text = content.find((b) => b.type === "text")?.text ?? "";
      const images = content.filter((b) => b.type === "image").map((b) => ({ mediaType: b.source!.media_type, jpeg: Buffer.from(b.source!.data, "base64").subarray(0, 2).toString("hex") === "ffd8" }));
      v.calls.push({ images, text, system: String(options.systemPrompt), options });
      yield msg({ type: "system", subtype: "init", session_id: "v1" });
      if (v.mode === "fail") throw new Error("the model fell over");
      const bad = v.mode === "bad" || (v.mode === "bad-once" && !text.includes("Your previous answer was invalid"));
      const scenes = [...text.matchAll(/^(\d+): [\d.]+–[\d.]+ s/gm)].map((x) => ({ index: Number(x[1]), caption: `Fake caption of scene ${x[1]}.`, tags: ["Fake", "fake"] }));
      const answer = { scenes: bad ? [] : scenes, ...(text.includes('Also write "summary"') ? { summary: "A fake summary." } : {}) };
      yield msg({ type: "result", subtype: "success", is_error: false, result: "", structured_output: answer, session_id: "v1" });
    })();
  return v;
}

describe("visual log: made automatically for the media on the timeline", () => {
  let srv: RunningServer;
  let dir: string;
  let signedIn = false;
  const vision = fakeVision();
  /** Quiet time before automatic logs are queued (short here). */
  const SETTLE = 150;
  const { api, snap, state } = client(() => srv);
  /** Long enough for a log that should not be made to have been queued and started. */
  const wouldHaveStarted = () => new Promise((r) => setTimeout(r, SETTLE * 4));
  const lane = async () => (await api<LaneState>("GET", "/api/background")).json;
  const pause = (paused: boolean) => api("POST", "/api/background", { paused });
  const put = async (change: (p: ProjectSnapshot["project"]) => void) => {
    const project = (await snap()).project;
    change(project);
    expect((await api("PUT", "/api/project", project)).status).toBe(200);
  };
  const addClip = (asset: string, start: number, extra: Record<string, unknown> = { in: 0, out: 1.5 }) =>
    put((p) => void p.clips.push({ id: `c-${asset}`, asset, track: "v1", start, ...extra } as never));

  beforeAll(async () => {
    dir = path.join(root, "auto");
    await mkdir(path.join(dir, "media"), { recursive: true });
    for (const f of ["shots.mp4", "green.mp4", "yellow.mp4", "purple.mp4", "still.png"]) await copyFile(path.join(root, "media", f), path.join(dir, "media", f));
    const projFile = path.join(dir, "auto.chris");
    await writeFile(
      projFile,
      JSON.stringify({
        format: FORMAT,
        assets: [
          { id: "a1", type: "video", path: "media/shots.mp4" },
          { id: "g", type: "video", path: "media/green.mp4" },
          { id: "y", type: "video", path: "media/yellow.mp4" },
          { id: "p", type: "video", path: "media/purple.mp4" },
          { id: "img", type: "image", path: "media/still.png" },
        ],
        tracks: [{ id: "v1" }],
        clips: [{ id: "c1", asset: "a1", track: "v1", start: 0, in: 0, out: 12 }],
      }),
    );
    // The fake ACP agent that accepts images, where a download of Gemini would be; signed in by its credential file.
    const agentsDir = path.join(dir, "agentes");
    await mkdir(path.join(agentsDir, "gemini", "0.0.1"), { recursive: true });
    await copyFile(path.resolve(import.meta.dirname, "fake-acp-vision.mjs"), path.join(agentsDir, "gemini", "0.0.1", "agent.mjs"));
    await writeFile(path.join(agentsDir, "gemini", "installed.json"), JSON.stringify({ version: "0.0.1", file: "agent.mjs", runner: "node" }));
    await mkdir(path.join(dir, "home", ".gemini"), { recursive: true });
    await writeFile(path.join(dir, "home", ".gemini", "oauth_creds.json"), "{}");
    srv = await startServer({
      projectFile: projFile,
      port: 0,
      log: false,
      renderHyperframes: false,
      encoderProbe: async () => false,
      visualLog: { query: vision.query, settleMs: SETTLE },
      agentAuthStatus: async () => ({ loggedIn: signedIn }),
      agents: { dir: agentsDir, searchSystem: false, env: {}, home: path.join(dir, "home") },
    });
  });

  afterAll(async () => {
    delete process.env.FAKE_VISION_LOG;
    delete process.env.FAKE_VISION_IMAGES;
    await srv?.close();
  });

  it("makes nothing while no assistant is signed in", async () => {
    expect((await api<{ loggedIn: boolean }>("GET", "/api/agent")).json.loggedIn).toBe(false);
    await wouldHaveStarted();
    expect(vision.calls).toHaveLength(0);
    expect((await snap()).visualLog).toBeUndefined();
    expect(await api("POST", "/api/visual-log/a1", {})).toMatchObject({ status: 409, json: { code: "no-assistant" } });
  });

  it("queues the file on the timeline once signed in, holds while the background lane is paused, then describes it from the sheets", async () => {
    await pause(true);
    signedIn = true;
    expect((await api<{ loggedIn: boolean }>("GET", "/api/agent")).json.loggedIn).toBe(true);
    await expect.poll(() => state("a1")).toEqual({ state: "queued" });
    await expect.poll(lane).toMatchObject({ paused: true, hold: "user", running: { kind: "visual-log", label: t("visualLog.job", { label: "shots.mp4" }) } });
    await wouldHaveStarted();
    expect(vision.calls).toHaveLength(0);
    expect(await state("a1")).toEqual({ state: "queued" });
    await pause(false);
    await expect.poll(() => state("a1"), { timeout: 60_000 }).toEqual({ state: "ready", scenes: 4 });
    // One request: the sheet as a JPEG image block before the text, a strict JSON answer, no tools.
    expect(vision.calls).toHaveLength(1);
    const c = vision.calls[0];
    expect(c.images).toEqual([{ mediaType: "image/jpeg", jpeg: true }]);
    expect(c.system).toContain("what is SEEN, not of what is said");
    expect(c.text).toContain("File: shots.mp4 (video, 12.0 s). Contact sheets: page 1 of 1.");
    expect(c.text.split("\n")).toEqual(expect.arrayContaining(["0: 0.0–2.0 s", "1: 2.0–5.0 s", "2: 5.0–7.5 s", "3: 7.5–12.0 s"]));
    expect(c.text).toContain('Also write "summary"');
    // No transcript here: the captions are written in the app's language.
    expect(c.text).toContain("Write in English.");
    expect(c.options.tools).toEqual([]);
    expect(c.options.outputFormat).toMatchObject({ type: "json_schema" });
    expect(c.options.persistSession).toBe(false);
    const log = (await api<VisualLog>("GET", "/api/visual-log/a1")).json;
    expect(log).toMatchObject({ by: "claude", summary: "A fake summary.", duration: 12 });
    expect(log.scenes.map((s) => s.caption)).toEqual([0, 1, 2, 3].map((i) => `Fake caption of scene ${i}.`));
    expect(log.scenes[0].tags).toEqual(["fake"]);
    // Only what is on the timeline: the other files of the project are left alone.
    expect(Object.keys((await snap()).visualLog ?? {})).toEqual(["a1"]);
    expect(await lane()).toMatchObject({ running: null, queued: 0 });
  });

  it("respects the setting: off makes nothing, on again picks up what waits", async () => {
    expect((await api<SettingsView>("GET", "/api/settings")).json.visualLogAuto).toBe(true);
    expect((await api<SettingsView>("PUT", "/api/settings", { visualLogAuto: false })).json.visualLogAuto).toBe(false);
    await addClip("img", 12, { duration: 2 });
    await wouldHaveStarted();
    expect(vision.calls).toHaveLength(1);
    expect(await state("img")).toBeUndefined();
    expect((await api<SettingsView>("PUT", "/api/settings", { visualLogAuto: true })).json.visualLogAuto).toBe(true);
    await expect.poll(() => state("img"), { timeout: 60_000 }).toEqual({ state: "ready", scenes: 1 });
    expect(vision.calls).toHaveLength(2);
    expect(vision.calls[1].images).toHaveLength(1);
    expect(vision.calls[1].text).toContain("File: still.png (an image).");
  });

  it("a log the person asks for goes first in the lane", async () => {
    await pause(true);
    await addClip("g", 14);
    await addClip("y", 16);
    await expect.poll(async () => [await state("g"), await state("y")]).toEqual([{ state: "queued" }, { state: "queued" }]);
    // The green file is already the lane's task (holding); the yellow one waits behind it.
    await expect.poll(lane).toMatchObject({ running: { label: t("visualLog.job", { label: "green.mp4" }) }, queued: 1 });
    const asked = await api<VisualLogStatus>("POST", "/api/visual-log/a1", { redo: true });
    expect(asked).toMatchObject({ status: 202, json: { state: "queued" } });
    expect(await lane()).toMatchObject({ queued: 2 });
    await pause(false);
    await expect.poll(async () => [await state("g"), await state("y"), await state("a1")], { timeout: 60_000 }).toEqual([{ state: "ready", scenes: 1 }, { state: "ready", scenes: 1 }, { state: "ready", scenes: 4 }]);
    expect(vision.files().slice(2)).toEqual(["green.mp4", "shots.mp4", "yellow.mp4"]);
  });

  it("a failure stays on the file with its reason and is not tried again by itself; asking again retries", async () => {
    vision.mode = "fail";
    await addClip("p", 18);
    await expect.poll(() => state("p"), { timeout: 60_000 }).toEqual({ state: "error", error: "the model fell over" });
    const calls = vision.calls.length;
    // The project changes again: the failed file is not queued again.
    await put((p) => void (p.clips.find((c) => c.id === "c-p")!.start = 19));
    await wouldHaveStarted();
    expect(vision.calls).toHaveLength(calls);
    expect(await state("p")).toEqual({ state: "error", error: "the model fell over" });
    // An answer that leaves scenes out is sent back once with the problem…
    vision.mode = "bad-once";
    expect((await api("POST", "/api/visual-log/p", {})).status).toBe(202);
    await expect.poll(() => state("p"), { timeout: 60_000 }).toEqual({ state: "ready", scenes: 1 });
    expect(vision.calls).toHaveLength(calls + 2);
    expect(vision.calls.at(-1)!.text).toContain("Your previous answer was invalid:\nno description for scene 0");
    expect(vision.calls.at(-1)!.images).toHaveLength(1);
    // …and a second bad one is the file's error.
    vision.mode = "bad";
    expect((await api("POST", "/api/visual-log/p", { redo: true })).status).toBe(202);
    await expect.poll(() => state("p"), { timeout: 60_000 }).toEqual({ state: "error", error: t("visualLog.badAnswer", { detail: "no description for scene 0" }) });
    expect((await api("GET", "/api/visual-log/p")).status).toBe(404);
    vision.mode = "ok";
  });

  it("a removed log is not made again by itself", async () => {
    expect((await api("DELETE", "/api/visual-log/img")).status).toBe(200);
    await expect.poll(() => state("img")).toBeUndefined();
    const calls = vision.calls.length;
    await put((p) => void (p.clips.find((c) => c.id === "c-img")!.start = 12.5));
    await wouldHaveStarted();
    expect(vision.calls).toHaveLength(calls);
    expect(await state("img")).toBeUndefined();
    // Asked for, it comes back.
    expect((await api("POST", "/api/visual-log/img", {})).status).toBe(202);
    await expect.poll(() => state("img"), { timeout: 60_000 }).toEqual({ state: "ready", scenes: 1 });
  });

  it("another assistant describes through ACP when it accepts images, and is left alone when it does not", async () => {
    const seen = path.join(dir, "acp-prompts.jsonl");
    process.env.FAKE_VISION_LOG = seen;
    expect((await api<SettingsView>("PUT", "/api/settings", { agent: "gemini" })).json.agent).toBe("gemini");
    const calls = vision.calls.length;
    expect((await api("POST", "/api/visual-log/g", { redo: true })).status).toBe(202);
    await expect.poll(() => state("g"), { timeout: 60_000 }).toEqual({ state: "ready", scenes: 1 });
    expect(vision.calls).toHaveLength(calls); // not Claude's runtime
    const log = (await api<VisualLog>("GET", "/api/visual-log/g")).json;
    expect(log).toMatchObject({ by: "gemini", summary: "A summary written over ACP." });
    expect(log.scenes.map((s) => s.caption)).toEqual(["ACP saw scene 0."]);
    const prompts = (await readFile(seen, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { images: number; mimeTypes: string[]; jpeg: boolean; text: string });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ images: 1, mimeTypes: ["image/jpeg"], jpeg: true });
    expect(prompts[0].text).toContain("what is SEEN, not of what is said");
    expect(prompts[0].text).toContain("Answer only with JSON that follows this JSON Schema");
    expect(prompts[0].text).toContain("File: green.mp4 (video, 1.5 s).");
    // The same agent without image support: the request says why, and no more are sent to it.
    process.env.FAKE_VISION_IMAGES = "0";
    expect((await api("POST", "/api/visual-log/y", { redo: true })).status).toBe(202);
    await expect.poll(() => state("y"), { timeout: 60_000 }).toEqual({ state: "error", error: t("visualLog.noImages", { name: "Gemini" }) });
    expect((await readFile(seen, "utf8")).trim().split("\n")).toHaveLength(1);
    expect(await api("POST", "/api/visual-log/y", {})).toMatchObject({ status: 409, json: { code: "no-assistant" } });
    expect((await api<SettingsView>("PUT", "/api/settings", { agent: "claude" })).json.agent).toBe("claude");
  });

  it("after the cache is cleaned no file says it has a log it lost, and a log the person removed stays removed", async () => {
    expect((await api("DELETE", "/api/visual-log/img")).status).toBe(200);
    await expect.poll(() => state("img")).toBeUndefined();
    expect(await state("g")).toMatchObject({ state: "ready" });
    const calls = vision.calls.length;
    const r = await api<{ cleaned: { id: string }[] }>("POST", "/api/cache/clean", { kinds: ["visualLog"] });
    expect(r.json.cleaned.map((c) => c.id)).toEqual(["visualLog"]);
    // "ready" only with a log that can be read (it may already be on its way again, by itself).
    const g = await state("g");
    if (g?.state === "ready") expect((await api("GET", "/api/visual-log/g")).status).toBe(200);
    else expect((await api("GET", "/api/visual-log/g")).status).toBe(404);
    // The removed one: its mark was written back, so nothing describes it again.
    await wouldHaveStarted();
    expect(await state("img")).toBeUndefined();
    expect(vision.calls.slice(calls).some((c) => c.text.includes("File: still.png"))).toBe(false);
  });
});
