/**
 * The footage search's model (src/server/footage-model.ts): three files
 * downloaded one after the other with the shared downloader (progress, pause
 * and resume with Range, SHA-256 check, removal), its states, CHRIS_SIGLIP,
 * the HTTP routes on the setup server and on the editor's server, and the
 * first-run setup's "download the footage search model" choice (off by
 * default). Everything comes from a FAKE model server with small fake files:
 * never the real ones.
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
import { FOOTAGE_MODEL, FootageModel, footageModelFor, type FootageModelSpec } from "../src/server/footage-model.js";
import { startServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { startSetupServer } from "../src/server/setup-server.js";
import type { FootageModelStatus, SettingsView } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

const FILES: Record<string, Buffer> = {
  "/tokenizer.model": randomBytes(8 * 1024),
  "/onnx/vision_model_fp16.onnx": randomBytes(96 * 1024),
  "/onnx/text_model_fp16.onnx": randomBytes(192 * 1024),
};
const TOTAL = Object.values(FILES).reduce((n, b) => n + b.length, 0);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * A fake model server: Range requests, and slow under /slow so a download can be paused: there the
 * first request of the text tower (no Range) stops halfway and waits to be paused, so the pause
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
    const hold = slow && name.includes("text_model");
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
const spec = (o: { slow?: boolean; badText?: boolean } = {}): FootageModelSpec => ({
  name: "siglip_test",
  base: `${modelUrl}${o.slow ? "/slow" : ""}/`,
  files: [
    { part: "tokenizer", path: "tokenizer.model", size: FILES["/tokenizer.model"].length, sha256: sha(FILES["/tokenizer.model"]) },
    { part: "vision", path: "onnx/vision_model_fp16.onnx", size: FILES["/onnx/vision_model_fp16.onnx"].length, sha256: sha(FILES["/onnx/vision_model_fp16.onnx"]) },
    { part: "text", path: "onnx/text_model_fp16.onnx", size: FILES["/onnx/text_model_fp16.onnx"].length, sha256: o.badText ? "0".repeat(64) : sha(FILES["/onnx/text_model_fp16.onnx"]) },
  ],
});
/** Plain fetch: the fake server is on localhost (no proxy). */
const localFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => fetch(url, init);
/** No CHRIS_SIGLIP from the developer's machine. */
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
  dir = await freshDir("footage-model");
  await startModelServer();
});
afterAll(() => {
  modelSrv?.close();
});

describe("the footage model spec", () => {
  it("is SigLIP 2 base patch16-256 fp16 from a pinned commit of the public repository, each file with its size and SHA-256", () => {
    expect(FOOTAGE_MODEL.name).toBe("siglip2-base-patch16-256");
    expect(FOOTAGE_MODEL.base).toBe("https://huggingface.co/onnx-community/siglip2-base-patch16-256-ONNX/resolve/d1114256522a37ffa257a0a58017348ab0058db2/");
    expect(FOOTAGE_MODEL.files).toEqual([
      { part: "tokenizer", path: "tokenizer.model", size: 4241003, sha256: "61a7b147390c64585d6c3543dd6fc636906c9af3865a5548f27f31aee1d4c8e2" },
      { part: "vision", path: "onnx/vision_model_fp16.onnx", size: 186131676, sha256: "fe9ad8020a6d3d98d394c9be8f07064066135fc2f87ec11692de0b677c0ac4db" },
      { part: "text", path: "onnx/text_model_fp16.onnx", size: 564862230, sha256: "80954edffdc689599e5d5bc6a1738380bc9e8139a18e5c8892485f248b6b4890" },
    ]);
    // About 750 MB in all.
    expect(Math.round(FOOTAGE_MODEL.files.reduce((n, f) => n + f.size, 0) / 1e6)).toBe(755);
  });
});

