/**
 * Server routes of the Text workspace that write files (docs/TEXT-JOURNEY.md E3,
 * 6.4 and 9.3 X18/X19), on a real server with a real project and real renders
 * (no mock):
 *
 * - `POST /api/project/derive { name, project }` writes a new project file next
 *   to the open one (unique name, validated, not opened);
 * - the "text too long" error of the text AI jobs shows its numbers in the
 *   interface's language.
 *
 * No model is called: the guard answers before any request.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { MAX_WORDS } from "../src/server/text-ai.js";
import { t, tIn } from "../src/i18n/index.js";
import { freshDir } from "./helpers.js";

let dir: string;
let srv: RunningServer;
let modelCalls = 0;

const api = async <T = Record<string, unknown>>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const r = await fetch(srv.url + route, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as T };
};

beforeAll(async () => {
  dir = await freshDir("text-routes-server");
  await mkdir(path.join(dir, "media"), { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x336699:s=160x90:r=30:d=2",
    "-f", "lavfi", "-i", "sine=f=330:d=2:sample_rate=48000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    path.join(dir, "media", "fala.mp4"),
  ]);
  // A transcript longer than one request of the text AI jobs can carry (W11).
  const cache = path.join(dir, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(
    path.join(cache, "fala.json"),
    JSON.stringify({
      transcript: {
        assetId: "fala",
        language: "en",
        duration: 2,
        model: "test",
        createdAt: "2026-01-01T00:00:00Z",
        words: Array.from({ length: MAX_WORDS + 1 }, (_, i) => ({ id: i, text: "pa", start: i * 0.00004, end: i * 0.00004 + 0.00003, type: "word" })),
      },
      analysis: null,
    }),
  );
  const file = path.join(dir, "Base.chris");
  await writeFile(
    file,
    JSON.stringify({
      name: "Base",
      format: { aspect: "16:9", width: 160, height: 90, fps: 30 },
      assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 2 }],
    }),
  );
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    agentQuery: () => {
      modelCalls++;
      throw new Error("no model in this test");
    },
  });
});

afterAll(async () => {
  await srv?.close();
});

const current = async () => (await api<{ file: string; project: Project }>("GET", "/api/project")).json;

describe("POST /api/project/derive", () => {
  it("writes a valid project file next to this one, with a unique name, and does not open it", async () => {
    const before = await current();
    const stretch = { ...structuredClone(before.project), name: "Opening", clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0.5, out: 1.5 }] };
    const a = await api<{ file: string }>("POST", "/api/project/derive", { name: "Opening", project: stretch });
    expect(a.status).toBe(201);
    expect(a.json.file).toBe(path.join(dir, "Opening.chris"));
    const written = parseProject(JSON.parse(await readFile(a.json.file, "utf8")));
    expect(written.name).toBe("Opening");
    expect(written.clips).toEqual([expect.objectContaining({ id: "c1", asset: "fala", start: 0, in: 0.5, out: 1.5 })]);
    // The media paths are relative to the folder, so they stay valid there.
    expect(written.assets[0].path).toBe("media/fala.mp4");

    // The same name again: " 2"; never over a file that exists (this project's own included).
    const b = await api<{ file: string }>("POST", "/api/project/derive", { name: "Opening", project: stretch });
    expect(b.json.file).toBe(path.join(dir, "Opening 2.chris"));
    const c = await api<{ file: string }>("POST", "/api/project/derive", { name: "Base", project: stretch });
    expect(c.json.file).toBe(path.join(dir, "Base 2.chris"));
    expect(parseProject(JSON.parse(await readFile(path.join(dir, "Base.chris"), "utf8"))).clips[0]).toMatchObject({ in: 0, out: 2 });

    // A name is a name, never a path: it stays in the project folder.
    const d = await api<{ file: string }>("POST", "/api/project/derive", { name: "../../escape: now", project: stretch });
    expect(d.status).toBe(201);
    expect(path.dirname(d.json.file)).toBe(dir);
    expect(path.basename(d.json.file)).toBe(".._.._escape_ now.chris");

    // Without a name: the project's own.
    const e = await api<{ file: string }>("POST", "/api/project/derive", { project: { ...stretch, name: "Named" } });
    expect(e.json.file).toBe(path.join(dir, "Named.chris"));

    // The open project did not change.
    const after = await current();
    expect(after.file).toBe(before.file);
    expect(after.project).toEqual(before.project);
  });

  it("refuses an invalid or missing project with a localised error and writes nothing", async () => {
    const files = await readdir(dir);
    const bad = await api<{ error: string }>("POST", "/api/project/derive", { name: "Broken", project: { clips: [{ id: 3 }] } });
    expect(bad.status).toBe(422);
    expect(bad.json.error.startsWith(t("server.deriveInvalid", { reason: "" }))).toBe(true);
    expect(bad.json.error.length).toBeGreaterThan(t("server.deriveInvalid", { reason: "" }).length);
    const none = await api<{ error: string }>("POST", "/api/project/derive", { name: "Nothing" });
    expect(none.status).toBe(400);
    expect(none.json.error).toBe(t("server.deriveNoProject"));
    expect(await readdir(dir)).toEqual(files);
  });
});

describe("text AI: too long (W11)", () => {
  it("formats the numbers in the interface's language", async () => {
    const en = await api<{ error: string; code: string }>("POST", "/api/text-ai/passages", { assetId: "fala" });
    expect(en.status).toBe(413);
    expect(en.json.code).toBe("too_long");
    expect(en.json.error).toContain("40,001");
    expect(en.json.error).toContain("40,000");
    const was = (await api<{ locale: string }>("GET", "/api/settings")).json.locale;
    try {
      expect((await api("PUT", "/api/settings", { locale: "pt-BR" })).status).toBe(200);
      const pt = await api<{ error: string }>("POST", "/api/text-ai/passages", { assetId: "fala" });
      expect(pt.status).toBe(413);
      expect(pt.json.error).toBe(tIn("pt-BR", "textAi.tooLong", { words: "40.001", max: "40.000" }));
    } finally {
      await api("PUT", "/api/settings", { locale: was });
    }
    expect(modelCalls).toBe(0);
  });
});
