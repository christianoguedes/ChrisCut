/**
 * The Text workspace's AI jobs (src/server/text-ai.ts, docs/TEXT-JOURNEY.md 6.4):
 * passages, summary, key words, highlights and translated captions. Every route
 * gets a fake answer, an invalid answer (a clear localised error, nothing
 * crashes) and a cancel; summary and key words refuse an old revision; translate
 * keeps the number of cues and their timings. The model is always a fake
 * `agentQuery`: no test touches the network.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import express from "express";
import type { Server } from "node:http";
import path from "node:path";
import { WebSocket } from "ws";
import { makeSample } from "../examples/make-sample.js";
import { buildScript, type ScriptSources } from "../src/core/script.js";
import { parseSrt } from "../src/core/srt.js";
import type { SourceInfo } from "../src/core/timeline.js";
import type { Transcript } from "../src/core/transcript.js";
import { parseProject, type Project } from "../src/schema/project.js";
import type { AgentQuery } from "../src/server/chat.js";
import { scriptRevision } from "../src/server/chat.js";
import { JobQueue } from "../src/server/jobs.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { registerTextAiRoutes, TRANSLATE_CHUNK } from "../src/server/text-ai.js";
import type { ServerEvent } from "../src/server/types.js";
import { t } from "../src/i18n/index.js";
import { freshDir } from "./helpers.js";

// ------------------------------------------------------------------ fixture

const WORDS = ["hoje", "vamos", "falar", "de", "edição", "de", "vídeo", "com", "texto", "e", "é", "muito", "fácil"];
/** 130 words, 0.4 s each every 0.5 s, from 0.5 s; a 2 s silence after word 40. */
function transcript(assetId: string, n = 130): Transcript {
  return {
    assetId,
    language: "pt",
    duration: 70,
    model: "test",
    createdAt: "2026-01-01",
    words: Array.from({ length: n }, (_, i) => {
      const start = 0.5 + i * 0.5 + (i > 40 ? 2 : 0);
      return { id: i, text: WORDS[i % WORDS.length], start, end: start + 0.4, type: "word" as const };
    }),
  };
}

const sources = new Map<string, SourceInfo>([
  ["fala", { kind: "video", duration: 70, width: 1080, height: 1920, hasAudio: true }],
  ["outra", { kind: "video", duration: 70, width: 1080, height: 1920, hasAudio: true }],
]);
const scripts: ScriptSources = new Map([["fala", { transcript: transcript("fala"), analysis: null }]]);

function baseProject(captions = 3): Project {
  return parseProject({
    format: { fps: 30 },
    assets: [
      { id: "fala", type: "video", path: "fala.mp4", name: "take-01.mp4" },
      { id: "outra", type: "video", path: "outra.mp4" },
    ],
    tracks: [{ id: "v1" }],
    clips: [
      // Words of 25–28 s of the file are cut (they show struck through in the script).
      { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 25 },
      { id: "c2", asset: "fala", track: "v1", start: 25, in: 28, out: 68 },
    ],
    subtitles: {
      items: Array.from({ length: captions }, (_, i) => ({ start: i * 1.5 + 0.25, end: i * 1.5 + 1.333, text: i % 7 === 3 ? `linha ${i}\nsegunda` : `legenda ${i}` })),
    },
  });
}

let project = baseProject();
const doc = () => buildScript(project, sources, scripts);

// ------------------------------------------------------------------ fake models

type Answer = { structured?: unknown; text?: string };
/** A model that answers each request with `fn(prompt)`. */
function answering(fn: (prompt: string, n: number) => Answer | Promise<Answer>): AgentQuery {
  let n = 0;
  return (params) =>
    (async function* () {
      calls.push({ prompt: params.prompt, options: params.options });
      const a = await fn(params.prompt, n++);
      yield { type: "system", subtype: "init", session_id: "s" } as unknown as SDKMessage;
      if (a.text) yield { type: "assistant", parent_tool_use_id: null, message: { id: "m", role: "assistant", content: [{ type: "text", text: a.text }] } } as unknown as SDKMessage;
      yield { type: "result", subtype: "success", is_error: false, result: a.text ?? "", structured_output: a.structured, session_id: "s" } as unknown as SDKMessage;
    })();
}
/** A model that never answers until it is aborted (and records that it was). */
const hanging: AgentQuery = (params) =>
  (async function* () {
    calls.push({ prompt: params.prompt, options: params.options });
    yield { type: "system", subtype: "init", session_id: "s" } as unknown as SDKMessage;
    const signal = params.options.abortController!.signal;
    await new Promise((r) => signal.addEventListener("abort", r, { once: true }));
    aborted++;
    throw new Error("aborted by the client");
  })();

