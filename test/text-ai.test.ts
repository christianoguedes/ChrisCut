/**
 * The Text workspace's AI jobs (src/server/text-ai.ts, docs/TEXT-JOURNEY.md 6.4):
 * passages, summary, key words, highlights and translated captions. Every route
 * gets a fake answer, an invalid answer (a clear localised error, nothing
 * crashes) and a cancel; summary and key words refuse an old revision; translate
 * answers one text per caption (the project's, or the ones sent, key words with
 * their sentence). The model is always a fake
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
import type { SourceInfo } from "../src/core/timeline.js";
import type { Transcript } from "../src/core/transcript.js";
import { parseProject, type Project } from "../src/schema/project.js";
import type { AgentQuery } from "../src/server/chat.js";
import { scriptRevision } from "../src/server/chat.js";
import { JobQueue } from "../src/server/jobs.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { HIGHLIGHTS_SYSTEM, MAX_WORDS, registerTextAiRoutes, TRANSLATE_CHUNK } from "../src/server/text-ai.js";
import type { ServerEvent } from "../src/server/types.js";
import { t } from "../src/i18n/index.js";
import { fakeEnvelope, freshDir } from "./helpers.js";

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

  it("keeps each highlight's score and reason, best first, and never one over a range already found", async () => {
    const d = doc();
    const at = (s: number) => d.tokens.findIndex((k) => !k.cut && k.kind !== "pause" && k.start >= s);
    const a = { title: "A", from: at(1), to: at(19), quote: "a", score: 61.4, reason: "  Works, but ordinary.  " };
    const b = { title: "B", from: at(22), to: at(40), quote: "b", score: 140, reason: "x".repeat(400) };
    const over = { title: "Again", from: at(45), to: at(62), quote: "c", score: 99, reason: "found before" };
    const found = { from: at(43), to: at(60) };
    model = answering(() => ({ structured: { items: [a, b, over] } }));
    const r = await api<{ items: unknown[] }>("POST", "/api/text-ai/highlights", { count: 50, avoid: [found], revision: scriptRevision(d) });
    expect(r.status).toBe(200);
    // The best first, the score a whole number of 0 to 100, the reason trimmed and of a length that fits a tooltip.
    expect(r.json.items).toEqual([
      { title: "B", from: b.from, to: b.to, quote: "b", score: 100, reason: "x".repeat(160) },
      { title: "A", from: a.from, to: a.to, quote: "a", score: 61, reason: "Works, but ordinary." },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].prompt).toContain(`Highlights wanted: up to 10. Already found (script indices, first-last): ${found.from}-${found.to}.`);
    expect(HIGHLIGHTS_SYSTEM).toContain("score: 0 to 100");
    expect(HIGHLIGHTS_SYSTEM).toContain("reason: one short sentence");

    // A score or a reason that is not one is left out (the highlight stays, after the scored ones); a bad `avoid` is not sent.
    calls = [];
    model = answering(() => ({ structured: { items: [{ ...a, score: "high", reason: 7 }, { ...b, score: 30, reason: "" }] } }));
    const r2 = await api<{ items: unknown[] }>("POST", "/api/text-ai/highlights", { avoid: "everything", revision: scriptRevision(d) });
    expect(r2.json.items).toEqual([
      { title: "B", from: b.from, to: b.to, quote: "b", score: 30 },
      { title: "A", from: a.from, to: a.to, quote: "a" },
    ]);
    expect(calls[0].prompt).toContain("Highlights wanted: up to 3. The edit's words span");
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
  it("answers one text per project caption, in order, in chunks with progress", async () => {
    project = baseProject(TRANSLATE_CHUNK + 10);
    model = translator;
    const r = await api<{ job: string; language: string; texts: string[] }>("POST", "/api/text-ai/translate", { language: "en-us" });
    expect(r.status).toBe(200);
    expect(r.json.language).toBe("en-US");
    const items = project.subtitles.items;
    expect(r.json.texts).toHaveLength(items.length);
    for (const [i, text] of r.json.texts.entries()) expect(text).toBe(`EN ${items[i].text}`);
    // Line breaks of a caption survive the round trip.
    expect(r.json.texts[3]).toBe("EN linha 3\nsegunda");
    expect(calls).toHaveLength(2);
    expect(calls[0].prompt).toContain("Target language: American English (en-US).");
    const progress = jobEvents(r.json.job).map((e) => e.progress);
    expect(progress).toContain(0.5);
    // The project's captions are never touched: the browser applies the answer.
    expect(project.subtitles.items[0].text).toBe("legenda 0");
  });

  it("translates the captions the browser sends; a key word goes with the sentence it was said in", async () => {
    model = translator;
    const r = await api<{ texts: string[] }>("POST", "/api/text-ai/translate", {
      language: "pt-BR",
      items: [{ text: "Hello there" }, { text: "Christmas", context: "are you all set for Christmas this year" }],
    });
    expect(r.status).toBe(200);
    expect(r.json.texts).toEqual(["EN Hello there", "EN Christmas  «in: are you all set for Christmas this year»"]);
    expect(calls[0].prompt).toContain("0: Hello there\n1: Christmas  «in: are you all set for Christmas this year»");
    expect(calls[0].prompt).toContain("Target language: Brazilian Portuguese (pt-BR).");
    expect(calls[0].options.systemPrompt).toContain("single key word");
    for (const items of ["x", [{ text: 3 }], [{ text: "a", context: 5 }], [null]]) {
      const bad = await api<{ error: string }>("POST", "/api/text-ai/translate", { language: "es", items });
      expect(bad.status, JSON.stringify(items)).toBe(400);
      expect(bad.json.error).toBe(t("textAi.badCaptions"));
    }
    expect((await api("POST", "/api/text-ai/translate", { language: "es", items: [] })).status).toBe(404);
  });

  it("a caption the answer skips is asked again alone; what came right is kept", async () => {
    // The model always leaves out caption 2 when it gets the whole list, and wrongly numbers one.
    model = answering((prompt) => {
      const body = /<captions>\n([\s\S]*?)\n<\/captions>/.exec(prompt)![1].split("\n");
      const items = body.map((l) => {
        const m = /^(\d+): (.*)$/.exec(l)!;
        return { i: Number(m[1]), text: `ES ${m[2]}` };
      });
      return { structured: { items: body.length > 1 ? [...items.filter((x) => x.i !== 2), { i: 99, text: "?" }] : items } };
    });
    const r = await api<{ texts: string[] }>("POST", "/api/text-ai/translate", { language: "es" });
    expect(r.status).toBe(200);
    expect(r.json.texts).toEqual(project.subtitles.items.map((it) => `ES ${it.text}`));
    expect(calls).toHaveLength(3);
    expect(calls[1].prompt).toContain("expected exactly one item for each caption given (3 items, with their own i), got 2");
    expect(calls[2].prompt).toContain("These are only some captions of the video (1 of 3): translate each of them.");
    expect(calls[2].prompt).toMatch(/<captions>\n2: [^\n]*\n<\/captions>/);
  });

  it("a caption never translated after the rounds is refused, with how many", async () => {
    model = answering(() => ({ structured: { items: [{ i: 0, text: "a" }, { i: 1, text: "b" }] } }));
    const r = await api<{ code: string; error: string }>("POST", "/api/text-ai/translate", { language: "es" });
    expect(r.status).toBe(502);
    expect(r.json.code).toBe("bad_answer");
    expect(r.json.error).toBe(t("textAi.badAnswer", { detail: "1 captions were not translated" }));
    // The whole list (sent back once), then caption 2 alone twice (each sent back once).
    expect(calls).toHaveLength(6);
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

// ------------------------------------------------------------------ designer answers (spec 9.2)

describe("summary target discounted by the other cuts (W4)", () => {
  /** fala with confident fillers on words 50–69 (about 10 s), one unsure repeat and one off-topic cut. */
  const withCuts = (): ScriptSources =>
    new Map([
      [
        "fala",
        {
          transcript: transcript("fala"),
          analysis: {
            display: {},
            createdAt: "2026-01-01",
            cuts: [
              { id: "c1", reason: "hesitacao", from: 50, to: 69, start: 27.5, end: 37.4, enabled: true },
              { id: "c2", reason: "repeticao", from: 80, to: 89, start: 42.5, end: 47.4, enabled: false },
              { id: "c3", reason: "fora", from: 100, to: 109, start: 52.5, end: 57.4, enabled: true },
            ],
          },
        },
      ],
    ]);
  const aimOf = (prompt: string) => Number(/Target length: about (\d+) s/.exec(prompt)![1]);

  it("asks the model for a longer stretch, so that with the other cuts about the target stays", async () => {
    const keep = new Map(scripts);
    try {
      scripts.clear();
      for (const [k, v] of withCuts()) scripts.set(k, v);
      model = answering(() => ({ structured: { cuts: [] } }));
      const r = await api("POST", "/api/text-ai/summary", { targetSeconds: 30 });
      expect(r.status).toBe(200);
      const aim = aimOf(calls[0].prompt);
      // The fillers remove about 10 s of about 63 s: aim ≈ 30 ÷ (1 − 10/63) ≈ 36 s. The unsure and off-topic cuts do not count.
      expect(aim).toBeGreaterThanOrEqual(34);
      expect(aim).toBeLessThanOrEqual(38);
      expect(calls[0].prompt).toContain("The person wants about 30 s in the end");
      // The person's own pause threshold (D1) counts too: a 1 s threshold adds the 2 s pause.
      calls = [];
      await api("POST", "/api/text-ai/summary", { targetSeconds: 30, pauseMin: 1 });
      expect(aimOf(calls[0].prompt)).toBeGreaterThanOrEqual(aim);
      // When the other cuts alone bring the edit to the target, nothing is asked.
      calls = [];
      const none = await api<{ cuts: unknown[] }>("POST", "/api/text-ai/summary", { targetSeconds: 55 });
      expect(none.status).toBe(200);
      expect(none.json.cuts).toEqual([]);
      expect(calls).toHaveLength(0);
    } finally {
      scripts.clear();
      for (const [k, v] of keep) scripts.set(k, v);
    }
  });

  it("with no other cut the target is sent as the person gave it", async () => {
    model = answering(() => ({ structured: { cuts: [] } }));
    await api("POST", "/api/text-ai/summary", { targetSeconds: 30 });
    expect(aimOf(calls[0].prompt)).toBe(30);
    expect(calls[0].prompt).not.toContain("The person wants about");
  });
});

