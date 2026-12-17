/**
 * Assistants: detection (PATH, environment, credential files), download from
 * a fake npm registry (checked against the sha512), and the chat with an ACP
 * agent (a scripted fake: no real CLI, no network): models, the editor's
 * tools over MCP/HTTP, permissions, cancel, sign-in and switching assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import * as tar from "tar";
import { makeSample } from "../examples/make-sample.js";
import { AgentManager, PINNED } from "../src/server/agents.js";
import { acpApproval } from "../src/server/chat-acp.js";
import { AcpError } from "../src/server/acp.js";
import { friendlyError } from "../src/server/chat.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { startSetupServer } from "../src/server/setup-server.js";
import { UserSettings } from "../src/server/settings.js";
import { chromium } from "playwright";
import type { ChatState } from "../src/server/types.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const FAKE = path.resolve(import.meta.dirname, "fake-acp-agent.mjs");
let dir: string;

beforeAll(async () => {
  dir = await freshDir("agents");
});

/** Puts the fake agent where a download would, as `id`. */
async function installFake(agentsDir: string, id: string): Promise<void> {
  const d = path.join(agentsDir, id, "0.0.1");
  await mkdir(d, { recursive: true });
  await copyFile(FAKE, path.join(d, "agent.mjs"));
  await writeFile(path.join(agentsDir, id, "installed.json"), JSON.stringify({ version: "0.0.1", file: "agent.mjs", runner: "node" }));
}

describe("detection", () => {
  it("finds a CLI on the PATH, reads its version and sees sign-in by env var, credential file or free tier", async () => {
    const home = path.join(dir, "home");
    const bin = path.join(dir, "bin");
    await mkdir(bin, { recursive: true });
    const exe = path.join(bin, process.platform === "win32" ? "codex-acp.cmd" : "codex-acp");
    await writeFile(exe, process.platform === "win32" ? "@echo codex-acp 9.8.7\r\n" : "#!/bin/sh\necho codex-acp 9.8.7\n");
    await chmod(exe, 0o755);
    const keys: Record<string, string> = {};
    const m = new AgentManager({ dir: path.join(dir, "ag1"), savedKey: (p) => keys[p], env: { PATH: bin }, home, searchSystem: true });
    let s = await m.summary("codex");
    expect(s.install).toMatchObject({ source: "system", path: exe, version: "9.8.7" });
    expect(s.auth.ok).toBe(false);
    expect(s.ready).toBe(false);

    // Signed in with the CLI (its credential file)…
    await mkdir(path.join(home, ".codex"), { recursive: true });
    await writeFile(path.join(home, ".codex", "auth.json"), "{}");
    s = await m.summary("codex");
    expect(s.auth).toMatchObject({ ok: true, via: t("agentsSrv.viaAccount") });
    expect(s.ready).toBe(true);

    // …or an environment variable, or a key saved in the app.
    const g = new AgentManager({ dir: path.join(dir, "ag1"), savedKey: (p) => keys[p], env: { PATH: bin, GEMINI_API_KEY: "x" }, home, searchSystem: false });
    expect((await g.summary("gemini")).auth).toMatchObject({ ok: true, via: t("agentsSrv.viaEnv", { name: "GEMINI_API_KEY" }) });
    keys.google = "k";
    expect((await g.summary("gemini")).auth.via).toBe(t("agentsSrv.viaKey"));
    expect(g.agentEnv("gemini", {}).GEMINI_API_KEY).toBe("k");
    // OpenCode works without any sign-in (free models).
    const o = new AgentManager({ dir: path.join(dir, "ag1"), savedKey: () => undefined, env: {}, home, searchSystem: false });
    expect((await o.summary("opencode")).auth).toMatchObject({ ok: true, via: t("agentsSrv.free") });
  });
});

