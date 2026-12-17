/**
 * The assistant's memories as ITEMS.
 *
 * The two memory files (global and project, src/server/memory.ts) stay plain
 * Markdown the person reads and edits in Settings. An item is a bullet line
 * (`- ` or `* `); the assistant's tools (src/server/memory-tools.ts) give each
 * one an id, written in the file in front of its text:
 *
 *     - [g7] Always end with my logo, bottom right, for the last 3 s.
 *     - [p2] The interviewee is Dr. Paulo Reis, cardiologist.
 *
 * `g` for the global memory, `p` for a project's, plus the smallest integer
 * above every number already used in that file. A bullet the person wrote by
 * hand gets an id the first time the file is parsed (`adopted`), so it can be
 * named too. Headings, blank lines and free text stay where they are.
 *
 * Pure (no Node).
 */

export type MemoryScope = "global" | "project";
/** `line`: index in the file's lines. */
export interface MemoryItem {
  id: string;
  text: string;
  line: number;
}
export interface ParsedMemory {
  items: MemoryItem[];
  lines: string[];
}

/** At most this many items per file. */
export const MEMORY_MAX_ITEMS = 200;
/** An item's text is one line of at most this many characters. */
export const MEMORY_TEXT_MAX = 300;

const ITEM_RE = /^(\s*[-*]\s+)(?:\[([gp]\d+)\]\s+)?(.+)$/;
export const MEMORY_ID_RE = /^[gp]\d+$/;
const letter = (scope: MemoryScope) => (scope === "global" ? "g" : "p");

/** The memory an id belongs to, by its letter. */
export function scopeOfId(id: string): MemoryScope {
  return id.startsWith("g") ? "global" : "project";
}

/** One line, trimmed, cut at the limit. */
export function cleanItemText(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, " ").trim().slice(0, MEMORY_TEXT_MAX).trim();
}

function nextNumber(items: MemoryItem[]): number {
  return Math.max(0, ...items.map((i) => Number(i.id.slice(1)) || 0)) + 1;
}

/**
 * Every bullet line is an item. A bullet without an id, or with the other memory's letter (a
 * line moved by hand), or with an id already used above it, gets a new one: `adopted` says the
 * file's text changed and should be written back.
 */
export function parseMemory(text: string, scope: MemoryScope): ParsedMemory & { adopted: boolean } {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  if (lines.length === 1 && !lines[0].trim()) return { items: [], lines: [], adopted: false };
  const items: MemoryItem[] = [];
  const pending: { line: number; lead: string; text: string }[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of lines.entries()) {
    const m = ITEM_RE.exec(raw);
    if (!m) continue;
    const id = m[2];
    if (id && id[0] === letter(scope) && !seen.has(id)) {
      seen.add(id);
      items.push({ id, text: m[3].trim(), line: i });
    } else pending.push({ line: i, lead: m[1], text: m[3].trim() });
  }
  let n = nextNumber(items);
  for (const p of pending) {
    const id = `${letter(scope)}${n++}`;
    lines[p.line] = `${p.lead}[${id}] ${p.text}`;
    items.push({ id, text: p.text, line: p.line });
  }
  items.sort((a, b) => a.line - b.line);
  return { items, lines, adopted: pending.length > 0 };
}

/** The file's text again, with the ids written. Non-bullet lines (headings, free text) are kept where they are. */
export function serializeMemory(m: ParsedMemory): string {
  return m.lines.length ? `${m.lines.join("\n")}\n` : "";
}

/** A new item at the end of the list (after the last item; at the end of the file when there is none). */
export function addItem(m: ParsedMemory, scope: MemoryScope, text: string): { memory: ParsedMemory; id: string } {
  if (m.items.length >= MEMORY_MAX_ITEMS) throw new Error(`the memory is full (${MEMORY_MAX_ITEMS} items): forget or merge some first`);
  const clean = cleanItemText(text);
  if (!clean) throw new Error("the memory item has no text");
  const id = `${letter(scope)}${nextNumber(m.items)}`;
  const at = m.items.length ? Math.max(...m.items.map((i) => i.line)) + 1 : m.lines.length;
  const lines = [...m.lines.slice(0, at), `- [${id}] ${clean}`, ...m.lines.slice(at)];
  const items = [...m.items.map((i) => (i.line >= at ? { ...i, line: i.line + 1 } : i)), { id, text: clean, line: at }].sort((a, b) => a.line - b.line);
  return { memory: { items, lines }, id };
}

function itemOf(m: ParsedMemory, id: string): MemoryItem {
  const it = m.items.find((i) => i.id === id);
  if (!it) throw new Error(`no memory item "${id}" (the ids here: ${m.items.map((i) => i.id).join(", ") || "none"})`);
  return it;
}

/** The item's text is replaced; its id and its place stay. Throws when the id is not there. */
export function replaceItem(m: ParsedMemory, id: string, text: string): ParsedMemory {
  const it = itemOf(m, id);
  const clean = cleanItemText(text);
  if (!clean) throw new Error("the memory item has no text");
  const lead = ITEM_RE.exec(m.lines[it.line])?.[1] ?? "- ";
  return { lines: m.lines.map((l, i) => (i === it.line ? `${lead}[${id}] ${clean}` : l)), items: m.items.map((i) => (i.id === id ? { ...i, text: clean } : i)) };
}

/** The item's line goes away. Throws when the id is not there. */
export function removeItem(m: ParsedMemory, id: string): ParsedMemory {
  const it = itemOf(m, id);
  return { lines: m.lines.filter((_l, i) => i !== it.line), items: m.items.filter((i) => i.id !== id).map((i) => (i.line > it.line ? { ...i, line: i.line - 1 } : i)) };
}

/** Same preference? Compared after lower-casing, trimming, collapsing spaces and dropping the final punctuation. */
export function sameText(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[.!?;:,…。！？；，\s]+$/u, "");
  return norm(a) === norm(b);
}
