/**
 * Transcription and automatic cuts on the server: the ElevenLabs key list
 * (secret, failover, test), the transcribe job (real ffmpeg audio extraction,
 * a FAKE ElevenLabs API, the fake agent in place of Claude Code), the cache
 * keyed by the media file, the routes and the chat tools. Never calls the real
 * ElevenLabs or Claude.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import path from "node:path";
import { WebSocket } from "ws";
import { makeSample } from "../examples/make-sample.js";
import type { Transcript } from "../src/core/transcript.js";
import type { TranscriptBundle } from "../src/core/transcript.js";
import { parseProject } from "../src/schema/project.js";
import { withKeyFailover, ElevenLabsError, SCRIBE_MODEL } from "../src/server/elevenlabs.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { AgentQuery } from "../src/server/chat.js";
import { analyzeTranscript, chunksOf, SYSTEM_PROMPT, type AnalysisPartial } from "../src/server/transcript-analysis.js";
import type { JobSummary, ServerEvent, SettingsView } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const QUOTA = "el-quota-key-0000aaaa";
const GOOD = "el-good-key-1111bbbb";
const BAD = "el-invalid-key-2222cccc";

/** Scribe's answer for the sample video (4 s): "olá olá pessoal (risos) tudo bem". */
const SCRIBE = {
  language_code: "por",
  language_probability: 0.98,
  text: "olá olá pessoal (risos) tudo bem",
  words: [
    { text: "olá", start: 0.2, end: 0.5, type: "word", speaker_id: "speaker_0" },
    { text: " ", start: 0.5, end: 0.6, type: "spacing" },
    { text: "olá", start: 0.6, end: 0.9, type: "word" },
    { text: " ", start: 0.9, end: 1.0, type: "spacing" },
    { text: "pessoal", start: 1.0, end: 1.5, type: "word" },
    { text: "(risos)", start: 1.6, end: 2.0, type: "audio_event" },
    { text: "tudo", start: 2.9, end: 3.2, type: "word" },
    { text: "bem", start: 3.25, end: 3.6, type: "word" },
  ],
};

interface Call {
  url: string;
  key: string;
  body: string;
}
const calls: Call[] = [];
let serverErrors = 0;

/** A fake ElevenLabs API (same signature as netFetch). */
async function fakeEleven(url: string, init: { method?: string; headers?: Record<string, string>; body?: Uint8Array | string } = {}): Promise<Response> {
  const key = init.headers?.["xi-api-key"] ?? "";
  const body = init.body ? Buffer.from(init.body as Uint8Array).toString("latin1") : "";
  calls.push({ url, key, body });
  const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if (key === QUOTA) return json(401, { detail: { status: "quota_exceeded", message: "This request exceeds your quota." } });
  if (key !== GOOD) return json(401, { detail: { status: "invalid_api_key", message: "Invalid API key" } });
  if (serverErrors > 0) {
    serverErrors--;
    return json(503, { detail: "busy" });
  }
  if (url.endsWith("/v1/user/subscription")) return json(200, { tier: "creator", character_count: 25000, character_limit: 100000 });
  if (url.endsWith("/v1/speech-to-text") && init.method === "POST") return json(200, SCRIBE);
  return json(404, { detail: "not found" });
}

/** A valid analysis answer for SCRIBE's words (ids 0..5). */
const ANSWER = {
  display: [
    { id: 1, text: "Olá," },
    { id: 2, text: "pessoal!" },
    { id: 4, text: "Tudo" },
    { id: 5, text: "bem?" },
  ],
  cuts: [
    { from: 0, to: 0, reason: "repeticao", note: "repetiu o olá", confident: true },
    { from: 3, to: 3, reason: "som", note: "risada", confident: false },
  ],
  summary: "Tirei o primeiro olá e sugeri tirar a risada.",
};

const agent = fakeAgent();
let srv: RunningServer;
let dir: string;
let settings: UserSettings;
const events: ServerEvent[] = [];
let ws: WebSocket;

const api = async <T,>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T; text: string }> => {
  const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: T = undefined as T;
  try {
    json = JSON.parse(text) as T;
  } catch {
    /* empty */
  }
  return { status: r.status, json, text };
};

async function waitJob(id: string): Promise<JobSummary> {
  for (let i = 0; i < 600; i++) {
    const j = (await api<JobSummary>("GET", `/api/jobs/${id}`)).json;
    if (j.status === "done" || j.status === "error" || j.status === "canceled") return j;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("job did not finish");
}

beforeAll(async () => {
  dir = await freshDir("transcribe");
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, settings, agentQuery: agent.query, elevenLabsFetch: fakeEleven as never });
  ws = new WebSocket(srv.url.replace("http", "ws") + "/api/events");
  ws.on("message", (d) => events.push(JSON.parse(String(d)) as ServerEvent));
  await new Promise((r) => ws.once("open", r));
});

afterAll(async () => {
  ws?.close();
  await srv?.close();
});