let calls: { prompt: string; options: Options }[] = [];
let aborted = 0;
let model: AgentQuery = answering(() => ({ text: "nothing" }));
const events: ServerEvent[] = [];

// ------------------------------------------------------------------ a server with only the text-ai routes

let server: Server;
let url = "";
let routes: { close(): void };

beforeAll(async () => {
  const dir = await freshDir("text-ai");
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  const app = express();
  app.use(express.json({ limit: "20mb" }));
  routes = registerTextAiRoutes(app, {
    dir: () => dir,
    project: () => project,
    sources: () => sources,
    scripts: async () => scripts,
    transcript: async (id) => {
      const s = scripts.get(id);
      return s ? { transcript: s.transcript, analysis: s.analysis ?? null } : null;
    },
    settings,
    jobs: new JobQueue(),
    agent: { query: (p, h) => model(p, h) },
    emit: (ev) => events.push(ev),
  });
  server = await new Promise<Server>((r) => {
    const s = app.listen(0, () => r(s));
  });
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});

afterAll(async () => {
  routes?.close();
  await new Promise((r) => server?.close(r));
});

beforeEach(() => {
  project = baseProject();
  calls = [];
  aborted = 0;
  events.length = 0;
});

async function api<T = Record<string, unknown>>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> {
  const r = await fetch(url + route, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json()) as T };
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
};
const jobEvents = (job: string) => events.filter((e): e is Extract<ServerEvent, { type: "text-ai" }> => e.type === "text-ai" && e.job === job);
const badAnswerPrefix = t("textAi.badAnswer", { detail: "" });

/** The same checks for every route: an answer that is never valid is a clear 502, the next request works. */
async function expectInvalid(route: string, body: Record<string, unknown>) {
  model = answering((_p, n) => (n === 0 ? { text: "I cannot do that, sorry." } : { structured: { something: "else" } }));
  const r = await api<{ error: string; code: string; job: string }>("POST", route, { ...body, job: `bad-${route.split("/").pop()}` });
  expect(r.status).toBe(502);
  expect(r.json.code).toBe("bad_answer");
  expect(r.json.error.startsWith(badAnswerPrefix)).toBe(true);
  expect(r.json.error.length).toBeGreaterThan(badAnswerPrefix.length);
  // Sent back once with the problem, then refused.
  expect(calls).toHaveLength(2);
  expect(calls[1].prompt).toContain("Your previous answer was invalid:");
  expect(calls[1].prompt).toContain("it was not valid JSON");
  const ev = jobEvents(r.json.job);
  expect(ev[0]).toMatchObject({ kind: route.split("/").pop(), state: "running", progress: 0 });
  expect(ev.at(-1)).toMatchObject({ state: "error", error: r.json.error });
  const g = await api("GET", `/api/text-ai/${r.json.job}`);
  expect(g.json).toMatchObject({ state: "error", error: r.json.error });
  // Nothing crashed: the server still answers.
  expect((await api("GET", "/api/text-ai/revision")).status).toBe(200);
}

/** Cancel: DELETE stops the request to the model, the POST answers 409 "canceled", the event says so. */
async function expectCancel(route: string, body: Record<string, unknown>) {
  model = hanging;
  const job = `cancel-${route.split("/").pop()}`;
  const pending = api<{ error: string; code: string }>("POST", route, { ...body, job });
  await until(() => calls.length === 1);
  expect(jobEvents(job)[0]).toMatchObject({ state: "running" });
  const d = await api<{ canceled: number }>("DELETE", `/api/text-ai/${job}`);
  expect(d.json).toEqual({ canceled: 1 });
  const r = await pending;
  expect(r.status).toBe(409);
  expect(r.json).toMatchObject({ code: "canceled", error: t("textAi.canceled") });
  await until(() => aborted === 1);
  expect(jobEvents(job).at(-1)).toMatchObject({ state: "canceled" });
  expect((await api("GET", `/api/text-ai/${job}`)).json).toMatchObject({ state: "canceled" });
}

