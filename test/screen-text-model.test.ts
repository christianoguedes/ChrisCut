/**
 * The model that reads the text on screen (src/server/screen-text-model.ts):
 * three files (the recogniser's characters, the detector, the recogniser)
 * downloaded one after the other with the shared downloader, its states,
 * CHRIS_OCR, the HTTP routes on the setup server and on the editor's server,
 * and the first-run setup's "download the screen text model" choice (on by
 * default: about 31 MB). Everything comes from a FAKE model server with small
 * fake files: never the real ones.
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
import { SCREEN_TEXT_MODEL, ScreenTextModel, screenTextModelFor, type ScreenTextModelSpec } from "../src/server/screen-text-model.js";
import { startServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { startSetupServer } from "../src/server/setup-server.js";
import type { ScreenTextModelStatus, SettingsView } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

const FILES: Record<string, Buffer> = {
  "/rec/inference.yml": randomBytes(4 * 1024),
  "/det/inference.onnx": randomBytes(64 * 1024),
  "/rec/inference.onnx": randomBytes(128 * 1024),
};
const TOTAL = Object.values(FILES).reduce((n, b) => n + b.length, 0);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const DICT = "/rec/inference.yml";
const DET = "/det/inference.onnx";
const REC = "/rec/inference.onnx";

/** A fake model server: Range requests; under /slow the recogniser stops halfway until the download is paused. */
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
    const hold = slow && name === REC;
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
const spec = (o: { slow?: boolean; badRec?: boolean } = {}): ScreenTextModelSpec => {
  const at = (p: string) => `${modelUrl}${o.slow ? "/slow" : ""}${p}`;
  return {
    name: "ppocr_test",
    files: [
      { part: "dict", name: "rec.yml", url: at(DICT), size: FILES[DICT].length, sha256: sha(FILES[DICT]) },
      { part: "det", name: "det.onnx", url: at(DET), size: FILES[DET].length, sha256: sha(FILES[DET]) },
      { part: "rec", name: "rec.onnx", url: at(REC), size: FILES[REC].length, sha256: o.badRec ? "0".repeat(64) : sha(FILES[REC]) },
    ],
  };
};
const localFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => fetch(url, init);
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
  dir = await freshDir("screen-text-model");
  await startModelServer();
});
afterAll(() => {
  modelSrv?.close();
});

describe("the screen text model spec", () => {
  it("is PP-OCRv6 small from PaddlePaddle's two official repositories, each pinned at a commit with its size and SHA-256", () => {
    expect(SCREEN_TEXT_MODEL.name).toBe("PP-OCRv6 small");
    expect(SCREEN_TEXT_MODEL.files.map((f) => [f.part, f.name, f.size, f.sha256])).toEqual([
      ["dict", "rec.yml", 150579, "ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1"],
      ["det", "det.onnx", 9880512, "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e"],
      ["rec", "rec.onnx", 21159378, "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634"],
    ]);
    for (const f of SCREEN_TEXT_MODEL.files) expect(f.url).toMatch(/^https:\/\/huggingface\.co\/PaddlePaddle\/PP-OCRv6_small_(det|rec)_onnx\/resolve\/[0-9a-f]{40}\/inference\.(onnx|yml)$/);
    // About 31 MB in all.
    expect(Math.round(SCREEN_TEXT_MODEL.files.reduce((n, f) => n + f.size, 0) / 1e6)).toBe(31);
  });
});

