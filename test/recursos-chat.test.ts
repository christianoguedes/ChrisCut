/**
 * The assistant's resources (src/server/recursos-chat.ts): list_recursos,
 * use_recurso, add_recurso and update_recurso through the `editor` tools, and
 * the `<resources>` outline of the system prompt (src/core/resources-text.ts).
 * The fake agent only (test/tool-caller.ts): never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { makeSample } from "../examples/make-sample.js";
import { resourcesLines, resourcesSummary, type ResourceOutline } from "../src/core/resources-text.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ProjectSnapshot, RecursoFolder, RecursoItem } from "../src/server/types.js";
import { freshDir } from "./helpers.js";
import { textOf, toolCaller } from "./tool-caller.js";

let dir: string;
let proj: string;
let rec: string;
let srv: RunningServer;
const tools = toolCaller();
const project = async () => ((await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot).project as Project;
const sidecar = async () => JSON.parse(await readFile(path.join(rec, ".recursos.json"), "utf8")) as { files: Record<string, Record<string, unknown>>; folders: Record<string, Record<string, unknown>> };

beforeAll(async () => {
  dir = await freshDir("recursos-chat");
  proj = path.join(dir, "proj");
  await mkdir(proj, { recursive: true });
  const file = await makeSample(proj, { long: false });
  rec = path.join(dir, "Library");
  await mkdir(path.join(rec, "Transitions"), { recursive: true });
  await mkdir(path.join(rec, "Brand", "Logos"), { recursive: true });
  await copyFile(path.join(proj, "media", "transicao_verde.mp4"), path.join(rec, "Transitions", "wipe.mp4"));
  await copyFile(path.join(proj, "media", "logo.png"), path.join(rec, "Brand", "Logos", "main logo.png"));
  await writeFile(
    path.join(rec, ".recursos.json"),
    JSON.stringify({
      version: 2,
      files: { "Brand/Logos/main logo.png": { tags: ["marca", "Coração"], description: "O logotipo da empresa" } },
      folders: { Transitions: { preset: { chromaKey: { color: "green" }, fit: "cover" } }, Brand: { note: "Everything of the brand" } },
    }),
  );
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    renderHyperframes: false,
    recursosDir: rec,
    recursosDetect: async (file) => (path.basename(file).startsWith("keyed") ? { color: "magenta" } : null),
    agentQuery: tools.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
  });
  await tools.start(srv.url);
});

afterAll(async () => {
  await srv?.close();
});

type List = { folders: { path: string; files: number; note?: string; preset?: string }[]; files: { path: string; tags?: string[]; comes_with?: string }[]; more?: number };

describe("the assistant's resources", () => {
  it("the four tools are there", async () => {
    const names = await tools.tools();
    for (const n of ["list_recursos", "use_recurso", "add_recurso", "update_recurso"]) expect(names.some((x) => x.endsWith(n)), n).toBe(true);
  });

  it("the prompt carries the outline of the folders", () => {
    const p = tools.prompt();
    expect(p).toContain("<resources>");
    expect(p).toMatch(/- Transitions\/ · 1 video · [^\n]*keyed green/);
    expect(p).toMatch(/- Brand\/ · [^\n]*"Everything of the brand"/);
    expect(p).toMatch(/- Brand\/Logos\/ · 1 image/);
  });

  it("list_recursos: everything, a folder, a query (accents ignored), a limit", async () => {
    const all = await tools.json<List>("list_recursos");
    expect(all.files.map((f) => f.path).sort()).toEqual(["Brand/Logos/main logo.png", "Transitions/wipe.mp4"]);
    expect(all.files.find((f) => f.path === "Transitions/wipe.mp4")!.comes_with).toContain("keyed green");
    expect((await tools.json<List>("list_recursos", { folder: "Brand" })).files.map((f) => f.path)).toEqual(["Brand/Logos/main logo.png"]);
    expect((await tools.json<List>("list_recursos", { query: "coracao" })).files.map((f) => f.path)).toEqual(["Brand/Logos/main logo.png"]);
    expect((await tools.json<List>("list_recursos", { query: "logotipo empresa" })).files.map((f) => f.path)).toEqual(["Brand/Logos/main logo.png"]);
    const one = await tools.json<List>("list_recursos", { limit: 1 });
    expect(one.files).toHaveLength(1);
    expect(one.more).toBe(1);
  });

  it("use_recurso: at the playhead, or at a start on a track; applied is the preset", async () => {
    const before = await project();
    const r = await tools.json<{ ok: boolean; clip: string; start: number; applied: Record<string, unknown> }>("use_recurso", { path: "Transitions/wipe.mp4" });
    expect(r.applied).toEqual({ chromaKey: { color: "green" }, fit: "cover" });
    let p = await project();
    const c = p.clips.find((x) => x.id === r.clip)!;
    expect(c.chromaKey?.color).toBe("green");
    expect(p.tracks.length).toBe(before.tracks.length + 1);
    const track = before.tracks[0].id;
    const r2 = await tools.json<{ clip: string; start: number }>("use_recurso", { path: "Brand/Logos/main logo.png", start: 2.5, track });
    p = await project();
    expect(p.clips.find((x) => x.id === r2.clip)).toMatchObject({ start: 2.5, track });
    const bad = await tools.call("use_recurso", { path: "Nope/x.mp4" });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toContain("list_recursos");
    expect((await tools.call("use_recurso", { path: "Transitions/wipe.mp4", track: "zz" })).isError).toBe(true);
  });

  it("add_recurso: from a path, an asset, a clip; and its refusals", async () => {
    const src = path.join(proj, "media", "logo.png");
    const fromPath = await tools.json<{ path: string; folder: string }>("add_recurso", { path: src, folder: "Brand/Stamps", name: "stamp.png", tags: ["selo"], description: "Selo", allow_duplicate: true });
    expect(fromPath).toMatchObject({ path: "Brand/Stamps/stamp.png", folder: "Brand/Stamps" });
    expect(existsSync(src)).toBe(true);
    expect(existsSync(path.join(rec, "Brand", "Stamps", "stamp.png"))).toBe(true);
    expect((await sidecar()).files["Brand/Stamps/stamp.png"]).toMatchObject({ tags: ["selo"], description: "Selo" });
    // The same file again: nothing copied.
    const dup = await tools.json<{ duplicate_of?: string }>("add_recurso", { path: src, folder: "Elsewhere" });
    expect(dup.duplicate_of).toBeDefined();
    const p = await project();
    const music = p.assets.find((a) => a.type === "audio") ?? p.assets.find((a) => a.type === "video")!;
    const fromAsset = await tools.json<{ path: string }>("add_recurso", { asset: music.id, folder: "From asset", allow_duplicate: true });
    expect(existsSync(path.join(rec, ...fromAsset.path.split("/")))).toBe(true);
    // A clip keeps its look.
    const logoClip = p.clips.find((c) => p.assets.find((a) => a.id === c.asset)?.name === "main logo.png")!;
    await fetch(srv.url + "/api/project", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...p, clips: p.clips.map((c) => (c.id === logoClip.id ? { ...c, chromaKey: { enabled: true, color: "blue", similarity: 0.2, blend: 0.1 }, transform: { ...c.transform, fit: "none", scale: 0.4, x: 900, y: 150 } } : c)) }) });
    const fromClip = await tools.json<{ path: string; comes_with: string }>("add_recurso", { clip: logoClip.id, folder: "Kept", allow_duplicate: true });
    const preset = (await sidecar()).files[fromClip.path].preset as { chromaKey: { color: string }; place: { anchor: string } };
    expect(preset.chromaKey.color).toBe("blue");
    expect(preset.place.anchor).toBe("top-right");
    expect(fromClip.comes_with).toContain("keyed blue");
    expect((await tools.call("add_recurso", { path: src, asset: music.id })).isError).toBe(true);
    expect((await tools.call("add_recurso", { path: src, folder: "../out" })).isError).toBe(true);
    const badPreset = await tools.call("add_recurso", { path: src, preset: { opacity: 7 }, allow_duplicate: true });
    expect(badPreset.isError).toBe(true);
    expect(textOf(badPreset)).toContain("opacity");
  });

  it("update_recurso: tags, preset, null, a folder's note and preset, move_to", async () => {
    await tools.json("update_recurso", { path: "Transitions/wipe.mp4", tags: ["wipe"], preset: { chromaKey: { color: "blue" } } });
    let s = await sidecar();
    expect(s.files["Transitions/wipe.mp4"]).toMatchObject({ tags: ["wipe"], preset: { chromaKey: { color: "blue" } } });
    const off = await tools.json<{ comes_with: string }>("update_recurso", { path: "Transitions/wipe.mp4", preset: { chromaKey: null } });
    expect(off.comes_with).not.toContain("keyed");
    await tools.json("update_recurso", { path: "Transitions/wipe.mp4", preset: null });
    s = await sidecar();
    expect(s.files["Transitions/wipe.mp4"].preset).toBeUndefined();
    await tools.json("update_recurso", { path: "Brand", note: "Logos and stamps", preset: { opacity: 0.9 } });
    s = await sidecar();
    expect(s.folders.Brand).toMatchObject({ note: "Logos and stamps", preset: { opacity: 0.9 } });
    const moved = await tools.json<{ path: string }>("update_recurso", { path: "Brand/Stamps/stamp.png", move_to: "Brand/Logos/stamp.png" });
    expect(moved.path).toBe("Brand/Logos/stamp.png");
    expect((await sidecar()).files["Brand/Logos/stamp.png"]).toMatchObject({ tags: ["selo"] });
    expect((await tools.call("update_recurso", { path: "Nope" })).isError).toBe(true);
  });

  it("a keyed file is noticed on adding; detect_chroma measures again", async () => {
    const keyed = path.join(dir, "keyed-intro.mp4");
    await writeFile(keyed, Buffer.concat([await readFile(path.join(proj, "media", "transicao_verde.mp4")), Buffer.from([1, 2, 3])]));
    // Added by the assistant, the file is keyed at once (the person did not see a dialog); `noticed` says so.
    const r = await tools.json<{ path: string; noticed?: { chroma: string } }>("add_recurso", { path: keyed, folder: "Stings" });
    expect(r.noticed?.chroma).toBe("magenta");
    expect(((await sidecar()).files[r.path].preset as { chromaKey: { color: string } }).chromaKey.color).toBe("magenta");
    await tools.json("update_recurso", { path: r.path, preset: null });
    const u = await tools.json<{ comes_with: string }>("update_recurso", { path: r.path, detect_chroma: true });
    expect(u.comes_with).toContain("keyed magenta");
    expect(((await sidecar()).files[r.path].preset as { chromaKey: { color: string } }).chromaKey.color).toBe("magenta");
    expect((await tools.call("update_recurso", { path: "Transitions/wipe.mp4", detect_chroma: true })).isError).toBe(true);
  });

  it("a new conversation sees the new counts", async () => {
    await tools.start(srv.url);
    expect(tools.prompt()).toMatch(/- Brand\/Logos\/ · 2 image/);
  });
});

describe("the texts for the model", () => {
  const folder = (i: number, files = 1, note?: string): ResourceOutline["folders"][number] => ({ path: `F${String(i).padStart(2, "0")}`, counts: { video: files, image: 0, audio: 0, animation: 0 }, ...(note ? { note } : {}) });

  it("resourcesSummary: 40 folder lines at most, long notes cut, 4,000 characters", () => {
    const many: ResourceOutline = { dir: "/x", total: 41, folders: Array.from({ length: 41 }, (_, i) => folder(i)) };
    const text = resourcesSummary(many, { engines: { remotion: false } });
    expect(text.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(40);
    expect(text).toContain("… and 1 more folders");
    const noted = resourcesSummary({ dir: "/x", total: 1, folders: [folder(1, 1, "n".repeat(300))] }, { engines: { remotion: false } });
    expect(noted).not.toContain("n".repeat(121));
    const big = resourcesSummary({ dir: "/x", total: 40, folders: Array.from({ length: 40 }, (_, i) => folder(i, 1, "word ".repeat(30))) }, { engines: { remotion: false } });
    expect(big.length).toBeLessThanOrEqual(4000);
    expect(big).toMatch(/… and \d+ more folders$/);
    expect(resourcesSummary({ dir: "/x", total: 0, folders: [] }, { engines: { remotion: false } })).toContain("Empty: nothing has been added yet.");
  });

  it("resourcesLines: 150 files at most, then a line that says how many more", () => {
    const items: RecursoItem[] = Array.from({ length: 160 }, (_, i) => ({ path: `A/f${i}.mp4`, name: `f${i}.mp4`, folder: "A", kind: "video", size: 1, duration: 3 }) as RecursoItem);
    const root: RecursoFolder = { path: "", name: "root", folders: [{ path: "A", name: "A", folders: [], items }], items: [] };
    const lines = resourcesLines({ root }, { engines: { remotion: false } });
    expect(lines).toHaveLength(151);
    expect(lines.at(-1)).toContain("… and 10 more files: list_recursos");
  });
});