// ------------------------------------------------------------------ passages

describe("POST /api/text-ai/passages", () => {
  it("answers the passages of a file as word ids of its transcript (overlaps joined), with a one-shot query and no tools", async () => {
    model = answering(() => ({
      structured: {
        ranges: [
          { from: 40, to: 45, why: "conclusão" },
          { from: 5, to: 20, why: "abertura forte" },
          { from: 18, to: 30, why: "continua" },
        ],
      },
    }));
    const r = await api<{ job: string; ranges: unknown[] }>("POST", "/api/text-ai/passages", { assetId: "fala", instructions: "  only the opening  " });
    expect(r.status).toBe(200);
    expect(r.json.ranges).toEqual([
      { from: 5, to: 30, why: "abertura forte; continua" },
      { from: 40, to: 45, why: "conclusão" },
    ]);
    expect(calls).toHaveLength(1);
    const { prompt, options } = calls[0];
    expect(options.tools).toEqual([]);
    expect(options.outputFormat).toMatchObject({ type: "json_schema" });
    expect(options.persistSession).toBe(false);
    expect(prompt).toContain("File: take-01.mp4");
    expect(prompt).toContain("only the opening");
    expect(prompt).toContain("Interface language (for every text you write for the person): English.");
    expect(prompt).toContain("41 23.00-23.40 falar");
    expect(jobEvents(r.json.job).map((e) => e.state)).toEqual(["running", "done"]);
    expect(jobEvents(r.json.job).at(-1)).toMatchObject({ kind: "passages", progress: 1 });
    expect((await api("GET", `/api/text-ai/${r.json.job}`)).json).toMatchObject({ state: "done", result: { ranges: r.json.ranges } });
  });

  it("refuses a file that is not in the project or not transcribed, without asking the model", async () => {
    const a = await api<{ error: string }>("POST", "/api/text-ai/passages", { assetId: "outra" });
    expect(a.status).toBe(404);
    expect(a.json.error).toBe(t("textAi.notTranscribed"));
    const b = await api<{ error: string }>("POST", "/api/text-ai/passages", { assetId: "nope" });
    expect(b.status).toBe(404);
    expect(b.json.error).toBe(t("server.assetMissing", { assetId: "nope" }));
    expect(calls).toHaveLength(0);
  });

  it("an id outside the transcript is sent back once, then refused with a clear error", async () => {
    model = answering(() => ({ structured: { ranges: [{ from: 10, to: 999, why: "x" }] } }));
    const r = await api<{ error: string; code: string }>("POST", "/api/text-ai/passages", { assetId: "fala" });
    expect(r.status).toBe(502);
    expect(r.json.code).toBe("bad_answer");
    expect(calls[1].prompt).toContain("ranges.0.to: index outside 0–129");
  });

  it("an invalid answer is a clear localised error", () => expectInvalid("/api/text-ai/passages", { assetId: "fala" }));
  it("can be canceled", () => expectCancel("/api/text-ai/passages", { assetId: "fala" }));
});

// ------------------------------------------------------------------ summary