describe("the model download", () => {
  it("downloads the three files in turn, pauses, keeps what it has and resumes with a Range request", async () => {
    const d = path.join(dir, "resume");
    const m = new FootageModel({ dir: d, spec: spec({ slow: true }), fetch: localFetch, override: noOverride });
    expect(m.status()).toEqual({ model: "siglip_test", state: "missing", installed: false, size: TOTAL });
    expect(m.files()).toBeNull();
    expect(m.ready).toBe(false);
    let changes = 0;
    m.onChange(() => changes++);
    requests.length = 0;
    const run = m.download();
    expect(m.status().state).toBe("downloading");
    // The two small files are whole and the text tower is on its way (it holds at half).
    const small = FILES["/tokenizer.model"].length + FILES["/onnx/vision_model_fp16.onnx"].length;
    await until(() => (m.status().downloading?.received ?? 0) > small + 20_000, "the third file's first bytes");
    expect(m.status().downloading?.total).toBe(TOTAL);
    expect(m.files()).toBeNull();
    await m.cancel();
    await run;
    const paused = m.status();
    expect(paused.state).toBe("paused");
    expect(paused.downloading).toBeUndefined();
    expect(paused.error).toBeUndefined();
    expect(paused.partial).toBeGreaterThan(small + 20_000);
    expect(paused.installed).toBe(false);
    expect((await readdir(d)).sort()).toEqual(["text_model_fp16.onnx.part", "tokenizer.model", "vision_model_fp16.onnx"]);
    await m.download();
    // Only the unfinished file is asked again, from where it stopped.
    expect(requests.map((r) => [r.url, r.range])).toEqual([
      ["/tokenizer.model", undefined],
      ["/onnx/vision_model_fp16.onnx", undefined],
      ["/onnx/text_model_fp16.onnx", undefined],
      ["/onnx/text_model_fp16.onnx", `bytes=${paused.partial! - small}-`],
    ]);
    expect(changes).toBeGreaterThan(4);
    expect(m.status()).toEqual({ model: "siglip_test", state: "ready", installed: true, size: TOTAL });
    expect(m.files()).toEqual({ tokenizer: path.join(d, "tokenizer.model"), vision: path.join(d, "vision_model_fp16.onnx"), text: path.join(d, "text_model_fp16.onnx") });
    for (const [url, body] of Object.entries(FILES)) expect(sha(await readFile(path.join(d, path.basename(url))))).toBe(sha(body));
    // Downloading again does nothing.
    requests.length = 0;
    await m.download();
    expect(requests).toEqual([]);
    // Removing also removes a part.
    await writeFile(path.join(d, "text_model_fp16.onnx.part"), "x");
    await m.remove();
    expect(await readdir(d)).toEqual([]);
    expect(m.status()).toEqual({ model: "siglip_test", state: "missing", installed: false, size: TOTAL });
  });

  it("refuses a file whose SHA-256 does not match, removes it, and keeps the good ones for the next try", async () => {
    const d = path.join(dir, "bad");
    const m = new FootageModel({ dir: d, spec: spec({ badText: true }), fetch: localFetch, override: noOverride });
    await m.download();
    const st = m.status();
    expect(st.state).toBe("error");
    expect(st.installed).toBe(false);
    expect(st.error).toBe(t("footage.badChecksum"));
    expect((await readdir(d)).sort()).toEqual(["tokenizer.model", "vision_model_fp16.onnx"]);
    expect(m.files()).toBeNull();
    // A new download (the right checksum) asks only for the missing file and clears the error.
    const ok = new FootageModel({ dir: d, spec: spec(), fetch: localFetch, override: noOverride });
    expect(ok.status().state).toBe("paused");
    requests.length = 0;
    await ok.download();
    expect(requests.map((r) => r.url)).toEqual(["/onnx/text_model_fp16.onnx"]);
    expect(ok.status()).toEqual({ model: "siglip_test", state: "ready", installed: true, size: TOTAL });
  });

  it("reports a server error, and stops there", async () => {
    const seen: string[] = [];
    const m = new FootageModel({
      dir: path.join(dir, "err"),
      spec: spec(),
      fetch: async (url) => {
        seen.push(url);
        return new Response("no", { status: 503 });
      },
      override: noOverride,
    });
    await m.download();
    expect(m.status()).toMatchObject({ state: "error", error: t("footage.downloadFailed", { status: 503 }) });
    expect(seen).toHaveLength(1);
  });

  it("uses a CHRIS_SIGLIP folder with the three files instead of a download, and never removes it", async () => {
    const own = path.join(dir, "own");
    await mkdir(own, { recursive: true });
    for (const [url, body] of Object.entries(FILES)) await writeFile(path.join(own, path.basename(url)), body);
    const prev = process.env.CHRIS_SIGLIP;
    process.env.CHRIS_SIGLIP = own;
    try {
      const m = new FootageModel({ dir: path.join(dir, "env"), spec: spec(), fetch: localFetch });
      expect(m.files()).toEqual({ tokenizer: path.join(own, "tokenizer.model"), vision: path.join(own, "vision_model_fp16.onnx"), text: path.join(own, "text_model_fp16.onnx") });
      expect(m.status()).toEqual({ model: "siglip_test", state: "ready", installed: true, size: TOTAL });
      requests.length = 0;
      await m.download();
      expect(requests).toEqual([]);
      await m.remove();
      expect((await readdir(own)).sort()).toEqual(["text_model_fp16.onnx", "tokenizer.model", "vision_model_fp16.onnx"]);
      // A folder that lacks one of the files, or does not exist: as if it were not set.
      const partial = path.join(dir, "own-partial");
      await mkdir(partial, { recursive: true });
      await writeFile(path.join(partial, "tokenizer.model"), "x");
      process.env.CHRIS_SIGLIP = partial;
      expect(m.files()).toBeNull();
      expect(m.status().state).toBe("missing");
      process.env.CHRIS_SIGLIP = path.join(dir, "missing");
      expect(m.files()).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.CHRIS_SIGLIP;
      else process.env.CHRIS_SIGLIP = prev;
    }
  });

  it("one instance per folder in the process, unless the download is replaced", () => {
    const d = path.join(dir, "shared");
    const a = footageModelFor({ dir: d });
    expect(footageModelFor({ dir: path.join(d, ".") })).toBe(a);
    expect(footageModelFor({ dir: d, fetch: localFetch })).not.toBe(a);
  });

  it("real downloads are off in the test suite", async () => {
    expect(process.env.CHRISCUT_MODEL_DOWNLOADS).toBe("off");
    const m = new FootageModel({ dir: path.join(dir, "off"), override: noOverride });
    await m.download();
    expect(m.status().state).toBe("error");
    expect(m.status().error).toContain("CHRISCUT_MODEL_DOWNLOADS");
  });
});

