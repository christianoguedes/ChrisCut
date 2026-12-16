/**
 * The auto reframe's detector model (YOLOX-s), downloaded on demand: the
 * shared downloader (progress, pause and resume with Range, SHA-256 check,
 * removal), CHRIS_YOLOX, the HTTP routes on the setup server and on the
 * editor's server, and the first-run setup's "download the reframe model"
 * choice. Everything comes from a FAKE model server with a small fake model:
 * never the real one.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { makeSample } from "../examples/make-sample.js";
import { t } from "../src/i18n/index.js";
import type { ModelSpec } from "../src/server/model-download.js";
import { REFRAME_MODEL, ReframeModel, reframeModelFor } from "../src/server/reframe-model.js";
import { startServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { startSetupServer } from "../src/server/setup-server.js";
import type { ReframeModelStatus, SettingsView } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

const MODEL = randomBytes(192 * 1024);
const SHA256 = createHash("sha256").update(MODEL).digest("hex");
const SHA1 = createHash("sha1").update(MODEL).digest("hex");

/**
 * A fake model server: Range requests, and slow on /slow so a download can be paused: there the
 * first request (no Range) stops halfway and waits to be paused, so the pause always comes in
 * time however busy the machine; the resume (with a Range) goes to the end.
 */
const requests: { url: string; range?: string }[] = [];
let modelSrv: http.Server;
let modelUrl = "";
function startModelServer(): Promise<void> {
  modelSrv = http.createServer((req, res) => {
    const slow = req.url?.startsWith("/slow");
    requests.push({ url: req.url ?? "", range: req.headers.range });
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
      setTimeout(tick, slow ? 25 : 10);
    };
    tick();
  });
  return new Promise((r) => modelSrv.listen(0, "127.0.0.1", () => ((modelUrl = `http://127.0.0.1:${(modelSrv.address() as AddressInfo).port}`), r())));
}
const spec = (over: Partial<ModelSpec> = {}): ModelSpec => ({ name: "yolox_test", file: "yolox_test.onnx", url: `${modelUrl}/yolox.onnx`, sha256: SHA256, size: MODEL.length, ...over });
/** Plain fetch: the fake server is on localhost (no proxy). */
const localFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => fetch(url, init);
/** No CHRIS_YOLOX from the developer's machine. */
const noOverride = () => null;

const until = async (fn: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 400; i++) {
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
  dir = await freshDir("reframe-model");
  await startModelServer();
});
afterAll(() => {
  modelSrv?.close();
});

describe("the reframe model spec", () => {
  it("is YOLOX-s from the official release, checked by SHA-256", () => {
    expect(REFRAME_MODEL).toMatchObject({ name: "yolox_s", file: "yolox_s.onnx", size: 35858002, sha256: "c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063" });
    expect(REFRAME_MODEL.url).toBe("https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.onnx");
  });
});

