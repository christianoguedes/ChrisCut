/**
 * Calls the assistant's `editor` tools straight from a test, without scripting a
 * model turn for each call: it wraps the fake agent (test/fake-agent.ts, never
 * a real CLI) and keeps what the chat hands every agent, i.e. the tool caller,
 * the system prompt and the tool list. One chat message must have been sent
 * first (`start`), since that is when the chat hands them over.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AgentQuery, ToolResult } from "../src/server/chat.js";
import type { ChatState } from "../src/server/types.js";
import { fakeAgent, type FakeAgent } from "./fake-agent.js";

export interface ToolCaller {
  /** Give it to startServer as `agentQuery`. */
  query: AgentQuery;
  agent: FakeAgent;
  /** Sends one chat message and waits for the answer: the tools and the prompt (built again for every message) are then known. */
  start(url: string): Promise<void>;
  /** Calls an editor tool by its short name; the result as the model gets it. */
  call(name: string, input?: Record<string, unknown>): Promise<ToolResult>;
  /** The same, with the JSON of a result that is not an error. */
  json<T = Record<string, unknown>>(name: string, input?: Record<string, unknown>): Promise<T>;
  /** The system prompt of the last message (what ChrisCut appends for the model). */
  prompt(): string;
  /** Names of every tool of the `editor` MCP server, as the model sees them listed. */
  tools(): Promise<string[]>;
}

export const textOf = (r: ToolResult): string => r.content.map((c) => (c.type === "text" ? c.text : "")).join("");

export function toolCaller(): ToolCaller {
  const agent = fakeAgent();
  let helpers: Parameters<AgentQuery>[1] | undefined;
  const ready = () => {
    if (!helpers) throw new Error("toolCaller: call start() first");
    return helpers;
  };
  const last = () => {
    const call = agent.calls.at(-1);
    if (!call) throw new Error("toolCaller: call start() first");
    return call.options;
  };
  const self: ToolCaller = {
    agent,
    query: (params, h) => {
      helpers = h;
      return agent.query(params, h);
    },
    async start(url) {
      const n = agent.calls.length;
      const r = await fetch(url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "hello" }) });
      if (r.status !== 202) throw new Error(`chat refused the message: ${r.status} ${await r.text()}`);
      for (let i = 0; i < 300; i++) {
        const st = (await (await fetch(url + "/api/chat")).json()) as ChatState;
        if (!st.busy && agent.calls.length > n) return;
        await new Promise((res) => setTimeout(res, 50));
      }
      throw new Error("toolCaller: the chat did not answer");
    },
    call: (name, input = {}) => ready().callTool(name, input),
    async json<T>(name: string, input: Record<string, unknown> = {}) {
      const r = await self.call(name, input);
      if (r.isError) throw new Error(`${name} failed: ${textOf(r)}`);
      return JSON.parse(textOf(r)) as T;
    },
    prompt: () => {
      const sp = last().systemPrompt;
      return typeof sp === "string" ? sp : ((sp as { append?: string } | undefined)?.append ?? "");
    },
    async tools() {
      const server = (last().mcpServers?.editor as { instance?: McpServer } | undefined)?.instance;
      if (!server) throw new Error("toolCaller: the chat gave no editor MCP server");
      const [a, b] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test", version: "1.0.0" });
      await Promise.all([server.connect(a), client.connect(b)]);
      try {
        return (await client.listTools()).tools.map((x) => x.name).sort();
      } finally {
        await client.close();
      }
    },
  };
  return self;
}
