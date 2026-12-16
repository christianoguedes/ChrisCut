/**
 * Auto edit on the server: the option chips and the `<auto-edit>` block
 * (src/core/auto-edit.ts), the checkpoint and its undo, the run the chat card
 * shows, `ensure_transcripts` (a FAKE ElevenLabs API) and the same request
 * through an ACP assistant (the scripted fake). The fake agent stands in for
 * Claude Code: never a real CLI, API or model.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebSocket } from "ws";
import { makeSample } from "../examples/make-sample.js";
import {
  AUTO_EDIT_CHIPS,
  autoEditBlock,
  autoEditContext,
  autoEditCounts,
  autoEditDefaults,
  likelyMusic,
  parseAutoEditOptions,
  reframeTarget,
  type AutoEditRun,
} from "../src/core/auto-edit.js";
import { folderName } from "../src/core/folder-names.js";
import type { SourceInfo } from "../src/core/timeline.js";
import type { TranscriptBundle } from "../src/core/transcript.js";
import { t } from "../src/i18n/index.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { AutoEdit, AutoEditError, type AutoEditHost } from "../src/server/auto-edit.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ChatItem, ChatState, JobSummary, ProjectSnapshot, ServerEvent } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const GOOD = "el-good-key-1111bbbb";
const SCRIBE = {
  language_code: "por",
  language_probability: 0.98,
  text: "olá pessoal tudo bem",
  words: [
    { text: "olá", start: 0.2, end: 0.5, type: "word" },
    { text: "pessoal", start: 1.0, end: 1.5, type: "word" },
    { text: "tudo", start: 2.9, end: 3.2, type: "word" },
    { text: "bem", start: 3.25, end: 3.6, type: "word" },
  ],
};
let scribes = 0;
/** A fake ElevenLabs API (same signature as netFetch). */
async function fakeEleven(url: string, init: { method?: string; headers?: Record<string, string> } = {}): Promise<Response> {
  const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if (init.headers?.["xi-api-key"] !== GOOD) return json(401, { detail: { status: "invalid_api_key", message: "Invalid API key" } });
  if (url.endsWith("/v1/user/subscription")) return json(200, { tier: "creator", character_count: 0, character_limit: 100000 });
  if (url.endsWith("/v1/speech-to-text") && init.method === "POST") {
    scribes++;
    return json(200, SCRIBE);
  }
  return json(404, { detail: "not found" });
}

const src = (kind: SourceInfo["kind"], duration: number, hasAudio: boolean): SourceInfo => ({ kind, duration, width: 1920, height: 1080, hasAudio });

