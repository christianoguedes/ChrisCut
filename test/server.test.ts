import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebSocket } from "ws";
import { findProjectFile, isProjectFile, loadProject, projectFileName } from "../src/core/project-io.js";
import { makeSample } from "../examples/make-sample.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { t } from "../src/i18n/index.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let dir: string;

beforeAll(async () => {
  dir = await freshDir("server");
  const file = await makeSample(dir, { long: false });
  srv = await startServer({ projectFile: file, port: 0, log: false });
});
afterAll(async () => srv?.close());

const api = (p: string, init?: RequestInit) => fetch(srv.url + p, init);
const json = (body: unknown, method = "POST"): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

async function waitJob(id: string): Promise<{ status: string; error?: string; result?: unknown }> {
  for (;;) {
    const j = await (await api(`/api/jobs/${id}`)).json();
    if (!["queued", "running"].includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe("server", () => {
  it("serves the project snapshot", async () => {
    const s = await (await api("/api/project")).json();
    expect(s.project.clips.length).toBe(5);
    expect(s.timeline.duration).toBeCloseTo(4);
    expect(s.media.bruto).toMatchObject({ kind: "video", width: 1080, height: 1920 });
  });

  it("rejects invalid projects with 422 and readable issues", async () => {
    const s = await (await api("/api/project")).json();
    const bad = structuredClone(s.project);
    bad.clips[0].track = "nope";
    const r = await api("/api/project", json(bad, "PUT"));
    expect(r.status).toBe(422);
    const body = await r.json();
    expect(body.issues[0]).toEqual({ path: "clips.0.track", message: 'unknown track "nope"' });
  });

  it("generates proxies in the background and serves media with ranges", async () => {
    for (;;) {
      const jobs = await (await api("/api/jobs")).json();
      if (jobs.length && jobs.every((j: { status: string }) => j.status === "done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const s = await (await api("/api/project")).json();
    expect(s.media.bruto.proxyReady).toBe(true);
    const r = await api("/media/bruto?variant=proxy", { headers: { range: "bytes=0-99" } });
    expect(r.status).toBe(206);
    expect((await r.arrayBuffer()).byteLength).toBe(100);
    const o = await api("/media/logo", { method: "HEAD" });
    expect(o.headers.get("content-type")).toBe("image/png");
  });

  it("pushes project changes over WebSocket", async () => {
    const ws = new WebSocket(srv.url.replace("http", "ws") + "/api/events");
    const msgs: { type: string; reason?: string }[] = [];
    await new Promise<void>((resolve) => ws.on("message", (d) => (msgs.push(JSON.parse(String(d))), msgs.length === 1 && resolve())));
    expect(msgs[0]).toMatchObject({ type: "project", reason: "hello" });

    const s = await (await api("/api/project")).json();
    s.project.clips[0].transform.scale = 1.2;
    const r = await api("/api/project", json(s.project, "PUT"));
    expect(r.status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    expect(msgs.some((m) => m.type === "project" && m.reason === "put")).toBe(true);
    ws.close();
  });

  it("imports an asset", async () => {
    const r = await api("/api/assets", json({ path: path.join(dir, "media", "broll.mp4"), id: "broll2" }));
    expect(r.status).toBe(201);
    const s = await (await api("/api/project")).json();
    expect(s.project.assets.find((a: { id: string }) => a.id === "broll2").path).toBe("media/broll.mp4");
  });

  it("runs a draft render job", async () => {
    const job = await (await api("/api/render", json({ draft: true }))).json();
    const done = await waitJob(job.id);
    expect(done.status, done.error).toBe("done");
    expect((done.result as { width: number }).width).toBe(480);
  });

  it("a file that left the disk is answered as not found, and a bad render option in the app's language", async () => {
    const gone = path.join(dir, "media", "gone.png");
    await copyFile(path.join(dir, "media", "logo.png"), gone);
    expect((await api("/api/assets", json({ path: gone, id: "gone" }))).status).toBe(201);
    expect((await api("/media/gone?variant=original")).status).toBe(200);
    await rm(gone);
    const r = await api("/media/gone?variant=original");
    expect(r.status).toBe(404);
    expect(((await r.json()) as { error: string }).error).toBe(t("library.missing"));
    const bad = await api("/api/render", json({ draft: true, performance: "warp" }));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe(t("settingsSrv.badAccel", { acceleration: "warp" }));
  });
});

describe("project files (.chris and legacy project.json)", () => {
  it("new projects are <name>.chris; a legacy project.json still opens, saves and reloads under its own name", async () => {
    const current = async () => (await (await api("/api/project")).json()).file as string;
    expect(path.basename(await current())).toBe("Exemplo.chris");
    expect(findProjectFile(dir)).toBe(path.join(dir, "Exemplo.chris"));
    expect(isProjectFile("a/Meu vídeo.chris") && isProjectFile("a/project.json") && !isProjectFile("a/b.mp4")).toBe(true);
    expect(projectFileName('Meu: vídeo')).toBe("Meu_ vídeo.chris");

    const legacyDir = path.join(dir, "antigo");
    const legacy = await makeSample(legacyDir, { long: false, legacy: true });
    expect(path.basename(legacy)).toBe("project.json");
    expect(findProjectFile(legacyDir)).toBe(legacy);
    // A folder opens the project inside it.
    expect((await loadProject(legacyDir)).file).toBe(legacy);

    const ws = new WebSocket(srv.url.replace("http", "ws") + "/api/events");
    const msgs: { type: string; reason?: string; snapshot?: { project: { name?: string } } }[] = [];
    await new Promise<void>((resolve) => ws.on("message", (d) => (msgs.push(JSON.parse(String(d))), msgs.length === 1 && resolve())));
    try {
      const r = await api("/api/project/open", json({ file: legacy }));
      expect(r.status).toBe(200);
      expect((await r.json()).file).toBe(legacy);
      // Saving keeps project.json: no rename, no .chris next to it.
      const s = await (await api("/api/project")).json();
      s.project.name = "Antigo";
      expect((await api("/api/project", json(s.project, "PUT"))).status).toBe(200);
      expect(JSON.parse(await readFile(legacy, "utf8")).name).toBe("Antigo");
      expect((await readdir(legacyDir)).filter((f) => f.endsWith(".chris"))).toEqual([]);
      // An agent editing project.json on disk is picked up by the watcher.
      const p = JSON.parse(await readFile(legacy, "utf8"));
      p.name = "Editado no disco";
      await writeFile(legacy, JSON.stringify(p, null, 2));
      await expect.poll(() => msgs.some((m) => m.reason === "file-changed" && m.snapshot?.project.name === "Editado no disco")).toBe(true);
    } finally {
      ws.close();
      // Back to the .chris project, by its folder.
      expect((await api("/api/project/open", json({ file: dir }))).status).toBe(200);
    }
    expect(await current()).toBe(path.join(dir, "Exemplo.chris"));
  });
});