describe("the Summary and Highlights snap their limits to pauses of the voice (round 2, W6)", () => {
  // The voice runs on from word to word (one breath) except after words 12, 14 and 18: 100 ms of silence.
  const tr = transcript("fala");
  const spans: [number, number][] = [];
  let open = tr.words[0]!.start;
  for (const w of tr.words) {
    if ([12, 14, 18].includes(w.id) || w.id === 40 || w.id === tr.words.length - 1) {
      spans.push([open, w.end]);
      open = tr.words[w.id + 1]?.start ?? w.end;
    }
  }
  const env = fakeEnvelope(70, spans, -20, -60, { voice: true });
  const idx = (id: number) => doc().tokens.findIndex((k) => k.wordId === id && !k.cut);
  const withEnvelope = async (fn: () => Promise<void>) => {
    const keep = scripts.get("fala")!;
    scripts.set("fala", { ...keep, envelope: env });
    try {
      await fn();
    } finally {
      scripts.set("fala", keep);
    }
  };

  it("a limit one word from a pause moves to it, and `asked` keeps the model's range; of two at the same distance, the one that removes less", () =>
    withEnvelope(async () => {
      model = answering(() => ({ structured: { cuts: [{ from: idx(14), to: idx(17), note: "a" }] } }));
      const r = await api<{ cuts: unknown[] }>("POST", "/api/text-ai/summary", { targetSeconds: 30 });
      expect(r.status).toBe(200);
      // Start: the join before word 14 runs on; after 12 and after 14 are one join away each: after 14 removes less.
      // End: after 17 runs on; after 18 is one join away.
      expect(r.json.cuts).toEqual([{ from: idx(15), to: idx(18), note: "a", asked: { from: idx(14), to: idx(17) } }]);
    }));

  it("a limit three words from any pause stays", () =>
    withEnvelope(async () => {
      model = answering(() => ({ structured: { cuts: [{ from: idx(23), to: idx(30), note: "b" }] } }));
      const r = await api<{ cuts: unknown[] }>("POST", "/api/text-ai/summary", { targetSeconds: 30 });
      expect(r.json.cuts).toEqual([{ from: idx(23), to: idx(30), note: "b" }]);
    }));

  it("a highlight grows to the pauses next to it", () =>
    withEnvelope(async () => {
      // Words 13 to 43 (about 17 s). The start, after 12, is a pause already; the end runs on into 44, and
      // word 45 is cut from the edit (the clip ends there): one join right, the highlight takes word 44 too.
      const item = { title: "Um", from: idx(13), to: idx(43), quote: "q" };
      model = answering(() => ({ structured: { items: [item] } }));
      const r = await api<{ items: unknown[] }>("POST", "/api/text-ai/highlights", { count: 1 });
      expect(r.json.items).toEqual([{ ...item, to: idx(44), asked: { from: idx(13), to: idx(43) } }]);
      // Starting at word 14: the joins after 12 and after 14 are one away each; the highlight grows (keeps more), to 13.
      const shifted = { ...item, from: idx(14), to: idx(44) };
      model = answering(() => ({ structured: { items: [shifted] } }));
      const r2 = await api<{ items: unknown[] }>("POST", "/api/text-ai/highlights", { count: 1 });
      expect(r2.json.items).toEqual([{ ...shifted, from: idx(13), asked: { from: idx(14), to: idx(44) } }]);
    }));

  it("with no envelope the ranges are exactly the model's", async () => {
    model = answering(() => ({ structured: { cuts: [{ from: idx(14), to: idx(17), note: "a" }] } }));
    const r = await api<{ cuts: unknown[] }>("POST", "/api/text-ai/summary", { targetSeconds: 30 });
    expect(r.json.cuts).toEqual([{ from: idx(14), to: idx(17), note: "a" }]);
  });
});