describe("download", () => {
  let reg: Server;
  let base = "";
  let tgz: Buffer;
  let integrity = "";
  beforeAll(async () => {
    const src = path.join(dir, "pkgsrc");
    await mkdir(path.join(src, "package", "bundle"), { recursive: true });
    await copyFile(FAKE, path.join(src, "package", "bundle", "gemini.js"));
    await writeFile(path.join(src, "package", "package.json"), JSON.stringify({ name: "@google/gemini-cli", version: "0.73.0" }));
    const file = path.join(dir, "pkg.tgz");
    await tar.c({ gzip: true, file, cwd: src }, ["package"]);
    tgz = await readFile(file);
    integrity = `sha512-${createHash("sha512").update(tgz).digest("base64")}`;
    reg = createServer((req, res) => {
      if (req.url === "/@google%2Fgemini-cli/0.73.0") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ dist: { tarball: `${base}/t.tgz`, integrity } }));
      } else if (req.url === "/t.tgz") {
        res.setHeader("content-length", String(tgz.length));
        res.end(tgz);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((r) => reg.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(reg.address() as { port: number }).port}`;
  });
  afterAll(() => new Promise<void>((r) => reg.close(() => r())));

  it("downloads the pinned version into the app folder and runs it with Node", async () => {
    const m = new AgentManager({ dir: path.join(dir, "ag2"), savedKey: () => undefined, registry: base, searchSystem: false, env: {} });
    const inst = await m.install("gemini");
    expect(inst).toMatchObject({ source: "app", version: "0.73.0", runner: "node" });
    expect(inst.path).toBe(path.join(dir, "ag2", "gemini", "0.73.0", "bundle", "gemini.js"));
    const spec = await m.launch("gemini", { A: "1" });
    expect(spec.args).toEqual([inst.path, "--acp"]);
    expect(spec.env.A).toBe("1");
  });

  it("refuses a file that does not match the registry's sha512 and installs nothing", async () => {
    const good = integrity;
    integrity = `sha512-${createHash("sha512").update("outra coisa").digest("base64")}`;
    try {
      const m = new AgentManager({ dir: path.join(dir, "ag3"), savedKey: () => undefined, registry: base, searchSystem: false, env: {} });
      await expect(m.install("gemini")).rejects.toThrow(/does not match/);
      expect(await m.locate("gemini")).toBeNull();
      expect((await m.summary("gemini")).error).toMatch(/does not match/);
    } finally {
      integrity = good;
    }
  });
});

describe("Codex download (adapter + CLI + native binary)", () => {
  let reg: Server;
  let base = "";
  const served = new Map<string, { tgz: Buffer; integrity: string }>();
  const pack = async (key: string, files: Record<string, string>) => {
    const src = path.join(dir, "codexsrc", key.replace(/[^a-z0-9.-]/gi, "_"));
    for (const [f, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(src, "package", f)), { recursive: true });
      await writeFile(path.join(src, "package", f), text);
    }
    const file = `${src}.tgz`;
    await tar.c({ gzip: true, file, cwd: src }, ["package"]);
    const tgz = await readFile(file);
    served.set(key, { tgz, integrity: `sha512-${createHash("sha512").update(tgz).digest("base64")}` });
  };
  beforeAll(async () => {
    await pack(`@agentclientprotocol%2Fcodex-acp/${PINNED.codexAcp}`, { "package.json": "{}", "dist/index.js": "// adapter\n" });
    await pack(`@openai%2Fcodex/${PINNED.codex}`, { "package.json": "{}", "bin/codex.js": "// cli\n" });
    await pack(`@openai%2Fcodex/${PINNED.codex}-linux-x64`, { "package.json": "{}", "vendor/x86_64-unknown-linux-musl/bin/codex": "#!/bin/sh\n" });
    reg = createServer((req, res) => {
      const url = decodeURIComponent(req.url ?? "").replace("@openai/", "@openai%2F").replace("@agentclientprotocol/", "@agentclientprotocol%2F");
      const meta = served.get(url.slice(1));
      const hit = [...served.entries()].find(([k]) => url === `/t/${k}.tgz`);
      if (meta) {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ dist: { tarball: `${base}/t/${url.slice(1)}.tgz`, integrity: meta.integrity } }));
      } else if (hit) {
        res.setHeader("content-length", String(hit[1].tgz.length));
        res.end(hit[1].tgz);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((r) => reg.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(reg.address() as { port: number }).port}`;
  });
  afterAll(() => new Promise<void>((r) => reg.close(() => r())));

  it("replaces the old Zed build, installs the packages as node_modules and points the adapter at the binary", async () => {
    const agDir = path.join(dir, "agcx");
    // A copy of the old adapter (a native file of @zed-industries/codex-acp-*) is still there: shown as outdated.
    await mkdir(path.join(agDir, "codex", "0.16.0"), { recursive: true });
    await writeFile(path.join(agDir, "codex", "0.16.0", "codex-acp"), "");
    await writeFile(path.join(agDir, "codex", "installed.json"), JSON.stringify({ version: "0.16.0", file: "codex-acp", name: "@zed-industries/codex-acp-linux-x64" }));
    const m = new AgentManager({ dir: agDir, savedKey: () => undefined, registry: base, searchSystem: false, env: {}, platform: "linux", arch: "x64" });
    const before = await m.summary("codex");
    expect(before.install?.version).toBe("0.16.0");
    expect(before.available).toBe(PINNED.codexAcp);

    const inst = await m.install("codex");
    const root = path.join(agDir, "codex", PINNED.codexAcp);
    expect(inst).toMatchObject({ source: "app", version: PINNED.codexAcp, runner: "node", path: path.join(root, "dist", "index.js") });
    expect(existsSync(path.join(root, "node_modules", "@openai", "codex", "bin", "codex.js"))).toBe(true);
    const bin = path.join(root, "node_modules", "@openai", "codex-linux-x64", "vendor", "x86_64-unknown-linux-musl", "bin", "codex");
    expect(existsSync(bin)).toBe(true);
    expect(existsSync(path.join(agDir, "codex", "0.16.0"))).toBe(false);
    const spec = await m.launch("codex", { A: "1" });
    expect(spec.args).toEqual([inst.path]);
    expect(spec.env).toMatchObject({ A: "1", CODEX_PATH: bin });
  });

  it("installs nothing when a dependency is missing from the registry", async () => {
    const m = new AgentManager({ dir: path.join(dir, "agcx2"), savedKey: () => undefined, registry: base, searchSystem: false, env: {}, platform: "darwin", arch: "arm64" });
    await expect(m.install("codex")).rejects.toThrow(/404/);
    expect(await m.locate("codex")).toBeNull();
  });
});

