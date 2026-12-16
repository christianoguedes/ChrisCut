#!/usr/bin/env node
/**
 * A scripted ACP agent for tests (never a real CLI): speaks JSON-RPC over
 * stdio like Gemini CLI / Codex / OpenCode, calls the editor's MCP tools over
 * HTTP and asks for permission.
 *
 * Environment:
 *   FAKE_ACP_AUTH_FILE   when set, session/new needs this file (authenticate writes it)
 *   FAKE_ACP_KEY_VAR     an env var that also counts as signed in (with authenticate on its method)
 *   FAKE_ACP_LOG         append every received message here (JSON lines)
 *
 * Prompts (substring → behaviour):
 *   "ferramenta"  calls the editor tool patch_project (renames the project to "Pelo ACP") and get_project
 *   "apague"      asks permission to delete a file (kind delete), then says what the answer was
 *   "demore"      streams slowly until cancelled (session/cancel)
 *   "skills"      lists the Agent Skills over MCP (list_skills) and reads chriscut-remotion and one official file (read_skill)
 *   "autoedit"    an auto edit over MCP: begin_auto_edit, a rename with patch_project, auto_edit_progress with a report
 *   anything else: thought + "Olá do agente falso" + the model in use
 */
import { appendFileSync, existsSync, writeFileSync } from "node:fs";

