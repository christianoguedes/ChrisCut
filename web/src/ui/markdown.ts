/**
 * The chat's markdown: small and safe (every text is escaped first, no raw HTML
 * passes, links only to http(s)). What the assistants write in practice:
 *
 *  - paragraphs, line breaks inside a paragraph;
 *  - headings (`#` to `######`), a rule (`---`), quotes (`> `);
 *  - lists (`-`, `*`, `1.`), also right after a line of text with no blank line
 *    between, nested by indentation, with continuation lines;
 *  - tables (GitHub style: a header row, the `|---|:--:|` line, the rows),
 *    in a box that scrolls sideways when wider than the chat;
 *  - code blocks (```), inline `code`, **bold**, *italic* / _italic_,
 *    ~~struck~~ and [links](https://…);
 *  - time links, `[0:04.4](#t=4.4)`, `[frame 132](#f=132)`,
 *    `[4.4 s](#t=4.4&clip=<id>)` (src/core/time-link.ts): drawn as
 *    `a.time-link` with the fragment in `data-time-link`; the chat puts the
 *    playhead there on a click.
 *
 * Pure (no DOM): `test/chat-markdown.test.ts` covers it.
 */

import { parseTimeLink } from "../../../src/core/time-link.js";

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Inline marks of one piece of text. Code spans first, so nothing inside them is read as a mark. */
export function inline(src: string): string {
  const codes: string[] = [];
  let s = src.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _t, body: string) => {
    codes.push(`<code>${esc(body.trim() || body)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = esc(s)
    .replace(/\[([^\]\n]+)\]\((#[tf]=[^\s)]+)\)/g, (m, text: string, href: string) => {
      const frag = href.replace(/&amp;/g, "&");
      return parseTimeLink(frag) ? `<a class="time-link" href="${href}" data-time-link="${href}">${text}</a>` : m;
    })
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, text: string, url: string) => `<a href="${url}" target="_blank" rel="noreferrer">${text}</a>`)
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<b>$1</b>")
    .replace(/__(?=\S)([\s\S]*?\S)__/g, "<b>$1</b>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<s>$1</s>")
    .replace(/(^|[^*\w])\*(?=[^*\s])([^*\n]*?[^*\s])\*(?![*\w])/g, "$1<i>$2</i>")
    .replace(/(^|[^_\w])_(?=[^_\s])([^_\n]*?[^_\s])_(?![_\w])/g, "$1<i>$2</i>");
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codes[Number(i)]!);
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** The cells of a table row: `| a | b |` → ["a", "b"] (a `\|` stays in its cell). */
function cells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

function isTableStart(lines: string[], i: number): boolean {
  return i + 1 < lines.length && lines[i]!.includes("|") && TABLE_SEP.test(lines[i + 1]!) && lines[i + 1]!.includes("-");
}

function table(lines: string[], i: number): { html: string; next: number } {
  const head = cells(lines[i]!);
  const align = cells(lines[i + 1]!).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : ""));
  const rows: string[][] = [];
  let j = i + 2;
  while (j < lines.length && lines[j]!.trim() && lines[j]!.includes("|")) rows.push(cells(lines[j++]!));
  const n = head.length;
  // A column of sentences gets room to read (the box scrolls sideways when the chat is narrower); short ones stay tight.
  const longest = Array.from({ length: n }, (_, k) => Math.max(...[head, ...rows].map((r) => (r[k] ?? "").replace(/[*_`~]/g, "").length)));
  const at = (k: number) => `${longest[k]! > 40 ? ' class="wide"' : longest[k]! > 14 ? ' class="mid"' : ""}${align[k] ? ` style="text-align:${align[k]}"` : ""}`;
  const row = (r: string[], tag: "th" | "td") => `<tr>${Array.from({ length: n }, (_, k) => `<${tag}${at(k)}>${inline(r[k] ?? "")}</${tag}>`).join("")}</tr>`;
  return { html: `<div class="md-table"><table><thead>${row(head, "th")}</thead><tbody>${rows.map((r) => row(r, "td")).join("")}</tbody></table></div>`, next: j };
}

/** A list from line i on, nested by indentation; continuation lines join their item. */
function list(lines: string[], i: number): { html: string; next: number } {
  const base = LIST.exec(lines[i]!)!;
  const indent = base[1]!.length;
  const ordered = /\d/.test(base[2]!);
  const start = ordered ? parseInt(base[2]!, 10) : 1;
  const items: string[] = [];
  let j = i;
  while (j < lines.length) {
    const m = LIST.exec(lines[j]!);
    if (!m) {
      // A line of text right under an item, indented, belongs to it.
      if (items.length && lines[j]!.trim() && /^\s+/.test(lines[j]!) && !isTableStart(lines, j)) {
        items[items.length - 1] += `<br>${inline(lines[j]!.trim())}`;
        j++;
        continue;
      }
      break;
    }
    if (m[1]!.length < indent) break;
    if (m[1]!.length === indent && /\d/.test(m[2]!) !== ordered) break;
    if (m[1]!.length > indent) {
      const sub = list(lines, j);
      if (items.length) items[items.length - 1] += sub.html;
      else items.push(sub.html);
      j = sub.next;
      continue;
    }
    items.push(inline(m[3]!));
    j++;
  }
  const tag = ordered ? "ol" : "ul";
  return { html: `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ""}>${items.map((x) => `<li>${x}</li>`).join("")}</${tag}>`, next: j };
}

function blocks(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${para.map((l) => inline(l.trim())).join("<br>")}</p>`);
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = HEADING.exec(line))) {
      flush();
      // The chat is small: # to ### read as one size, the rest smaller.
      const level = m[1]!.length <= 3 ? 4 : 5;
      out.push(`<h${level}>${inline(m[2]!)}</h${level}>`);
      i++;
    } else if (RULE.test(line) && !para.length) {
      out.push("<hr>");
      i++;
    } else if (isTableStart(lines, i)) {
      flush();
      const t = table(lines, i);
      out.push(t.html);
      i = t.next;
    } else if (LIST.test(line)) {
      flush();
      const l = list(lines, i);
      out.push(l.html);
      i = l.next;
    } else if (QUOTE.test(line)) {
      flush();
      const q: string[] = [];
      while (i < lines.length && (m = QUOTE.exec(lines[i]!))) q.push(m[1]!), i++;
      out.push(`<blockquote>${blocks(q.join("\n"))}</blockquote>`);
    } else {
      para.push(line);
      i++;
    }
  }
  flush();
  return out.join("");
}

/** Markdown → HTML for the chat (and the auto edit report). */
export function markdown(src: string): string {
  const out: string[] = [];
  // Code blocks first: what is inside them is shown as written.
  const parts = src.split(/^[ \t]*```/m);
  parts.forEach((part, i) => {
    if (i % 2) {
      const nl = part.indexOf("\n");
      const lang = nl < 0 ? "" : part.slice(0, nl).trim();
      const body = (nl < 0 ? part : part.slice(nl + 1)).replace(/\n$/, "");
      out.push(`<pre${/^[\w+-]+$/.test(lang) ? ` data-lang="${esc(lang)}"` : ""}><code>${esc(body)}</code></pre>`);
    } else out.push(blocks(part));
  });
  return out.join("");
}