describe("POST /api/text-ai/summary", () => {
  it("answers the script ranges to remove, reading the script as get_script does", async () => {
    const rev = scriptRevision(doc());
    model = answering(() => ({
      structured: {
        cuts: [
          { from: 60, to: 70, note: "exemplo repetido" },
          { from: 10, to: 30, note: "digressão" },
          { from: 25, to: 40, note: "aparte" },
        ],
      },
    }));
    const r = await api<{ revision: string; cuts: unknown[] }>("POST", "/api/text-ai/summary", { targetSeconds: 30, revision: rev, instructions: "keep the jokes" });
    expect(r.status).toBe(200);
    expect(r.json.revision).toBe(rev);
    expect(r.json.cuts).toEqual([
      { from: 10, to: 40, note: "digressão; aparte" },
      { from: 60, to: 70, note: "exemplo repetido" },
    ]);
    const prompt = calls[0].prompt;
    expect(prompt).toContain("Target length: about 30 s");
    expect(prompt).toContain(`Script of the edit, revision ${rev}`);
    expect(prompt).toContain("keep the jokes");
    // Cut words of the edit are shown struck through.
    expect(prompt).toMatch(/~~\S+~~/);
  });

  it("refuses an old revision without asking the model", async () => {
    const r = await api<{ error: string; code: string }>("POST", "/api/text-ai/summary", { targetSeconds: 30, revision: "0123456789" });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "stale", error: t("textAi.stale") });
    expect(calls).toHaveLength(0);
  });

  it("refuses an answer about a script that changed while the model read it", async () => {
    model = answering(() => {
      // The person cuts something in the meantime.
      project = { ...project, clips: project.clips.map((c) => (c.id === "c2" ? { ...c, in: 30 } : c)) };
      return { structured: { cuts: [{ from: 1, to: 2, note: "x" }] } };
    });
    const r = await api<{ code: string; job: string }>("POST", "/api/text-ai/summary", { targetSeconds: 30, revision: scriptRevision(doc()) });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("stale");
    expect(jobEvents(r.json.job).at(-1)).toMatchObject({ state: "error", error: t("textAi.stale") });
  });

  it("an edit already shorter than the target needs no cut and no request; a bad target is refused", async () => {
    const r = await api<{ cuts: unknown[] }>("POST", "/api/text-ai/summary", { targetSeconds: 600 });
    expect(r.status).toBe(200);
    expect(r.json.cuts).toEqual([]);
    const bad = await api<{ error: string }>("POST", "/api/text-ai/summary", { targetSeconds: -3 });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toBe(t("textAi.badTarget"));
    expect(calls).toHaveLength(0);
  });

  it("an invalid answer is a clear localised error", () => expectInvalid("/api/text-ai/summary", { targetSeconds: 30 }));
  it("can be canceled", () => expectCancel("/api/text-ai/summary", { targetSeconds: 30 }));
});

// ------------------------------------------------------------------ key words

describe("POST /api/text-ai/keywords", () => {
  it("answers script indices of played words only (pauses and cut words dropped, sorted, no repeats)", async () => {
    const d = doc();
    const pause = d.tokens.findIndex((k) => k.kind === "pause");
    const cutWord = d.tokens.findIndex((k) => k.cut && k.kind !== "pause");
    expect(pause).toBeGreaterThan(0);
    expect(cutWord).toBeGreaterThan(0);
    model = answering(() => ({ structured: { words: [12, 3, pause, 3, cutWord, 0] } }));
    const r = await api<{ revision: string; words: number[] }>("POST", "/api/text-ai/keywords", { revision: scriptRevision(d) });
    expect(r.status).toBe(200);
    expect(r.json.words).toEqual([0, 3, 12]);
    expect(r.json.revision).toBe(scriptRevision(d));
    expect(calls[0].prompt).toMatch(/so about \d+ key word\(s\)/);
  });

  it("refuses an old revision without asking the model", async () => {
    const r = await api<{ code: string }>("POST", "/api/text-ai/keywords", { revision: "old" });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("stale");
    expect(calls).toHaveLength(0);
  });

  it("refuses an answer about a script that changed while the model read it", async () => {
    model = answering(() => {
      project = { ...project, clips: project.clips.filter((c) => c.id !== "c2") };
      return { structured: { words: [1] } };
    });
    const r = await api<{ code: string }>("POST", "/api/text-ai/keywords", {});
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("stale");
  });

  it("with nothing transcribed on the timeline there is no script to read", async () => {
    project = { ...project, clips: project.clips.map((c) => ({ ...c, asset: "outra" })) };
    const r = await api<{ error: string }>("POST", "/api/text-ai/keywords", {});
    expect(r.status).toBe(404);
    expect(r.json.error).toBe(t("textAi.noScript"));
  });

  it("an invalid answer is a clear localised error", () => expectInvalid("/api/text-ai/keywords", {}));
  it("can be canceled", () => expectCancel("/api/text-ai/keywords", {}));
});

