/**
 * Frame markup on the server (docs/PLAN-FRAME-MARKUP.md, package 3): the frame
 * route, attachments served back to the page (and nothing else), writing over
 * a pending picture, and the `<frame-marks>` block reaching both kinds of
 * assistant. Fake agents only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { makeSample } from "../examples/make-sample.js";
import { setLocale } from "../src/i18n/index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ChatItem, ChatState } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a10000000049454e44ae426082", "hex");
const marks = [
  { id: "a", kind: "arrow", color: "#ff4d4d", width: 4, x1: 100, y1: 100, x2: 400, y2: 300 },
  { id: "t", kind: "text", color: "#ffd23f", width: 4, x: 50, y: 500, size: 40, text: "logo aqui" },
];

let srv: RunningServer;
let dir: string;
const agent = fakeAgent();
const post = (url: string, body: unknown) => fetch(srv.url + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(url: string) => (await (await fetch(srv.url + url)).json()) as T;
const attach = async (name: string, bytes: Buffer, replace?: string) =>
  (await (await fetch(`${srv.url}/api/chat/attach?name=${encodeURIComponent(name)}${replace ? `&replace=${encodeURIComponent(replace)}` : ""}`, { method: "POST", body: new Uint8Array(bytes) })).json()) as { path: string; size: number };
const idle = () => expect.poll(async () => (await get<ChatState>("/api/chat")).busy, { timeout: 30_000 }).toBe(false);

beforeAll(async () => {
  setLocale("en-US");
  dir = await freshDir("markup-server");
  srv = await startServer({ projectFile: await makeSample(dir, { long: false }), port: 0, log: false, agentQuery: agent.query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
});
afterAll(async () => {
  await srv?.close();
});

describe("frame markup: routes", () => {
  it("GET /api/frame answers a PNG; a bad time is 400", async () => {
    const r = await fetch(srv.url + "/api/frame?t=1");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    const b = Buffer.from(await r.arrayBuffer());
    expect([...b.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect((await fetch(srv.url + "/api/frame?t=abc")).status).toBe(400);
    expect((await fetch(srv.url + "/api/frame?t=-1")).status).toBe(400);
    expect((await fetch(srv.url + "/api/frame")).status).toBe(400);
  }, 60_000);

  it("an attachment comes back; nothing outside the attachments folder does", async () => {
    const a = await attach("pic.png", PNG);
    expect(a.path).toBe("attachments/pic.png");
    const r = await fetch(`${srv.url}/api/chat/file?path=${encodeURIComponent(a.path)}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await r.arrayBuffer()).equals(PNG)).toBe(true);
    await writeFile(path.join(dir, "attachments", "notes.txt"), "x");
    await writeFile(path.join(dir, "x.png"), PNG);
    for (const p of ["../x.png", "attachments/../x.png", path.join(dir, "x.png"), "x.png", "attachments/notes.txt", "attachments/none.png", "attachments", ""]) {
      expect((await fetch(`${srv.url}/api/chat/file?path=${encodeURIComponent(p)}`)).status, p).toBe(404);
    }
    const project = (await get<{ file: string }>("/api/project")).file;
    expect((await fetch(`${srv.url}/api/chat/file?path=${encodeURIComponent(path.basename(project))}`)).status).toBe(404);
  });

  it("replace= writes over an attachment; outside the folder it is a new file", async () => {
    const a = await attach("frame-1.png", PNG);
    const bigger = Buffer.concat([PNG, Buffer.from("more")]);
    const b = await attach("frame-1.png", bigger, a.path);
    expect(b.path).toBe(a.path);
    expect(b.size).toBe(bigger.length);
    const c = await attach("frame-1.png", PNG, "../x.png");
    expect(c.path).toBe("attachments/frame-1_2.png");
    expect((await readFile(path.join(dir, "x.png"))).equals(PNG)).toBe(true);
  });
});

describe("frame markup: the chat message", () => {
  it("the model gets the block, the clean frame's path and the mark lines; the item keeps the count", async () => {
    const marked = await attach("frame-00-00-01-00-marked.png", PNG);
    const clean = await attach("frame-00-00-01-00.png", PNG);
    agent.script.push([{ text: "ok" }]);
    const r = await post("/api/chat", {
      text: "tira isso",
      files: [marked.path],
      context: {
        time: 1,
        frameMarks: [
          { file: marked.path, original: clean.path, time: 1, size: { width: 540, height: 960 }, marks },
          { file: "../outside.png", time: 1, size: { width: 10, height: 10 }, marks },
        ],
      },
    });
    expect(r.status).toBe(202);
    await idle();
    const prompt = agent.calls.at(-1)!.prompt;
    expect(prompt).toContain("<frame-marks>");
    expect(prompt).toContain("</frame-marks>");
    expect(prompt).toContain(`picture 1: "${marked.path}" (with the marks); without marks: "${clean.path}"`);
    expect(prompt).toMatch(/1\. arrow, red, from 200,200 .* to 800,600/);
    expect(prompt).toMatch(/2\. text "logo aqui", yellow, at 100,1000/);
    expect(prompt).toContain(`- ${clean.path}`);
    expect(prompt).not.toContain("outside.png");
    expect(prompt).not.toContain("picture 2");
    expect(prompt.indexOf("<frame-marks>")).toBeGreaterThan(prompt.indexOf("[Files the person attached"));
    expect(prompt.endsWith("tira isso")).toBe(true);
    // The context the model reads in <editor> does not carry the raw marks.
    expect(prompt).not.toContain('"kind":"arrow"');
    const st = await get<ChatState>("/api/chat");
    const user = st.items.filter((i): i is Extract<ChatItem, { kind: "user" }> => i.kind === "user").at(-1)!;
    expect(user.files).toEqual([marked.path]);
    expect(user.frameMarks).toEqual([{ file: marked.path, time: 1, count: 2 }]);
    expect((agent.calls.at(-1)!.options.systemPrompt as { append: string }).append).toContain("the message then carries a `<frame-marks>` block");
  });

  it("bad marks are dropped, the message still goes", async () => {
    const marked = await attach("bad.png", PNG);
    agent.script.push([{ text: "ok" }]);
    expect((await post("/api/chat", { text: "olha", files: [marked.path], context: { frameMarks: [{ file: marked.path, size: { width: 10, height: 10 }, marks: [{ ...marks[0], color: "red" }] }] } })).status).toBe(202);
    await idle();
    expect(agent.calls.at(-1)!.prompt).not.toContain("<frame-marks>");
  });
});

describe("frame markup with an ACP assistant", () => {
  let acp: RunningServer;
  let adir: string;
  const logFile = () => path.join(adir, "acp-log.jsonl");

  beforeAll(async () => {
    adir = await freshDir("markup-server-acp");
    const file = await makeSample(path.join(adir, "proj"), { long: false });
    const d = path.join(adir, "agents", "gemini", "0.0.1");
    await mkdir(d, { recursive: true });
    await copyFile(path.resolve(import.meta.dirname, "fake-acp-agent.mjs"), path.join(d, "agent.mjs"));
    await writeFile(path.join(adir, "agents", "gemini", "installed.json"), JSON.stringify({ version: "0.0.1", file: "agent.mjs", runner: "node" }));
    process.env.FAKE_ACP_LOG = logFile();
    acp = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, agents: { dir: path.join(adir, "agents"), searchSystem: false } });
  });
  afterAll(async () => {
    delete process.env.FAKE_ACP_LOG;
    await acp?.close();
  });

  it("the same block reaches it", async () => {
    const p = (u: string, body: unknown) => fetch(acp.url + u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(((await (await p("/api/chat/config", { agent: "gemini" })).json()) as ChatState).agent).toBe("gemini");
    const up = (await (await fetch(`${acp.url}/api/chat/attach?name=m.png`, { method: "POST", body: new Uint8Array(PNG) })).json()) as { path: string };
    expect((await p("/api/chat", { text: "veja a marca", files: [up.path], context: { frameMarks: [{ file: up.path, time: 0.5, size: { width: 1080, height: 1920 }, marks }] } })).status).toBe(202);
    await expect.poll(async () => ((await (await fetch(acp.url + "/api/chat")).json()) as ChatState).busy, { timeout: 30_000 }).toBe(false);
    const prompts = (await readFile(logFile(), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.method === "session/prompt");
    const text = prompts.at(-1).params.prompt[0].text as string;
    expect(text).toContain("<frame-marks>");
    expect(text).toMatch(/1\. arrow, red, from 100,100/);
    expect(text).toContain(`- ${up.path}`);
  });

  it("the time and the marked range reach it too", async () => {
    const p = (u: string, body: unknown) => fetch(acp.url + u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await p("/api/chat", { text: "o que é dito aqui?", context: { time: 2, marks: { in: 1, out: 3 } } })).status).toBe(202);
    await expect.poll(async () => ((await (await fetch(acp.url + "/api/chat")).json()) as ChatState).busy, { timeout: 30_000 }).toBe(false);
    const prompts = (await readFile(logFile(), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.method === "session/prompt");
    const text = prompts.at(-1).params.prompt[0].text as string;
    expect(text).toContain("time: 00:02.000");
    expect(text).toContain("marked range: 00:01.000 → 00:03.000");
  });
});
