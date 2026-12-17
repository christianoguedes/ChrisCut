/**
 * The agent's two memories, plain Markdown files the user can read, edit or
 * clear in the settings (⚙):
 * - global: preferences that hold for every project, next to settings.json;
 * - project: decisions about this edit, `memory.md` next to the project file
 *   (named in the app's language: `memoria.md`, `记忆.md`…; found in any)
 *   (it travels with the project folder).
 * Their text goes into the agent's system prompt on every request. Each bullet
 * line is an item with an id (`- [g4] …`, src/core/memory.ts): the assistant
 * saves, changes and removes items with its memory tools
 * (src/server/memory-tools.ts), and the person edits the files as plain text.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseMemory, serializeMemory, type MemoryScope, type ParsedMemory } from "../core/memory.js";
import { localizedPath } from "./localized-paths.js";

/** Past this size the prompt gets only the start, and the agent is told to tidy up. */
export const MEMORY_PROMPT_LIMIT = 20_000;

export interface MemoryFiles {
  global: string;
  project: string;
}

export function memoryFiles(settingsDir: string, projectDir: string): MemoryFiles {
  return { global: localizedPath(settingsDir, "memory"), project: localizedPath(projectDir, "memory") };
}

export async function readMemory(file: string): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return "";
  }
}

/** Saves (or, for empty text, deletes) a memory file. */
export async function writeMemory(file: string, text: string): Promise<void> {
  if (!text.trim()) {
    await rm(file, { force: true });
    return;
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text.endsWith("\n") ? text : text + "\n", "utf8");
}

/** Reads a memory file as items, changes it and writes it back (with the ids written). Returns the result. */
export async function editMemory(file: string, scope: MemoryScope, fn: (m: ParsedMemory) => ParsedMemory): Promise<ParsedMemory> {
  const next = fn(parseMemory(await readMemory(file), scope));
  await writeMemory(file, serializeMemory(next));
  return next;
}

/**
 * The file's text for the prompt, with an id on every bullet: a file whose bullets the person
 * wrote by hand is written back once, so the ids the model sees exist in the file.
 */
export async function readMemoryWithIds(file: string, scope: MemoryScope): Promise<string> {
  const text = await readMemory(file);
  if (!text.trim()) return text;
  const parsed = parseMemory(text, scope);
  if (!parsed.adopted) return text;
  const next = serializeMemory(parsed);
  await writeMemory(file, next).catch(() => {});
  return next;
}

export function memoryForPrompt(text: string): string {
  const t = text.trim();
  if (!t) return "(vazia)";
  if (t.length <= MEMORY_PROMPT_LIMIT) return t;
  return `${t.slice(0, MEMORY_PROMPT_LIMIT)}\n…(cut: the file is over ${MEMORY_PROMPT_LIMIT} characters; summarise and tidy up this memory)`;
}
