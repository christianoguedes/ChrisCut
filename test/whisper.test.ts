/**
 * Local transcription (whisper.cpp) on the server: the engines endpoint, the
 * model download in Settings (progress, pause and resume with Range,
 * checksum, removal) from a FAKE model server, the default engine setting,
 * and a transcribe job with engine "local" through a FAKE whisper-cli
 * (test/fake-whisper.mjs: real ffmpeg audio, JSON with word timings). Never
 * downloads the real model nor runs the real whisper.cpp.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeSample } from "../examples/make-sample.js";
import type { TranscriptBundle } from "../src/core/transcript.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { JobSummary, SettingsView, TranscribeEngines, WhisperModelStatus } from "../src/server/types.js";
import { WhisperModel, whisperLanguage, whisperWords, type WhisperModelSpec } from "../src/server/whisper.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const FAKE_WHISPER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-whisper.mjs");
const MODEL = randomBytes(256 * 1024);
const SHA1 = createHash("sha1").update(MODEL).digest("hex");

/**
 * A fake model server: Range requests, and slow on /slow so a download can be paused: there the
 * first request (no Range) stops halfway and waits to be paused, so the pause always comes in
 * time however busy the machine; the resume (with a Range) goes to the end.
 */
const ranges: (string | undefined)[] = [];
let modelSrv: http.Server;
let modelUrl = "";
function startModelServer(): Promise<void> {
  modelSrv = http.createServer((req, res) => {
    const slow = req.url?.startsWith("/slow");
    ranges.push(req.headers.range);
    const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? "");
    const from = m ? Number(m[1]) : 0;
    if (from >= MODEL.length) {
      res.writeHead(416).end();
      return;
    }
    const body = MODEL.subarray(from);
    res.writeHead(m ? 206 : 200, {
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      ...(m ? { "content-range": `bytes ${from}-${MODEL.length - 1}/${MODEL.length}` } : {}),
    });
    const chunk = slow ? 4096 : 32 * 1024;
    let at = 0;
    const tick = () => {
      if (res.destroyed) return;
      if (at >= body.length) return void res.end();
      if (slow && !m && at >= MODEL.length / 2) return void setTimeout(tick, 25);
      res.write(body.subarray(at, at + chunk));
      at += chunk;
      setTimeout(tick, slow ? 25 : 15);
    };
    tick();
  });
  return new Promise((r) => modelSrv.listen(0, "127.0.0.1", () => ((modelUrl = `http://127.0.0.1:${(modelSrv.address() as AddressInfo).port}`), r())));
}
const spec = (over: Partial<WhisperModelSpec> = {}): WhisperModelSpec => ({ name: "test-q5_0", file: "ggml-test.bin", url: `${modelUrl}/model.bin`, sha1: SHA1, size: MODEL.length, ...over });
/** Plain fetch: the fake server is on localhost (no proxy). */
const localFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => fetch(url, init);

const agent = fakeAgent();
const ANSWER = { display: [], cuts: [], summary: "" };
let srv: RunningServer;
let dir: string;
let modelDir: string;
let log: string;

const api = async <T,>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, json: (text ? JSON.parse(text) : undefined) as T };
};
/**
 * Waits for a state, by the clock: a job here starts ffmpeg and then the (fake) whisper-cli, two
 * processes that take a second alone and took more than ten with every test file of the suite
 * running beside them on four cores. `what` says where it was when the time ran out.
 */