describe("ElevenLabs keys in the settings", () => {
  it("transcribing without a key is refused with a clear message", async () => {
    const r = await api<{ error: string }>("POST", "/api/transcripts/bruto", {});
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/^No ElevenLabs key/);
    expect(r.json.error).toContain("Settings → Transcription");
    expect(calls).toEqual([]);
    const list = await api<unknown[]>("GET", "/api/transcripts");
    expect(list.status).toBe(200);
    expect(list.json).toEqual([]);
  });

  it("adds, lists (without the keys), orders and removes keys; secrets stay out of settings.json and GET", async () => {
    let r = await api<SettingsView>("POST", "/api/settings/elevenlabs-keys", { key: BAD, label: "velha" });
    expect(r.status).toBe(200);
    r = await api<SettingsView>("POST", "/api/settings/elevenlabs-keys", { key: GOOD, label: "Pessoal" });
    r = await api<SettingsView>("POST", "/api/settings/elevenlabs-keys", { key: QUOTA });
    expect(r.json.elevenLabsKeys.map((k) => k.hint)).toEqual(["…cccc", "…bbbb", "…aaaa"]);
    expect(r.json.elevenLabsKeys[1].label).toBe("Pessoal");
    // Same key again: no duplicate.
    r = await api<SettingsView>("POST", "/api/settings/elevenlabs-keys", { key: GOOD });
    expect(r.json.elevenLabsKeys).toHaveLength(3);
    expect((await api("POST", "/api/settings/elevenlabs-keys", { key: "  " })).status).toBe(400);

    const ids = r.json.elevenLabsKeys.map((k) => k.id);
    r = await api<SettingsView>("PUT", "/api/settings/elevenlabs-keys/order", { ids: [ids[2], ids[1], ids[0]] });
    expect(r.json.elevenLabsKeys.map((k) => k.hint)).toEqual(["…aaaa", "…bbbb", "…cccc"]);
    expect((await api("PUT", "/api/settings/elevenlabs-keys/order", { ids: ["nope"] })).status).toBe(400);

    r = await api<SettingsView>("DELETE", `/api/settings/elevenlabs-keys/${ids[0]}`);
    expect(r.json.elevenLabsKeys.map((k) => k.hint)).toEqual(["…aaaa", "…bbbb"]);
    expect((await api("DELETE", `/api/settings/elevenlabs-keys/${ids[0]}`)).status).toBe(404);

    const get = await api<SettingsView>("GET", "/api/settings");
    for (const k of [QUOTA, GOOD, BAD]) expect(get.text).not.toContain(k);
    await settings.update({ proxySize: 720 }); // make sure settings.json exists
    const json = await readFile(settings.file, "utf8");
    for (const k of [QUOTA, GOOD, BAD]) expect(json).not.toContain(k);
    const stored = JSON.parse(await readFile(path.join(dir, "user", "elevenlabs-keys"), "utf8")) as { key: string }[];
    expect(stored.map((k) => k.key)).toEqual([QUOTA, GOOD]);
    // Survives a restart.
    const again = await new UserSettings(settings.file).load();
    expect(again.elevenLabsKeys.map((k) => k.key)).toEqual([QUOTA, GOOD]);
  });

  it("testing a key shows the remaining credits; a key without credits is reported and marked", async () => {
    const [quota, good] = settings.elevenLabsKeys;
    const ok = await api<{ ok: boolean; detail: string }>("POST", `/api/settings/elevenlabs-keys/${good.id}/test`);
    expect(ok.status).toBe(200);
    expect(ok.json.ok).toBe(true);
    expect(ok.json.detail).toMatch(/75,000 credits left of 100,000/);
    const bad = await api<{ error: string }>("POST", `/api/settings/elevenlabs-keys/${quota.id}/test`);
    expect(bad.status).toBe(400);
    expect(bad.json.error).toContain(t("eleven.noCredits"));
    const view = (await api<SettingsView>("GET", "/api/settings")).json;
    expect(view.elevenLabsKeys[0].lastError).toBe(t("eleven.noCredits"));
    expect(view.elevenLabsKeys[1].lastUsedAt).toBeGreaterThan(0);
    expect((await api("POST", "/api/settings/elevenlabs-keys/nope/test")).status).toBe(404);
    calls.length = 0;
  });
});

