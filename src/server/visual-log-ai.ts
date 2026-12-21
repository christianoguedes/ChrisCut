/**
 * The automatic visual log's one request to an assistant WITH images (the
 * contact sheets): a strict JSON answer, no tools, nothing kept of the
 * conversation. The same pattern as the Text screens' `askValid`
 * (src/server/text-ai.ts), which is text only.
 *
 * - Claude: the Agent SDK's `query` with one user message carrying the image
 *   blocks and the text (tests give a scripted `query`, never the real CLI).
 * - Codex, Gemini, OpenCode: a short ACP session of its own (no editor tools,
 *   every permission refused), only when the agent says it accepts images
 *   (`promptCapabilities.image`); otherwise `NoImageSupport`, and the file
 *   waits for the chat (whose tools carry the images in their results).
 *
 * `visualLogDescriber` decides which one answers now: the assistant chosen in
 * Settings, only when it is installed and signed in.
 */
import { structuredSchema } from "./structured-schema.js";
import { query as sdkQuery, type Options, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentId, AgentManager } from "./agents.js";
import { openAcpSession, type AcpTurnHost } from "./chat-acp.js";
import type { SessionNotification } from "./acp.js";
import { friendlyError } from "./chat.js";
import type { UserSettings } from "./settings.js";
import { t } from "../i18n/index.js";

export interface VisionImage {
  data: Buffer;
  mimeType: string;
}

export interface VisionRequest {
  system: string;
  prompt: string;
  images: VisionImage[];
  /** JSON Schema of the answer. */
  schema: object;
  signal: AbortSignal;
}

/** Who describes the pictures: `ask` returns the answer's JSON (not validated yet). */
export interface Describer {
  /** The assistant's id; written in the log as who made it. */
  id: string;
  ask(req: VisionRequest): Promise<unknown>;
}

/** The answer was not JSON: asked again once, with the problem. */
export class NoJson extends Error {}
/** This assistant cannot be sent images: no automatic log with it. */
export class NoImageSupport extends Error {}

/** JSON in a text answer (with or without a ```json fence). */
export function jsonFromText(s: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  const body = fenced ? fenced[1] : s;
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a < 0 || b <= a) throw new NoJson("the answer has no JSON");
  try {
    return JSON.parse(body.slice(a, b + 1));
  } catch (e) {
    throw new NoJson((e as Error).message);
  }
}

// ------------------------------------------------------------------ Claude (Agent SDK)

/** The Agent SDK's `query` with a streamed user message (the only way to send images). Tests pass a scripted one. */
export type VisionQuery = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => AsyncIterable<SDKMessage>;

export interface ClaudeVision {
  query?: VisionQuery;
  executable?: () => string | undefined;
  env?: () => Record<string, string>;
  model: string;
  effort: UserSettings["value"]["effort"];
  cwd: string;
}

export async function askClaudeWithImages(rt: ClaudeVision, req: VisionRequest): Promise<unknown> {
  if (req.signal.aborted) throw new Error("canceled");
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  req.signal.addEventListener("abort", onAbort, { once: true });
  let stderr = "";
  const options: Options = {
    cwd: rt.cwd,
    model: rt.model,
    effort: rt.effort,
    abortController,
    tools: [],
    allowedTools: [],
    permissionMode: "default",
    canUseTool: async () => ({ behavior: "deny", message: "No tools in this task: answer only with the JSON." }),
    systemPrompt: req.system,
    outputFormat: { type: "json_schema", schema: structuredSchema(req.schema) },
    maxTurns: 6,
    persistSession: false,
    settingSources: [],
    pathToClaudeCodeExecutable: rt.executable?.(),
    env: rt.env?.(),
    stderr: (d) => (stderr = (stderr + d).slice(-4000)),
  };
  const message = {
    type: "user",
    session_id: "",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [
        ...req.images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mimeType, data: i.data.toString("base64") } })),
        { type: "text" as const, text: req.prompt },
      ],
    },
  } as unknown as SDKUserMessage;
  const run: VisionQuery = rt.query ?? ((p) => sdkQuery(p));
  try {
    let text = "";
    const prompt = (async function* () {
      yield message;
    })();
    for await (const m of run({ prompt, options })) {
      if (req.signal.aborted) throw new Error("canceled");
      if (m.type === "assistant") {
        if (m.error === "authentication_failed" || m.error === "oauth_org_not_allowed") throw new Error("auth: " + m.error);
        for (const b of m.message.content) if (b.type === "text") text += b.text;
      }
      if (m.type === "result") {
        if (m.subtype !== "success") {
          const errs = "errors" in m && Array.isArray(m.errors) ? m.errors.join("\n") : "";
          throw new Error(errs || m.subtype);
        }
        if (m.is_error) throw new Error(m.result || t("visualLog.aiError"));
        if (m.structured_output !== undefined && m.structured_output !== null) return m.structured_output;
        return jsonFromText(m.result || text);
      }
    }
    return jsonFromText(text);
  } catch (e) {
    if (req.signal.aborted || e instanceof NoJson) throw e;
    throw new Error(friendlyError(e, stderr));
  } finally {
    req.signal.removeEventListener("abort", onAbort);
  }
}