describe("the chips and the <auto-edit> block (pure)", () => {
  const project = parseProject({
    name: "t",
    format: { aspect: "16:9" },
    assets: [
      { id: "talk", type: "video", path: "media/talk.mp4", name: "Interview" },
      { id: "sky", type: "video", path: "media/sky.mp4" },
      { id: "logo", type: "image", path: "media/logo.png" },
      { id: "song", type: "audio", path: "../Resources/Music/song.mp3" },
      { id: "voz", type: "audio", path: "media/voz.wav" },
      { id: "spare", type: "video", path: "media/spare.mp4" },
    ],
    tracks: [{ id: "v1", name: "Base" }, { id: "v2" }, { id: "a1" }],
    clips: [
      { id: "c2", asset: "sky", track: "v2", start: 4, in: 1, out: 3 },
      { id: "c1", asset: "talk", track: "v1", start: 0, in: 2, out: 10, speed: 2 },
      { id: "c3", asset: "logo", track: "v2", start: 8, duration: 2 },
      { id: "m1", asset: "song", track: "a1", start: 0, in: 0, out: 10 },
      { id: "n1", asset: "voz", track: "a1", start: 10, in: 0, out: 2 },
    ],
  });
  const sources = { talk: src("video", 60, true), sky: src("video", 12, false), logo: src("image", 0, false), song: src("audio", 90, true), voz: src("audio", 5, true), spare: src("video", 9, true) };

  it("options: defaults, the duration's limits, unknown keys dropped, two paces never together", () => {
    const d = autoEditDefaults();
    expect(Object.keys(d).sort()).toEqual(AUTO_EDIT_CHIPS.map((c) => c.id).sort());
    expect(d).toMatchObject({ captions: true, cutPauses: true, narrator: false, music: false, duration: null });
    expect(parseAutoEditOptions({ narrator: true, duration: 30, nope: 1 })).toEqual({ ...d, narrator: true, duration: 30 });
    expect(() => parseAutoEditOptions({ duration: 1 })).toThrow(/duration/);
    expect(() => parseAutoEditOptions({ captions: "yes" })).toThrow(/captions/);
    expect(parseAutoEditOptions({ calmPace: true, dynamicPace: true })).toMatchObject({ calmPace: true, dynamicPace: false });
    // Every chip has its label and tooltip in the interface.
    for (const c of AUTO_EDIT_CHIPS) {
      expect(t(`autoEdit.chip.${c.id}` as never), c.id).not.toBe(`autoEdit.chip.${c.id}`);
      expect(t(`autoEdit.tip.${c.id}` as never), c.id).not.toBe(`autoEdit.tip.${c.id}`);
    }
    expect(reframeTarget({ width: 1920, height: 1080 })).toMatchObject({ aspect: "9:16", width: 1080, height: 1920 });
    expect(reframeTarget({ width: 1080, height: 1920 }).aspect).toBe("16:9");
  });

  it("the media in timeline order, with what each file has; music is told from speech", () => {
    expect(likelyMusic(project, "song")).toBe(true);
    expect(likelyMusic(project, "voz")).toBe(false);
    expect(likelyMusic(project, "talk")).toBe(false);
    const ducked = structuredClone(project) as Project;
    ducked.clips.find((c) => c.id === "n1")!.audio = { ...ducked.clips.find((c) => c.id === "n1")!.audio, duck: {} };
    expect(likelyMusic(ducked, "voz")).toBe(true);

    const ctx = autoEditContext(project, sources, { transcribed: ["talk"], visualLogs: ["sky"] }, { width: 1920, height: 1080 });
    expect(ctx.clips.map((c) => c.clip)).toEqual(["c1", "m1", "c2", "c3", "n1"]);
    expect(ctx.clips[0]).toMatchObject({ asset: "talk", name: "Interview", start: 0, end: 4, source: { in: 2, out: 10, length: 60 }, transcript: "ready", visualLog: "missing", trackName: "Base" });
    expect(ctx.clips[1]).toMatchObject({ asset: "song", music: true, transcript: "none", visualLog: "none" });
    expect(ctx.clips[2]).toMatchObject({ asset: "sky", hasAudio: false, transcript: "none", visualLog: "ready" });
    expect(ctx.clips[4]).toMatchObject({ asset: "voz", transcript: "missing", visualLog: "none" });
    expect(ctx).toMatchObject({ duration: 12, offTimeline: 1, format: { width: 1920, height: 1080, fps: 30 } });
    expect(autoEditCounts(ctx)).toEqual({ files: 5, transcripts: { ready: 1, total: 2 }, visualLogs: { ready: 1, total: 2 } });
    // An editor without the visual log says nothing about it.
    const plain = autoEditContext(project, sources, { transcribed: [], visualLogs: null }, { width: 1920, height: 1080 });
    expect(autoEditCounts(plain).visualLogs).toEqual({ ready: 0, total: 0 });
    expect(autoEditBlock(autoEditDefaults(), plain)).not.toContain("visual log");
  });

  it("the block: what is on, what is off, the priority, the media and the skill to read", () => {
    const ctx = autoEditContext(project, sources, { transcribed: ["talk"], visualLogs: ["sky"] }, { width: 1920, height: 1080 });
    const block = autoEditBlock(parseAutoEditOptions({ duration: 30, music: true, reframe: true, cutPauses: false }), ctx);
    expect(block.startsWith("<auto-edit>\n")).toBe(true);
    expect(block.endsWith("</auto-edit>\n\n")).toBe(true);
    expect(block).toContain("Read the `chriscut-auto-edit` skill first (read_skill)");
    expect(block).toContain("priority: the person's text (this message, then the conversation so far) > the options below > the project memory > the global memory > the skill's defaults.");
    expect(block).toContain("options: captions=on narrator=off animations=off duration=30 keep_order=off music=on cut_pauses=off lower_thirds=off hook=off voice=off reframe=9:16 remove_background=off");
    expect(block).toContain("- duration: the finished edit lasts about 30 s (within 5%)");
    expect(block).toContain("- reframe: change the format to 9:16 (1080×1920)");
    expect(block).toMatch(/off \(not asked for: leave these out unless the person's text asks for them\): narrator, animations, keep_order, cut_pauses, /);
    expect(block).not.toMatch(/^- cut_pauses/m);
    expect(block).toContain('  1. clip "c1" · video "talk" (Interview, 60.00 s long) · source 2.00–10.00 s → timeline 0.00–4.00 s · track "v1" (Base) · sound: yes · transcript: ready · visual log: missing');
    expect(block).toContain('  2. clip "m1" · music "song" (song.mp3, 90.00 s long)');
    expect(block).toContain('  4. clip "c3" · image "logo" (logo.png) · timeline 8.00–10.00 s · track "v2"');
    expect(block).toContain("files on the timeline: 5 · transcripts ready: 1 of 2 · visual logs ready: 1 of 2 · library files not on the timeline: 1 (not material, unless the person's text says so)");
    expect(block).toContain("format: 1920×1080, 30 fps · current length: 12.00 s");
    expect(block).toContain("The person's own text follows this block: it wins over the options.");
    expect(autoEditBlock(autoEditDefaults(), ctx, { hasText: false })).toContain("The person wrote nothing besides the options: follow them.");
    // An empty timeline is said, not listed.
    const empty = autoEditContext({ ...project, clips: [] }, sources, { transcribed: [], visualLogs: null }, { width: 1920, height: 1080 });
    expect(autoEditBlock(autoEditDefaults(), empty)).toContain("media: the timeline is empty");
  });
});

describe("the run and its checkpoint (AutoEdit with a fake host)", () => {
  let dir: string;
  let project: Project;
  let restored: unknown[];
  let events: (AutoEditRun | null)[];
  let jobs: Map<string, JobSummary>;
  let transcribed: Set<string>;
  let started: string[];
  let engines: (string | undefined)[];
  let host: AutoEditHost;

  beforeAll(async () => {
    dir = await freshDir("auto-edit-unit");
  });

  const setup = async (name: string) => {
    const d = path.join(dir, name);
    await mkdir(d, { recursive: true });
    project = parseProject({
      name: "p",
      assets: [
        { id: "a", type: "video", path: "a.mp4" },
        { id: "b", type: "video", path: "b.mp4" },
        { id: "mute", type: "video", path: "mute.mp4" },
        { id: "img", type: "image", path: "i.png" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "a", track: "v1", start: 0, in: 0, out: 2 },
        { id: "c2", asset: "b", track: "v1", start: 2, in: 0, out: 2 },
        { id: "c3", asset: "mute", track: "v1", start: 4, in: 0, out: 2 },
        { id: "c4", asset: "img", track: "v1", start: 6, duration: 1 },
      ],
    });
    await writeFile(path.join(d, "p.chris"), JSON.stringify(project, null, 2));
    restored = [];
    events = [];
    jobs = new Map();
    transcribed = new Set();
    started = [];
    engines = [];
    host = {
      dir: () => d,
      file: () => path.join(d, "p.chris"),
      project: () => project,
      sources: () => ({ a: src("video", 4, true), b: src("video", 4, true), mute: src("video", 4, false), img: src("image", 0, false) }),
      transcripts: {
        read: async (id) => (transcribed.has(id) ? ({ transcript: { assetId: id } } as TranscriptBundle) : null),
        start: async (id, o) => {
          expect(o.analysis).toBe(false);
          engines.push(o.engine);
          started.push(id);
          const job = { id: `job-${id}`, type: "transcribe", label: id, status: "running", progress: 0.25, createdAt: Date.now() } as JobSummary;
          jobs.set(job.id, job);
          return job;
        },
        engines: () => ({ elevenlabs: true, local: false, default: "elevenlabs", localModel: false, localBinary: false }),
      },
      job: (id) => jobs.get(id),
      restore: async (doc) => void restored.push(doc),
      emit: (ev: ServerEvent) => ev.type === "auto-edit" && events.push(ev.run),
    };
    return new AutoEdit(host);
  };

  it("one checkpoint per run; the report ends it; undo writes the checkpoint back and stays possible", async () => {
    const ae = await setup("run");
    expect(await ae.run()).toBeNull();
    await expect(ae.undo()).rejects.toMatchObject({ status: 404 });
    await expect(ae.progress([])).rejects.toBeInstanceOf(AutoEditError);
    const before = await readFile(host.file(), "utf8");

    const run = await ae.begin({ options: parseAutoEditOptions({}) });
    expect(run).toMatchObject({ state: "running", steps: [] });
    // One folder per project file: another project of the same folder has its own.
    const folder = path.join(host.dir(), ".chris-cache", folderName("autoEdit"), "p.chris");
    expect((await readdir(folder)).sort()).toEqual([`checkpoint-${run.id}.json`, "run.json"]);
    expect(await readFile(path.join(folder, `checkpoint-${run.id}.json`), "utf8")).toBe(before);
    // The assistant's own begin_auto_edit is this same run: no second checkpoint (the project changed meanwhile).
    await writeFile(host.file(), JSON.stringify({ ...project, name: "edited" }));
    const again = await ae.begin({ title: "Short video" });
    expect(again).toMatchObject({ id: run.id, title: "Short video" });
    expect(await readFile(path.join(folder, `checkpoint-${run.id}.json`), "utf8")).toBe(before);
    // While it runs there is nothing to undo yet.
    await expect(ae.undo()).rejects.toMatchObject({ status: 409, message: t("autoEdit.stillRunning") });

    await ae.progress([{ id: "plan", label: "Plan", state: "running" }]);
    expect((await ae.run())!.steps).toEqual([{ id: "plan", label: "Plan", state: "running" }]);
    const done = await ae.progress([{ id: "plan", label: "Plan", state: "done" }], "  All **done**.  ");
    expect(done).toMatchObject({ state: "done", report: "All **done**." });
    // The turn's end changes nothing once reported.
    await ae.turnEnded();
    expect((await ae.run())!.state).toBe("done");

    const undone = await ae.undo();
    expect(undone.undone).toBe(true);
    expect(restored).toEqual([JSON.parse(before)]);
    // A refinement afterwards works on the same run and checkpoint, and can be undone again.
    expect(await ae.progress([{ id: "build", label: "Build", state: "running" }])).toMatchObject({ id: run.id, state: "running" });
    expect((await ae.run())!.undone).toBeUndefined();
    await ae.turnEnded();
    expect((await ae.run())!.state).toBe("stopped");
    await ae.undo();
    expect(restored).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ id: run.id, undone: true });

    // The next run replaces the checkpoint.
    const next = await ae.begin();
    expect(next.id).not.toBe(run.id);
    expect((await readdir(folder)).sort()).toEqual([`checkpoint-${next.id}.json`, "run.json"]);
    expect(JSON.parse(await readFile(path.join(folder, `checkpoint-${next.id}.json`), "utf8")).name).toBe("edited");
    // A run left running by a closed app is over when the project opens again; its undo is still there.
    const reopened = new AutoEdit(host);
    expect(await reopened.run()).toMatchObject({ id: next.id, state: "stopped" });
    await reopened.undo();
    expect((restored.at(-1) as { name: string }).name).toBe("edited");
  });

  it("ensure_transcripts never spends ElevenLabs credits by itself when Settings say local", async () => {
    const ae = await setup("paid");
    // Local is chosen and its model is not here; ElevenLabs has a key.
    host.transcripts.engines = () => ({ elevenlabs: true, local: false, default: "local", localModel: false, localBinary: true });
    let r = await ae.ensureTranscripts({ assets: ["a"], wait: 1 });
    expect(r.engine).toBe("none");
    expect(r.assets[0]).toMatchObject({ asset: "a", status: "failed" });
    expect(r.assets[0].reason).toMatch(/local transcription.*not ready.*ElevenLabs.*credits.*engine: "elevenlabs"/s);
    expect(started).toEqual([]);
    // The person agreed: the assistant names the engine.
    r = await ae.ensureTranscripts({ assets: ["a"], wait: 1, engine: "elevenlabs" });
    expect(r.engine).toBe("elevenlabs");
    expect(started).toEqual(["a"]);
    expect(engines).toEqual(["elevenlabs"]);
    // The other way is free, so it happens by itself: ElevenLabs chosen without a key, the local one ready.
    host.transcripts.engines = () => ({ elevenlabs: false, local: true, default: "elevenlabs", localModel: true, localBinary: true });
    r = await ae.ensureTranscripts({ assets: ["b"], wait: 1 });
    expect(r.engine).toBe("local");
    expect(engines).toEqual(["elevenlabs", "local"]);
  });

  it("another project of the same folder never gets this one's run: nothing to undo there, and the page is told", async () => {
    const ae = await setup("two");
    const d = host.dir();
    const run = await ae.begin({});
    await ae.progress([], "Done.");
    // A second project file in the folder is opened (a highlight made into its own project).
    await writeFile(path.join(d, "other.chris"), JSON.stringify({ ...project, name: "other" }));
    host.file = () => path.join(d, "other.chris");
    await ae.reload();
    expect(events.at(-1)).toBeNull();
    expect(await ae.run()).toBeNull();
    await expect(ae.undo()).rejects.toMatchObject({ status: 404 });
    expect(restored).toEqual([]);
    // Its own run has its own checkpoint; the first project's is still there when it opens again.
    const mine = await ae.begin({});
    expect(mine.id).not.toBe(run.id);
    expect(JSON.parse(await readFile(path.join(d, ".chris-cache", folderName("autoEdit"), "other.chris", `checkpoint-${mine.id}.json`), "utf8")).name).toBe("other");
    host.file = () => path.join(d, "p.chris");
    await ae.reload();
    expect(await ae.run()).toMatchObject({ id: run.id, state: "done" });
    await ae.undo();
    expect((restored.at(-1) as { name: string }).name).toBe("p");
  });

  it("ensure_transcripts starts only what is missing, follows the jobs and stops waiting at its limit", async () => {
    const ae = await setup("transcripts");
    transcribed.add("a");
    await ae.begin();
    await ae.progress([{ id: "transcripts", label: "Transcription", state: "running" }]);
    // The job never ends by itself: the wait gives up and says where it is.
    let r = await ae.ensureTranscripts({ wait: 1 });
    expect(started).toEqual(["b"]);
    expect(r.engine).toBe("elevenlabs");
    expect(r.assets).toEqual([
      { asset: "a", name: "a.mp4", status: "ready" },
      { asset: "b", name: "b.mp4", status: "running", new: true, progress: 0.25 },
      { asset: "mute", name: "mute.mp4", status: "skipped", reason: "no sound" },
    ]);
    // The card's "transcripts" step followed the job.
    expect((await ae.run())!.steps[0]).toMatchObject({ id: "transcripts", state: "running", progress: 0.25 });

    // It ends while the next call waits: ready, and nothing is started twice once it is there.
    setTimeout(() => {
      jobs.get("job-b")!.status = "done";
      transcribed.add("b");
    }, 200);
    r = await ae.ensureTranscripts({ assets: ["b", "img", "nope"], wait: 20 });
    expect(r.assets).toEqual([
      { asset: "b", name: "b.mp4", status: "ready", new: true },
      { asset: "img", name: "i.png", status: "skipped", reason: "not a video or audio file" },
      { asset: "nope", name: "nope", status: "failed", reason: "no asset with this id in the project" },
    ]);
    expect((await ae.run())!.steps[0].progress).toBe(1);
    started.length = 0;
    r = await ae.ensureTranscripts();
    expect(started).toEqual([]);
    expect(r.assets.map((a) => a.status)).toEqual(["ready", "ready", "skipped"]);

    // A failed job and a refused start are reported with their reason.
    transcribed.delete("b");
    host.transcripts.start = async () => {
      const job = { id: "job-fail", type: "transcribe", label: "b", status: "error", progress: 0, error: "quota", createdAt: 0 } as JobSummary;
      jobs.set(job.id, job);
      return job;
    };
    expect((await ae.ensureTranscripts({ assets: ["b"], wait: 5 })).assets[0]).toMatchObject({ status: "failed", reason: "quota" });
    host.transcripts.start = async () => {
      throw new Error("no key");
    };
    expect((await ae.ensureTranscripts({ assets: ["b"], wait: 5 })).assets[0]).toMatchObject({ status: "failed", reason: "no key" });

    // The person stops the assistant: a wait in course ends at once.
    host.transcripts.start = async (id) => {
      const job = { id: `slow-${id}`, type: "transcribe", label: id, status: "running", progress: 0, createdAt: 0 } as JobSummary;
      jobs.set(job.id, job);
      return job;
    };
    const t0 = Date.now();
    const waiting = ae.ensureTranscripts({ assets: ["b"], wait: 60 });
    setTimeout(() => void ae.turnEnded(), 100);
    expect((await waiting).assets[0].status).toBe("running");
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});

describe("auto edit through the chat", () => {
  const agent = fakeAgent();
  let srv: RunningServer;
  let dir: string;
  let file: string;
  let ws: WebSocket;
  const runs: (AutoEditRun | null)[] = [];
  const reasons: string[] = [];

  const get = async <T,>(u: string) => (await (await fetch(srv.url + u)).json()) as T;
  const post = (u: string, body: unknown = {}) => fetch(srv.url + u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const state = () => get<ChatState>("/api/chat");
  const idle = async () => {
    await expect.poll(async () => (await state()).busy, { timeout: 30_000 }).toBe(false);
    return state();
  };
  const autoRun = async () => (await get<{ run: AutoEditRun | null; visualLog: boolean }>("/api/auto-edit")).run;

  beforeAll(async () => {
    dir = await freshDir("auto-edit");
    file = await makeSample(path.join(dir, "proj"), { long: false });
    const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
    srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, settings, agentQuery: agent.query, elevenLabsFetch: fakeEleven as never });
    ws = new WebSocket(srv.url.replace("http", "ws") + "/api/events");
    ws.on("message", (d) => {
      const ev = JSON.parse(String(d)) as ServerEvent;
      if (ev.type === "auto-edit") runs.push(ev.run);
      if (ev.type === "project") reasons.push(ev.reason);
    });
    await new Promise((r) => ws.once("open", r));
  });
  afterAll(async () => {
    ws?.close();
    await srv?.close();
  });

  it("the card's options reach the model as the <auto-edit> block next to <editor>; the person's text stays theirs", async () => {
    expect(await get("/api/auto-edit")).toEqual({ run: null, visualLog: true });
    // The file in the form the editor saves it, to compare bytes after the undo.
    const snap = await get<ProjectSnapshot>("/api/project");
    await fetch(srv.url + "/api/project", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...snap.project, name: "Antes" }) });
    const before = await readFile(file, "utf8");
    expect(JSON.parse(before).name).toBe("Antes");

    agent.script.push([
      {
        text: "Vou montar.",
        tools: [
          { name: "begin_auto_edit", input: { title: "Vídeo curto" } },
          { name: "auto_edit_progress", input: { steps: [{ id: "plan", label: "Plano", state: "done" }, { id: "build", label: "Montagem", state: "running", progress: 0.5 }] } },
        ],
      },
      { tools: [{ name: "patch_project", input: { ops: [{ op: "replace", path: "/name", value: "Editado" }, { op: "remove", path: "/clips/2" }] } }] },
      { tools: [{ name: "auto_edit_progress", input: { steps: [{ id: "plan", label: "Plano", state: "done" }, { id: "build", label: "Montagem", state: "done" }], report: "**Pronto**: 4 s, sem o b-roll." } }] },
      { text: "Pronto." },
    ]);
    const r = await post("/api/chat", { text: "um vídeo curto e animado", context: { time: 1 }, autoEdit: { duration: 30, music: true, captions: false, nope: true } });
    expect(r.status).toBe(202);
    const st = await idle();

    // What the model received.
    const prompt = agent.calls[0].prompt;
    const editorAt = prompt.indexOf("<editor>");
    const autoAt = prompt.indexOf("<auto-edit>");
    expect(editorAt).toBe(0);
    expect(autoAt).toBeGreaterThan(prompt.indexOf("</editor>"));
    expect(prompt.endsWith("</auto-edit>\n\num vídeo curto e animado")).toBe(true);
    expect(prompt).toContain("Read the `chriscut-auto-edit` skill first");
    expect(prompt).toContain("priority: the person's text (this message, then the conversation so far) > the options below > the project memory > the global memory > the skill's defaults.");
    expect(prompt).toContain("options: captions=off narrator=off animations=off duration=30 keep_order=off music=on cut_pauses=on ");
    expect(prompt).toContain("- music: background music");
    expect(prompt).toMatch(/off \(not asked for[^\n]*\): captions, narrator, animations, keep_order, lower_thirds/);
    expect(prompt).toContain('  1. clip "c1" · video "bruto" (bruto.mp4, 4.00 s long) · source 0.00–2.00 s → timeline 0.00–2.00 s · track "v1" (Base) · sound: yes · transcript: missing');
    expect(prompt).toMatch(/clip "t1" · video "transicao"[^\n]*sound: no · visual log: missing\n/);
    expect(prompt).toMatch(/clip "logo1" · image "logo" \(logo\.png\) · timeline 0\.00–4\.00 s/);
    expect(prompt).toContain("files on the timeline: 4 · transcripts ready: 0 of 2");
    expect(prompt).toContain("format: 1080×1920, 30 fps · current length: 4.00 s");
    expect(prompt).toContain("The person's own text follows this block: it wins over the options.");
    // The system prompt points at the skill.
    expect((agent.calls[0].options.systemPrompt as { append: string }).append).toContain("read `chriscut-auto-edit` first");

    // What the person sees: their text, with the options as a mark (never the block).
    const user = st.items[0] as Extract<ChatItem, { kind: "user" }>;
    expect(user.text).toBe("um vídeo curto e animado");
    expect(user.autoEdit).toMatchObject({ duration: 30, music: true, captions: false, cutPauses: true });
    expect(user.autoEdit).not.toHaveProperty("nope");
    expect(JSON.stringify(st.items)).not.toContain("<auto-edit>");
    expect(st.items.filter((i) => i.kind === "tool").map((i) => (i as { summary: string }).summary).slice(0, 2)).toEqual([t("autoEdit.toolBegin"), t("autoEdit.toolProgress", { step: "Montagem" })]);
    expect(st.items.filter((i) => i.kind === "tool").at(-1)).toMatchObject({ summary: t("autoEdit.toolReport"), status: "ok" });

    // The run: made with the message (before the assistant's turn), adopted by begin_auto_edit, ended by the report.
    const begun = JSON.parse((agent.results[0][0].result as { content: { text: string }[] }).content[0].text) as { id: string };
    const run = (await autoRun())!;
    expect(run).toMatchObject({ id: begun.id, title: "Vídeo curto", state: "done", report: "**Pronto**: 4 s, sem o b-roll.", options: { duration: 30, music: true } });
    expect(run.steps).toEqual([{ id: "plan", label: "Plano", state: "done" }, { id: "build", label: "Montagem", state: "done" }]);
    expect(runs[0]).toMatchObject({ id: run.id, state: "running", steps: [] });
    expect(runs.some((x) => x?.state === "running" && x.steps[1]?.progress === 0.5)).toBe(true);
    expect(runs.at(-1)).toMatchObject({ state: "done" });
    expect(new Set(runs.map((x) => x?.id)).size).toBe(1);

    // The edit happened…
    const edited = JSON.parse(await readFile(file, "utf8")) as Project;
    expect(edited.name).toBe("Editado");
    expect(edited.clips.map((c) => c.id)).toEqual(["c1", "c2", "t1", "logo1"]);
    // …and one undo brings the project file back exactly, through the editor's own save path (the interface is told).
    const cache = path.join(dir, "proj", ".chris-cache", folderName("autoEdit"), path.basename(file));
    expect((await readdir(cache)).sort()).toEqual([`checkpoint-${run.id}.json`, "run.json"]);
    const undo = await post("/api/auto-edit/undo");
    expect(undo.status).toBe(200);
    expect(((await undo.json()) as { run: AutoEditRun }).run).toMatchObject({ id: run.id, undone: true });
    expect(await readFile(file, "utf8")).toBe(before);
    expect(reasons).toContain("auto-edit-undo");
    expect((await get<ProjectSnapshot>("/api/project")).project.clips.map((c) => c.id)).toEqual(["c1", "c2", "c3", "t1", "logo1"]);
    // The checkpoint is kept (until the next run starts).
    expect((await readdir(cache)).sort()).toEqual([`checkpoint-${run.id}.json`, "run.json"]);
  });

  it("the options alone are a request; wrong options are refused; a plain message has no block", async () => {
    let r = await post("/api/chat", { text: "", autoEdit: { duration: 1 } });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toMatch(/^Invalid auto edit options: duration/);
    expect((await post("/api/chat", { text: "" })).status).toBe(400);

    const earlier = (await autoRun())!.id;
    agent.script.push([{ text: "Sem relatório." }]);
    r = await post("/api/chat", { text: "  ", autoEdit: {} });
    expect(r.status).toBe(202);
    let st = await idle();
    const user = st.items.filter((i) => i.kind === "user").at(-1) as Extract<ChatItem, { kind: "user" }>;
    expect(user.text).toBe(t("autoEdit.title"));
    expect(user.autoEdit).toMatchObject({ captions: true, cutPauses: true, duration: null });
    const prompt = agent.calls.at(-1)!.prompt;
    expect(prompt).toContain("options: captions=on narrator=off animations=off duration=off ");
    expect(prompt).toContain("The person wrote nothing besides the options: follow them.");
    // A new request is a new run (a new checkpoint); its turn ended without a report: stopped.
    await expect.poll(async () => (await autoRun())?.state).toBe("stopped");
    expect((await autoRun())!.id).not.toBe(earlier);

    agent.script.push([{ text: "Oi." }]);
    await post("/api/chat", { text: "oi" });
    st = await idle();
    expect(agent.calls.at(-1)!.prompt).not.toContain("<auto-edit>");
    expect((st.items.filter((i) => i.kind === "user").at(-1) as { autoEdit?: unknown }).autoEdit).toBeUndefined();
  });

  it("an automatic edit asked in plain words: begin_auto_edit makes the checkpoint itself", async () => {
    const earlier = (await autoRun())!.id;
    agent.script.push([{ tools: [{ name: "begin_auto_edit", input: {} }, { name: "begin_auto_edit", input: { title: "De novo" } }, { name: "patch_project", input: { ops: [{ op: "replace", path: "/name", value: "Sozinho" }] } }] }, { text: "Feito." }]);
    await post("/api/chat", { text: "edite tudo para mim" });
    await idle();
    const [a, b] = agent.results.at(-1)!.map((x) => JSON.parse((x.result as { content: { text: string }[] }).content[0].text) as { id: string });
    expect(a.id).not.toBe(earlier);
    expect(b.id).toBe(a.id);
    await expect.poll(async () => (await autoRun())?.state).toBe("stopped");
    expect(await autoRun()).toMatchObject({ id: a.id, title: "De novo" });
    expect((await autoRun())!.options).toBeUndefined();
    await post("/api/auto-edit/undo");
    expect((await get<ProjectSnapshot>("/api/project")).project.name).toBe("Antes");
  });

  it("ensure_transcripts transcribes only what has no transcript, with the engine of the settings and no cut suggestions", async () => {
    const results = () => JSON.parse((agent.results.at(-1)![0].result as { content: { text: string }[] }).content[0].text) as { engine: string; assets: { asset: string; status: string; new?: boolean; reason?: string }[] };
    // No key and no local model: every file fails with the reason, nothing is sent.
    agent.script.push([{ tools: [{ name: "ensure_transcripts", input: {} }] }]);
    await post("/api/chat", { text: "transcreva" });
    let st = await idle();
    expect(st.items.filter((i) => i.kind === "tool").at(-1)).toMatchObject({ summary: t("autoEdit.toolTranscripts"), status: "ok" });
    let res = results();
    expect(res.engine).toBe("none");
    expect(res.assets).toEqual([
      { asset: "bruto", name: "bruto.mp4", status: "failed", reason: t("eleven.noKey") },
      { asset: "broll", name: "broll.mp4", status: "failed", reason: t("eleven.noKey") },
      { asset: "transicao", name: "transicao_verde.mp4", status: "skipped", reason: "no sound" },
    ]);
    expect(scribes).toBe(0);

    expect((await post("/api/settings/elevenlabs-keys", { key: GOOD })).status).toBe(200);
    const calls = agent.calls.length;
    agent.script.push([{ tools: [{ name: "ensure_transcripts", input: { assets: ["bruto"] } }] }]);
    await post("/api/chat", { text: "transcreva o bruto" });
    await idle();
    res = results();
    expect(res).toEqual({ engine: "elevenlabs", assets: [{ asset: "bruto", name: "bruto.mp4", status: "ready", new: true }] });
    expect(scribes).toBe(1);
    // The transcript is stored without an analysis, and no AI pass ran for it (only the chat's own turn).
    const bundle = await get<TranscriptBundle>("/api/transcripts/bruto");
    expect(bundle.transcript.words.map((w) => w.text)).toEqual(["olá", "pessoal", "tudo", "bem"]);
    expect(bundle.analysis).toBeNull();
    expect(agent.calls.length).toBe(calls + 1);

    // The rest: only the file that still has none is sent.
    agent.script.push([{ tools: [{ name: "ensure_transcripts", input: {} }] }]);
    await post("/api/chat", { text: "e o resto" });
    await idle();
    expect(results().assets).toEqual([
      { asset: "bruto", name: "bruto.mp4", status: "ready" },
      { asset: "broll", name: "broll.mp4", status: "ready", new: true },
      { asset: "transicao", name: "transicao_verde.mp4", status: "skipped", reason: "no sound" },
    ]);
    expect(scribes).toBe(2);
    expect(agent.calls.length).toBe(calls + 2);

    // The next request's block knows them.
    agent.script.push([{ text: "ok" }]);
    await post("/api/chat", { text: "agora sim", autoEdit: {} });
    await idle();
    expect(agent.calls.at(-1)!.prompt).toMatch(/clip "c1" · video "bruto"[^\n]*transcript: ready/);
    expect(agent.calls.at(-1)!.prompt).toContain("transcripts ready: 2 of 2");
  });
});