const until = async (fn: () => Promise<boolean>, what: string | (() => string)) => {
  const end = Date.now() + 45_000;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out: ${typeof what === "string" ? what : what()}`);
};
async function waitJob(id: string): Promise<JobSummary> {
  let j!: JobSummary;
  await until(
    async () => {
      j = (await api<JobSummary>("GET", `/api/jobs/${id}`)).json;
      return j.status === "done" || j.status === "error" || j.status === "canceled";
    },
    () => `job ${j?.type} still ${j?.status} at ${Math.round((j?.progress ?? 0) * 100)} %${j?.stage ? ` (${j.stage})` : ""}`,
  );
  return j;
}
const whisperCalls = async (): Promise<string[][]> =>
  existsSync(log)
    ? (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string[])
    : [];

beforeAll(async () => {
  dir = await freshDir("whisper");
  await startModelServer();
  modelDir = path.join(dir, "models");
  log = path.join(dir, "whisper-log.jsonl");
  process.env.CHRIS_WHISPER = FAKE_WHISPER;
  process.env.FAKE_WHISPER_LOG = log;
  const file = await makeSample(path.join(dir, "proj"), { long: false });
  const settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: file, port: 0, log: false, settings, agentQuery: agent.query, whisper: { dir: modelDir, spec: spec(), fetch: localFetch } });
});

afterAll(async () => {
  await srv?.close();
  modelSrv?.close();
  delete process.env.CHRIS_WHISPER;
  delete process.env.FAKE_WHISPER_LOG;
});

describe("the local model in Settings", () => {
  it("GET /api/transcribe/engines says what can transcribe now", async () => {
    const r = await api<TranscribeEngines>("GET", "/api/transcribe/engines");
    expect(r.json).toEqual({ elevenlabs: false, local: false, default: "elevenlabs", localModel: false, localBinary: true });
    const st = (await api<WhisperModelStatus>("GET", "/api/settings/whisper")).json;
    expect(st).toEqual({ model: "test-q5_0", installed: false, size: MODEL.length, binary: true });
    // Without the model the local engine is refused with a clear message.
    const job = await api<{ error: string }>("POST", "/api/transcripts/bruto", { engine: "local" });
    expect(job.status).toBe(400);
    expect(job.json.error).toBe(t("whisper.noModel"));
  });

  it("downloads the model with progress, checks it and makes the local engine available", async () => {
    const seen: WhisperModelStatus[] = [];
    const r = await api<WhisperModelStatus>("POST", "/api/settings/whisper/download");
    expect(r.status).toBe(202);
    expect(r.json.downloading).toBeTruthy();
    await until(async () => {
      const st = (await api<WhisperModelStatus>("GET", "/api/settings/whisper")).json;
      seen.push(st);
      return st.installed;
    }, "download");
    const mid = seen.filter((s) => s.downloading && s.downloading.received > 0 && s.downloading.received < MODEL.length);
    expect(mid.length).toBeGreaterThan(0);
    expect(mid[0].downloading!.total).toBe(MODEL.length);
    const done = seen[seen.length - 1];
    expect(done).toEqual({ model: "test-q5_0", installed: true, size: MODEL.length, binary: true });
    expect(createHash("sha1").update(await readFile(path.join(modelDir, "ggml-test.bin"))).digest("hex")).toBe(SHA1);
    expect(await readdir(modelDir)).toEqual(["ggml-test.bin"]);
    const e = (await api<TranscribeEngines>("GET", "/api/transcribe/engines")).json;
    expect(e).toMatchObject({ local: true, localModel: true, localBinary: true, elevenlabs: false });
  });

  it("stores the default engine", async () => {
    const v = await api<SettingsView>("PUT", "/api/settings", { transcribeEngine: "local" });
    expect(v.json.transcribeEngine).toBe("local");
    expect((await api<TranscribeEngines>("GET", "/api/transcribe/engines")).json.default).toBe("local");
    expect((await api<SettingsView>("PUT", "/api/settings", { transcribeEngine: "nope" })).json.transcribeEngine).toBe("local");
  });
});

describe("a transcription with the local engine", () => {
  it("extracts a 16 kHz WAV, runs whisper-cli with word timings and stores the words", async () => {
    agent.script.push([{ text: "", structured: ANSWER }]);
    const r = await api<JobSummary>("POST", "/api/transcripts/bruto", { engine: "local" });
    expect(r.status).toBe(202);
    const job = await waitJob(r.json.id);
    expect(job.status).toBe("done");
    const [args] = await whisperCalls();
    const arg = (n: string) => args[args.indexOf(n) + 1];
    expect(arg("-m")).toBe(path.join(modelDir, "ggml-test.bin"));
    expect(arg("-l")).toBe("auto");
    expect(arg("--max-len")).toBe("1");
    expect(args).toContain("--split-on-word");
    expect(args).toContain("--output-json-full");
    expect(args).toContain("--print-progress");
    expect(arg("-f")).toMatch(/\.wav$/);

    const b = (await api<TranscriptBundle>("GET", "/api/transcripts/bruto")).json;
    expect(b.transcript).toMatchObject({ assetId: "bruto", language: "pt", engine: "local", model: "whisper-test-q5_0" });
    expect(b.transcript.contentKey).toBeTruthy();
    expect(b.transcript.words.map((w) => [w.id, w.text, w.type])).toEqual([
      [0, "olá,", "word"],
      [1, "pessoal", "word"],
      [2, "[Música]", "event"],
      [3, "tudo", "word"],
      [4, "bem", "word"],
    ]);
    // Times in seconds, in order, inside the 4 s video.
    const w = b.transcript.words;
    for (let i = 0; i < w.length; i++) {
      expect(w[i].end).toBeGreaterThan(w[i].start);
      if (i) expect(w[i].start).toBeGreaterThanOrEqual(w[i - 1].start);
    }
    expect(w[w.length - 1].end).toBeLessThanOrEqual(4.1);
    // The temporary audio and JSON are gone.
    const leftovers = (await readdir(path.join(dir, "proj", ".chris-cache"), { recursive: true })).filter((f) => /whisper\.(wav|json)$/.test(String(f)));
    expect(leftovers).toEqual([]);
  });

  it("reuses the cached transcript of the same engine; another engine transcribes again", async () => {
    agent.script.push([{ text: "", structured: ANSWER }]);
    const before = (await whisperCalls()).length;
    const again = await api<JobSummary>("POST", "/api/transcripts/bruto", { engine: "local" });
    expect((await waitJob(again.json.id)).status).toBe("done");
    expect((await whisperCalls()).length).toBe(before);
    // ElevenLabs asked for explicitly: not the local transcript, and there is no key.
    const eleven = await api<{ error: string }>("POST", "/api/transcripts/bruto", { engine: "elevenlabs" });
    expect(eleven.status).toBe(400);
    expect(eleven.json.error).toBe(t("eleven.noKey"));
  });

  it("passes the chosen language and reports progress in the job", async () => {
    agent.script.push([{ text: "", structured: ANSWER }]);
    process.env.FAKE_WHISPER_DELAY = "150";
    try {
      const r = await api<JobSummary>("POST", "/api/transcripts/bruto", { engine: "local", force: true, language: "pt-BR" });
      let stage: JobSummary | undefined;
      await until(async () => {
        const j = (await api<JobSummary>("GET", `/api/jobs/${r.json.id}`)).json;
        if (j.stage === t("transcribeSrv.stageLocal") && j.progress > 0.1) stage = j;
        return !!stage || j.status === "done";
      }, "local stage");
      expect(stage?.progress).toBeLessThanOrEqual(0.6);
      expect((await waitJob(r.json.id)).status).toBe("done");
    } finally {
      delete process.env.FAKE_WHISPER_DELAY;
    }
    const calls = await whisperCalls();
    const args = calls[calls.length - 1];
    expect(args[args.indexOf("-l") + 1]).toBe("pt");
  });

  it("can be cancelled while whisper-cli runs", async () => {
    process.env.FAKE_WHISPER_DELAY = "400";
    try {
      const r = await api<JobSummary>("POST", "/api/transcripts/bruto", { engine: "local", force: true });
      await until(async () => (await api<JobSummary>("GET", `/api/jobs/${r.json.id}`)).json.stage === t("transcribeSrv.stageLocal"), "local stage");
      await api("POST", `/api/jobs/${r.json.id}/cancel`);
      expect((await waitJob(r.json.id)).status).toBe("canceled");
    } finally {
      delete process.env.FAKE_WHISPER_DELAY;
    }
  });

  it("a failing whisper-cli fails the job with its reason", async () => {
    process.env.FAKE_WHISPER_FAIL = "1";
    try {
      const r = await api<JobSummary>("POST", "/api/transcripts/bruto", { engine: "local", force: true });
      const job = await waitJob(r.json.id);
      expect(job.status).toBe("error");
      expect(job.error).toContain(t("whisper.failed", { message: "" }).trim());
      expect(job.error).toContain("failed to encode");
    } finally {
      delete process.env.FAKE_WHISPER_FAIL;
    }
  });

  it("without whisper-cli the local engine is not available", async () => {
    process.env.CHRIS_WHISPER = path.join(dir, "no-such-whisper-cli");
    try {
      expect((await api<TranscribeEngines>("GET", "/api/transcribe/engines")).json).toMatchObject({ local: false, localModel: true, localBinary: false });
      const r = await api<{ error: string }>("POST", "/api/transcripts/bruto", { engine: "local", force: true });
      expect(r.status).toBe(400);
      expect(r.json.error).toBe(t("whisper.noBinary"));
    } finally {
      process.env.CHRIS_WHISPER = FAKE_WHISPER;
    }
  });

  it("removing the model makes the engine unavailable again", async () => {
    const st = (await api<WhisperModelStatus>("DELETE", "/api/settings/whisper")).json;
    expect(st.installed).toBe(false);
    expect(existsSync(path.join(modelDir, "ggml-test.bin"))).toBe(false);
    expect((await api<TranscribeEngines>("GET", "/api/transcribe/engines")).json).toMatchObject({ local: false, localModel: false });
  });
});

describe("the model download", () => {
  it("pauses, keeps the part and resumes it with a Range request", async () => {
    const d = path.join(dir, "resume");
    const m = new WhisperModel({ dir: d, spec: spec({ url: `${modelUrl}/slow/model.bin` }), fetch: localFetch });
    ranges.length = 0;
    const run = m.download();
    await until(async () => (m.status().downloading?.received ?? 0) > 20_000, "first bytes");
    await m.cancel();
    await run;
    const paused = m.status();
    expect(paused.downloading).toBeUndefined();
    expect(paused.error).toBeUndefined();
    expect(paused.partial).toBeGreaterThan(20_000);
    expect(paused.installed).toBe(false);
    await m.download();
    expect(ranges).toEqual([undefined, `bytes=${paused.partial}-`]);
    expect(m.status().installed).toBe(true);
    expect(createHash("sha1").update(await readFile(path.join(d, "ggml-test.bin"))).digest("hex")).toBe(SHA1);
    // Removing also removes a part.
    await writeFile(path.join(d, "ggml-test.bin.part"), "x");
    await m.remove();
    expect(await readdir(d)).toEqual([]);
  });

  it("refuses a file whose checksum does not match", async () => {
    const d = path.join(dir, "bad");
    const m = new WhisperModel({ dir: d, spec: spec({ sha1: "0".repeat(40) }), fetch: localFetch });
    await m.download();
    const st = m.status();
    expect(st.installed).toBe(false);
    expect(st.error).toBe(t("whisper.badChecksum"));
    expect(existsSync(path.join(d, "ggml-test.bin.part"))).toBe(false);
    await rm(d, { recursive: true, force: true });
  });

  it("reports a server error", async () => {
    const m = new WhisperModel({ dir: path.join(dir, "err"), spec: spec(), fetch: async () => new Response("no", { status: 503 }) });
    await m.download();
    expect(m.status().error).toBe(t("whisper.downloadFailed", { status: 503 }));
  });
});

describe("whisper.cpp's JSON", () => {
  it("becomes transcript words", () => {
    const seg = (text: string, from: number, to: number) => ({ text, offsets: { from, to } });
    const words = whisperWords({
      transcription: [seg("", 0, 0), seg(" [BLANK_AUDIO]", 0, 500), seg(" Olá", 500, 800), seg("!", 800, 850), seg(" bom dia", 1000, 1600), seg(" (risos)", 1700, 2000), seg(" [_TT_150]", 2000, 2000)],
    });
    expect(words.map((w) => [w.id, w.text, w.start, w.end, w.type])).toEqual([
      [0, "Olá!", 0.5, 0.85, "word"],
      [1, "bom", 1, 1.3, "word"],
      [2, "dia", 1.3, 1.6, "word"],
      [3, "(risos)", 1.7, 2, "event"],
    ]);
    // The model writes no full stop; where its own segments end shows only as a timestamp token after the word.
    const tok = (text: string, from: number, to: number, end = false) => ({ text, offsets: { from, to }, tokens: [{ text }, ...(end ? [{ text: "[_TT_100]" }] : [])] });
    const said = whisperWords({
      transcription: [
        { text: "", offsets: { from: 0, to: 0 }, tokens: [{ text: "[_BEG_]" }] },
        tok(" aqui", 0, 200),
        tok(" em", 200, 300),
        tok(" casa", 300, 500, true),
        tok(" Mas", 500, 700),
        tok(" a", 700, 800),
        tok(" Tia", 800, 900),
        tok(" Jane", 900, 1100, true),
        // A segment cut in the middle of a sentence: no capital after it, no full stop.
        tok(" disse", 1100, 1300),
        tok(" gente", 1300, 1500),
        tok("!", 1500, 1550, true),
        tok(" Tchau", 1600, 1900, true),
      ],
    });
    expect(said.map((w) => w.text).join(" ")).toBe("aqui em casa. Mas a Tia Jane disse gente! Tchau.");
    expect(said.map((w) => w.id)).toEqual(said.map((_, i) => i));
    expect(whisperLanguage("pt-br")).toBe("pt");
    expect(whisperLanguage("por")).toBe("pt");
    expect(whisperLanguage(undefined)).toBeUndefined();
  });
});