describe("transcription", () => {
  it("extracts the audio, fails over from the key without credits to the next one, analyses with Claude and stores the bundle", async () => {
    agent.script.push([{ text: "", structured: ANSWER }]);
    const r = await api<JobSummary>("POST", "/api/transcripts/bruto", {});
    expect(r.status).toBe(202);
    // The bare file name: the job list adds the "Transcription:" prefix once.
    expect(r.json).toMatchObject({ type: "transcribe", label: "bruto.mp4", assetId: "bruto" });
    expect(r.json.label).not.toContain(t("main.jobTranscribe", { label: "" }).trim());
    expect((await api<JobSummary[]>("GET", "/api/jobs")).json.find((j) => j.id === r.json.id)?.assetId).toBe("bruto");
    const job = await waitJob(r.json.id);
    expect(job.status).toBe("done");

    // ElevenLabs: first the key without credits, then the good one; multipart with the model, word timings and events.
    const stt = calls.filter((c) => c.url.endsWith("/v1/speech-to-text"));
    expect(stt.map((c) => c.key)).toEqual([QUOTA, GOOD]);
    expect(stt[1].body).toContain(`name="model_id"\r\n\r\n${SCRIBE_MODEL}`);
    expect(stt[1].body).toContain(`name="timestamps_granularity"\r\n\r\nword`);
    expect(stt[1].body).toContain(`name="tag_audio_events"\r\n\r\ntrue`);
    expect(stt[1].body).toContain(`name="diarize"\r\n\r\ntrue`); // who says each word
    expect(stt[1].body).not.toContain(`name="language_code"`);
    expect(stt[1].body).toMatch(/name="file"; filename="audio\.m4a"\r\nContent-Type: audio\/mp4/);
    expect(stt[1].body.length).toBeGreaterThan(1000); // the audio itself
    const keys = (await api<SettingsView>("GET", "/api/settings")).json.elevenLabsKeys;
    expect(keys[0].lastError).toBe(t("eleven.noCredits"));
    expect(keys[1].lastError).toBeUndefined();

    const b = (await api<TranscriptBundle>("GET", "/api/transcripts/bruto")).json;
    expect(b.transcript).toMatchObject({ assetId: "bruto", language: "por", model: SCRIBE_MODEL });
    expect(b.transcript.duration).toBeCloseTo(4, 0);
    expect(b.transcript.contentKey).toBeTruthy();
    expect(b.transcript.words.map((w) => [w.id, w.text, w.type])).toEqual([
      [0, "olá", "word"],
      [1, "olá", "word"],
      [2, "pessoal", "word"],
      [3, "(risos)", "event"],
      [4, "tudo", "word"],
      [5, "bem", "word"],
    ]);
    expect(b.transcript.words[0].speaker).toBe("speaker_0");
    expect(b.analysis?.display).toEqual({ 1: "Olá,", 2: "pessoal!", 4: "Tudo", 5: "bem?" });
    expect(b.analysis?.cuts).toEqual([
      { id: "c1", reason: "repeticao", from: 0, to: 0, start: 0.2, end: 0.5, note: "repetiu o olá", enabled: true },
      { id: "c2", reason: "som", from: 3, to: 3, start: 1.6, end: 2.0, note: "risada", enabled: false },
    ]);
    expect(b.analysis?.summary).toContain("primeiro olá");
    expect(existsSync(path.join(dir, "proj", ".chris-cache", "transcripts", "bruto.json"))).toBe(true);
    // No temporary audio left behind.
    const { readdir } = await import("node:fs/promises");
    expect((await readdir(path.join(dir, "proj", ".chris-cache", "transcripts"))).filter((f) => !f.endsWith(".json"))).toEqual([]);

    // Claude: one-shot, no tools, structured output, the user's model; numbered words in the prompt.
    const call = agent.calls.at(-1)!;
    expect(call.options).toMatchObject({ tools: [], persistSession: false, model: settings.value.model });
    expect(call.options.outputFormat?.type).toBe("json_schema");
    expect(call.options.mcpServers).toBeUndefined();
    expect(typeof call.options.systemPrompt).toBe("string");
    expect(String(call.options.systemPrompt)).toContain("LAST complete, good take");
    expect(call.prompt).toContain("0 0.20-0.50 olá");
    expect(call.prompt).toContain("3 1.60-2.00 [sound] (risos)");

    expect(events.filter((e) => e.type === "transcript")).toContainEqual({ type: "transcript", assetId: "bruto" });
    const list = (await api<{ assetId: string; hasAnalysis: boolean; createdAt: string }[]>("GET", "/api/transcripts")).json;
    expect(list).toEqual([{ assetId: "bruto", hasAnalysis: true, createdAt: b.transcript.createdAt }]);
  });

  it("a stored transcript is reused: no new ElevenLabs call, no new analysis", async () => {
    const n = calls.length;
    const agentCalls = agent.calls.length;
    const r = await api<JobSummary>("POST", "/api/transcripts/bruto", {});
    expect((await waitJob(r.json.id)).status).toBe("done");
    expect(calls.length).toBe(n);
    expect(agent.calls.length).toBe(agentCalls);
  });

  it("re-analysis with instructions: an invalid answer is sent back once with the error", async () => {
    agent.script.push([{ structured: { display: [], cuts: [{ from: 0, to: 99, reason: "erro", note: "", confident: true }], summary: "" } }]);
    agent.script.push([{ result: "```json\n" + JSON.stringify({ ...ANSWER, cuts: [ANSWER.cuts[0]] }) + "\n```" }]);
    const r = await api<JobSummary>("POST", "/api/transcripts/bruto/analyze", { instructions: "seja mais agressivo" });
    expect(r.status).toBe(202);
    expect((await waitJob(r.json.id)).status).toBe("done");
    const [first, second] = agent.calls.slice(-2);
    expect(first.prompt).toContain("seja mais agressivo");
    expect(second.prompt).toContain("Your previous answer was invalid");
    expect(second.prompt).toContain("cuts.0.to");
    const b = (await api<TranscriptBundle>("GET", "/api/transcripts/bruto")).json;
    expect(b.analysis?.cuts.map((c) => c.id)).toEqual(["c1"]);
    expect(b.analysis?.instructions).toBe("seja mais agressivo");
    expect(b.analysisError).toBeUndefined();
  });

  it("invalid twice: analysisError, the transcript and the previous analysis stay", async () => {
    agent.script.push([{ result: "não sei" }]);
    agent.script.push([{ structured: { display: "x" } }]);
    const r = await api<JobSummary>("POST", "/api/transcripts/bruto/analyze", {});
    expect((await waitJob(r.json.id)).status).toBe("done");
    const b = (await api<TranscriptBundle>("GET", "/api/transcripts/bruto")).json;
    expect(b.analysisError).toMatch(/invalid format/);
    expect(b.transcript.words).toHaveLength(6);
    expect(b.analysis?.cuts).toHaveLength(1);
  });

  it("chat tools: read the transcript, insert it already cut with captions (same path as the other edits)", async () => {
    agent.script.push([
      { tools: [{ name: "read_transcript", input: { asset: "bruto" } }] },
      { tools: [{ name: "apply_transcript_cuts", input: { asset: "bruto", enable: ["c1"], pauseMin: 0.5, at: 4 } }] },
      { tools: [{ name: "apply_transcript_cuts", input: { asset: "bruto", disable: ["nope"] } }] },
      { text: "Pronto." },
    ]);
    await api("POST", "/api/chat", { text: "transcreve e corta" });
    for (let i = 0; i < 200 && agent.results.length < agent.calls.length; i++) await new Promise((r) => setTimeout(r, 50));
    for (let i = 0; i < 200; i++) {
      if (!(await api<{ busy: boolean }>("GET", "/api/chat")).json.busy) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const sys = (agent.calls.at(-1)!.options.systemPrompt as { append: string }).append;
    expect(sys).toContain("## Subtitles, script and transcription (edit by text)");
    expect(sys).toContain("ALWAYS ask for the user's approval before inserting");
    const [read, apply, unknown] = agent.results.at(-1)!.map((x) => x.result as { content: { text: string }[]; isError?: boolean });
    expect(read.content[0].text).toContain("~~olá~~");
    expect(read.content[0].text).toContain("- c1 [repeticao] words 0–0");
    expect(read.content[0].text).toContain("Clean text: Olá, pessoal! Tudo bem?");
    expect(apply.isError).toBeFalsy();
    const out = JSON.parse(apply.content[0].text) as { clips: string[]; start: number };
    expect(out.start).toBe(4);
    expect(out.clips.length).toBe(2); // pause between "(risos)" and "tudo" removed
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0].text).toContain("unknown cuts: nope");

    const onDisk = parseProject(JSON.parse(await readFile(path.join(dir, "proj", "Exemplo.chris"), "utf8")));
    const added = onDisk.clips.filter((c) => out.clips.includes(c.id));
    expect(added.every((c) => c.asset === "bruto")).toBe(true);
    expect(added[0].in).toBeGreaterThan(0.5); // the first "olá" is gone
    const subs = onDisk.subtitles.items.filter((s) => s.start >= 4);
    expect(subs.map((s) => s.text).join(" ")).toBe("Olá, pessoal! Tudo bem?");
    expect(subs.every((s) => s.words?.length)).toBe(true);
  });

  it("transcribe_video from the chat starts the job (reusing the stored transcript)", async () => {
    agent.script.push([{ tools: [{ name: "transcribe_video", input: { asset: "bruto" } }] }, { text: "ok" }]);
    await api("POST", "/api/chat", { text: "transcreve" });
    for (let i = 0; i < 200; i++) {
      if (agent.results.at(-1)?.length && !(await api<{ busy: boolean }>("GET", "/api/chat")).json.busy) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const res = agent.results.at(-1)![0].result as { content: { text: string }[] };
    expect(JSON.parse(res.content[0].text).job).toBeTruthy();
  });

  it("a changed media file invalidates the transcript; force transcribes again", async () => {
    const file = path.join(dir, "proj", "media", "bruto.mp4");
    const later = new Date(Date.now() + 60_000);
    await utimes(file, later, later);
    expect((await api("GET", "/api/transcripts/bruto")).status).toBe(404);
    expect((await api<unknown[]>("GET", "/api/transcripts")).json).toEqual([]);
    agent.script.push([{ structured: ANSWER }]);
    const n = calls.filter((c) => c.url.endsWith("/v1/speech-to-text")).length;
    const r = await api<JobSummary>("POST", "/api/transcripts/bruto", { force: true, language: "por" });
    expect((await waitJob(r.json.id)).status).toBe("done");
    const stt = calls.filter((c) => c.url.endsWith("/v1/speech-to-text"));
    expect(stt.length).toBeGreaterThan(n);
    expect(stt.at(-1)!.body).toContain(`name="language_code"\r\n\r\npor`);
    expect((await api("GET", "/api/transcripts/bruto")).status).toBe(200);
  });

  it("routes: unknown asset, image, nothing to analyse", async () => {
    expect((await api("POST", "/api/transcripts/nope", {})).status).toBe(404);
    expect((await api("POST", "/api/transcripts/logo", {})).status).toBe(400);
    expect((await api("GET", "/api/transcripts/broll")).status).toBe(404);
    expect((await api("POST", "/api/transcripts/broll/analyze", {})).status).toBe(404);
  });
});