describe("a text too long for one request (W11)", () => {
  /** MAX_WORDS + 1 short words inside the first 41 s of the file (all on the timeline). */
  const huge = (): Transcript => ({
    ...transcript("fala", 0),
    words: Array.from({ length: MAX_WORDS + 1 }, (_, i) => ({ id: i, text: "pa", start: i * 0.001, end: i * 0.001 + 0.0008, type: "word" as const })),
  });

  it("passages, summary and highlights answer a clear localised error and never ask the model", async () => {
    const keep = new Map(scripts);
    try {
      scripts.set("fala", { transcript: huge(), analysis: null });
      const tooLong = t("textAi.tooLong", { words: (MAX_WORDS + 1).toLocaleString("en-US"), max: MAX_WORDS.toLocaleString("en-US") });
      for (const [route, body] of [
        ["passages", { assetId: "fala" }],
        ["summary", { targetSeconds: 5 }],
        ["highlights", { count: 3 }],
      ] as const) {
        const r = await api<{ error: string; code: string; job: string }>("POST", `/api/text-ai/${route}`, body);
        expect(r.status, route).toBe(413);
        expect(r.json).toMatchObject({ code: "too_long", error: tooLong });
        expect(jobEvents(r.json.job).at(-1)).toMatchObject({ state: "error", error: tooLong });
      }
      expect(calls).toHaveLength(0);
      expect(tooLong).toContain("40,001");
    } finally {
      scripts.clear();
      for (const [k, v] of keep) scripts.set(k, v);
    }
  });

  it("at the limit it still asks", async () => {
    const keep = new Map(scripts);
    try {
      const tr = huge();
      tr.words.pop();
      scripts.set("fala", { transcript: tr, analysis: null });
      model = answering(() => ({ structured: { ranges: [] } }));
      const r = await api("POST", "/api/text-ai/passages", { assetId: "fala" });
      expect(r.status).toBe(200);
      expect(calls).toHaveLength(1);
    } finally {
      scripts.clear();
      for (const [k, v] of keep) scripts.set(k, v);
    }
  });
});

