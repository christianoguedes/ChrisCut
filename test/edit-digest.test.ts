/**
 * The edit digest on the server (src/server/edit-digest.ts): written while a final render runs,
 * indexed in learning.json, told to the assistant, forgotten on request. Real renders of a small
 * sample; the narrative request is scripted (the `editDigest: { query }` server option) and the
 * chat is the fake agent: never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { makeSample } from "../examples/make-sample.js";
import { contentKey } from "../src/core/content-key.js";
import type { Learning } from "../src/core/learning.js";
import type { EditDigest, Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ChatItem, ChatState, JobSummary, ProjectSnapshot } from "../src/server/types.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";
import { textOf } from "./tool-caller.js";
import type { ToolResult } from "../src/server/chat-extensions.js";

/** The undo window of this file's server: long enough for a render on a busy machine (the app's own is 15 s). */
const UNDO_TEST_MS = 10 * 60_000;
const msg = (m: unknown) => m as SDKMessage;
const answer = (o: Record<string, unknown> = {}) => ({
  summary: "Um vídeo curto de teste com tom contínuo.",
  line: "vídeo de teste, 4 s, 9:16",
  style: ["Cortes secos"],
  asked: ["Legendas amarelas"],
  changes: [],
  overall: "",
  memories: [],
  ...o,
});