describe("analysis v2: suggestions per step, the other files' suggestions, partial results and cancel", () => {
  /** A server of its own; each test sets the agent the analysis talks to. */
  let srv2: RunningServer;
  let proj2: string;
  let ws2: WebSocket;
  const ev2: ServerEvent[] = [];
  let current: AgentQuery = fakeAgent().query;

  const call = async <T,>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
    const r = await fetch(srv2.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, json: (text ? JSON.parse(text) : undefined) as T };
  };
  const waitFor = async (id: string): Promise<JobSummary> => {
    for (let i = 0; i < 600; i++) {
      const j = (await call<JobSummary>("GET", `/api/jobs/${id}`)).json;
      if (j.status === "done" || j.status === "error" || j.status === "canceled") return j;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("job did not finish");
  };
  const cacheFile = (assetId: string) => path.join(proj2, ".chris-cache", "transcripts", `${assetId}.json`);
  const sug = (step: string, title: string) => ({ step, title, prompt: `Please: ${title}` });

  beforeAll(async () => {
    const d = path.join(dir, "v2");
    proj2 = path.join(d, "proj");
    const file = await makeSample(proj2, { long: false });
    const s2 = await new UserSettings(path.join(d, "user", "settings.json")).load();
    await s2.addElevenLabsKey(GOOD);
    srv2 = await startServer({ projectFile: file, port: 0, log: false, settings: s2, agentQuery: (p, h) => current(p, h), elevenLabsFetch: fakeEleven as never });
    ws2 = new WebSocket(srv2.url.replace("http", "ws") + "/api/events");
    ws2.on("message", (m) => ev2.push(JSON.parse(String(m)) as ServerEvent));
    await new Promise((r) => ws2.once("open", r));
  });

  afterAll(async () => {
    ws2?.close();
    await srv2?.close();
  });

  it("a bundle cached before suggestions existed still loads", async () => {
    const old = {
      transcript: { assetId: "broll", language: "por", duration: 4, model: SCRIBE_MODEL, createdAt: "2026-12-01T00:00:00.000Z", words: [{ id: 0, text: "oi", start: 0.1, end: 0.4, type: "word" }] },
      analysis: { display: { 0: "Oi." }, cuts: [], summary: "antigo", createdAt: "2026-12-01T00:00:00.000Z" },
    };
    await mkdir(path.dirname(cacheFile("broll")), { recursive: true });
    await writeFile(cacheFile("broll"), JSON.stringify(old), "utf8");
    const r = await call<TranscriptBundle>("GET", "/api/transcripts/broll");
    expect(r.status).toBe(200);
    expect(r.json.analysis?.summary).toBe("antigo");
    expect(r.json.analysis?.suggestions).toBeUndefined();
    expect((await call<{ assetId: string; hasAnalysis: boolean }[]>("GET", "/api/transcripts")).json).toEqual([{ assetId: "broll", hasAnalysis: true, createdAt: old.transcript.createdAt }]);
  });

  it("the answer's suggestions are stored in the bundle: more than 8 trimmed, repeated titles dropped, ids g1…", async () => {
    const fa = fakeAgent();
    current = fa.query;
    const suggestions = [
      sug("text", "Fix 'Cris Cut' to 'ChrisCut' (4 times)"),
      sug("cuts", "9 long pauses: Light already fixes it"),
      sug("text", "fix 'cris cut' to 'chriscut' (4 TIMES)"),
      sug("captions", "Fast speech: 3 words per line reads better"),
      sug("sources", "The opening is repeated at the end"),
      sug("text", "Spell the university's name"),
      sug("cuts", "A cough at 0:02"),
      sug("captions", "A black box reads better"),
      sug("sources", "The last sentence is cut short"),
      sug("cuts", "One too many"),
    ];
    fa.script.push([{ structured: { ...ANSWER, suggestions } }]);
    const r = await call<JobSummary>("POST", "/api/transcripts/bruto", {});
    expect(r.status).toBe(202);
    expect((await waitFor(r.json.id)).status).toBe("done");
    const b = (await call<TranscriptBundle>("GET", "/api/transcripts/bruto")).json;
    expect(b.analysis?.suggestions).toHaveLength(8);
    expect(b.analysis?.suggestions?.map((s) => s.id)).toEqual(["g1", "g2", "g3", "g4", "g5", "g6", "g7", "g8"]);
    expect(b.analysis?.suggestions?.map((s) => s.title)).toEqual(suggestions.filter((_, i) => i !== 2 && i !== 9).map((s) => s.title));
    expect(b.analysis?.suggestions?.[0]).toEqual({ id: "g1", step: "text", title: "Fix 'Cris Cut' to 'ChrisCut' (4 times)", prompt: "Please: Fix 'Cris Cut' to 'ChrisCut' (4 times)" });
    expect(b.analysis?.cuts).toHaveLength(2);
    // The other file's old bundle has no suggestions: nothing to send.
    expect(fa.calls).toHaveLength(1);
    expect(fa.calls[0].prompt).not.toContain("Suggestions already made");
    expect(fa.calls[0].prompt).toContain("Interface language (for the notes, the summary and the suggestions' title and prompt): English.");
    expect(String(fa.calls[0].options.systemPrompt)).toContain("4. SUGGESTIONS");
    const schema = fa.calls[0].options.outputFormat as unknown as { schema: { required: string[] } };
    expect(schema.schema.required).toContain("suggestions");
  });

  it("transcribing a second file sends the first file's step · title lines and asks not to repeat; repeats are dropped", async () => {
    const fa = fakeAgent();
    current = fa.query;
    fa.script.push([{ structured: { ...ANSWER, suggestions: [sug("cuts", "9 LONG PAUSES: Light already fixes it"), sug("captions", "Key words only for this clip")] } }]);
    const r = await call<JobSummary>("POST", "/api/transcripts/broll", { force: true });
    expect((await waitFor(r.json.id)).status).toBe("done");
    expect(fa.calls).toHaveLength(1);
    const prompt = fa.calls[0].prompt;
    expect(prompt).toContain("Suggestions already made for the other files of this project (do not repeat, only add):");
    expect(prompt).toContain("text · Fix 'Cris Cut' to 'ChrisCut' (4 times)\ncuts · 9 long pauses: Light already fixes it\ncaptions · Fast speech: 3 words per line reads better");
    expect(prompt).toContain("sources · The last sentence is cut short");
    expect(prompt).not.toContain("One too many");
    expect(prompt.indexOf("Suggestions already made")).toBeLessThan(prompt.indexOf("<transcript>"));
    expect(String(fa.calls[0].options.systemPrompt)).toContain("Never suggest something already in that list");
    const b = (await call<TranscriptBundle>("GET", "/api/transcripts/broll")).json;
    expect(b.analysis?.suggestions).toEqual([{ id: "g1", step: "captions", title: "Key words only for this clip", prompt: "Please: Key words only for this clip" }]);
  });

  it("a two-chunk transcript emits one partial event after the first chunk with the cuts so far", async () => {
    const n = 1600;
    const long: TranscriptBundle = {
      transcript: {
        assetId: "bruto",
        language: "por",
        duration: n * 0.5,
        model: SCRIBE_MODEL,
        createdAt: "2026-12-01T00:00:00.000Z",
        words: Array.from({ length: n }, (_, id) => ({ id, text: `p${id}`, start: id * 0.5, end: id * 0.5 + 0.4, type: "word" as const })),
      },
      analysis: null,
    };
    await writeFile(cacheFile("bruto"), JSON.stringify(long), "utf8");
    const fa = fakeAgent();
    current = fa.query;
    fa.script.push([{ structured: { display: [], cuts: [{ from: 10, to: 12, reason: "hesitacao", note: "é…", confident: true }], summary: "", suggestions: [] } }]);
    fa.script.push([{ structured: { display: [], cuts: [{ from: 1500, to: 1501, reason: "erro", note: "", confident: false }], summary: "", suggestions: [] } }]);
    ev2.length = 0;
    const r = await call<JobSummary>("POST", "/api/transcripts/bruto/analyze", {});
    expect((await waitFor(r.json.id)).status).toBe("done");
    expect(fa.calls).toHaveLength(2);
    const mine = () => ev2.filter((e): e is Extract<ServerEvent, { type: "transcript" }> => e.type === "transcript" && e.assetId === "bruto");
    for (let i = 0; i < 100 && !mine().some((e) => !e.partial); i++) await new Promise((res) => setTimeout(res, 20));
    const partials = mine().filter((e) => e.partial);
    expect(partials).toHaveLength(1);
    expect(partials[0].partial).toEqual({
      assetId: "bruto",
      chunksDone: 1,
      chunksTotal: 2,
      cuts: [{ id: "c1", reason: "hesitacao", from: 10, to: 12, start: 5, end: 6.4, note: "é…", enabled: true }],
    });
    // Then the stored result, as before.
    expect(mine().indexOf(partials[0])).toBeLessThan(mine().findIndex((e) => !e.partial));
    const b = (await call<TranscriptBundle>("GET", "/api/transcripts/bruto")).json;
    expect(b.analysis?.cuts.map((c) => [c.from, c.to])).toEqual([
      [10, 12],
      [1500, 1501],
    ]);
  });

  it("a partial event is only forwarded: no speech re-index, no project snapshot until the result is stored", async () => {
    const n = 1600;
    const long: TranscriptBundle = {
      transcript: {
        assetId: "bruto",
        language: "por",
        duration: n * 0.5,
        model: SCRIBE_MODEL,
        createdAt: "2026-12-02T00:00:00.000Z",
        words: Array.from({ length: n }, (_, id) => ({ id, text: `q${id}`, start: id * 0.5, end: id * 0.5 + 0.4, type: "word" as const })),
      },
      analysis: null,
    };
    await mkdir(path.dirname(cacheFile("bruto")), { recursive: true });
    await writeFile(cacheFile("bruto"), JSON.stringify(long), "utf8");
    const fa = fakeAgent();
    fa.script.push([{ structured: { display: [], cuts: [{ from: 20, to: 21, reason: "hesitacao", note: "", confident: true }], summary: "", suggestions: [] } }]);
    fa.script.push([{ structured: { display: [], cuts: [], summary: "", suggestions: [] } }]);
    // The second chunk waits until the test lets it go, so the partial is the last event for a while.
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    let calls = 0;
    current = (params, h) => {
      calls++;
      if (calls === 1) return fa.query(params, h);
      return (async function* () {
        await gate;
        yield* fa.query(params, h);
      })() as ReturnType<AgentQuery>;
    };
    ev2.length = 0;
    const r = await call<JobSummary>("POST", "/api/transcripts/bruto/analyze", {});
    const isMine = (e: ServerEvent): e is Extract<ServerEvent, { type: "transcript" }> => e.type === "transcript" && e.assetId === "bruto";
    const speechSnapshots = () => ev2.filter((e) => e.type === "project" && (e as { reason?: string }).reason === "speech");
    for (let i = 0; i < 400 && !ev2.some((e) => isMine(e) && e.partial); i++) await new Promise((res) => setTimeout(res, 25));
    expect(ev2.filter((e) => isMine(e) && e.partial)).toHaveLength(1);
    // Long enough for a re-index and a broadcast to arrive, had they been started.
    await new Promise((res) => setTimeout(res, 400));
    expect(speechSnapshots()).toHaveLength(0);
    release();
    expect((await waitFor(r.json.id)).status).toBe("done");
    // The stored result still re-indexes the speech and sends the snapshot.
    for (let i = 0; i < 200 && !speechSnapshots().length; i++) await new Promise((res) => setTimeout(res, 25));
    expect(speechSnapshots().length).toBeGreaterThan(0);
    expect(ev2.findIndex((e) => isMine(e) && !e.partial)).toBeLessThan(ev2.indexOf(speechSnapshots()[0]));
  });

  it("DELETE /api/transcripts/:assetId/job stops the analysis: the transcript stays, analysis null, no analysisError", async () => {
    let started = 0;
    let aborted = false;
    current = (params) => {
      started++;
      const signal = (params.options as Options).abortController!.signal;
      return (async function* () {
        yield { type: "system", subtype: "init", session_id: "s" } as never;
        await new Promise<void>((res) => (signal.aborted ? res() : signal.addEventListener("abort", () => res(), { once: true })));
        aborted = true;
        throw new Error("aborted by the test");
      })();
    };
    const r = await call<JobSummary>("POST", "/api/transcripts/broll", { force: true });
    expect(r.status).toBe(202);
    for (let i = 0; i < 400 && !started; i++) await new Promise((res) => setTimeout(res, 25));
    expect(started).toBe(1);
    const del = await call<{ canceled: boolean }>("DELETE", "/api/transcripts/broll/job");
    expect(del.status).toBe(200);
    expect(del.json).toEqual({ canceled: true });
    expect((await waitFor(r.json.id)).status).toBe("canceled");
    expect(aborted).toBe(true);
    const b = await call<TranscriptBundle>("GET", "/api/transcripts/broll");
    expect(b.status).toBe(200);
    expect(b.json.transcript.words).toHaveLength(6);
    expect(b.json.analysis).toBeNull();
    expect(b.json.analysisError).toBeUndefined();
    expect(started).toBe(1);
    // Nothing runs any more; an unknown file is a 404.
    expect((await call<{ canceled: boolean }>("DELETE", "/api/transcripts/broll/job")).json).toEqual({ canceled: false });
    expect((await call("DELETE", "/api/transcripts/nope/job")).status).toBe(404);
  });

  it("a start right after a stop gets a new job while the stopped one winds down; the stopped pass's late answer is not stored", async () => {
    // The first pass ignores the stop until the test lets it go, then answers anyway (a slow agent).
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const stopped = fakeAgent();
    stopped.script.push([{ structured: { ...ANSWER, summary: "late answer of the stopped pass" } }]);
    const fresh = fakeAgent();
    fresh.script.push([{ structured: { ...ANSWER, summary: "answer of the new pass" } }]);
    let calls = 0;
    current = (params, h) => {
      calls++;
      if (calls === 1)
        return (async function* () {
          await gate;
          yield* stopped.query(params, h);
        })() as ReturnType<AgentQuery>;
      return fresh.query(params, h);
    };
    const first = await call<JobSummary>("POST", "/api/transcripts/broll", { force: true });
    expect(first.status).toBe(202);
    for (let i = 0; i < 400 && !calls; i++) await new Promise((res) => setTimeout(res, 25));
    expect(calls).toBe(1);
    expect((await call<{ canceled: boolean }>("DELETE", "/api/transcripts/broll/job")).json).toEqual({ canceled: true });
    // Still winding down on the server, but no longer the file's job: a new start is a new job.
    expect((await call<JobSummary>("GET", `/api/jobs/${first.json.id}`)).json.status).toBe("running");
    const second = await call<JobSummary>("POST", "/api/transcripts/broll", {});
    expect(second.status).toBe(202);
    expect(second.json.id).not.toBe(first.json.id);
    expect((await waitFor(second.json.id)).status).toBe("done");
    expect((await call<TranscriptBundle>("GET", "/api/transcripts/broll")).json.analysis?.summary).toBe("answer of the new pass");
    release();
    expect((await waitFor(first.json.id)).status).toBe("canceled");
    expect((await call<TranscriptBundle>("GET", "/api/transcripts/broll")).json.analysis?.summary).toBe("answer of the new pass");
    // Nothing runs any more.
    expect((await call<{ canceled: boolean }>("DELETE", "/api/transcripts/broll/job")).json).toEqual({ canceled: false });
  });

  it("two files transcribed together: their AI passes run one after the other, so the second one gets the first one's suggestions (6.2)", async () => {
    // The first pass to ask waits until the test lets it go; the other must not ask meanwhile.
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const fa = fakeAgent();
    fa.script.push([{ structured: { ...ANSWER, suggestions: [sug("text", "Made by the first pass")] } }]);
    fa.script.push([{ structured: { ...ANSWER, suggestions: [sug("cuts", "Made by the second pass")] } }]);
    const prompts: string[] = [];
    current = (params, h) => {
      prompts.push(String(params.prompt));
      if (prompts.length === 1)
        return (async function* () {
          await gate;
          yield* fa.query(params, h);
        })() as ReturnType<AgentQuery>;
      return fa.query(params, h);
    };
    const [a, b] = await Promise.all([call<JobSummary>("POST", "/api/transcripts/broll", { force: true }), call<JobSummary>("POST", "/api/transcripts/bruto", { force: true })]);
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    for (let i = 0; i < 400 && !prompts.length; i++) await new Promise((res) => setTimeout(res, 25));
    expect(prompts).toHaveLength(1);
    // Both transcriptions are done; the second pass waits in line for the first.
    for (let i = 0; i < 400 && (await call<JobSummary>("GET", `/api/jobs/${b.json.id}`)).json.progress < 0.6; i++) await new Promise((res) => setTimeout(res, 25));
    for (let i = 0; i < 400 && (await call<JobSummary>("GET", `/api/jobs/${a.json.id}`)).json.progress < 0.6; i++) await new Promise((res) => setTimeout(res, 25));
    await new Promise((res) => setTimeout(res, 300));
    expect(prompts).toHaveLength(1);
    release();
    expect((await waitFor(a.json.id)).status).toBe("done");
    expect((await waitFor(b.json.id)).status).toBe("done");
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toContain("Made by the first pass");
    expect(prompts[1]).toContain("text · Made by the first pass");
  });

  it("a pass waiting in line for another one stops at once when it is canceled", async () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const fa = fakeAgent();
    fa.script.push([{ structured: ANSWER }]);
    let calls = 0;
    current = (params, h) => {
      calls++;
      return (async function* () {
        await gate;
        yield* fa.query(params, h);
      })() as ReturnType<AgentQuery>;
    };
    const a = await call<JobSummary>("POST", "/api/transcripts/broll", { force: true });
    for (let i = 0; i < 400 && !calls; i++) await new Promise((res) => setTimeout(res, 25));
    const b = await call<JobSummary>("POST", "/api/transcripts/bruto", { force: true });
    for (let i = 0; i < 400 && (await call<JobSummary>("GET", `/api/jobs/${b.json.id}`)).json.progress < 0.6; i++) await new Promise((res) => setTimeout(res, 25));
    expect((await call<{ canceled: boolean }>("DELETE", "/api/transcripts/bruto/job")).json).toEqual({ canceled: true });
    expect((await waitFor(b.json.id)).status).toBe("canceled");
    expect(calls).toBe(1);
    release();
    expect((await waitFor(a.json.id)).status).toBe("done");
    expect(calls).toBe(1);
  });
});