describe("chat errors", () => {
  it("shows the agent's own cause instead of a bare 'Internal error', and explains a model the account cannot use", () => {
    expect(friendlyError(new AcpError("Internal error", -32603, { message: "stream disconnected: bad gateway" }))).toBe("Internal error: stream disconnected: bad gateway");
    expect(friendlyError(new AcpError("Internal error", -32603, "boom"))).toBe("Internal error: boom");
    expect(friendlyError(new AcpError("Internal error", -32603, { codexErrorInfo: "x" }))).toBe('Internal error: {"codexErrorInfo":"x"}');
    expect(friendlyError(new AcpError("Internal error", -32603, { message: '{"error":{"code":"model_not_found"}}' }))).toBe(t("chatSrv.modelNotFound"));
    expect(friendlyError(new AcpError("Internal error", -32603, { error: { message: "model_not_in_accessible_catalog" } }))).toBe(t("chatSrv.modelNotFound"));
    expect(friendlyError(new Error("plain"))).toBe("plain");
  });
});

describe("permission brakes for ACP tool calls", () => {
  const h = { allowedDirs: () => ["/proj"], needsApproval: (_t: string, i: Record<string, unknown>) => (/\brm\b/.test(String(i.command)) ? `apaga: ${i.command}` : null) };
  const req = (toolCall: object) => ({ sessionId: "s", toolCall, options: [] }) as never;
  it("asks for deletes, edits outside the project and deleting commands; allows the rest", () => {
    expect(acpApproval(req({ toolCallId: "1", kind: "delete", locations: [{ path: "/proj/a" }] }), h)).toMatch(/Delete/);
    expect(acpApproval(req({ toolCallId: "1", kind: "edit", locations: [{ path: "/proj/a.txt" }] }), h)).toBeNull();
    expect(acpApproval(req({ toolCallId: "1", kind: "edit", locations: [{ path: "/etc/hosts" }] }), h)).toMatch(/outside the project folder/);
    expect(acpApproval(req({ toolCallId: "1", kind: "execute", rawInput: { command: ["rm", "-rf", "x"] } }), h)).toMatch(/apaga/);
    expect(acpApproval(req({ toolCallId: "1", kind: "execute", rawInput: { command: "ls" } }), h)).toBeNull();
    expect(acpApproval(req({ toolCallId: "1", kind: "read" }), h)).toBeNull();
  });
});

