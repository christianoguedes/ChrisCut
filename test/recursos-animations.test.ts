/**
 * Animations in the library (docs/PLAN-LIBRARY.md, phase 5): a HyperFrames or
 * Remotion folder is ONE item; using it copies it once into the project's
 * animations folder; a Remotion item is disabled, and invisible to the
 * assistant, while Remotion is not installed. HyperFrames is not rendered here
 * (`renderHyperframes: false`), and nothing is downloaded.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { makeSample } from "../examples/make-sample.js";
import { folderName } from "../src/core/folder-names.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ProjectSnapshot, RecursosState } from "../src/server/types.js";
import { freshDir } from "./helpers.js";
import { textOf, toolCaller } from "./tool-caller.js";

const HF = `<!doctype html><html><body>
<div id="root" data-composition-id="tarja" data-width="1080" data-height="1920" data-duration="3"
     data-composition-variables='[{"id":"name","type":"string","label":"Name","default":"Ana Souza"}]'>
  <h1 style="color: var(--name)">Ana Souza</h1>
</div>
<script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>
</body></html>`;

let dir: string;
let proj: string;
let rec: string;
let srv: RunningServer;
const tools = toolCaller();
const call = (method: string, url: string, body?: unknown) => fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const project = async () => ((await (await call("GET", "/api/project")).json()) as ProjectSnapshot).project as Project;
const state = async () => (await (await call("GET", "/api/recursos")).json()) as RecursosState;
const animDir = () => path.join(proj, folderName("animations"));

beforeAll(async () => {
  dir = await freshDir("recursos-animations");
  proj = path.join(dir, "proj");
  await mkdir(proj, { recursive: true });
  const file = await makeSample(proj, { long: false });
  rec = path.join(dir, "Library");
  const src = path.join(dir, "src", "Lower third");
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, "index.html"), HF);
  // A Remotion animation already in the library (Remotion is not installed on this server).
  await mkdir(path.join(rec, "Motion", "Box", "src"), { recursive: true });
  await writeFile(path.join(rec, "Motion", "Box", "remotion.chris.json"), JSON.stringify({ entry: "src/index.tsx" }));
  await writeFile(path.join(rec, "Motion", "Box", "src", "index.tsx"), "export default function Box() { return null; }\n");
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    recursosDir: rec,
    recursosDetect: null,
    agentQuery: tools.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
  });
});

afterAll(async () => {
  await srv?.close();
});

describe("animations in the library", () => {
  it("a HyperFrames folder added is one item", async () => {
    const r = await call("POST", "/api/recursos/add-animation", { folder: "Titles", path: path.join(dir, "src", "Lower third") });
    expect(r.status).toBe(201);
    const { paths } = (await r.json()) as { paths: string[] };
    expect(paths).toEqual(["Titles/Lower third"]);
    const titles = (await state()).root.folders.find((f) => f.name === "Titles")!;
    expect(titles.items).toHaveLength(1);
    expect(titles.items[0]).toMatchObject({ path: "Titles/Lower third", kind: "animation", engine: "hyperframes" });
    expect(titles.folders).toEqual([]);
  });

  it("Use copies it once into the project; the clip gets the preset's role and texts", async () => {
    expect((await call("PATCH", "/api/recursos/meta", { path: "Titles/Lower third", preset: { role: "tarja", variables: { name: "Bia Lima" } } })).status).toBe(200);
    await tools.start(srv.url);
    const first = await tools.json<{ clip: string; variables?: Record<string, unknown> }>("use_recurso", { path: "Titles/Lower third", start: 1 });
    expect(first.variables).toEqual({ name: "Bia Lima" });
    let p = await project();
    const clip = p.clips.find((c) => c.id === first.clip)!;
    expect(clip).toMatchObject({ role: "tarja", variables: { name: "Bia Lima" } });
    expect(p.assets.find((a) => a.id === clip.asset)!.type).toBe("hyperframes");
    const folders = async () => (await readdir(animDir(), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    const before = await folders();
    const second = await tools.json<{ clip: string }>("use_recurso", { path: "Titles/Lower third", start: 4 });
    p = await project();
    expect(p.clips.find((c) => c.id === second.clip)!.asset).toBe(clip.asset);
    expect(await folders()).toEqual(before);
    expect(JSON.parse(await readFile(path.join(animDir(), ".library.json"), "utf8"))).toMatchObject({ [before.find((n) => n.startsWith("Lower third"))!]: "Titles/Lower third" });
  });

  it("an animation of the project, saved from its clip, keeps its texts as the preset", async () => {
    const p = await project();
    const clip = p.clips.find((c) => c.role === "tarja")!;
    await call("PUT", "/api/project", { ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, variables: { name: "Caio" } } : c)) });
    const r = await call("POST", "/api/recursos/from-asset", { folder: "Kept", assetId: clip.asset, clip: clip.id, allowDuplicates: true });
    expect(r.status).toBe(201);
    const { paths } = (await r.json()) as { paths: string[] };
    const side = JSON.parse(await readFile(path.join(rec, ".recursos.json"), "utf8"));
    expect(side.files[paths[0]].preset).toMatchObject({ role: "tarja", variables: { name: "Caio" } });
    const it = (await state()).root.folders.find((f) => f.name === "Kept")!.items[0];
    expect(it).toMatchObject({ kind: "animation", engine: "hyperframes" });
  });

  it("a Remotion item without Remotion: listed as unavailable, refused, invisible to the assistant", async () => {
    const box = (await state()).root.folders.find((f) => f.name === "Motion")!.items[0];
    expect(box).toMatchObject({ path: "Motion/Box", kind: "animation", engine: "remotion", unavailable: "remotion" });
    expect((await call("POST", "/api/recursos/import", { path: "Motion/Box" })).status).toBe(409);
    const listed = textOf(await tools.call("list_recursos"));
    expect(listed).not.toContain("Box");
    expect(listed).not.toMatch(/remotion/i);
    await tools.start(srv.url);
    const block = /<resources>[\s\S]*?<\/resources>/.exec(tools.prompt())![0];
    expect(block).not.toMatch(/remotion/i);
    expect(block).not.toContain("Motion/");
    const used = await tools.call("use_recurso", { path: "Motion/Box" });
    expect(used.isError).toBe(true);
    expect(textOf(used)).toContain("animation engine that is not enabled");
  });

  it("a folder the import refuses leaves nothing in the library", async () => {
    const bad = path.join(dir, "src", "Bad");
    await mkdir(bad, { recursive: true });
    await writeFile(path.join(bad, "index.html"), HF.replace("</body>", '<img src="../../secret.png"></body>'));
    const r = await call("POST", "/api/recursos/add-animation", { folder: "Titles", path: bad });
    expect(r.status).toBe(400);
    expect(existsSync(path.join(rec, "Titles", "Bad"))).toBe(false);
    expect((await state()).root.folders.find((f) => f.name === "Titles")!.items.map((i) => i.path)).toEqual(["Titles/Lower third"]);
  });
});