describe("key failover", () => {
  const fakeSettings = async (keys: string[]) => {
    const s = await new UserSettings(path.join(dir, "failover", `${keys.join("-")}.json`)).load();
    for (const k of s.elevenLabsKeys) await s.removeElevenLabsKey(k.id);
    for (const k of keys) await s.addElevenLabsKey(k);
    return s;
  };

  it("a server error is retried once with the same key, then the next key is used", async () => {
    const s = await fakeSettings(["a", "b"]);
    const seen: string[] = [];
    const out = await withKeyFailover(s, async (k) => {
      seen.push(k.key);
      if (k.key === "a") throw new ElevenLabsError("a ElevenLabs está com problemas (HTTP 503)", 503, false);
      return "ok";
    });
    expect(out).toBe("ok");
    expect(seen).toEqual(["a", "a", "b"]);
    expect(s.elevenLabsKeys[0].lastError).toContain("503");
    expect(s.elevenLabsKeys[1].lastUsedAt).toBeGreaterThan(0);
  });

  it("all keys failing: one message with every reason; a bad request is not retried", async () => {
    const s = await fakeSettings(["x", "y"]);
    await expect(withKeyFailover(s, async () => Promise.reject(new ElevenLabsError("chave inválida", 401, true)))).rejects.toThrow(/No ElevenLabs key worked.*chave inválida.*chave inválida/);
    let n = 0;
    await expect(
      withKeyFailover(s, async () => {
        n++;
        throw new ElevenLabsError("a ElevenLabs recusou o pedido (HTTP 400)", 400, false);
      }),
    ).rejects.toThrow(/HTTP 400/);
    expect(n).toBe(1);
  });

  it("testing a key during an outage reports it without marking the key", async () => {
    serverErrors = 1;
    const [, good] = settings.elevenLabsKeys;
    const r = await api<{ error: string }>("POST", `/api/settings/elevenlabs-keys/${good.id}/test`);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("HTTP 503");
    expect(settings.elevenLabsKeys[1].lastError).toBeUndefined();
    serverErrors = 0;
  });
});

