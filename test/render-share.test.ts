/**
 * A render's state and its link, for the assistant (src/server/render-share.ts):
 * `render_status` says where a render is and where its finished file is;
 * `send_render_to_drive` uploads it to the person's Google Drive and answers
 * the link. Real renders of a short range; a fake Google (never the real one);
 * the tools are called as the assistant calls them (test/tool-caller.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { makeSample } from "../examples/make-sample.js";
import { REQUIREMENTS } from "../src/core/capabilities.js";
import { folderName } from "../src/core/folder-names.js";
import { frameShotName } from "../src/core/markup.js";
import { t } from "../src/i18n/index.js";
import { EXTERNAL_HIDDEN } from "../src/server/chat.js";
import { MAX_WAIT } from "../src/server/render-share.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { FakeGoogle } from "./fake-google.js";
import { freshDir } from "./helpers.js";
import { textOf, toolCaller, type ToolCaller } from "./tool-caller.js";

let srv: RunningServer;
let fake: FakeGoogle;
let tools: ToolCaller;

interface Status {
  job: string;
  status: string;
  progress?: number;
  quality?: string;
  range?: { start: number; end: number };
  error?: string;
  file?: { path: string; name: string; bytes?: number; megabytes?: number; seconds: number; width: number; height: number; missing?: boolean };
  drive?: { status: string; name?: string; folder?: string; link?: string; progress?: number; job?: string };
}

const post = (url: string, body: unknown, method = "POST") => fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
/** Calls render_status until the render ended (each call waits as long as one call may). */
async function finished(job: string): Promise<Status> {
  for (let i = 0; i < 8; i++) {
    const st = await tools.json<Status>("render_status", { job, wait: MAX_WAIT });
    if (st.status !== "queued" && st.status !== "running") return st;
  }
  throw new Error("the render did not end");
}
const uploaded = () => [...fake.files.values()].filter((f) => f.data && f.name.endsWith(".mp4"));

beforeAll(async () => {
  const dir = await freshDir("render-share");
  const projDir = path.join(dir, "projeto");
  await mkdir(projDir, { recursive: true });
  fake = new FakeGoogle();
  tools = toolCaller();
  const settings = await new UserSettings(path.join(dir, "config", "settings.json")).load();
  srv = await startServer({
    projectFile: await makeSample(projDir, { long: false }),
    port: 0,
    log: false,
    renderHyperframes: false,
    encoderProbe: async () => false,
    settings,
    agentQuery: tools.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    googleFetch: fake.fetch as never,
    drive: { chunkSize: 64 * 1024, backoffMs: 1, buildConfigFiles: [] },
  });
  await tools.start(srv.url);
});

afterAll(async () => {
  await srv?.close();
});