const log = (m) => process.env.FAKE_ACP_LOG && appendFileSync(process.env.FAKE_ACP_LOG, JSON.stringify(m) + "\n");
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
let nextId = 1000;
const waiting = new Map();
const request = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });
const update = (sessionId, u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sessions = new Map();
const MODELS = [
  { value: "fake/rapido", name: "Rápido", description: "o padrão" },
  { value: "fake/esperto", name: "Esperto" },
];
const signedIn = () => !process.env.FAKE_ACP_AUTH_FILE || existsSync(process.env.FAKE_ACP_AUTH_FILE) || (process.env.FAKE_ACP_KEY_VAR && process.env[process.env.FAKE_ACP_KEY_VAR] && sessions.keyAuth);

async function mcp(session, method, params) {
  const s = session.mcp;
  if (!s) throw new Error("sem servidor MCP");
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  for (const h of s.headers ?? []) headers[h.name] = h.value;
  const r = await fetch(s.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

async function handle(m) {
  log(m);
  if (m.id !== undefined && !m.method) {
    waiting.get(m.id)?.(m.result ?? m.error);
    waiting.delete(m.id);
    return;
  }
  const { id, method, params } = m;
  const ok = (result) => send({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
  switch (method) {
    case "initialize":
      return ok({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
        authMethods: [{ id: "fake-login", name: "Entrar na conta falsa" }, ...(process.env.FAKE_ACP_KEY_VAR ? [{ id: "fake-api-key", name: "Chave", type: "env_var", vars: [{ name: process.env.FAKE_ACP_KEY_VAR }] }] : [])],
        agentInfo: { name: "fake-acp", version: "0.0.1" },
      });
    case "authenticate":
      if (params.methodId === "fake-api-key") sessions.keyAuth = true;
      else if (process.env.FAKE_ACP_AUTH_FILE) {
        process.stderr.write("Abra https://accounts.example.com/oauth?client=fake para entrar\n");
        await sleep(300);
        writeFileSync(process.env.FAKE_ACP_AUTH_FILE, "ok");
      }
      return ok({});
    case "session/new":
    case "session/load": {
      if (!signedIn()) return fail(-32000, "Authentication required");
      const sessionId = method === "session/load" ? params.sessionId : `fake-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      sessions.set(sessionId, { model: MODELS[0].value, mcp: (params.mcpServers ?? []).find((s) => s.type === "http"), cancelled: false });
      return ok({ sessionId, configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: MODELS[0].value, options: MODELS }] });
    }
    case "session/set_config_option": {
      const s = sessions.get(params.sessionId);
      if (!s) return fail(-32602, "sessão desconhecida");
      s.model = params.value;
      return ok({ configOptions: [] });
    }
    case "session/cancel": {
      const s = sessions.get(params.sessionId);
      if (s) s.cancelled = true;
      return;
    }
    case "session/prompt": {
      const s = sessions.get(params.sessionId);
      if (!s) return fail(-32602, "sessão desconhecida");
      s.cancelled = false;
      // The editor puts its instructions and context first: the user's words are the last line.
      const text = params.prompt.map((p) => p.text ?? "").join("").split("\n").at(-1);
      const sid = params.sessionId;
      if (/demore/.test(text)) {
        for (let i = 0; i < 200 && !s.cancelled; i++) {
          update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "." } });
          await sleep(50);
        }
        return ok({ stopReason: s.cancelled ? "cancelled" : "end_turn" });
      }
      if (/apague/.test(text)) {
        const r = await request("session/request_permission", {
          sessionId: sid,
          toolCall: { toolCallId: "del1", title: "Apagar velho.txt", kind: "delete", locations: [{ path: "velho.txt" }] },
          options: [
            { optionId: "sim", name: "Permitir", kind: "allow_once" },
            { optionId: "nao", name: "Negar", kind: "reject_once" },
          ],
        });
        const chosen = r?.outcome?.optionId ?? "cancelado";
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Resposta: ${chosen}` } });
        return ok({ stopReason: "end_turn" });
      }
      if (/skills/.test(text)) {
        await mcp(s, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
        const listed = JSON.parse((await mcp(s, "tools/call", { name: "list_skills", arguments: {} })).content[0].text);
        const ours = (await mcp(s, "tools/call", { name: "read_skill", arguments: { name: "chriscut-remotion" } })).content[0].text;
        const ref = (await mcp(s, "tools/call", { name: "read_skill", arguments: { name: "remotion-best-practices", file: "./remotion-markup/REFERENCE.md" } })).content[0].text;
        const out = [listed.skills.map((k) => `${k.source}:${k.name}`).join(","), ours.match(/^# .*/m)?.[0] ?? "-", ref.split("\n")[1]];
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: out.join(" | ") } });
        return ok({ stopReason: "end_turn" });
      }
      if (/autoedit/.test(text)) {
        await mcp(s, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
        const begun = JSON.parse((await mcp(s, "tools/call", { name: "begin_auto_edit", arguments: { title: "Pelo ACP" } })).content[0].text);
        await mcp(s, "tools/call", { name: "patch_project", arguments: { ops: [{ op: "replace", path: "/name", value: "Auto ACP" }] } });
        const done = await mcp(s, "tools/call", { name: "auto_edit_progress", arguments: { steps: [{ id: "build", label: "Build", state: "done" }], report: "Feito pelo ACP." } });
        update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Auto edit ${begun.id}: ${done.isError ? "erro" : JSON.parse(done.content[0].text).state}` } });
        return ok({ stopReason: "end_turn" });
      }
      if (/ferramenta/.test(text)) {
        update(sid, { sessionUpdate: "tool_call", toolCallId: "t1", title: "editor: patch_project", kind: "other", status: "in_progress" });
        try {
          await mcp(s, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
          const list = await mcp(s, "tools/list", {});
          const res = await mcp(s, "tools/call", { name: "patch_project", arguments: { ops: [{ op: "replace", path: "/name", value: "Pelo ACP" }] } });
          update(sid, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: res.isError ? "failed" : "completed" });
          update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Feito com ${list.tools.length} ferramentas.` } });
        } catch (e) {
          update(sid, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed", content: [{ type: "content", content: { type: "text", text: String(e.message) } }] });
        }
        return ok({ stopReason: "end_turn" });
      }
      update(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "pensando…" } });
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Olá do agente falso" } });
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: ` (${s.model})` } });
      return ok({ stopReason: "end_turn" });
    }
    default:
      if (id !== undefined) fail(-32601, `não suportado: ${method}`);
  }
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.trim()) void handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
