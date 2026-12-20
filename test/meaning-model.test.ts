/**
 * The speech meaning model (src/server/meaning-model.ts): two files (the
 * tokenizer, then the model) downloaded one after the other with the shared
 * downloader (progress, pause and resume with Range, SHA-256 check, removal),
 * its states, CHRIS_MEANING, the HTTP routes on the setup server and on the
 * editor's server, and the first-run setup's "download the meaning model"
 * choice (off by default). Everything comes from a FAKE model server with
 * small fake files: never the real ones.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { makeSample } from "../examples/make-sample.js";
import { t } from "../src/i18n/index.js";
import { MEANING_MODEL, MeaningModel, meaningModelFor, type MeaningModelSpec } from "../src/server/meaning-model.js";
import { startServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { startSetupServer } from "../src/server/setup-server.js";
import type { MeaningModelStatus, SettingsView } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

const FILES: Record<string, Buffer> = {
  "/tok/sentencepiece.bpe.model": randomBytes(8 * 1024),
  "/onnx/model_quantized.onnx": randomBytes(192 * 1024),
};
const TOTAL = Object.values(FILES).reduce((n, b) => n + b.length, 0);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * A fake model server: Range requests, and slow under /slow so a download can be paused: there the
 * first request of the model file (no Range) stops halfway and waits to be paused, so the pause
 * always comes in time however busy the machine; the resume (with a Range) goes to the end.
 */
const requests: { url: string; range?: string }[] = [];
let modelSrv: http.Server;
let modelUrl = "";
function startModelServer(): Promise<void> {
  modelSrv = http.createServer((req, res) => {
    const slow = req.url?.startsWith("/slow");
    const name = (req.url ?? "").replace(/^\/slow/, "");
    const file = FILES[name];
    requests.push({ url: name, range: req.headers.range });
    if (!file) return void res.writeHead(404).end();
    const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? "");
    const from = m ? Number(m[1]) : 0;
    if (from >= file.length) return void res.writeHead(416).end();
    const body = file.subarray(from);
    res.writeHead(m ? 206 : 200, {
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      ...(m ? { "content-range": `bytes ${from}-${file.length - 1}/${file.length}` } : {}),
    });
    const hold = slow && name.includes("model_quantized");
    const chunk = hold ? 4096 : 32 * 1024;
    let at = 0;
    const tick = () => {
      if (res.destroyed) return;
      if (at >= body.length) return void res.end();
      if (hold && !m && at >= file.length / 2) return void setTimeout(tick, 25);
      res.write(body.subarray(at, at + chunk));
      at += chunk;
      setTimeout(tick, hold ? 25 : 5);
    };
    tick();
  });
  return new Promise((r) => modelSrv.listen(0, "127.0.0.1", () => ((modelUrl = `http://127.0.0.1:${(modelSrv.address() as AddressInfo).port}`), r())));
}
const TOK = "/tok/sentencepiece.bpe.model";
const MODEL = "/onnx/model_quantized.onnx";
const spec = (o: { slow?: boolean; badModel?: boolean } = {}): MeaningModelSpec => ({
  name: "gte_test",
  files: [
    { part: "tokenizer", name: "sentencepiece.bpe.model", url: `${modelUrl}${o.slow ? "/slow" : ""}${TOK}`, size: FILES[TOK].length, sha256: sha(FILES[TOK]) },
    { part: "model", name: "model_quantized.onnx", url: `${modelUrl}${o.slow ? "/slow" : ""}${MODEL}`, size: FILES[MODEL].length, sha256: o.badModel ? "0".repeat(64) : sha(FILES[MODEL]) },
  ],
});
/** Plain fetch: the fake server is on localhost (no proxy). */
const localFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => fetch(url, init);
/** No CHRIS_MEANING from the developer's machine. */
const noOverride = () => null;