describe("a render's state and its link", () => {
  let job = "";
  let file = "";

  it("with no render yet, both tools say so", async () => {
    for (const name of ["render_status", "send_render_to_drive"]) {
      const r = await tools.call(name);
      expect(r.isError, name).toBe(true);
      expect(textOf(r)).toContain("There is no render yet");
    }
    const r = await tools.call("render_status", { job: "nope" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('No render has the id "nope"');
  });

  it("render_status follows a render to its end: the file, its size and what was asked", async () => {
    const started = await tools.json<{ job: string; status: string; note: string }>("render_video", { draft: true, start: 0, end: 1 });
    expect(started.note).toContain("render_status");
    job = started.job;
    // Sending before it is done is refused, with what to do.
    const early = await tools.call("send_render_to_drive", { job, wait: 0 });
    if (early.isError) expect(textOf(early)).toMatch(/not finished|Google Drive/);
    const st = await finished(job);
    expect(st).toMatchObject({ job, status: "done", quality: "draft", range: { start: 0, end: 1 } });
    expect(st.progress).toBeUndefined();
    file = st.file!.path;
    expect(path.isAbsolute(file)).toBe(true);
    expect(existsSync(file)).toBe(true);
    expect(st.file).toMatchObject({ name: path.basename(file), width: expect.any(Number), height: expect.any(Number) });
    expect(st.file!.seconds).toBeCloseTo(1, 1);
    expect(st.file!.bytes).toBe((await readFile(file)).length);
    expect(st.file!.megabytes).toBe(Math.round((st.file!.bytes! / 1_048_576) * 100) / 100);
    expect(st.drive).toBeUndefined();
    // Without an id: the newest render.
    expect((await tools.json<Status>("render_status")).job).toBe(job);
  });

  it("without a connected Google account nothing is sent, and the answer says where to connect and where the file is", async () => {
    const r = await tools.call("send_render_to_drive", { job });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain(t("drive.notConfigured"));
    expect(textOf(r)).toContain(file);
    expect(fake.uploads.size).toBe(0);
    // The capability says the same before any call.
    const cap = (await tools.json<{ capabilities: { id: string; ready: boolean; extras?: { ready: boolean; needs: string[] }[] }[] }>("get_capabilities", { ids: ["renderShare"] })).capabilities[0];
    expect(cap).toMatchObject({ id: "renderShare", ready: true, extras: [{ ready: false, needs: [REQUIREMENTS.googleDrive.needs] }] });
  });

  it("connected: the file goes to the ChrisCut folder of the person's Drive and the link comes back; asking again sends nothing more", async () => {
    await post("/api/drive/client", { clientId: fake.clientId, clientSecret: fake.clientSecret }, "PUT");
    const { url } = (await (await post("/api/drive/connect", {})).json()) as { url: string };
    expect((await fetch(fake.authorize(url))).status).toBe(200);
    const cap = (await tools.json<{ capabilities: { extras?: { ready: boolean }[] }[] }>("get_capabilities", { ids: ["renderShare"] })).capabilities[0];
    expect(cap.extras).toMatchObject([{ ready: true }]);

    let st = await tools.json<Status>("send_render_to_drive", { job, wait: MAX_WAIT });
    for (let i = 0; i < 8 && st.drive?.status !== "done"; i++) st = await tools.json<Status>("render_status", { job, wait: MAX_WAIT });
    expect(st.drive).toMatchObject({ status: "done", name: path.basename(file), folder: "ChrisCut" });
    const files = uploaded();
    expect(files).toHaveLength(1);
    expect(st.drive!.link).toBe(`https://drive.google.com/file/d/${files[0].id}/view`);
    // The very file, whole, in the app's own folder; nothing was shared.
    expect(Buffer.compare(files[0].data!, await readFile(file))).toBe(0);
    expect(fake.files.get(files[0].parents[0])?.name).toBe("ChrisCut");
    expect(fake.log.some((l) => l.url.includes("/permissions"))).toBe(false);

    // The same render again: the same link, no second upload. render_status carries it too.
    const again = await tools.json<Status>("send_render_to_drive", { job });
    expect(again.drive!.link).toBe(st.drive!.link);
    expect(uploaded()).toHaveLength(1);
    expect((await tools.json<Status>("render_status", { job })).drive!.link).toBe(st.drive!.link);
  });

  it("a second render is its own: the newest one is sent when no id is given", async () => {
    const next = await tools.json<{ job: string }>("render_video", { draft: true, start: 1, end: 2 });
    expect(next.job).not.toBe(job);
    const done = await finished(next.job);
    expect(done).toMatchObject({ status: "done", range: { start: 1, end: 2 } });
    expect(done.drive).toBeUndefined();
    let st = await tools.json<Status>("send_render_to_drive", { wait: MAX_WAIT });
    for (let i = 0; i < 8 && st.drive?.status !== "done"; i++) st = await tools.json<Status>("render_status", { wait: MAX_WAIT });
    expect(st.job).toBe(next.job);
    expect(uploaded()).toHaveLength(2);
  });

  it("a program on the same computer gets paths: the project file, the render's file and a screenshot saved as a file", async () => {
    const proj = await tools.json<{ file: string }>("get_project");
    expect(path.isAbsolute(proj.file)).toBe(true);
    expect(existsSync(proj.file)).toBe(true);
    // A plain screenshot writes nothing.
    const plain = await tools.call("screenshot", { time: 1 });
    expect(textOf(plain)).not.toContain("Saved as");
    const shot = await tools.call("screenshot", { time: 1, save: true });
    expect(shot.content[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    const saved = /Saved as (.+\.png)/.exec(textOf(shot))?.[1] ?? "";
    expect(path.isAbsolute(saved)).toBe(true);
    // In the project's attachments folder, named by the frame's time like the frames the person marks; the very picture.
    expect(path.dirname(saved)).toBe(path.join(path.dirname(proj.file), folderName("attachments")));
    expect(path.basename(saved)).toBe(frameShotName(1, 30));
    expect((await readFile(saved)).toString("base64")).toBe((shot.content[0] as { data: string }).data);
    // The same frame again: another file, the first one kept.
    const again = /Saved as (.+\.png)/.exec(textOf(await tools.call("screenshot", { time: 1, save: true })))?.[1] ?? "";
    expect(again).not.toBe(saved);
    expect(existsSync(saved) && existsSync(again)).toBe(true);
  });

  it("both tools are the assistant's and an outside program's, with a line in the chat", async () => {
    const names = await tools.tools();
    for (const n of ["render_status", "send_render_to_drive"]) {
      expect(names.join(" ")).toContain(n);
      expect(EXTERNAL_HIDDEN.has(n)).toBe(false);
    }
    expect(t("renderShare.toolStatus")).toBe("Checked the render");
  });
});
