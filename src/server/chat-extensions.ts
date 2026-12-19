/**
 * Extensions of the assistant's `editor` tools.
 *
 * A feature that gives the assistant new tools (the visual log, auto edit, the
 * footage search…) keeps them in its own file and hands them to the chat as a
 * ChatExtension (`ChatHost.extensions`), instead of growing `chat.ts`:
 *
 *   tools    added to the `editor` MCP server (every assistant sees them:
 *            Claude through the Agent SDK, the others through MCP over HTTP);
 *   label    the line the chat shows while a tool runs (interface language);
 *   prompt   a section for the system prompt (English), only for what the
 *            assistant must know before calling a tool.
 */
import type { z } from "zod";

/** Result of an editor tool, in MCP form. */
export interface ToolResult {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  isError?: boolean;
}

export interface ToolDef {
  description: string;
  shape: z.ZodRawShape;
  run(input: Record<string, unknown>): Promise<ToolResult>;
}

export interface ChatExtension {
  /** Tools by name (unique across the editor's tools). */
  tools: Record<string, ToolDef>;
  /** What the chat shows for a call of one of these tools; undefined: the tool's name. */
  label?(name: string, input: Record<string, unknown>): string | undefined;
  /** Markdown appended to the system prompt, read when a conversation starts. */
  prompt?(): string;
  /**
   * The part of `prompt()` that changes while a conversation goes on (e.g. the record of edits).
   * Claude gets the system prompt again with every message; an ACP assistant gets the
   * instructions once, so this text is sent again in a message when it changed.
   */
  now?(): string;
}

/** A tool result with one text block (objects as JSON). */
export const textResult = (v: unknown): ToolResult => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }] });
/** A refusal the model can read and act on. */
export const errorResult = (message: string): ToolResult => ({ isError: true, content: [{ type: "text", text: message }] });

const labels = new Map<string, NonNullable<ChatExtension["label"]>>();

/** Remembers who labels each tool (called when a chat is created). */
export function registerExtensionLabels(extensions: ChatExtension[]): void {
  for (const e of extensions) if (e.label) for (const name of Object.keys(e.tools)) labels.set(name, e.label);
}

/** The chat line of an extension's tool call; undefined when no extension owns the tool. */
export function extensionLabel(name: string, input: Record<string, unknown>): string | undefined {
  return labels.get(name)?.(name, input);
}