const until = async (fn: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 600; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out: ${what}`);
};
const call = async <T,>(base: string, method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, json: (text ? JSON.parse(text) : undefined) as T };
};

let dir: string;
beforeAll(async () => {
  dir = await freshDir("meaning-model");
  await startModelServer();
});
afterAll(() => {
  modelSrv?.close();
});

describe("the meaning model spec", () => {
  it("is gte-multilingual-base int8 and the XLM-RoBERTa tokenizer, each pinned at a commit with its size and SHA-256", () => {
    expect(MEANING_MODEL).toEqual({
      name: "gte-multilingual-base",
      files: [
        {
          part: "tokenizer",
          name: "sentencepiece.bpe.model",
          url: "https://huggingface.co/FacebookAI/xlm-roberta-base/resolve/e73636d4f797dec63c3081bb6ed5c7b0bb3f2089/sentencepiece.bpe.model",
          size: 5069051,
          sha256: "cfc8146abe2a0488e9e2a0c56de7952f7c11ab059eca145a0a727afce0db2865",
        },
        {
          part: "model",
          name: "model_quantized.onnx",
          url: "https://huggingface.co/onnx-community/gte-multilingual-base/resolve/2edbf5e672aab465f9ed4c154a8b61791c082c69/onnx/model_quantized.onnx",
          size: 340318797,
          sha256: "ab2bd164ebd8ca9003dc49a981b611e849b5d326f504c8873ba76e07fa6c0082",
        },
      ],
    });
    // About 345 MB in all.
    expect(Math.round(MEANING_MODEL.files.reduce((n, f) => n + f.size, 0) / 1e6)).toBe(345);
  });
});

describe("the model download", () => {
  it("downloads the two files in turn, pauses, keeps what it has and resumes with a Range request", async () => {
    const d = path.join(dir, "resume");
    const m = new MeaningModel({ dir: d, spec: spec({ slow: true }), fetch: localFetch, override: noOverride });
    expect(m.status()).toEqual({ model: "gte_test", state: "missing", installed: false, size: TOTAL });
    expect(m.files()).toBeNull();
    let changes = 0;
    m.onChange(() => changes++);
    requests.length = 0;
    const run = m.download();
    expect(m.status().state).toBe("downloading");
    const small = FILES[TOK].length;
    await until(() => (m.status().downloading?.received ?? 0) > small + 20_000, "the model file's first bytes");
    await m.cancel();
    await run;
    const paused = m.status();
    expect(paused.state).toBe("paused");
    expect(paused.partial).toBeGreaterThan(small + 20_000);
    expect((await readdir(d)).sort()).toEqual(["model_quantized.onnx.part", "sentencepiece.bpe.model"]);
    await m.download();
    expect(requests.map((r) => [r.url, r.range])).toEqual([
      [TOK, undefined],
      [MODEL, undefined],
      [MODEL, `bytes=${paused.partial! - small}-`],
    ]);
    expect(changes).toBeGreaterThan(3);
    expect(m.status()).toEqual({ model: "gte_test", state: "ready", installed: true, size: TOTAL });
    expect(m.files()).toEqual({ tokenizer: path.join(d, "sentencepiece.bpe.model"), model: path.join(d, "model_quantized.onnx") });
    for (const [url, body] of Object.entries(FILES)) expect(sha(await readFile(path.join(d, path.basename(url))))).toBe(sha(body));
    await m.remove();
    expect(await readdir(d)).toEqual([]);
    expect(m.status().state).toBe("missing");
  });

  it("refuses a file whose SHA-256 does not match and keeps the good one", async () => {
    const d = path.join(dir, "bad");
    const m = new MeaningModel({ dir: d, spec: spec({ badModel: true }), fetch: localFetch, override: noOverride });
    await m.download();
    expect(m.status()).toMatchObject({ state: "error", installed: false, error: t("meaning.badChecksum") });
    expect(await readdir(d)).toEqual(["sentencepiece.bpe.model"]);
    const ok = new MeaningModel({ dir: d, spec: spec(), fetch: localFetch, override: noOverride });
    requests.length = 0;
    await ok.download();
    expect(requests.map((r) => r.url)).toEqual([MODEL]);
    expect(ok.status().state).toBe("ready");
  });

  it("reports a server error, and stops there", async () => {
    const seen: string[] = [];
    const m = new MeaningModel({ dir: path.join(dir, "err"), spec: spec(), fetch: async (url) => (seen.push(url), new Response("no", { status: 503 })), override: noOverride });
    await m.download();
    expect(m.status()).toMatchObject({ state: "error", error: t("meaning.downloadFailed", { status: 503 }) });
    expect(seen).toHaveLength(1);
  });

  it("uses a CHRIS_MEANING folder with the two files instead of a download, and never removes it", async () => {
    const own = path.join(dir, "own");
    await mkdir(own, { recursive: true });
    for (const [url, body] of Object.entries(FILES)) await writeFile(path.join(own, path.basename(url)), body);
    const prev = process.env.CHRIS_MEANING;
    process.env.CHRIS_MEANING = own;
    try {
      const m = new MeaningModel({ dir: path.join(dir, "env"), spec: spec(), fetch: localFetch });
      expect(m.files()).toEqual({ tokenizer: path.join(own, "sentencepiece.bpe.model"), model: path.join(own, "model_quantized.onnx") });
      requests.length = 0;
      await m.download();
      expect(requests).toEqual([]);
      await m.remove();
      expect((await readdir(own)).sort()).toEqual(["model_quantized.onnx", "sentencepiece.bpe.model"]);
      process.env.CHRIS_MEANING = path.join(dir, "missing");
      expect(m.files()).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.CHRIS_MEANING;
      else process.env.CHRIS_MEANING = prev;
    }
  });

  it("one instance per folder in the process, unless the download is replaced; real downloads are off in tests", async () => {
    const d = path.join(dir, "shared");
    const a = meaningModelFor({ dir: d });
    expect(meaningModelFor({ dir: path.join(d, ".") })).toBe(a);
    expect(meaningModelFor({ dir: d, fetch: localFetch })).not.toBe(a);
    expect(process.env.CHRISCUT_MODEL_DOWNLOADS).toBe("off");
    const m = new MeaningModel({ dir: path.join(dir, "off"), override: noOverride });
    await m.download();
    expect(m.status().error).toContain("CHRISCUT_MODEL_DOWNLOADS");
  });
});

describe("the first-run setup and its routes", () => {
  async function setup(name: string, o: { slow?: boolean } = {}) {
    const root = path.join(dir, name);
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    const no = { override: () => null, fetch: async () => new Response("no", { status: 503 }) };
    const srv = await startSetupServer({
      settings,
      agents: { dir: path.join(root, "agentes"), searchSystem: false, env: {}, home: path.join(root, "home") },
      agentAuthStatus: async () => ({ loggedIn: false }),
      reframeModel: no,
      footageModel: no,
      meaningModel: { spec: spec(o), fetch: localFetch, override: noOverride },
    });
    return { root, settings, srv, modelDir: path.join(root, "settings", "meaning") };
  }
  const status = async (base: string) => (await call<MeaningModelStatus>(base, "GET", "/api/settings/meaning-model")).json;

  it("download, pause and remove through the routes", async () => {
    const { srv, modelDir } = await setup("routes", { slow: true });
    try {
      expect(await status(srv.url)).toEqual({ model: "gte_test", state: "missing", installed: false, size: TOTAL });
      const start = await call<MeaningModelStatus>(srv.url, "POST", "/api/settings/meaning-model/download");
      expect(start.status).toBe(202);
      await until(async () => ((await status(srv.url)).downloading?.received ?? 0) > FILES[TOK].length + 8000, "progress");
      const paused = await call<MeaningModelStatus>(srv.url, "DELETE", "/api/settings/meaning-model/download");
      expect(paused.json.state).toBe("paused");
      await call(srv.url, "POST", "/api/settings/meaning-model/download");
      await until(async () => (await status(srv.url)).state === "ready", "ready");
      expect((await readdir(modelDir)).sort()).toEqual(["model_quantized.onnx", "sentencepiece.bpe.model"]);
      const removed = await call<MeaningModelStatus>(srv.url, "DELETE", "/api/settings/meaning-model");
      expect(removed.json.state).toBe("missing");
      expect(await readdir(modelDir)).toEqual([]);
    } finally {
      await srv.close();
    }
  });

  it("is offered, not pre-ticked: finishing the setup downloads it only when the choice was turned on", async () => {
    const { srv, settings, modelDir } = await setup("onb");
    try {
      const view = await call<SettingsView>(srv.url, "GET", "/api/settings");
      expect(view.json.downloadMeaningModel).toBe(false);
      requests.length = 0;
      await call(srv.url, "PUT", "/api/settings", { onboarded: true });
      await new Promise((r) => setTimeout(r, 150));
      expect(requests).toEqual([]);
      const on = await call<SettingsView>(srv.url, "PUT", "/api/settings", { downloadMeaningModel: true });
      expect(on.json.downloadMeaningModel).toBe(true);
      expect(settings.value.downloadMeaningModel).toBe(true);
      await call(srv.url, "PUT", "/api/settings", { onboarded: true });
      await until(async () => (await status(srv.url)).state === "ready", "downloaded after the setup");
      expect(existsSync(path.join(modelDir, "model_quantized.onnx"))).toBe(true);
      expect(requests).toHaveLength(2);
    } finally {
      await srv.close();
    }
  });

  it("the editor's server has the same routes", async () => {
    const root = path.join(dir, "editor");
    const file = await makeSample(path.join(root, "proj"), { long: false });
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    const srv = await startServer({ projectFile: file, port: 0, log: false, settings, renderHyperframes: false, meaningModel: { spec: spec(), fetch: localFetch, override: noOverride } });
    try {
      expect((await status(srv.url)).state).toBe("missing");
      expect((await call(srv.url, "POST", "/api/settings/meaning-model/download")).status).toBe(202);
      await until(async () => (await status(srv.url)).state === "ready", "ready");
      expect(existsSync(path.join(root, "settings", "meaning", "model_quantized.onnx"))).toBe(true);
    } finally {
      await srv.close();
    }
  });
});