// ------------------------------------------------------------------ highlights

describe("POST /api/text-ai/highlights", () => {
  it("answers up to `count` highlights of 15 to 60 s; one of the wrong length is sent back, then dropped", async () => {
    const d = doc();
    const at = (s: number) => d.tokens.findIndex((k) => !k.cut && k.kind !== "pause" && k.start >= s);
    const good = { title: "O segredo da edição", from: at(1), to: at(21), quote: "hoje vamos falar" };
    const short = { title: "Curto", from: at(40), to: at(44), quote: "x" };
    const overlap = { title: "Repete", from: at(10), to: at(30), quote: "y" };
    model = answering(() => ({ structured: { items: [good, short, overlap] } }));
    const r = await api<{ items: unknown[] }>("POST", "/api/text-ai/highlights", { count: 3, revision: scriptRevision(d) });
    expect(r.status).toBe(200);
    expect(r.json.items).toEqual([good]);
    expect(calls).toHaveLength(2);
    expect(calls[0].prompt).toContain("Highlights wanted: up to 3.");
    expect(calls[1].prompt).toMatch(/items\.1: lasts \d+\.\d s; a highlight lasts 15 to 60 s/);
  });

  it("refuses an old revision", async () => {
    const r = await api<{ code: string }>("POST", "/api/text-ai/highlights", { count: 3, revision: "old" });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("stale");
    expect(calls).toHaveLength(0);
  });

  it("an invalid answer is a clear localised error", () => expectInvalid("/api/text-ai/highlights", { count: 3 }));
  it("can be canceled", () => expectCancel("/api/text-ai/highlights", { count: 3 }));
});

// ------------------------------------------------------------------ translate

/** A translator that prefixes every caption it receives. */
const translator = answering((prompt) => {
  const body = /<captions>\n([\s\S]*?)\n<\/captions>/.exec(prompt)![1];
  return {
    structured: {
      items: body.split("\n").map((l) => {
        const m = /^(\d+): (.*)$/.exec(l)!;
        return { i: Number(m[1]), text: `EN ${m[2]}` };
      }),
    },
  };
});

describe("POST /api/text-ai/translate", () => {
  it("answers valid SRT with the same number of cues and the same timings, in chunks with progress", async () => {
    project = baseProject(TRANSLATE_CHUNK + 10);
    model = translator;
    const r = await api<{ job: string; language: string; srt: string }>("POST", "/api/text-ai/translate", { language: "en-us" });
    expect(r.status).toBe(200);
    expect(r.json.language).toBe("en-US");
    const cues = parseSrt(r.json.srt);
    const items = project.subtitles.items;
    expect(cues).toHaveLength(items.length);
    for (const [i, c] of cues.entries()) {
      expect(c.start).toBeCloseTo(items[i].start, 3);
      expect(c.end).toBeCloseTo(items[i].end, 3);
      expect(c.text).toBe(`EN ${items[i].text}`);
    }
    // Line breaks of a caption survive the round trip.
    expect(cues[3].text).toBe("EN linha 3\nsegunda");
    expect(calls).toHaveLength(2);
    expect(calls[0].prompt).toContain("Target language: American English (en-US).");
    const progress = jobEvents(r.json.job).map((e) => e.progress);
    expect(progress).toContain(0.5);
    // The project's captions are never touched.
    expect(project.subtitles.items[0].text).toBe("legenda 0");
  });

  it("an answer with a caption missing is sent back once, then refused", async () => {
    model = answering(() => ({ structured: { items: [{ i: 0, text: "a" }, { i: 1, text: "b" }] } }));
    const r = await api<{ code: string; error: string }>("POST", "/api/text-ai/translate", { language: "es" });
    expect(r.status).toBe(502);
    expect(r.json.code).toBe("bad_answer");
    expect(calls).toHaveLength(2);
    expect(calls[1].prompt).toContain("expected exactly one item for each caption 0 to 2");
  });

  it("refuses an unknown language and a project without captions", async () => {
    const a = await api<{ error: string }>("POST", "/api/text-ai/translate", { language: "../etc" });
    expect(a.status).toBe(400);
    expect(a.json.error).toBe(t("textAi.badLanguage", { language: "../etc" }));
    project = baseProject(0);
    const b = await api<{ error: string }>("POST", "/api/text-ai/translate", { language: "en" });
    expect(b.status).toBe(404);
    expect(b.json.error).toBe(t("textAi.noCaptions"));
    expect(calls).toHaveLength(0);
  });

  it("an invalid answer is a clear localised error", () => expectInvalid("/api/text-ai/translate", { language: "en" }));
  it("can be canceled", () => expectCancel("/api/text-ai/translate", { language: "en" }));
});

