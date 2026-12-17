/**
 * The assistant's memory: the `remember` / `forget` / `memory_applied` tools
 * (src/server/memory-tools.ts), the cards they leave in the chat, the two buttons of a
 * card, and the candidates that turn a project's preference into a general one. The tools
 * are called through test/tool-caller.ts (the fake agent: never a real assistant).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { makeSample } from "../examples/make-sample.js";
import type { AutoEditRun } from "../src/core/auto-edit.js";
import type { Learning } from "../src/core/learning.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ChatItem, ChatState, MemoryView } from "../src/server/types.js";
import { freshDir } from "./helpers.js";
import { textOf, toolCaller, type ToolCaller } from "./tool-caller.js";

type MemoryItem = Extract<ChatItem, { kind: "memory" }>;
type Saved = Extract<MemoryItem, { action: "saved" | "updated" | "removed" }>;

interface Editor {
  srv: RunningServer;
  tc: ToolCaller;
  file: string;
}

let dir: string;
const editors: Editor[] = [];

/** An editor on its own project folder (they share the user's settings folder: the global memory and learning.json). */
async function open(name: string): Promise<Editor> {
  const folder = path.join(dir, name);
  await mkdir(folder, { recursive: true });
  const file = await makeSample(folder, { long: false });
  const tc = toolCaller();
  const srv = await startServer({ projectFile: file, port: 0, log: false, agentQuery: tc.query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
  const e = { srv, tc, file };
  editors.push(e);
  await tc.start(srv.url);
  return e;
}

const get = async <T>(e: Editor, url: string) => (await (await fetch(e.srv.url + url)).json()) as T;
const memory = (e: Editor) => get<MemoryView>(e, "/api/memory");
const learning = (e: Editor) => get<Learning>(e, "/api/learning");
const cards = async (e: Editor) => (await get<ChatState>(e, "/api/chat")).items.filter((i): i is MemoryItem => i.kind === "memory");
const saved = async (e: Editor) => (await cards(e)).filter((c): c is Saved => c.action !== "applied");

let a: Editor;

beforeAll(async () => {
  dir = await freshDir("memory-tools");
  a = await open("a");
});
afterAll(async () => {
  for (const e of editors) await e.srv.close();
});

describe("the memory tools", () => {
  it("the three tools are on the editor's server, with their labels", async () => {
    const tools = await a.tc.tools();
    for (const name of ["remember", "forget", "memory_applied"]) expect(tools, name).toContain(name);
  });

  it("remember: the item goes to the file with an id, a card to the chat, its details to learning.json", async () => {
    const r = await a.tc.json("remember", { scope: "global", text: "Always end with my logo,\nbottom right, for the last 3 s.", kind: "brand", evidence: "stated" });
    expect(r).toEqual({ ok: true, id: "g1", scope: "global" });
    const m = await memory(a);
    expect(m.global).toBe("- [g1] Always end with my logo, bottom right, for the last 3 s.\n");
    expect(await readFile(m.globalFile, "utf8")).toBe(m.global);
    expect(await saved(a)).toEqual([{ kind: "memory", action: "saved", scope: "global", id: "g1", text: "Always end with my logo, bottom right, for the last 3 s.", memoryKind: "brand" }]);
    expect((await learning(a)).memory["global:g1"]).toMatchObject({ kind: "brand", evidence: "stated", applied: 0 });

    // The same preference again changes nothing and shows nothing.
    expect(await a.tc.json("remember", { scope: "global", text: "always end with my logo, bottom right, for the last 3 s", kind: "brand" })).toEqual({ ok: true, id: "g1", already: true });
    expect((await memory(a)).global).toBe(m.global);
    expect(await saved(a)).toHaveLength(1);

    // A project's fact goes to the project's memory.
    expect(await a.tc.json("remember", { scope: "project", text: "The interviewee is Dr. Paulo Reis, cardiologist.", kind: "people" })).toEqual({ ok: true, id: "p1", scope: "project" });
    expect((await memory(a)).project).toBe("- [p1] The interviewee is Dr. Paulo Reis, cardiologist.\n");
    expect((await learning(a)).memory[`${a.file}:p1`]).toMatchObject({ kind: "people", evidence: "inferred" });
  });

  it("replaces: the same id with the new text; the wrong scope is refused and nothing is written", async () => {
    expect(await a.tc.json("remember", { scope: "global", text: "Always end with my logo, top left, for the last 2 s.", kind: "brand", replaces: "g1" })).toEqual({ ok: true, id: "g1", scope: "global" });
    expect((await memory(a)).global).toBe("- [g1] Always end with my logo, top left, for the last 2 s.\n");
    expect((await saved(a)).at(-1)).toMatchObject({ action: "updated", id: "g1", text: "Always end with my logo, top left, for the last 2 s." });

    const before = await memory(a);
    const n = (await saved(a)).length;
    const r = await a.tc.call("remember", { scope: "project", text: "Logo bottom right.", kind: "brand", replaces: "g1" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("replaces names a global memory: forget it there and remember here, or use the same scope");
    expect(await memory(a)).toEqual(before);
    expect(await saved(a)).toHaveLength(n);
    // An id that is not there.
    expect((await a.tc.call("remember", { scope: "global", text: "Something else.", kind: "style", replaces: "g9" })).isError).toBe(true);
  });

  it("memory_applied: one card with the texts, the use counted, unknown ids dropped", async () => {
    expect(await a.tc.json("memory_applied", { ids: ["g1", "p1", "g77"] })).toEqual({ ok: true, applied: 2 });
    expect((await cards(a)).at(-1)).toEqual({
      kind: "memory",
      action: "applied",
      items: [
        { scope: "global", id: "g1", text: "Always end with my logo, top left, for the last 2 s." },
        { scope: "project", id: "p1", text: "The interviewee is Dr. Paulo Reis, cardiologist." },
      ],
    });
    const l = await learning(a);
    expect(l.memory["global:g1"].applied).toBe(1);
    expect(l.memory["global:g1"].lastApplied).toBeGreaterThan(0);
    const none = await a.tc.call("memory_applied", { ids: ["g77"] });
    expect(none.isError).toBe(true);
    expect(textOf(none)).toContain("g1, p1");

    // During an auto edit, the run carries them (the card shows them under its steps).
    await a.tc.json("begin_auto_edit", { title: "With memories" });
    await a.tc.json("memory_applied", { ids: ["g1"] });
    await a.tc.json("memory_applied", { ids: ["g1", "p1"] });
    const run = (await get<{ run: AutoEditRun }>(a, "/api/auto-edit")).run;
    expect(run.memories).toEqual([
      { scope: "global", id: "g1", text: "Always end with my logo, top left, for the last 2 s." },
      { scope: "project", id: "p1", text: "The interviewee is Dr. Paulo Reis, cardiologist." },
    ]);
  });

  it("forget: the line goes, a card says so; an unknown id names the ones that exist", async () => {
    await a.tc.json("remember", { scope: "global", text: "No dissolves between cuts.", kind: "workflow" });
    expect(await a.tc.json("forget", { id: "g2" })).toEqual({ ok: true, id: "g2" });
    expect((await memory(a)).global).not.toContain("No dissolves");
    expect((await saved(a)).at(-1)).toEqual({ kind: "memory", action: "removed", scope: "global", id: "g2", text: "No dissolves between cuts." });
    expect((await learning(a)).memory["global:g2"]).toBeUndefined();
    const r = await a.tc.call("forget", { id: "g2" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('No memory item "g2". The ids that exist: g1, p1.');
  });

  it("the card's buttons: undo forgets the item and marks its card; move takes it to the other memory", async () => {
    await a.tc.json("remember", { scope: "project", text: "Yellow captions for this client.", kind: "decision" });
    const del = await fetch(a.srv.url + "/api/memory/items/p2", { method: "DELETE" });
    expect(del.status).toBe(200);
    expect((await memory(a)).project).not.toContain("Yellow captions");
    expect((await saved(a)).at(-1)).toMatchObject({ action: "saved", id: "p2", undone: true });
    expect((await fetch(a.srv.url + "/api/memory/items/p2", { method: "DELETE" })).status).toBe(404);

    // Move: out of its file, into the other one with a new id; the card follows.
    const moved = (await (await fetch(a.srv.url + "/api/memory/items/p1/move", { method: "POST" })).json()) as { item: { scope: string; id: string } };
    // The new id is the first above the ones in use there (g2 was forgotten).
    expect(moved.item).toMatchObject({ scope: "global", id: "g2" });
    const m = await memory(a);
    expect(m.project).not.toContain("Paulo Reis");
    expect(m.global).toContain("- [g2] The interviewee is Dr. Paulo Reis, cardiologist.");
    expect((await saved(a)).find((c) => c.text.includes("Paulo Reis"))).toMatchObject({ scope: "global", id: "g2" });
    const l = await learning(a);
    expect(l.memory[`${a.file}:p1`]).toBeUndefined();
    expect(l.memory["global:g2"]).toMatchObject({ kind: "people" });
    expect((await fetch(a.srv.url + "/api/memory/items/p9/move", { method: "POST" })).status).toBe(404);
  });

  it("a memory the person wrote by hand becomes items when the assistant first reads it", async () => {
    const m = await memory(a);
    await writeFile(m.projectFile, "# This video\n- prefers jump cuts\n- no intro card\n", "utf8");
    await a.tc.start(a.srv.url);
    expect(await readFile(m.projectFile, "utf8")).toBe("# This video\n- [p1] prefers jump cuts\n- [p2] no intro card\n");
    expect(a.tc.prompt()).toContain("<project-memory>\n# This video\n- [p1] prefers jump cuts\n- [p2] no intro card\n</project-memory>");
    // The conversation's own cards never go back to the model as text.
    expect(a.tc.agent.calls.at(-1)!.prompt).not.toContain("Paulo Reis");
  });
});

describe("project or general: the candidates", () => {
  const pref = "Captions in capitals, one line at a time.";
  // The block itself (the base skill names the tag in its text).
  const BLOCK = "<memory-candidates>\nPreferences the person showed in OTHER projects.";

  it("a project's preference is a candidate: other projects are told, this one is not", async () => {
    await a.tc.json("remember", { scope: "project", text: pref, kind: "style", evidence: "corrected" });
    // A fact about people is not a candidate.
    await a.tc.json("remember", { scope: "project", text: "The host is Ana Souza.", kind: "people" });
    const l = await learning(a);
    expect(l.candidates).toEqual([expect.objectContaining({ text: pref, kind: "style", projects: [a.file] })]);
    await a.tc.start(a.srv.url);
    expect(a.tc.prompt()).not.toContain(BLOCK);

    const b = await open("b");
    const sys = b.tc.prompt();
    expect(sys).toContain(BLOCK);
    expect(sys).toContain(`- [${l.candidates[0].id}] ${pref} (style; 1 project)\n</memory-candidates>`);
    expect(sys.indexOf(BLOCK)).toBeGreaterThan(sys.indexOf("</project-memory>"));
  });

  it("promotes: the assistant confirms it in a second project, and it becomes general", async () => {
    const b = editors[1];
    const id = (await learning(b)).candidates[0].id;
    const wrong = await b.tc.call("remember", { scope: "project", text: pref, kind: "style", promotes: id });
    expect(wrong.isError).toBe(true);
    const r = await b.tc.json<{ id: string }>("remember", { scope: "global", text: pref, kind: "style", evidence: "repeated", promotes: id });
    expect((await memory(b)).global).toContain(`- [${r.id}] ${pref}`);
    expect((await learning(b)).candidates).toEqual([]);
    await b.tc.start(b.srv.url);
    expect(b.tc.prompt()).not.toContain(BLOCK);
  });

  it("the same preference saved in three projects becomes general by itself", async () => {
    const b = editors[1];
    const c = await open("c");
    const text = "No music under interviews.";
    await a.tc.json("remember", { scope: "project", text, kind: "workflow" });
    await b.tc.json("remember", { scope: "project", text: "no music under interviews", kind: "workflow" });
    expect((await learning(c)).candidates).toEqual([expect.objectContaining({ text, projects: [a.file, b.file] })]);
    expect((await memory(c)).global).not.toContain("No music under interviews");

    const r = await c.tc.json<{ id: string; scope: string }>("remember", { scope: "project", text, kind: "workflow" });
    expect(r.scope).toBe("project");
    const m = await memory(c);
    expect(m.project).toContain(text);
    expect(m.global).toMatch(/- \[g\d+\] No music under interviews\./);
    expect((await learning(c)).candidates).toEqual([]);
    // Two cards: the project's, and the general one it became.
    const last = (await saved(c)).slice(-2);
    expect(last.map((x) => [x.action, x.scope])).toEqual([["saved", "project"], ["saved", "global"]]);
    const gid = last[1].id;
    expect((await learning(c)).memory[`global:${gid}`]).toMatchObject({ kind: "workflow", evidence: "repeated" });
  });

  it("moving a project's preference to the general memory settles its candidate", async () => {
    const r = await a.tc.json<{ id: string }>("remember", { scope: "project", text: "Lower thirds in the brand's blue.", kind: "brand" });
    expect((await learning(a)).candidates.map((c) => c.text)).toEqual(["Lower thirds in the brand's blue."]);
    expect((await fetch(a.srv.url + `/api/memory/items/${r.id}/move`, { method: "POST" })).status).toBe(200);
    expect((await learning(a)).candidates).toEqual([]);
  });
});