// ------------------------------------------------------------------ jobs

describe("text-ai jobs", () => {
  it("DELETE with a kind cancels every running job of that kind; unknown ids answer without error (W9); a running id cannot be reused", async () => {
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
    // W9 (spec 9.2): DELETE of an unknown id answers without error (it was 404 before the designer's answer).
    const u = await api<{ canceled: number }>("DELETE", "/api/text-ai/no-such-job");
    expect(u.status).toBe(200);
    expect(u.json).toEqual({ canceled: 0 });
  });

  it("W9: the browser's job id is checked (format and length); an id in use is refused, also for another kind", async () => {
    for (const job of ["", "a".repeat(65), "a b", "a/b", "../x", "é", 12, null, "summary", "keywords", "revision"]) {
      const r = await api<{ error: string }>("POST", "/api/text-ai/keywords", { job });
      expect(r.status, JSON.stringify(job)).toBe(400);
      expect(r.json.error).toBe(t("textAi.badJob"));
    }
    expect(calls).toHaveLength(0);
    // 64 characters is the longest id.
    model = answering(() => ({ structured: { words: [0] } }));
    const long = "x".repeat(63) + "1";
    const ok = await api<{ job: string }>("POST", "/api/text-ai/keywords", { job: long });
    expect(ok.status).toBe(200);
    expect(ok.json.job).toBe(long);
    // An id still running is refused whatever the kind; the running job is not disturbed.
    model = hanging;
    calls = [];
    const p1 = api<{ code: string }>("POST", "/api/text-ai/highlights", { job: "in-use" });
    await until(() => calls.length === 1);
    const dup = await api<{ code: string; error: string }>("POST", "/api/text-ai/summary", { targetSeconds: 10, job: "in-use" });
    expect(dup.status).toBe(409);
    expect(dup.json).toMatchObject({ code: "running", error: t("textAi.jobRunning") });
    expect((await api("GET", "/api/text-ai/in-use")).json).toMatchObject({ kind: "highlights", state: "running" });
    expect((await api<{ canceled: number }>("DELETE", "/api/text-ai/in-use")).json).toEqual({ canceled: 1 });
    expect((await p1).json.code).toBe("canceled");
    // Cancelling it again, once it is over, is not an error either.
    const again = await api<{ canceled: number }>("DELETE", "/api/text-ai/in-use");
    expect(again.status).toBe(200);
    expect(again.json).toEqual({ canceled: 0 });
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
    const { texts } = (await r.json()) as { texts: string[] };
    const { project } = (await (await fetch(`${srv.url}/api/project`)).json()) as { project: Project };
    expect(texts.length).toBe(project.subtitles.items.length);
    expect(texts.length).toBeGreaterThan(0);
    expect(texts).toEqual(project.subtitles.items.map((it) => `EN ${it.text}`));
    await until(() => seen.some((e) => e.type === "text-ai" && e.job === "srv-1" && e.state === "done"));
    expect(seen.find((e) => e.type === "text-ai" && e.job === "srv-1")).toMatchObject({ kind: "translate", state: "running" });
  });

  it("nothing transcribed: the key words have no script to read", async () => {
    const r = await fetch(`${srv.url}/api/text-ai/keywords`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(404);
    expect(((await r.json()) as { error: string }).error).toBe(t("textAi.noScript"));
  });
});