describe("the edit digest", () => {
  let srv: RunningServer;
  let dir: string;
  let file: string;
  let settings: UserSettings;
  const agent = fakeAgent();
  const calls: { text: string; system: string; renderStatus: string[] }[] = [];
  /** What the scripted narrative answers next: an object, "throw", or "bad" (not JSON-valid). */
  const answers: unknown[] = [];
  const query: VisionQuery = ({ prompt, options }) =>
    (async function* () {
      let content: { type: string; text?: string }[] = [];
      for await (const m of prompt) content = m.message.content as typeof content;
      const jobs = (await (await fetch(srv.url + "/api/jobs")).json()) as JobSummary[];
      calls.push({ text: content.find((b) => b.type === "text")?.text ?? "", system: String(options.systemPrompt), renderStatus: jobs.filter((j) => j.type === "render").map((j) => j.status) });
      const a = answers.length ? answers.shift() : answer();
      if (a === "throw") throw new Error("no assistant");
      yield msg({ type: "system", subtype: "init", session_id: "d1" });
      yield msg({ type: "result", subtype: "success", is_error: false, result: "", structured_output: a === "bad" ? { nope: 1 } : a, session_id: "d1" });
    })();

  const get = async <T>(url: string) => (await (await fetch(srv.url + url)).json()) as T;
  const send = (url: string, body: unknown, method = "POST") => fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const project = async () => (await get<ProjectSnapshot>("/api/project")).project;
  const onDisk = async () => JSON.parse(await readFile(file, "utf8")) as Project;
  const learning = () => get<Learning>("/api/learning");
  const digestState = () => get<{ digest: EditDigest | null; saved: { id: string; text: string }[]; state: string }>("/api/digest");
  const idle = async () => {
    for (let i = 0; i < 300; i++) {
      if (!(await get<ChatState>("/api/chat")).busy) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("chat still busy");
  };
  /** A render to its end; then the digest's commit (waits for the `renders` it should reach). */
  const render = async (body: Record<string, unknown> = {}, o: { renders?: number } = {}) => {
    const job = (await (await send("/api/render", body)).json()) as JobSummary;
    await expect.poll(async () => (await get<JobSummary>(`/api/jobs/${job.id}`)).status, { timeout: 60_000 }).toBe("done");
    if (o.renders !== undefined) await expect.poll(async () => (await digestState()).digest?.renders, { timeout: 30_000 }).toBe(o.renders);
    await expect.poll(async () => (await digestState()).state).toBe("idle");
    return job;
  };
  const put = (p: Project) => send("/api/project", p, "PUT");

  beforeAll(async () => {
    dir = await freshDir("edit-digest");
    file = await makeSample(path.join(dir, "proj"), { long: false });
    settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
    srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, settings, agentQuery: agent.query, editDigest: { query, graceMs: 3000, undoMs: UNDO_TEST_MS } });
  }, 120_000);
  afterAll(async () => {
    await srv?.close();
  });

  let first: EditDigest;
  let memId = "";
  it("a final render writes the record, asked while the render runs, with what was asked in the conversations", async () => {
    agent.script.push([{ text: "Feito." }]);
    expect((await send("/api/chat", { text: "Deixe as legendas amarelas, sempre" })).status).toBe(202);
    await idle();
    answers.push(
      answer({
        memories: [{ scope: "global", text: "Legendas sempre amarelas.", kind: "style", evidence: "stated" }],
        requests: [
          { known: null, label: "Logo no canto", meaning: "Coloque a logo no canto superior direito", type: "logo", file: "logo" },
          // A setting of the editor is counted by the editor, never a request.
          { known: null, label: "Com legendas", meaning: "Legendas no vídeo", type: "text", file: null },
        ],
      }),
    );
    await render({}, { renders: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].renderStatus.some((s) => s === "running" || s === "queued")).toBe(true);
    expect(calls[0].text).toMatch(/<facts>\nkind: (talk|footage|animated) · 9:16 1080×1920/);
    expect(calls[0].text).toMatch(/<asked>\n\d{4}-\d\d-\d\d: Deixe as legendas amarelas, sempre\n<\/asked>/);
    expect(calls[0].system).toContain("You write the edit digest of a video editor (ChrisCut)");
    first = (await onDisk()).digest!;
    expect(first).toMatchObject({ v: 1, renders: 1, by: "assistant", summary: "Um vídeo curto de teste com tom contínuo.", style: ["Cortes secos"] });
    expect(first.id).toMatch(/^e[a-z0-9]{8}$/);
    expect(first.facts?.format.aspect).toBe("9:16");
    const l = await learning();
    expect(l.edits.map((e) => e.id)).toEqual([first.id]);
    expect(l.style.obs.filter((o) => o.edit === first.id).length).toBeGreaterThan(3);
    // The requests are chips of the next edit, with the file they used.
    expect(calls[0].text).toMatch(/<files>\n[\s\S]*\[logo\] logo\.png/);
    expect(l.asks).toHaveLength(1);
    expect(l.asks[0]).toMatchObject({ label: "Logo no canto", type: "logo", file: path.join(path.dirname(file), "media", "logo.png"), uses: [{ edit: first.id, title: "Exemplo" }] });
    // The memory of the answer: saved with its chat card, and listed for the render's done line.
    const st = await digestState();
    expect(st.saved.map((s) => s.text)).toEqual(["Legendas sempre amarelas."]);
    memId = st.saved[0].id;
    const cards = (await get<ChatState>("/api/chat")).items.filter((i): i is Extract<ChatItem, { kind: "memory" }> => i.kind === "memory");
    expect(cards.at(-1)).toMatchObject({ action: "saved", text: "Legendas sempre amarelas." });
  }, 120_000);

  it("the digest is the server's: a save never changes it, it is no conflict and no content change", async () => {
    const p = await project();
    expect(p.digest?.id).toBe(first.id);
    // A page holding the key from before the digest was written saves without a conflict.
    const base = contentKey({ ...p, digest: undefined });
    expect(contentKey(p)).toBe(base);
    const r = await fetch(srv.url + "/api/project", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-chris-base": base },
      body: JSON.stringify({ ...p, name: "Renomeado", digest: { ...first, summary: "falso", renders: 9 } }),
    });
    expect(r.status).toBe(200);
    const after = await onDisk();
    expect(after.name).toBe("Renomeado");
    expect(after.digest).toEqual(first);
    // The assistant's patch cannot touch it either.
    agent.script.push([{ tools: [{ name: "patch_project", input: { ops: [{ op: "remove", path: "/digest" }] } }] }, { text: "ok" }]);
    await send("/api/chat", { text: "tire o digest" });
    await idle();
    expect((await onDisk()).digest).toEqual(first);
  }, 60_000);

  it("a second render with nothing new asks nothing; a change is noted; a draft render makes nothing", async () => {
    // The message of the test before is a new request: worded again.
    await render({}, { renders: 2 });
    expect(calls).toHaveLength(2);
    expect(calls[1].text).toContain(": tire o digest\n</asked>");
    await render({}, { renders: 3 });
    expect(calls).toHaveLength(2);
    // Forgetting the saved memory: the digest does not save it again.
    expect((await fetch(srv.url + `/api/memory/items/${memId}`, { method: "DELETE" })).status).toBe(200);
    expect((await learning()).forgotten.map((f) => f.key)).toContain("Legendas sempre amarelas.");

    const p = await project();
    await put({ ...p, clips: p.clips.filter((c) => c.id !== "c2") });
    answers.push(answer({ changes: ["Tirou um clipe"], memories: [{ scope: "global", text: "Legendas sempre amarelas.", kind: "style", evidence: "stated" }] }));
    await render({}, { renders: 4 });
    expect(calls).toHaveLength(3);
    expect(calls[2].text).toContain("<changed>\n");
    expect(calls[2].text).toContain("<forgotten>\nmemory: Legendas sempre amarelas.\n</forgotten>");
    const d = (await onDisk()).digest!;
    expect(d).toMatchObject({ id: first.id, first: first.first, renders: 4 });
    expect(d.changes?.at(-1)?.text).toBe("Tirou um clipe");
    expect((await digestState()).saved).toEqual([]);

    await render({ draft: true });
    await render({ range: { start: 0, end: 1 } });
    expect((await onDisk()).digest!.renders).toBe(4);
    expect(calls).toHaveLength(3);
  }, 180_000);

  it("without the narrative (Learn by itself off, an error, a bad answer): the facts-only wording", async () => {
    await settings.update({ memoryAuto: false });
    let p = await project();
    await put({ ...p, name: "Outro nome" });
    await render({}, { renders: 5 });
    expect(calls).toHaveLength(3);
    expect((await onDisk()).digest).toMatchObject({ by: "facts", renders: 5 });
    await settings.update({ memoryAuto: true });
    p = await project();
    await put({ ...p, name: "Mais um nome" });
    answers.push("bad", "bad");
    const job = await render({}, { renders: 6 });
    expect(calls).toHaveLength(5);
    expect((await onDisk()).digest).toMatchObject({ by: "facts" });
    expect((await get<JobSummary>(`/api/jobs/${job.id}`)).status).toBe("done");
  }, 180_000);

  it("Learn from this edit off: nothing is written, the edit leaves the index; undo brings it back", async () => {
    // (a render runs between the action and its undo: the undo's window here is UNDO_TEST_MS, not the app's 15 s,
    // which a render on a busy machine outlasts)
    const r = (await (await send("/api/digest/off", { off: true })).json()) as { digest: EditDigest; undo: string };
    expect(r.digest).toMatchObject({ id: first.id, off: true, renders: 0 });
    expect(Object.keys(r.digest).sort()).toEqual(["at", "first", "id", "key", "off", "rendered", "renders", "v"]);
    expect((await learning()).edits).toEqual([]);
    expect((await learning()).forgotten.some((f) => f.what === "edit" && f.key === first.id)).toBe(true);
    const n = calls.length;
    await render();
    expect(calls).toHaveLength(n);
    expect((await onDisk()).digest?.off).toBe(true);
    expect((await (await send("/api/learning/undo", { token: r.undo })).json()) as Learning).toMatchObject({ edits: [{ id: first.id }] });
    expect((await onDisk()).digest?.renders).toBe(6);
  }, 120_000);

  it("a request taken off the chips: a tombstone, undo, and allowed again", async () => {
    const [a] = (await learning()).asks;
    const { undo } = (await (await send(`/api/learning/asks/${a.id}`, undefined, "DELETE")).json()) as { undo: string };
    let l = await learning();
    expect(l.asks).toEqual([]);
    expect(l.forgotten.some((f) => f.what === "ask" && f.key === a.label)).toBe(true);
    expect((await send(`/api/learning/asks/${a.id}`, undefined, "DELETE")).status).toBe(404);
    expect((await send("/api/learning/undo", { token: undo })).status).toBe(200);
    l = await learning();
    expect(l.asks.map((x) => x.label)).toEqual([a.label]);
    expect(l.forgotten.some((f) => f.what === "ask")).toBe(false);
  });

  it("the index, its forget routes and their undo", async () => {
    const edits = await get<{ id: string; here: boolean; missing: boolean; digest?: unknown }[]>("/api/edits");
    expect(edits).toEqual([expect.objectContaining({ id: first.id, here: true, missing: false })]);
    expect(edits[0].digest).toBeUndefined();
    expect(((await get<{ digest: EditDigest }>(`/api/edits/${first.id}`)).digest).id).toBe(first.id);
    expect((await fetch(srv.url + "/api/edits/e00000000")).status).toBe(404);

    // F4: a style value.
    const obs = (await learning()).style.obs.find((o) => o.field === "format.aspect")!;
    const s = (await (await send("/api/learning/style/forget", { kind: obs.kind, field: obs.field, value: obs.value })).json()) as { undo: string };
    let l = await learning();
    expect(l.style.obs.some((o) => o.field === "format.aspect")).toBe(false);
    expect(l.forgotten.some((f) => f.what === "style" && f.key === `${obs.kind}|format.aspect|${obs.value}`)).toBe(true);
    await send("/api/learning/undo", { token: s.undo });
    expect((await learning()).style.obs.some((o) => o.field === "format.aspect")).toBe(true);

    // F3: the open project's edit.
    const del = (await (await fetch(srv.url + `/api/edits/${first.id}`, { method: "DELETE" })).json()) as { undo: string };
    expect((await onDisk()).digest?.off).toBe(true);
    expect((await learning()).edits).toEqual([]);
    await send("/api/learning/undo", { token: del.undo });
    expect((await onDisk()).digest?.off).toBeUndefined();

    // F5: everything learned.
    const reset = (await (await send("/api/learning/reset", {})).json()) as { undo: string };
    l = await learning();
    expect(l).toMatchObject({ edits: [], style: { obs: [], summary: null }, journey: { runs: [] } });
    expect(l.resetAt).toBeGreaterThan(0);
    await send("/api/learning/undo", { token: reset.undo });
    expect((await learning()).edits.map((e) => e.id)).toEqual([first.id]);
    // "Allow again" lifts a tombstone.
    await send("/api/learning/forgotten/allow", { what: "memory", key: "Legendas sempre amarelas." });
    expect((await learning()).forgotten.some((f) => f.key === "Legendas sempre amarelas.")).toBe(false);
  }, 60_000);

  it("the assistant: <this-edit> in its instructions, list_edits, read_edit, forget s:…", async () => {
    agent.script.push([{ tools: [{ name: "list_edits", input: { query: "MAIS nóme" } }, { name: "read_edit", input: { id: first.id } }] }, { text: "ok" }]);
    await send("/api/chat", { text: "como foi?" });
    await idle();
    const call = agent.calls.at(-1)!;
    const sys = String((call.options as { systemPrompt?: { append?: string } }).systemPrompt?.append ?? "");
    expect(sys).toContain(`<this-edit id="${first.id}"`);
    // One edit is no habit yet (PROFILE_MIN_SUPPORT).
    expect(sys).not.toContain("<style-profile>\nWhat this person usually chooses");
    expect(sys).not.toContain("<recent-edits>\nThe person's");
    const results = agent.results.at(-1)!.map((r) => textOf(r.result as ToolResult));
    expect(JSON.parse(results[0])).toMatchObject({ edits: [{ id: first.id, here: true, available: true }] });
    expect(results[1]).toContain(`<this-edit id="${first.id}"`);
    expect(results[1]).toContain("reuse: {");

    const field = (await learning()).style.obs.find((o) => o.field === "format.aspect")!;
    agent.script.push([{ tools: [{ name: "forget", input: { id: `s:${field.kind}:format.aspect` } }] }, { text: "ok" }]);
    await send("/api/chat", { text: "esquece o formato" });
    await idle();
    expect(JSON.parse(textOf(agent.results.at(-1)![0].result as ToolResult))).toMatchObject({ ok: true, removed: `${field.kind} format.aspect = ${field.value}` });
    expect((await learning()).forgotten.some((f) => f.key === `${field.kind}|format.aspect|${field.value}`)).toBe(true);
  }, 60_000);

  it("another project: the first one is a recent edit there; a build's provisional record, undone with the build", async () => {
    const other = await makeSample(path.join(dir, "other"), { long: false });
    await send("/api/project/open", { file: other });
    agent.script.push([{ text: "oi" }]);
    await send("/api/chat", { text: "oi" });
    await idle();
    const sys = String((agent.calls.at(-1)!.options as { systemPrompt?: { append?: string } }).systemPrompt?.append ?? "");
    expect(sys).toContain(`<recent-edits>\nThe person's latest edits in other projects, newest first.`);
    expect(sys).toContain(`[${first.id}]`);
    expect(sys).not.toContain("<this-edit id=");

    agent.script.push([
      { tools: [{ name: "begin_auto_edit", input: { title: "Curto" } }, { name: "patch_project", input: { ops: [{ op: "replace", path: "/name", value: "Montado" }] } }] },
      { tools: [{ name: "auto_edit_progress", input: { steps: [{ id: "build", label: "Montagem", state: "done" }], report: "Pronto." } }] },
      { text: "Pronto." },
    ]);
    await send("/api/chat", { text: "edite", autoEdit: {} });
    await idle();
    const prov = JSON.parse(await readFile(other, "utf8")).digest as EditDigest;
    expect(prov).toMatchObject({ renders: 0, rendered: 0, by: "facts" });
    expect((await learning()).edits.map((e) => e.id)).toContain(prov.id);
    expect((await send("/api/auto-edit/undo", {})).status).toBe(200);
    await expect.poll(async () => JSON.parse(await readFile(other, "utf8")).digest).toBeUndefined();
    expect((await learning()).edits.map((e) => e.id)).not.toContain(prov.id);
  }, 60_000);
});