// ------------------------------------------------------------------ jobs

describe("text-ai jobs", () => {
  it("DELETE with a kind cancels every running job of that kind; unknown ids are 404; a running id cannot be reused", async () => {
    model = hanging;
    const p1 = api<{ code: string }>("POST", "/api/text-ai/keywords", { job: "k-1" });
    await until(() => calls.length === 1);
    const dup = await api<{ code: string }>("POST", "/api/text-ai/keywords", { job: "k-1" });
    expect(dup.status).toBe(409);
    expect(dup.json.code).toBe("running");
    expect((await api("POST", "/api/text-ai/keywords", { job: "a/b" })).status).toBe(400);
    expect((await api<{ canceled: number }>("DELETE", "/api/text-ai/keywords")).json).toEqual({ canceled: 1 });
    expect((await p1).json.code).toBe("canceled");
    expect((await api<{ canceled: number }>("DELETE", "/api/text-ai/highlights")).json).toEqual({ canceled: 0 });
    const u = await api<{ error: string }>("DELETE", "/api/text-ai/no-such-job");
    expect(u.status).toBe(404);
    expect(u.json.error).toBe(t("textAi.unknownJob"));
  });

  it("GET /api/text-ai/revision gives the revision of the script as it is now", async () => {
    const r = await api<{ revision: string }>("GET", "/api/text-ai/revision");
    expect(r.json.revision).toBe(scriptRevision(doc()));
  });
});

// ------------------------------------------------------------------ mounted in the real server

describe("text-ai in the editor's server", () => {
  let srv: RunningServer;
  let ws: WebSocket;
  const seen: ServerEvent[] = [];

  beforeAll(async () => {
    const dir = await freshDir("text-ai-server");
    const file = await makeSample(path.join(dir, "proj"), { long: false });
    const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
    srv = await startServer({ projectFile: file, port: 0, log: false, settings, agentQuery: (p, h) => model(p, h) });
    ws = new WebSocket(srv.url.replace("http", "ws") + "/api/events");
    ws.on("message", (d) => seen.push(JSON.parse(String(d)) as ServerEvent));
    await new Promise((r) => ws.once("open", r));
  });

  afterAll(async () => {
    ws?.close();
    await srv?.close();
  });

  it("translates the project's captions and broadcasts the job's progress", async () => {
    model = translator;
    const r = await fetch(`${srv.url}/api/text-ai/translate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ language: "en", job: "srv-1" }) });
    expect(r.status).toBe(200);
    const { srt } = (await r.json()) as { srt: string };
    const { project } = (await (await fetch(`${srv.url}/api/project`)).json()) as { project: Project };
    const cues = parseSrt(srt);
    expect(cues.length).toBe(project.subtitles.items.length);
    expect(cues.length).toBeGreaterThan(0);
    expect(cues.map((c) => [c.start, c.end])).toEqual(project.subtitles.items.map((it) => [it.start, it.end]));
    await until(() => seen.some((e) => e.type === "text-ai" && e.job === "srv-1" && e.state === "done"));
    expect(seen.find((e) => e.type === "text-ai" && e.job === "srv-1")).toMatchObject({ kind: "translate", state: "running" });
  });

  it("nothing transcribed: the key words have no script to read", async () => {
    const r = await fetch(`${srv.url}/api/text-ai/keywords`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(404);
    expect(((await r.json()) as { error: string }).error).toBe(t("textAi.noScript"));
  });
});