describe("the model download", () => {
  it("reports progress, pauses, keeps the part and resumes it with a Range request", async () => {
    const d = path.join(dir, "resume");
    const m = new ReframeModel({ dir: d, spec: spec({ url: `${modelUrl}/slow/yolox.onnx` }), fetch: localFetch, override: noOverride });
    expect(m.status()).toEqual({ model: "yolox_test", installed: false, size: MODEL.length });
    expect(m.file()).toBeNull();
    let changes = 0;
    m.onChange(() => changes++);
    requests.length = 0;
    const run = m.download();
    await until(() => (m.status().downloading?.received ?? 0) > 20_000, "first bytes");
    expect(m.status().downloading?.total).toBe(MODEL.length);
    await m.cancel();
    await run;
    const paused = m.status();
    expect(paused.downloading).toBeUndefined();
    expect(paused.error).toBeUndefined();
    expect(paused.partial).toBeGreaterThan(20_000);
    expect(paused.installed).toBe(false);
    await m.download();
    expect(requests.map((r) => r.range)).toEqual([undefined, `bytes=${paused.partial}-`]);
    expect(changes).toBeGreaterThan(2);
    const st = m.status();
    expect(st).toEqual({ model: "yolox_test", installed: true, size: MODEL.length });
    expect(m.file()).toBe(path.join(d, "yolox_test.onnx"));
    expect(createHash("sha256").update(await readFile(path.join(d, "yolox_test.onnx"))).digest("hex")).toBe(SHA256);
    // Downloading again does nothing.
    requests.length = 0;
    await m.download();
    expect(requests).toEqual([]);
    // Removing also removes a part.
    await writeFile(path.join(d, "yolox_test.onnx.part"), "x");
    await m.remove();
    expect(await readdir(d)).toEqual([]);
    expect(m.status().installed).toBe(false);
  });

  it("starts again when the part is already whole (416)", async () => {
    const d = path.join(dir, "whole");
    const m = new ReframeModel({ dir: d, spec: spec(), fetch: localFetch, override: noOverride });
    await m.download();
    const { rename } = await import("node:fs/promises");
    await rename(path.join(d, "yolox_test.onnx"), path.join(d, "yolox_test.onnx.part"));
    requests.length = 0;
    await m.download();
    expect(requests.map((r) => r.range)).toEqual([`bytes=${MODEL.length}-`, undefined]);
    expect(m.status().installed).toBe(true);
  });

  it("refuses a file whose SHA-256 does not match, and removes it", async () => {
    const d = path.join(dir, "bad");
    const m = new ReframeModel({ dir: d, spec: spec({ sha256: "0".repeat(64) }), fetch: localFetch, override: noOverride });
    await m.download();
    const st = m.status();
    expect(st.installed).toBe(false);
    expect(st.error).toBe(t("reframe.badChecksum"));
    expect(st.partial).toBeUndefined();
    expect(existsSync(path.join(d, "yolox_test.onnx.part"))).toBe(false);
    expect(existsSync(path.join(d, "yolox_test.onnx"))).toBe(false);
    // A new download clears the error.
    const ok = new ReframeModel({ dir: d, spec: spec(), fetch: localFetch, override: noOverride });
    await ok.download();
    expect(ok.status().error).toBeUndefined();
    expect(ok.status().installed).toBe(true);
  });

  it("checks SHA-1 and SHA-256 when both are given", async () => {
    const good = new ReframeModel({ dir: path.join(dir, "both"), spec: spec({ sha1: SHA1 }), fetch: localFetch, override: noOverride });
    await good.download();
    expect(good.status().installed).toBe(true);
    const bad = new ReframeModel({ dir: path.join(dir, "both-bad"), spec: spec({ sha1: "0".repeat(40) }), fetch: localFetch, override: noOverride });
    await bad.download();
    expect(bad.status()).toMatchObject({ installed: false, error: t("reframe.badChecksum") });
  });

  it("reports a server error", async () => {
    const m = new ReframeModel({ dir: path.join(dir, "err"), spec: spec(), fetch: async () => new Response("no", { status: 503 }), override: noOverride });
    await m.download();
    expect(m.status().error).toBe(t("reframe.downloadFailed", { status: 503 }));
  });

  it("uses CHRIS_YOLOX instead of a download, and never removes it", async () => {
    const own = path.join(dir, "own-yolox.onnx");
    await writeFile(own, MODEL);
    const prev = process.env.CHRIS_YOLOX;
    process.env.CHRIS_YOLOX = own;
    try {
      const m = new ReframeModel({ dir: path.join(dir, "env"), spec: spec(), fetch: localFetch });
      expect(m.file()).toBe(own);
      expect(m.status()).toEqual({ model: "yolox_test", installed: true, size: MODEL.length });
      requests.length = 0;
      await m.download();
      expect(requests).toEqual([]);
      await m.remove();
      expect(existsSync(own)).toBe(true);
      // A path that does not exist: as if it were not set.
      process.env.CHRIS_YOLOX = path.join(dir, "missing.onnx");
      expect(m.file()).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.CHRIS_YOLOX;
      else process.env.CHRIS_YOLOX = prev;
    }
  });

  it("one instance per folder in the process, unless the download is replaced", () => {
    const d = path.join(dir, "shared");
    const a = reframeModelFor({ dir: d });
    expect(reframeModelFor({ dir: path.join(d, ".") })).toBe(a);
    expect(reframeModelFor({ dir: d, fetch: localFetch })).not.toBe(a);
  });

  it("real downloads are off in the test suite", async () => {
    expect(process.env.CHRISCUT_MODEL_DOWNLOADS).toBe("off");
    const m = new ReframeModel({ dir: path.join(dir, "off"), override: noOverride });
    await m.download();
    expect(m.status().error).toContain("CHRISCUT_MODEL_DOWNLOADS");
    expect(m.status().installed).toBe(false);
  });
});

