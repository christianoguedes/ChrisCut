/**
 * A scripted stand-in for Claude Code in tests (never the real CLI or API):
 * it streams thinking/text like the SDK does, calls the editor's tools
 * through the session's helpers, and asks for permission through
 * options.canUseTool for built-in tools (Bash, Write…), as the CLI would.
 */
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentQuery, ToolResult } from "../src/server/chat.js";

export interface Turn {
  thinking?: string;
  text?: string;
  /** Editor tools by their short name (screenshot, patch_project…) or built-in tools (Bash, Write…). */
  tools?: { name: string; input: Record<string, unknown> }[];
  /** Structured output (options.outputFormat) carried by the final result message (last turn wins). */
  structured?: unknown;
  /** Text of the final result message (last turn wins). */
  result?: string;
}

export interface FakeAgent {
  query: AgentQuery;
  /** Each request: the prompt and the options the editor passed. */
  calls: { prompt: string; options: Options }[];
  /** Replies of the tools, per request. */
  results: { name: string; result: ToolResult | { denied: string } | { allowed: true; answers?: Record<string, string> } }[][];
  script: Turn[][];
  /** What `supportedModels()` answers (as Claude Code does); unset: the query has no such method. */
  models?: { value: string; resolvedModel?: string; displayName: string; description: string }[];
}

const EDITOR_TOOLS = new Set(["get_project", "patch_project", "update_project", "screenshot", "import_media", "add_hyperframes", "hyperframes_status", "list_animation_libs", "add_animation_libs", "list_voices", "voice_sample", "narrate", "render_video", "list_recursos", "search_music", "use_music", "use_recurso", "transcribe_video", "read_transcript", "apply_transcript_cuts", "list_skills", "read_skill", "get_script", "cut_script_ranges", "restore_script_ranges", "correct_script_words", "set_caption_animation"]);
// Auto edit (src/server/auto-edit.ts).
for (const name of ["begin_auto_edit", "auto_edit_progress", "ensure_transcripts"]) EDITOR_TOOLS.add(name);
// Tools the other features add to the editor (chat-extensions.ts).
for (const name of ["search_footage", "find_similar", "reframe_people", "auto_reframe"]) EDITOR_TOOLS.add(name);
// Memory (src/server/memory-tools.ts) and the options the assistant adds to the Auto edit card.
for (const name of ["remember", "forget", "memory_applied", "save_auto_edit_chip"]) EDITOR_TOOLS.add(name);
// The record of edits (src/server/edit-digest.ts).
for (const name of ["list_edits", "read_edit"]) EDITOR_TOOLS.add(name);
const msg = (m: unknown) => m as SDKMessage;

/** `script`: one entry per user message; each a list of model turns. */
export function fakeAgent(): FakeAgent {
  const fa: FakeAgent = { calls: [], results: [], script: [], query: null as never };
  fa.query = (params, helpers) => {
    const options = params.options as Options;
    fa.calls.push({ prompt: String(params.prompt), options });
    const turns = fa.script.shift() ?? [{ text: "(fim do roteiro)" }];
    const results: FakeAgent["results"][number] = [];
    fa.results.push(results);
    const sid = options.resume ?? `sess-${fa.calls.length}`;
    const gen = (async function* () {
      yield msg({ type: "system", subtype: "init", session_id: sid });
      for (const [ti, turn] of turns.entries()) {
        const id = `msg_${fa.calls.length}_${ti}`;
        yield msg({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id } } });
        for (const [kind, text] of [["thinking", turn.thinking], ["text", turn.text]] as const) {
          if (!text) continue;
          yield msg({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: kind } } });
          const mid = Math.floor(text.length / 2);
          for (const piece of [text.slice(0, mid), text.slice(mid)])
            yield msg({
              type: "stream_event",
              parent_tool_use_id: null,
              event: { type: "content_block_delta", index: 0, delta: kind === "text" ? { type: "text_delta", text: piece } : { type: "thinking_delta", thinking: piece } },
            });
          yield msg({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_stop", index: 0 } });
          await new Promise((r) => setTimeout(r, 10));
        }
        const tools = (turn.tools ?? []).map((t, i) => ({ ...t, id: `tu_${fa.calls.length}_${ti}_${i}`, full: EDITOR_TOOLS.has(t.name) ? `mcp__editor__${t.name}` : t.name }));
        const content: unknown[] = [];
        if (turn.thinking) content.push({ type: "thinking", thinking: turn.thinking, signature: "x" });
        if (turn.text) content.push({ type: "text", text: turn.text });
        for (const t of tools) content.push({ type: "tool_use", id: t.id, name: t.full, input: t.input });
        yield msg({ type: "assistant", parent_tool_use_id: null, message: { id, role: "assistant", content } });
        for (const t of tools) {
          let block: Record<string, unknown>;
          if (EDITOR_TOOLS.has(t.name)) {
            const r = await helpers.callTool(t.name, t.input);
            results.push({ name: t.name, result: r });
            block = {
              type: "tool_result",
              tool_use_id: t.id,
              is_error: !!r.isError,
              content: r.content.map((c) => (c.type === "image" ? { type: "image", source: { type: "base64", media_type: c.mimeType, data: c.data } } : c)),
            };
          } else {
            const perm = (await options.canUseTool!(t.name, t.input, { signal: new AbortController().signal, toolUseID: t.id } as never)) as
              | { behavior: "allow"; updatedInput?: Record<string, unknown> }
              | { behavior: "deny"; message: string };
            if (perm.behavior === "allow") {
              // AskUserQuestion: the answers come back in the tool's input, as with the CLI.
              const answers = t.name === "AskUserQuestion" ? (perm.updatedInput?.answers as Record<string, string>) : undefined;
              results.push({ name: t.name, result: answers ? { allowed: true, answers } : { allowed: true } });
              block = { type: "tool_result", tool_use_id: t.id, content: "ok" };
            } else {
              results.push({ name: t.name, result: { denied: perm.message } });
              block = { type: "tool_result", tool_use_id: t.id, is_error: true, content: perm.message };
            }
          }
          yield msg({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [block] } });
        }
      }
      const last = turns[turns.length - 1] ?? {};
      yield msg({ type: "result", subtype: "success", is_error: false, result: last.result ?? "", structured_output: last.structured, session_id: sid });
    })();
    if (fa.models) {
      const models = fa.models;
      return Object.assign(gen, { supportedModels: async () => models });
    }
    return gen;
  };
  return fa;
}