describe("the first-run setup and its routes", () => {
  async function setup(name: string, o: { slow?: boolean } = {}) {
    const root = path.join(dir, name);
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    const srv = await startSetupServer({
      settings,
      agents: { dir: path.join(root, "agentes"), searchSystem: false, env: {}, home: path.join(root, "home") },
      agentAuthStatus: async () => ({ loggedIn: false }),
      // The auto reframe model's download also starts when the setup ends: it must never reach the network either.
      reframeModel: { override: () => null, fetch: async () => new Response("no", { status: 503 }) },
      footageModel: { spec: spec(o), fetch: localFetch, override: noOverride },
    });
    return { root, settings, srv, modelDir: path.join(root, "settings", "footage") };
  }
  const status = async (base: string) => (await call<FootageModelStatus>(base, "GET", "/api/settings/footage-model")).json;

  it("download, pause and remove through the routes", async () => {
    const { srv, modelDir } = await setup("routes", { slow: true });
    try {
      expect(await status(srv.url)).toEqual({ model: "siglip_test", state: "missing", installed: false, size: TOTAL });
      const start = await call<FootageModelStatus>(srv.url, "POST", "/api/settings/footage-model/download");
      expect(start.status).toBe(202);
      expect(start.json.state).toBe("downloading");
      const small = FILES["/tokenizer.model"].length + FILES["/onnx/vision_model_fp16.onnx"].length;
      await until(async () => ((await status(srv.url)).downloading?.received ?? 0) > small + 8000, "progress");
      const paused = await call<FootageModelStatus>(srv.url, "DELETE", "/api/settings/footage-model/download");
      expect(paused.json.state).toBe("paused");
      expect(paused.json.partial).toBeGreaterThan(small);
      await call(srv.url, "POST", "/api/settings/footage-model/download");
      await until(async () => (await status(srv.url)).state === "ready", "ready");
      expect((await readdir(modelDir)).sort()).toEqual(["text_model_fp16.onnx", "tokenizer.model", "vision_model_fp16.onnx"]);
      const removed = await call<FootageModelStatus>(srv.url, "DELETE", "/api/settings/footage-model");
      expect(removed.json).toEqual({ model: "siglip_test", state: "missing", installed: false, size: TOTAL });
      expect(await readdir(modelDir)).toEqual([]);
    } finally {
      await srv.close();
    }
  });

  it("is offered, not pre-ticked: finishing the setup downloads nothing unless the choice was turned on", async () => {
    const { srv, settings, root, modelDir } = await setup("onb");
    try {
      const view = await call<SettingsView>(srv.url, "GET", "/api/settings");
      expect(view.json.downloadFootageModel).toBe(false);
      expect(view.json.footageIndexAuto).toBe(true);
      requests.length = 0;
      await call(srv.url, "PUT", "/api/settings", { onboarded: true });
      await new Promise((r) => setTimeout(r, 150));
      expect(requests).toEqual([]);
      expect((await status(srv.url)).state).toBe("missing");
      // Turned on: saved, and it starts when the setup is finished.
      const on = await call<SettingsView>(srv.url, "PUT", "/api/settings", { downloadFootageModel: true, footageIndexAuto: false });
      expect(on.json.downloadFootageModel).toBe(true);
      expect(on.json.footageIndexAuto).toBe(false);
      expect(settings.value.downloadFootageModel).toBe(true);
      expect(JSON.parse(await readFile(path.join(root, "settings", "settings.json"), "utf8"))).toMatchObject({ downloadFootageModel: true, footageIndexAuto: false });
      expect(requests).toEqual([]);
      await call(srv.url, "PUT", "/api/settings", { onboarded: true });
      await until(async () => (await status(srv.url)).state === "ready", "downloaded after the setup");
      expect(existsSync(path.join(modelDir, "text_model_fp16.onnx"))).toBe(true);
      expect(requests).toHaveLength(3);
    } finally {
      await srv.close();
    }
  });

  it("the editor's server has the same routes", async () => {
    const root = path.join(dir, "editor");
    const file = await makeSample(path.join(root, "proj"), { long: false });
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    const srv = await startServer({ projectFile: file, port: 0, log: false, settings, renderHyperframes: false, footageModel: { spec: spec(), fetch: localFetch, override: noOverride } });
    try {
      expect(await status(srv.url)).toEqual({ model: "siglip_test", state: "missing", installed: false, size: TOTAL });
      expect((await call(srv.url, "POST", "/api/settings/footage-model/download")).status).toBe(202);
      await until(async () => (await status(srv.url)).state === "ready", "ready");
      expect(existsSync(path.join(root, "settings", "footage", "vision_model_fp16.onnx"))).toBe(true);
    } finally {
      await srv.close();
    }
  });
});