describe("auto edit with an ACP assistant", () => {
  let srv: RunningServer;
  let dir: string;
  const logFile = () => path.join(dir, "acp-log.jsonl");
  const post = (u: string, body: unknown = {}) => fetch(srv.url + u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = async <T,>(u: string) => (await (await fetch(srv.url + u)).json()) as T;

  beforeAll(async () => {
    dir = await freshDir("auto-edit-acp");
    const file = await makeSample(path.join(dir, "proj"), { long: false });
    // The fake agent where a download would put it, as "gemini".
    const d = path.join(dir, "agents", "gemini", "0.0.1");
    await mkdir(d, { recursive: true });
    await copyFile(path.resolve(import.meta.dirname, "fake-acp-agent.mjs"), path.join(d, "agent.mjs"));
    await writeFile(path.join(dir, "agents", "gemini", "installed.json"), JSON.stringify({ version: "0.0.1", file: "agent.mjs", runner: "node" }));
    process.env.FAKE_ACP_LOG = logFile();
    srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, agents: { dir: path.join(dir, "agents"), searchSystem: false } });
  });
  afterAll(async () => {
    delete process.env.FAKE_ACP_LOG;
    await srv?.close();
  });

  it("the same block reaches it, and it uses the same tools over MCP", async () => {
    expect(((await (await post("/api/chat/config", { agent: "gemini" })).json()) as ChatState).agent).toBe("gemini");
    expect((await post("/api/chat", { text: "faça o autoedit", autoEdit: { narrator: true, duration: 45 } })).status).toBe(202);
    await expect.poll(async () => (await get<ChatState>("/api/chat")).busy, { timeout: 30_000 }).toBe(false);
    const st = await get<ChatState>("/api/chat");
    const run = (await get<{ run: AutoEditRun }>("/api/auto-edit")).run;
    expect((st.items.at(-1) as { text: string }).text).toBe(`Auto edit ${run.id}: done`);
    expect(run).toMatchObject({ state: "done", report: "Feito pelo ACP.", title: "Pelo ACP", options: { narrator: true, duration: 45 } });
    expect((st.items[0] as Extract<ChatItem, { kind: "user" }>).autoEdit).toMatchObject({ narrator: true, duration: 45 });
    expect((await get<ProjectSnapshot>("/api/project")).project.name).toBe("Auto ACP");

    const prompts = (await readFile(logFile(), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.method === "session/prompt");
    const text = prompts.at(-1).params.prompt[0].text as string;
    expect(text).toContain("[Instructions from the ChrisCut editor");
    expect(text).toContain("read `chriscut-auto-edit` first");
    expect(text.lastIndexOf("<auto-edit>\n")).toBeGreaterThan(text.lastIndexOf("</editor>"));
    expect(text).toContain("options: captions=on narrator=on animations=off duration=45 ");
    expect(text).toContain("- narrator: a narration you write");
    expect(text.endsWith("</auto-edit>\n\nfaça o autoedit")).toBe(true);

    expect((await post("/api/auto-edit/undo")).status).toBe(200);
    expect((await get<ProjectSnapshot>("/api/project")).project.name).toBe("Exemplo");
  });
});