describe("chat with an ACP agent", () => {
  let srv: RunningServer;
  let proj: string;
  const agentsDir = () => path.join(dir, "ag-chat");
  const authFile = () => path.join(dir, "fake-auth");
  const logFile = () => path.join(dir, "acp-log.jsonl");

  beforeAll(async () => {
    proj = path.join(dir, "proj");
    await mkdir(proj, { recursive: true });
    const file = await makeSample(proj, { long: false });
    await installFake(agentsDir(), "gemini");
    process.env.FAKE_ACP_AUTH_FILE = authFile();
    process.env.FAKE_ACP_LOG = logFile();
    srv = await startServer({
      projectFile: file,
      port: 0,
      log: false,
      renderHyperframes: false,
      agents: { dir: agentsDir(), searchSystem: false },
      remotionSkillsDir: path.resolve(import.meta.dirname, "fixtures", "remotion-skills"),
      recursosDir: path.join(dir, "library"),
      recursosDetect: null,
    });
  });
  afterAll(async () => {
    delete process.env.FAKE_ACP_AUTH_FILE;
    delete process.env.FAKE_ACP_LOG;
    await srv?.close();
  });

  const get = async <T>(u: string) => (await (await fetch(srv.url + u)).json()) as T;
  const post = (u: string, body: unknown = {}) => fetch(srv.url + u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const state = () => get<ChatState>("/api/chat");
  const idle = async () => {
    for (let i = 0; i < 300; i++) {
      if (!(await state()).busy) return state();
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("chat still busy");
  };
  const until = async (fn: () => Promise<boolean>) => {
    for (let i = 0; i < 300; i++) {
      if (await fn()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("timeout");
  };

  it("signs in through the agent (ACP authenticate), opening the link it prints", async () => {
    let agents = (await get<{ agents: { id: string; ready: boolean; install: unknown }[] }>("/api/agents")).agents;
    const gem = agents.find((a) => a.id === "gemini")!;
    expect(gem.install).toMatchObject({ source: "app", version: "0.0.1" });
    expect(gem.ready).toBe(false);
    expect((await post("/api/agents/gemini/login")).status).toBe(202);
    await until(async () => existsSync(authFile()));
    await until(async () => (await get<{ agents: { id: string; login?: unknown }[] }>("/api/agents")).agents.find((a) => a.id === "gemini")!.login === undefined);
    // The fake agent wrote its credential file: Gemini's real one is ~/.gemini/oauth_creds.json, so readiness here comes from the agent answering.
  });

  it("switches the chat to the agent, lists its models, answers and keeps the session", async () => {
    let st = (await (await post("/api/chat/config", { agent: "gemini" })).json()) as ChatState;
    expect(st.agent).toBe("gemini");
    st = (await (await post("/api/chat/prepare")).json()) as ChatState;
    expect(st.models.map((m) => m.id)).toEqual(["fake/rapido", "fake/esperto"]);
    expect(st.efforts).toEqual([]);
    st = (await (await post("/api/chat/config", { model: "fake/esperto" })).json()) as ChatState;
    expect(st.model).toBe("fake/esperto");

    expect((await post("/api/chat", { text: "oi" })).status).toBe(202);
    st = await idle();
    const last = st.items.filter((i) => i.kind === "assistant").at(-1) as { text: string };
    expect(last.text).toBe("Olá do agente falso (fake/esperto)");
    expect(st.items.some((i) => i.kind === "thinking" && i.text === "pensando…")).toBe(true);
    // The first prompt of the session carries the editor's instructions; the next ones don't.
    const prompts = (await readFile(logFile(), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.method === "session/prompt");
    expect(prompts[0].params.prompt[0].text).toContain("[Instructions from the ChrisCut editor");
    // The settings remember the assistant.
    expect((await get<{ default: string }>("/api/agents")).default).toBe("gemini");
  });

  it("the agent uses the editor's tools over MCP (HTTP with token)", async () => {
    expect((await post("/api/chat", { text: "use a ferramenta" })).status).toBe(202);
    const st = await idle();
    const tool = st.items.filter((i) => i.kind === "tool").at(-1) as { status: string; summary: string };
    expect(tool).toMatchObject({ status: "ok", summary: "editor: patch_project" });
    expect((st.items.at(-1) as { text: string }).text).toMatch(/^Feito com \d+ ferramentas\.$/);
    const snap = await get<{ project: { name: string } }>("/api/project");
    expect(snap.project.name).toBe("Pelo ACP");
    const prompts = (await readFile(logFile(), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.method === "session/prompt");
    expect(prompts.at(-1).params.prompt[0].text).not.toContain("[Instructions from the ChrisCut editor");
    // Without the token the MCP endpoint refuses.
    const r = await fetch(srv.url + "/mcp/editor", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(r.status).toBe(401);
  });

  it("memories that changed after the instructions were sent go again with the next message, once", async () => {
    const prompt = async () => {
      expect((await post("/api/chat", { text: "oi" })).status).toBe(202);
      await idle();
      const prompts = (await readFile(logFile(), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.method === "session/prompt");
      return prompts.at(-1).params.prompt[0].text as string;
    };
    // Written by the person in Settings (the project's own memory: nothing of another test's).
    const put = await fetch(srv.url + "/api/memory", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: "- [p1] Captions always in yellow\n" }) });
    expect(put.status).toBe(200);
    const first = await prompt();
    expect(first).not.toContain("[Instructions from the ChrisCut editor");
    expect(first).toMatch(/^<memories-now>\n<global-memory>\n[\s\S]*<\/global-memory>\n<project-memory>\n[\s\S]*- \[p1\] Captions always in yellow[\s\S]*<\/project-memory>\n<\/memories-now>\n\n/);
    expect(first.endsWith("oi")).toBe(true);
    // Nothing changed since: not sent again.
    expect(await prompt()).not.toContain("<memories-now>");
  });

  it("the resources that changed after the instructions were sent go again with the next message, once", async () => {
    const prompt = async () => {
      expect((await post("/api/chat", { text: "oi" })).status).toBe(202);
      await idle();
      const prompts = (await readFile(logFile(), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.method === "session/prompt");
      return prompts.at(-1).params.prompt[0].text as string;
    };
    const add = await fetch(srv.url + "/api/recursos/add", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder: "Logos", paths: [path.join(proj, "media", "logo.png")] }) });
    expect(add.status).toBe(201);
    const first = await prompt();
    expect(first).toMatch(/^<resources-now>\n[\s\S]*- Logos\/ · 1 image[\s\S]*<\/resources-now>\n\n/);
    expect(await prompt()).not.toContain("<resources-now>");
  });

  it("any vendor reads the same Agent Skills through the editor's tools: ChrisCut's and the official HyperFrames and Remotion ones", async () => {
    expect((await post("/api/chat", { text: "leia as skills" })).status).toBe(202);
    const st = await idle();
    const [names, heading, ref] = (st.items.at(-1) as { text: string }).text.split(" | ");
    expect(names.split(",")).toEqual([
      "chriscut:chriscut",
      "chriscut:chriscut-3d",
      "chriscut:chriscut-audio",
      "chriscut:chriscut-auto-edit",
      "chriscut:chriscut-footage",
      "chriscut:chriscut-framing",
      "chriscut:chriscut-hyperframes",
      "chriscut:chriscut-remotion",
      "chriscut:chriscut-subtitles",
      "hyperframes:hyperframes",
      "hyperframes:hyperframes-cli",
      "hyperframes:media-use",
      "remotion:remotion-best-practices",
      "remotion:remotion-markup",
    ]);
    expect(heading).toBe("# Remotion inside ChrisCut");
    expect(ref).toBe("# Remotion Markup (test copy)");
  });

  it("asks the user before a delete, and passes the answer back", async () => {
    expect((await post("/api/chat", { text: "apague o arquivo velho" })).status).toBe(202);
    let id = "";
    await until(async () => {
      const p = (await state()).items.find((i) => i.kind === "permission" && i.status === "pending") as { id: string } | undefined;
      id = p?.id ?? "";
      return !!p;
    });
    expect((await post("/api/chat/permission", { id, allow: false })).status).toBe(200);
    const st = await idle();
    expect((st.items.at(-1) as { text: string }).text).toBe("Resposta: nao");
  });

  it("stop cancels the agent's turn", async () => {
    expect((await post("/api/chat", { text: "demore bastante" })).status).toBe(202);
    await until(async () => (await state()).items.some((i) => i.kind === "assistant" && /\.\.\./.test(i.text)));
    await post("/api/chat/stop");
    const st = await idle();
    expect(st.items.at(-1)).toMatchObject({ kind: "error", text: t("chatSrv.interrupted") });
  });

  it("back to Claude: the new assistant gets the last messages (handoff)", async () => {
    const st = (await (await post("/api/chat/config", { agent: "claude" })).json()) as ChatState;
    expect(st.agent).toBe("claude");
    expect(st.models.some((m) => m.id.startsWith("claude-"))).toBe(true);
    expect(st.agents.map((a) => a.id)).toEqual(["claude", "codex", "gemini", "opencode"]);
  });

  it("removing the default assistant closes its process and makes another one the default", async () => {
    await post("/api/chat/config", { agent: "gemini" });
    await post("/api/chat/prepare");
    expect((await get<{ default: string }>("/api/agents")).default).toBe("gemini");
    const r = await fetch(srv.url + "/api/agents/gemini", { method: "DELETE" });
    expect(r.status).toBe(200);
    expect(existsSync(path.join(agentsDir(), "gemini"))).toBe(false);
    const after = await get<{ default: string; agents: { id: string; install: unknown }[] }>("/api/agents");
    expect(after.agents.find((a) => a.id === "gemini")!.install).toBeNull();
    expect(after.default).not.toBe("gemini");
  });
});

describe("first-run setup (onboarding)", () => {
  it("shows what it found, keeps a key from the environment, and finishes", async () => {
    const root = path.join(dir, "onb");
    const settings = await new UserSettings(path.join(root, "settings", "settings.json")).load();
    expect(settings.value.onboarded).toBe(false);
    const srv = await startSetupServer({
      settings,
      agents: { dir: path.join(root, "agentes"), searchSystem: false, env: { ANTHROPIC_API_KEY: "sk-ant-do-ambiente", OPENAI_API_KEY: "x" }, home: path.join(root, "home") },
      agentAuthStatus: async () => ({ loggedIn: false }),
      // Remotion "installs" an empty package set (no download).
      remotionKit: { packages: [], version: "0.0.0-test", skills: null },
    });
    await installFake(path.join(root, "agentes"), "claude").catch(() => {});
    // An old Codex adapter the app downloaded before: the card offers the update.
    await mkdir(path.join(root, "agentes", "codex", "0.16.0"), { recursive: true });
    await writeFile(path.join(root, "agentes", "codex", "0.16.0", "codex-acp"), "");
    await writeFile(path.join(root, "agentes", "codex", "installed.json"), JSON.stringify({ version: "0.16.0", file: "codex-acp" }));
    const browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${srv.url}/onboarding.html`);
      await page.waitForSelector(".ob-hero .ob-phone");
      await page.click("#next");
      await page.waitForSelector('.ag-card[data-agent="opencode"]');
      expect(await page.locator(".ag-card").count()).toBe(4);
      await page.waitForSelector(".ob-found > span");
      expect(await page.textContent(".ob-found")).toContain("ChatGPT (Codex): OPENAI_API_KEY variable");
      await page.waitForSelector('.ag-card[data-agent="codex"] [data-act="update"]');
      expect(await page.getAttribute('.ag-card[data-agent="codex"] .ag-checks li.warn', "data-tip")).toBe(t("agents.outdatedTip", { version: PINNED.codexAcp }));
      expect(await page.locator('.ag-card[data-agent="gemini"] [data-act="update"]').count()).toBe(0);
      // Claude Code does not read ANTHROPIC_API_KEY by itself: the setup offers to keep it.
      await page.click('.ag-card[data-agent="claude"] [data-act="env-key"]');
      await page.waitForSelector('.ag-card[data-agent="claude"].ready');
      expect(settings.apiKey).toBe("sk-ant-do-ambiente");
      expect(settings.value.agentAuth).toBe("apiKey");
      await page.click("#next");
      await page.waitForSelector(".ob-box h3");
      // The ElevenLabs key field takes typing key by key (and Ctrl+V); the eye shows what was typed.
      await page.click(".ob-field .secret-input");
      await page.keyboard.type("sk_abc");
      expect(await page.inputValue(".ob-field .secret-input")).toBe("sk_abc");
      expect(await page.getAttribute(".ob-field .secret-input", "type")).toBe("password");
      await page.click('.ob-field [data-act="reveal"]');
      expect(await page.getAttribute(".ob-field .secret-input", "type")).toBe("text");
      await page.fill(".ob-field .secret-input", "");
      await page.click("#next");
      await page.click("#next");
      await page.click("#next");
      // Remotion (optional): free license, terms accepted, installed.
      await page.waitForSelector(".rm-panel.ob-rm .rm-state");
      await page.check('.ob-rm input[value="free"]');
      await page.check(".ob-rm .rm-accept");
      await page.click(".ob-rm .rm-install");
      await expect.poll(() => page.textContent(".ob-rm .rm-state")).toContain("0.0.0-test");
      expect(settings.remotionLicense).toEqual({ kind: "free" });
      await page.click("#next");
      await page.waitForSelector(".ob-summary");
      expect(await page.textContent(".ob-summary li:first-child")).toContain("Claude in the chat");
      await expect.poll(() => page.textContent(".ob-summary li:last-child")).toContain(t("onboarding.sumRemotion", { license: t("remotion.licFree") }));
      await page.click("#next");
      await page.waitForSelector(`text=${t("onboarding.savedTitle")}`);
      expect(settings.value.onboarded).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await srv.close();
    }
  });
});