// ------------------------------------------------------------------ ACP agents

export interface AcpVision {
  agents: AgentManager;
  agent: AgentId;
  env: Record<string, string>;
  cwd: string;
  /** The model last chosen for this agent in the chat. */
  model?: string;
}

export async function askAcpWithImages(o: AcpVision, req: VisionRequest): Promise<unknown> {
  if (req.signal.aborted) throw new Error("canceled");
  // Only what opening a session reads: this one never shows in the chat panel.
  const st = await openAcpSession({ agents: o.agents, agent: o.agent, cwd: o.cwd, env: o.env } as AcpTurnHost, { model: o.model });
  const onAbort = () => st.conn.cancel(st.sessionId);
  req.signal.addEventListener("abort", onAbort, { once: true });
  try {
    // A request without images (the memory's reflection pass, src/server/memory-reflect.ts) needs no image support.
    if (req.images.length && !st.conn.info?.agentCapabilities?.promptCapabilities?.image) throw new NoImageSupport(t("visualLog.noImages", { name: o.agents.def(o.agent).name }));
    let text = "";
    st.conn.setHandlers({
      onUpdate: (n: SessionNotification) => {
        const u = n.update as { sessionUpdate: string; content?: { type?: string; text?: string } };
        if (n.sessionId === st.sessionId && u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text" && u.content.text) text += u.content.text;
      },
      // Nothing to do on the computer for this task.
      onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    });
    await st.conn.prompt({
      sessionId: st.sessionId,
      prompt: [
        { type: "text", text: `${req.system}\n\nAnswer only with JSON that follows this JSON Schema, with no other text:\n${JSON.stringify(req.schema)}\n\n${req.prompt}` },
        ...req.images.map((i) => ({ type: "image" as const, data: i.data.toString("base64"), mimeType: i.mimeType })),
      ],
    });
    if (req.signal.aborted) throw new Error("canceled");
    return jsonFromText(text);
  } catch (e) {
    if (req.signal.aborted || e instanceof NoJson || e instanceof NoImageSupport) throw e;
    throw new Error(friendlyError(e, st.conn.stderrTail));
  } finally {
    req.signal.removeEventListener("abort", onAbort);
    st.conn.close();
  }
}

// ------------------------------------------------------------------ which assistant answers

export interface DescriberOptions {
  settings: UserSettings;
  agents: AgentManager;
  /** Claude Code's binary and environment (as the chat's). */
  claude: { query?: VisionQuery; executable?: () => string | undefined; env?: () => Record<string, string> };
  /** The project folder. */
  cwd(): string;
}

/**
 * The describer of the automatic logs right now, or null when there is none:
 * the assistant chosen in Settings is not installed or not signed in, or it
 * said it does not accept images (remembered until the assistants change).
 */
export function visualLogDescriber(o: DescriberOptions): () => Promise<Describer | null> {
  const noImages = new Set<AgentId>();
  o.agents.onChange(() => noImages.clear());
  return async () => {
    const s = o.settings.value;
    const agent = s.agent;
    if (agent === "claude") {
      if (!o.agents.auth("claude").ok || (!o.claude.query && !o.claude.executable?.())) return null;
      return { id: "claude", ask: (req) => askClaudeWithImages({ ...o.claude, model: s.model, effort: s.effort, cwd: o.cwd() }, req) };
    }
    if (noImages.has(agent) || !(await o.agents.summary(agent)).ready) return null;
    return {
      id: agent,
      ask: async (req) => {
        try {
          return await askAcpWithImages({ agents: o.agents, agent, env: o.claude.env?.() ?? {}, cwd: o.cwd(), model: s.agentModels[agent] }, req);
        } catch (e) {
          if (e instanceof NoImageSupport) noImages.add(agent);
          throw e;
        }
      },
    };
  };
}