describe("analysis of long transcripts", () => {
  it("chunks overlap and their cores cover every word once", () => {
    const cs = chunksOf(3200, 1500, 120);
    expect(cs.map((c) => [c.lo, c.hi])).toEqual([
      [0, 1499],
      [1380, 2879],
      [2760, 3199],
    ]);
    let next = 0;
    for (const c of cs) {
      expect(c.coreLo).toBe(next);
      next = c.coreHi + 1;
    }
    expect(next).toBe(3200);
    expect(chunksOf(10)).toEqual([{ lo: 0, hi: 9, coreLo: 0, coreHi: 9 }]);
  });

  it("asks Claude once per chunk and merges display and cuts (cuts across a boundary are joined)", async () => {
    const n = 3200;
    const tt: Transcript = {
      assetId: "x",
      language: "por",
      duration: n * 0.5,
      model: SCRIBE_MODEL,
      createdAt: "",
      words: Array.from({ length: n }, (_, id) => ({ id, text: `p${id}`, start: id * 0.5, end: id * 0.5 + 0.4, type: "word" as const })),
    };
    const fa = fakeAgent();
    fa.script.push([{ structured: { display: [{ id: 0, text: "P0" }, { id: 1450, text: "A" }], cuts: [{ from: 10, to: 12, reason: "hesitacao", note: "é…", confident: true }, { from: 1430, to: 1445, reason: "repeticao", note: "repetiu", confident: true }], summary: "um" } }]);
    fa.script.push([{ structured: { display: [{ id: 1400, text: "ignorado" }, { id: 1450, text: "B" }], cuts: [{ from: 1400, to: 1435, reason: "repeticao", note: "fora do núcleo", confident: true }, { from: 1442, to: 1460, reason: "repeticao", note: "continua", confident: false }], summary: "dois" } }]);
    fa.script.push([{ structured: { display: [{ id: 3199, text: "fim." }], cuts: [], summary: "três" } }]);
    const progress: number[] = [];
    const a = await analyzeTranscript(tt, { query: fa.query, model: "m", effort: "low", cwd: dir }, { onProgress: (f) => progress.push(f) });
    expect(fa.calls).toHaveLength(3);
    expect(fa.calls[1].prompt).toContain("chunk 2 of 3");
    expect(fa.calls[1].prompt).toContain("1380 690.00-690.40 p1380");
    expect(fa.calls[1].prompt).not.toContain("\n1379 ");
    expect(a.display).toEqual({ 0: "P0", 1450: "B", 3199: "fim." });
    expect(a.cuts.map((c) => [c.id, c.from, c.to, c.enabled])).toEqual([
      ["c1", 10, 12, true],
      ["c2", 1430, 1460, false],
    ]);
    expect(a.cuts[1].note).toBe("repetiu; continua");
    expect(a.summary).toBe("um dois três");
    expect(a.model).toBe("m");
    expect(progress.at(-1)).toBe(1);
  });

  it("suggestions of several chunks: joined in order, repeated titles dropped (case and accents ignored), at most 8, ids g1…; earlier ones are sent and not repeated", async () => {
    const n = 3200;
    const tt: Transcript = {
      assetId: "x",
      language: "por",
      duration: n * 0.5,
      model: SCRIBE_MODEL,
      createdAt: "",
      words: Array.from({ length: n }, (_, id) => ({ id, text: `p${id}`, start: id * 0.5, end: id * 0.5 + 0.4, type: "word" as const })),
    };
    const sug = (step: string, title: string) => ({ step, title, prompt: `Faça: ${title}` });
    const fa = fakeAgent();
    fa.script.push([{ structured: { display: [], cuts: [{ from: 10, to: 12, reason: "hesitacao", note: "é…", confident: true }], summary: "", suggestions: [sug("text", "Corrigir 'Cris Cut' para 'ChrisCut' (4 vezes)"), sug("cuts", "9 pausas longas: o Leve já resolve"), sug("sources", "Já sugerido antes")] } }]);
    fa.script.push([{ structured: { display: [], cuts: [{ from: 1500, to: 1501, reason: "erro", note: "", confident: true }], summary: "", suggestions: [sug("text", "corrigir 'cris cut' para 'chriscut' (4 VEZES)"), sug("captions", "Fala rápida: 3 palavras por linha"), sug("cuts", "Tosse no minuto 12"), sug("sources", "  ")] } }]);
    fa.script.push([{ structured: { display: [], cuts: [], summary: "", suggestions: [sug("captions", "FALA RÁPIDA: 3 palavras por linha"), sug("text", "Nome da UFCAT"), sug("text", "Número escrito errado"), sug("cuts", "Repetição no fim"), sug("sources", "Começo fraco"), sug("captions", "Caixa preta lê melhor"), sug("cuts", "Uma a mais que não cabe")] } }]);
    const partials: AnalysisPartial[] = [];
    const earlier = [{ step: "sources" as const, title: "Ja sugerido antes" }];
    const a = await analyzeTranscript(tt, { query: fa.query, model: "m", effort: "low", cwd: dir }, { earlier, onPartial: (p) => partials.push(p) });
    expect(fa.calls).toHaveLength(3);
    for (const c of fa.calls) {
      expect(c.prompt).toContain("Suggestions already made for the other files of this project (do not repeat, only add):\nsources · Ja sugerido antes\n");
      expect(c.prompt).toContain("Interface language (for the notes, the summary and the suggestions' title and prompt): English.");
    }
    expect(a.suggestions?.map((s) => [s.id, s.step, s.title])).toEqual([
      ["g1", "text", "Corrigir 'Cris Cut' para 'ChrisCut' (4 vezes)"],
      ["g2", "cuts", "9 pausas longas: o Leve já resolve"],
      ["g3", "captions", "Fala rápida: 3 palavras por linha"],
      ["g4", "cuts", "Tosse no minuto 12"],
      ["g5", "text", "Nome da UFCAT"],
      ["g6", "text", "Número escrito errado"],
      ["g7", "cuts", "Repetição no fim"],
      ["g8", "sources", "Começo fraco"],
    ]);
    expect(a.suggestions?.[0].prompt).toBe("Faça: Corrigir 'Cris Cut' para 'ChrisCut' (4 vezes)");
    // The cuts found so far, after each chunk but the last.
    expect(partials.map((p) => [p.chunksDone, p.chunksTotal, p.cuts.map((c) => [c.from, c.to, c.reason])])).toEqual([
      [1, 3, [[10, 12, "hesitacao"]]],
      [2, 3, [[10, 12, "hesitacao"], [1500, 1501, "erro"]]],
    ]);
  });

  it("a long title is shortened to 60 characters; an answer without suggestions gives an empty list; one chunk sends no partial", async () => {
    const tt2: Transcript = { assetId: "x", language: "", duration: 1, model: "", createdAt: "", words: [{ id: 0, text: "oi", start: 0, end: 0.5, type: "word" }] };
    const fa = fakeAgent();
    fa.script.push([{ structured: { display: [], cuts: [], summary: "", suggestions: [{ step: "text", title: "x".repeat(80), prompt: "p" }] } }]);
    fa.script.push([{ structured: { display: [], cuts: [], summary: "" } }]);
    const partials: AnalysisPartial[] = [];
    const a = await analyzeTranscript(tt2, { query: fa.query, model: "m", effort: "low", cwd: dir }, { onPartial: (p) => partials.push(p) });
    expect(a.suggestions?.[0].title).toBe("x".repeat(59) + "…");
    expect(Array.from(a.suggestions![0].title)).toHaveLength(60);
    expect(partials).toEqual([]);
    expect(fa.calls[0].prompt).not.toContain("Suggestions already made");
    const b = await analyzeTranscript(tt2, { query: fa.query, model: "m", effort: "low", cwd: dir });
    expect(b.suggestions).toEqual([]);
  });

  it("an aborted signal stops before asking", async () => {
    const tt2: Transcript = { assetId: "x", language: "", duration: 1, model: "", createdAt: "", words: [{ id: 0, text: "oi", start: 0, end: 0.5, type: "word" }] };
    const fa = fakeAgent();
    const ac = new AbortController();
    ac.abort();
    await expect(analyzeTranscript(tt2, { query: fa.query, model: "m", effort: "low", cwd: dir }, { signal: ac.signal })).rejects.toThrow();
    expect(fa.calls).toHaveLength(0);
  });

  it("the prompt asks for the suggestions per step in English, with title and prompt in the interface language", () => {
    expect(SYSTEM_PROMPT).toContain("4. SUGGESTIONS for the steps of the editor's guided journey");
    expect(SYSTEM_PROMPT).toContain('"sources"');
    expect(SYSTEM_PROMPT).toContain("title: at most 60 characters, in the interface language");
    expect(SYSTEM_PROMPT).toContain("prompt: the full request the assistant will receive");
    expect(SYSTEM_PROMPT).toContain("Never suggest something already in that list");
    expect(SYSTEM_PROMPT).toContain("note: a short sentence, in the interface language");
  });

  it("not signed in: a clear message", async () => {
    const fa = fakeAgent();
    const failing: typeof fa.query = (p, h) => {
      void fa.query(p, h);
      return (async function* () {
        yield { type: "result", subtype: "error_during_execution", errors: ["Invalid API key · Please run /login"], session_id: "s" } as never;
      })();
    };
    const tt2: Transcript = { assetId: "x", language: "", duration: 1, model: "", createdAt: "", words: [{ id: 0, text: "oi", start: 0, end: 0.5, type: "word" }] };
    await expect(analyzeTranscript(tt2, { query: failing, model: "m", effort: "low", cwd: dir })).rejects.toThrow(/Settings/);
  });
});
