/**
 * The face model "Who speaks" reads the mouths with (src/server/face-model.ts):
 * two files downloaded one after the other with the shared downloader
 * (progress, pause and resume with Range, SHA-256 check, removal), its states,
 * the override folder (CHRIS_FACE), the HTTP routes on the editor's server
 * and the first-run setup, which downloads it with the person detector. A
 * FAKE model server with small fake files: never the real ones.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { makeSample } from "../examples/make-sample.js";
import { t } from "../src/i18n/index.js";
import { FACE_MODEL_FILES, FaceModel, type FaceModelSpec } from "../src/server/face-model.js";
import { startServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { startSetupServer } from "../src/server/setup-server.js";
import type { FaceModelStatus } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

const FILES: Record<string, Buffer> = {
  "/face_detector.onnx": randomBytes(16 * 1024),
  "/face_landmarks_detector.onnx": randomBytes(160 * 1024),
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Range requests; under /slow the landmarks file stops halfway (no Range) until the download is paused. */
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
    const body = file.subarray(from);
    res.writeHead(m ? 206 : 200, {
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      ...(m ? { "content-range": `bytes ${from}-${file.length - 1}/${file.length}` } : {}),
    });
    const hold = slow && name.includes("landmarks");
    let at = 0;
    const tick = () => {
      if (res.destroyed) return;
      if (at >= body.length) return void res.end();
      if (hold && !m && at >= file.length / 2) return void setTimeout(tick, 25);
      res.write(body.subarray(at, at + 4096));
      at += 4096;
      setTimeout(tick, 5);
    };
    tick();
  });
  return new Promise((r) => modelSrv.listen(0, "127.0.0.1", () => ((modelUrl = `http://127.0.0.1:${(modelSrv.address() as AddressInfo).port}`), r())));
}
const spec = (o: { slow?: boolean; badLandmarks?: boolean } = {}): FaceModelSpec => ({
  name: "face_test",
  base: `${modelUrl}${o.slow ? "/slow" : ""}/`,
  files: [
    { part: "detector", path: "face_detector.onnx", size: FILES["/face_detector.onnx"].length, sha256: sha(FILES["/face_detector.onnx"]) },
    { part: "landmarks", path: "face_landmarks_detector.onnx", size: FILES["/face_landmarks_detector.onnx"].length, sha256: o.badLandmarks ? "0".repeat(64) : sha(FILES["/face_landmarks_detector.onnx"]) },
  ],
});

/** Plain fetch: the fake server is on localhost (no proxy); the suite's own model downloads stay off. */
const localFetch = (url: string, init?: RequestInit) => fetch(url, init);

let dir: string;
beforeAll(async () => {
  dir = await freshDir("face-model");
  await startModelServer();
});
afterAll(async () => {
  await new Promise((r) => modelSrv?.close(r));
});