describe("the first-run setup and its routes", () => {
  async function setup(name: string, model: Partial<ModelSpec> = {}) {
    const root = path.join(dir, name);
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    const srv = await startSetupServer({
      settings,
      agents: { dir: path.join(root, "agentes"), searchSystem: false, env: {}, home: path.join(root, "home") },
      agentAuthStatus: async () => ({ loggedIn: false }),
      reframeModel: { spec: spec(model), fetch: localFetch, override: noOverride },
    });
    return { root, settings, srv, modelFile: path.join(root, "settings", "reframe", "yolox_test.onnx") };
  }

  it("download, cancel and remove through the routes", async () => {
    const { srv, modelFile } = await setup("routes", { url: `${modelUrl}/slow/yolox.onnx` });
    try {
      const st = await call<ReframeModelStatus>(srv.url, "GET", "/api/settings/reframe-model");
      expect(st.json).toEqual({ model: "yolox_test", installed: false, size: MODEL.length });
      const start = await call<ReframeModelStatus>(srv.url, "POST", "/api/settings/reframe-model/download");
      expect(start.status).toBe(202);
      expect(start.json.downloading).toBeDefined();
      await until(async () => ((await call<ReframeModelStatus>(srv.url, "GET", "/api/settings/reframe-model")).json.downloading?.received ?? 0) > 8000, "progress");
      const paused = await call<ReframeModelStatus>(srv.url, "DELETE", "/api/settings/reframe-model/download");
      expect(paused.json.downloading).toBeUndefined();
      expect(paused.json.partial).toBeGreaterThan(0);
      await call(srv.url, "POST", "/api/settings/reframe-model/download");
      await until(async () => (await call<ReframeModelStatus>(srv.url, "GET", "/api/settings/reframe-model")).json.installed, "installed");
      expect(existsSync(modelFile)).toBe(true);
      const removed = await call<ReframeModelStatus>(srv.url, "DELETE", "/api/settings/reframe-model");
      expect(removed.json).toEqual({ model: "yolox_test", installed: false, size: MODEL.length });
      expect(existsSync(modelFile)).toBe(false);
    } finally {
      await srv.close();
    }
  });

  it("finishing the setup with the choice on (the default) starts the download", async () => {
    const { srv, settings, modelFile } = await setup("onb-on");
    try {
      const view = await call<SettingsView>(srv.url, "GET", "/api/settings");
      expect(view.json.downloadReframeModel).toBe(true);
      requests.length = 0;
      // Saving other things does not start it.
      await call(srv.url, "PUT", "/api/settings", { proxySize: 480 });
      expect(requests).toEqual([]);
      const done = await call<SettingsView>(srv.url, "PUT", "/api/settings", { onboarded: true });
      expect(done.status).toBe(200);
      expect(settings.value.onboarded).toBe(true);
      await until(async () => (await call<ReframeModelStatus>(srv.url, "GET", "/api/settings/reframe-model")).json.installed, "downloaded after the setup");
      expect(existsSync(modelFile)).toBe(true);
      expect(requests.length).toBe(1);
    } finally {
      await srv.close();
    }
  });

  it("with the choice off, finishing the setup downloads nothing; the choice is kept", async () => {
    const { srv, settings, root } = await setup("onb-off");
    try {
      const off = await call<SettingsView>(srv.url, "PUT", "/api/settings", { downloadReframeModel: false });
      expect(off.json.downloadReframeModel).toBe(false);
      expect(settings.value.downloadReframeModel).toBe(false);
      requests.length = 0;
      await call(srv.url, "PUT", "/api/settings", { onboarded: true });
      await new Promise((r) => setTimeout(r, 150));
      expect(requests).toEqual([]);
      expect((await call<ReframeModelStatus>(srv.url, "GET", "/api/settings/reframe-model")).json.installed).toBe(false);
      // Saved in settings.json, read back on the next start.
      expect(JSON.parse(await readFile(path.join(root, "settings", "settings.json"), "utf8")).downloadReframeModel).toBe(false);
      expect((await new UserSettings(path.join(root, "settings", "settings.json")).load()).value.downloadReframeModel).toBe(false);
      // The choice and the end of the setup in one request: on.
      await call(srv.url, "PUT", "/api/settings", { onboarded: true, downloadReframeModel: true });
      await until(async () => (await call<ReframeModelStatus>(srv.url, "GET", "/api/settings/reframe-model")).json.installed, "downloaded");
    } finally {
      await srv.close();
    }
  });

  it("the editor's server has the same routes", async () => {
    const root = path.join(dir, "editor");
    const file = await makeSample(path.join(root, "proj"), { long: false });
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    const srv = await startServer({ projectFile: file, port: 0, log: false, settings, reframeModel: { spec: spec(), fetch: localFetch, override: noOverride } });
    try {
      expect((await call<ReframeModelStatus>(srv.url, "GET", "/api/settings/reframe-model")).json).toEqual({ model: "yolox_test", installed: false, size: MODEL.length });
      expect((await call(srv.url, "POST", "/api/settings/reframe-model/download")).status).toBe(202);
      await until(async () => (await call<ReframeModelStatus>(srv.url, "GET", "/api/settings/reframe-model")).json.installed, "installed");
      expect(existsSync(path.join(root, "settings", "reframe", "yolox_test.onnx"))).toBe(true);
    } finally {
      await srv.close();
    }
  });
});