describe("the model download", () => {
  it("downloads the three files in turn, pauses, keeps what it has and resumes with a Range request", async () => {
    const d = path.join(dir, "resume");
    const m = new ScreenTextModel({ dir: d, spec: spec({ slow: true }), fetch: localFetch, override: noOverride });
    expect(m.status()).toEqual({ model: "ppocr_test", state: "missing", installed: false, size: TOTAL });
    expect(m.files()).toBeNull();
    requests.length = 0;
    const run = m.download();
    expect(m.status().state).toBe("downloading");
    const before = FILES[DICT].length + FILES[DET].length;
    await until(() => (m.status().downloading?.received ?? 0) > before + 20_000, "the recogniser's first bytes");
    await m.cancel();
    await run;
    const paused = m.status();
    expect(paused.state).toBe("paused");
    expect((await readdir(d)).sort()).toEqual(["det.onnx", "rec.onnx.part", "rec.yml"]);
    await m.download();
    expect(requests.map((r) => [r.url, r.range])).toEqual([
      [DICT, undefined],
      [DET, undefined],
      [REC, undefined],
      [REC, `bytes=${paused.partial! - before}-`],
    ]);
    expect(m.status()).toEqual({ model: "ppocr_test", state: "ready", installed: true, size: TOTAL });
    expect(m.files()).toEqual({ dict: path.join(d, "rec.yml"), det: path.join(d, "det.onnx"), rec: path.join(d, "rec.onnx") });
    expect(sha(await readFile(path.join(d, "rec.onnx")))).toBe(sha(FILES[REC]));
    await m.remove();
    expect(await readdir(d)).toEqual([]);
    expect(m.status().state).toBe("missing");
  });

  it("refuses a file whose SHA-256 does not match and keeps the good ones", async () => {
    const d = path.join(dir, "bad");
    const m = new ScreenTextModel({ dir: d, spec: spec({ badRec: true }), fetch: localFetch, override: noOverride });
    await m.download();
    expect(m.status()).toMatchObject({ state: "error", installed: false, error: t("screenText.badChecksum") });
    expect((await readdir(d)).sort()).toEqual(["det.onnx", "rec.yml"]);
    const ok = new ScreenTextModel({ dir: d, spec: spec(), fetch: localFetch, override: noOverride });
    requests.length = 0;
    await ok.download();
    expect(requests.map((r) => r.url)).toEqual([REC]);
    expect(ok.status().state).toBe("ready");
  });

  it("reports a server error, and stops there", async () => {
    const seen: string[] = [];
    const m = new ScreenTextModel({ dir: path.join(dir, "err"), spec: spec(), fetch: async (url) => (seen.push(url), new Response("no", { status: 503 })), override: noOverride });
    await m.download();
    expect(m.status()).toMatchObject({ state: "error", error: t("screenText.downloadFailed", { status: 503 }) });
    expect(seen).toHaveLength(1);
  });

  it("uses a CHRIS_OCR folder with the three files instead of a download, and never removes it", async () => {
    const own = path.join(dir, "own");
    await mkdir(own, { recursive: true });
    for (const f of spec().files) await writeFile(path.join(own, f.name), "x");
    const prev = process.env.CHRIS_OCR;
    process.env.CHRIS_OCR = own;
    try {
      const m = new ScreenTextModel({ dir: path.join(dir, "env"), spec: spec(), fetch: localFetch });
      expect(m.files()).toEqual({ dict: path.join(own, "rec.yml"), det: path.join(own, "det.onnx"), rec: path.join(own, "rec.onnx") });
      requests.length = 0;
      await m.download();
      expect(requests).toEqual([]);
      await m.remove();
      expect((await readdir(own)).sort()).toEqual(["det.onnx", "rec.onnx", "rec.yml"]);
      process.env.CHRIS_OCR = path.join(dir, "missing");
      expect(m.files()).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.CHRIS_OCR;
      else process.env.CHRIS_OCR = prev;
    }
  });

  it("one instance per folder in the process, unless the download is replaced; real downloads are off in tests", async () => {
    const d = path.join(dir, "shared");
    const a = screenTextModelFor({ dir: d });
    expect(screenTextModelFor({ dir: path.join(d, ".") })).toBe(a);
    expect(screenTextModelFor({ dir: d, fetch: localFetch })).not.toBe(a);
    expect(process.env.CHRISCUT_MODEL_DOWNLOADS).toBe("off");
    const m = new ScreenTextModel({ dir: path.join(dir, "off"), override: noOverride });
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
      meaningModel: no,
      screenTextModel: { spec: spec(o), fetch: localFetch, override: noOverride },
    });
    return { root, settings, srv, modelDir: path.join(root, "settings", "screen-text") };
  }
  const status = async (base: string) => (await call<ScreenTextModelStatus>(base, "GET", "/api/settings/screen-text-model")).json;

  it("download, pause and remove through the routes", async () => {
    const { srv, modelDir } = await setup("routes", { slow: true });
    try {
      expect(await status(srv.url)).toEqual({ model: "ppocr_test", state: "missing", installed: false, size: TOTAL });
      const start = await call<ScreenTextModelStatus>(srv.url, "POST", "/api/settings/screen-text-model/download");
      expect(start.status).toBe(202);
      await until(async () => ((await status(srv.url)).downloading?.received ?? 0) > FILES[DICT].length + FILES[DET].length + 8000, "progress");
      const paused = await call<ScreenTextModelStatus>(srv.url, "DELETE", "/api/settings/screen-text-model/download");
      expect(paused.json.state).toBe("paused");
      await call(srv.url, "POST", "/api/settings/screen-text-model/download");
      await until(async () => (await status(srv.url)).state === "ready", "ready");
      expect((await readdir(modelDir)).sort()).toEqual(["det.onnx", "rec.onnx", "rec.yml"]);
      const removed = await call<ScreenTextModelStatus>(srv.url, "DELETE", "/api/settings/screen-text-model");
      expect(removed.json.state).toBe("missing");
      expect(await readdir(modelDir)).toEqual([]);
    } finally {
      await srv.close();
    }
  });

  it("is pre-ticked (it is small): finishing the setup downloads it unless the choice was turned off", async () => {
    const { srv, settings, modelDir } = await setup("onb");
    try {
      const view = await call<SettingsView>(srv.url, "GET", "/api/settings");
      expect(view.json.downloadScreenTextModel).toBe(true);
      const off = await call<SettingsView>(srv.url, "PUT", "/api/settings", { downloadScreenTextModel: false });
      expect(off.json.downloadScreenTextModel).toBe(false);
      expect(settings.value.downloadScreenTextModel).toBe(false);
      requests.length = 0;
      await call(srv.url, "PUT", "/api/settings", { onboarded: true });
      // A download starts in the same step as the answer (its state turns "downloading" at once): none did.
      expect((await status(srv.url)).state).toBe("missing");
      expect(requests).toEqual([]);
      await call(srv.url, "PUT", "/api/settings", { downloadScreenTextModel: true });
      await call(srv.url, "PUT", "/api/settings", { onboarded: true });
      await until(async () => (await status(srv.url)).state === "ready", "downloaded after the setup");
      expect(existsSync(path.join(modelDir, "rec.onnx"))).toBe(true);
      expect(requests).toHaveLength(3);
    } finally {
      await srv.close();
    }
  });

  it("the editor's server has the same routes", async () => {
    const root = path.join(dir, "editor");
    const file = await makeSample(path.join(root, "proj"), { long: false });
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    const srv = await startServer({ projectFile: file, port: 0, log: false, settings, renderHyperframes: false, screenTextModel: { spec: spec(), fetch: localFetch, override: noOverride } });
    try {
      expect((await status(srv.url)).state).toBe("missing");
      expect((await call(srv.url, "POST", "/api/settings/screen-text-model/download")).status).toBe(202);
      await until(async () => (await status(srv.url)).state === "ready", "ready");
      expect(existsSync(path.join(root, "settings", "screen-text", "rec.onnx"))).toBe(true);
    } finally {
      await srv.close();
    }
  });
});