describe("the face model", () => {
  it("is pinned: two files of one commit, with their sizes and SHA-256", () => {
    expect(FACE_MODEL_FILES.base).toMatch(/^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\/$/);
    expect(FACE_MODEL_FILES.files.map((f) => f.part)).toEqual(["detector", "landmarks"]);
    for (const f of FACE_MODEL_FILES.files) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(f.size).toBeGreaterThan(100_000);
    }
  });

  it("downloads both files, pauses and resumes with a Range, then removes them", async () => {
    const m = new FaceModel({ dir: path.join(dir, "a"), spec: spec({ slow: true }), override: () => null, fetch: localFetch });
    expect(m.status()).toMatchObject({ state: "missing", installed: false, size: 176 * 1024 });
    expect(m.files()).toBeNull();
    requests.length = 0;
    const run = m.download();
    // The detector arrives, then the landmarks file holds at half: pause it there.
    await expect.poll(() => m.status().downloading?.received ?? 0).toBeGreaterThan(16 * 1024 + 40 * 1024);
    await m.cancel();
    await run;
    const paused = m.status();
    expect(paused.state).toBe("paused");
    expect(paused.partial).toBeGreaterThan(16 * 1024);
    // Resumed: only the rest of the landmarks file, with a Range.
    const m2 = new FaceModel({ dir: path.join(dir, "a"), spec: spec(), override: () => null, fetch: localFetch });
    requests.length = 0;
    await m2.download();
    expect(m2.status()).toMatchObject({ state: "ready", installed: true });
    expect(requests.map((r) => r.url)).toEqual(["/face_landmarks_detector.onnx"]);
    expect(requests[0].range).toMatch(/^bytes=\d+-$/);
    const files = m2.files()!;
    expect(path.basename(files.detector)).toBe("face_detector.onnx");
    expect(path.basename(files.landmarks)).toBe("face_landmarks_detector.onnx");
    await m2.remove();
    expect(m2.status().state).toBe("missing");
    expect(existsSync(files.landmarks)).toBe(false);
  });

  it("a file that does not match its SHA-256 is an error the person reads", async () => {
    const m = new FaceModel({ dir: path.join(dir, "b"), spec: spec({ badLandmarks: true }), override: () => null, fetch: localFetch });
    await m.download();
    const st = m.status();
    expect(st.state).toBe("error");
    expect(st.error).toBe(t("reframe.faceBadChecksum"));
    expect(m.files()).toBeNull();
  });

  it("the override folder (CHRIS_FACE) is used as it is, never removed", async () => {
    const own = path.join(dir, "own");
    await mkdir(own, { recursive: true });
    for (const f of ["face_detector.onnx", "face_landmarks_detector.onnx"]) await writeFile(path.join(own, f), "x");
    const m = new FaceModel({ dir: path.join(dir, "c"), spec: spec(), override: () => own, fetch: localFetch });
    expect(m.files()).toEqual({ detector: path.join(own, "face_detector.onnx"), landmarks: path.join(own, "face_landmarks_detector.onnx") });
    expect(m.status().state).toBe("ready");
    await m.remove();
    expect(existsSync(path.join(own, "face_detector.onnx"))).toBe(true);
    // One file only: not usable.
    const half = path.join(dir, "half");
    await mkdir(half, { recursive: true });
    await writeFile(path.join(half, "face_detector.onnx"), "x");
    expect(new FaceModel({ dir: path.join(dir, "d"), spec: spec(), override: () => half, fetch: localFetch }).files()).toBeNull();
  });

  it("the editor's routes: status, download, remove", async () => {
    const proj = await makeSample(path.join(dir, "proj"), { long: false });
    const srv = await startServer({ projectFile: proj, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false, faceModel: { dir: path.join(dir, "e"), spec: spec(), override: () => null, fetch: localFetch } });
    try {
      const get = async () => (await (await fetch(`${srv.url}/api/settings/face-model`)).json()) as FaceModelStatus;
      expect((await get()).state).toBe("missing");
      expect((await fetch(`${srv.url}/api/settings/face-model/download`, { method: "POST" })).status).toBe(202);
      await expect.poll(async () => (await get()).state).toBe("ready");
      const removed = (await (await fetch(`${srv.url}/api/settings/face-model`, { method: "DELETE" })).json()) as FaceModelStatus;
      expect(removed.state).toBe("missing");
    } finally {
      await srv.close();
    }
  });

  it("finishing the first-run setup with the reframe model checked downloads the face model too", async () => {
    const root = path.join(dir, "setup");
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    const setup = await startSetupServer({
      settings,
      agents: { dir: path.join(root, "agents"), searchSystem: false, env: {}, home: path.join(root, "home") },
      agentAuthStatus: async () => ({ loggedIn: false }),
      reframeModel: { override: () => path.join(root, "no-such-model.onnx") },
      faceModel: { spec: spec(), override: () => null, fetch: localFetch },
    });
    try {
      const put = (body: unknown) => fetch(`${setup.url}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await put({ downloadReframeModel: true })).status).toBe(200);
      expect((await put({ onboarded: true })).status).toBe(200);
      await expect.poll(async () => ((await (await fetch(`${setup.url}/api/settings/face-model`)).json()) as FaceModelStatus).state).toBe("ready");
      expect(existsSync(path.join(root, "settings", "face", "face_landmarks_detector.onnx"))).toBe(true);
    } finally {
      await setup.close();
    }
  });
});
