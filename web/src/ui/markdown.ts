/**
 * The assistant's messages: minimal, safe markdown (HTML is escaped first), as a
 * list of blocks so a message that is still being written only re-parses and
 * redraws its last block (see `ChatPanel`). Pure: no DOM.
 */

/** One block of a message (`<p>`, `<ul>`/`<ol>`, `<h4>`, `<pre>`): its HTML and where its source starts. */
export interface MarkdownBlock {
  html: string;
  /** Offset in the source where this block begins (the opening fence, for a code block). */
  start: number;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const inline = (s: string) =>
  esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>");

function paragraph(para: string): string {
  const lines = para.split("\n").filter((l) => l.trim());
  if (!lines.length) return "";
  if (lines.every((l) => /^\s*([-*]|\d+\.)\s/.test(l))) {
    const tag = /^\s*\d+\./.test(lines[0]!) ? "ol" : "ul";
    return `<${tag}>${lines.map((l) => `<li>${inline(l.replace(/^\s*([-*]|\d+\.)\s/, ""))}</li>`).join("")}</${tag}>`;
  }
  if (/^#{1,4}\s/.test(lines[0]!) && lines.length === 1) return `<h4>${inline(lines[0]!.replace(/^#+\s/, ""))}</h4>`;
  return `<p>${lines.map(inline).join("<br>")}</p>`;
}

/**
 * The blocks of `src`, in order.
 *
 * What streaming relies on: fences and blank lines are found left to right, so text
 * added at the end never changes a block that already has another after it. Only the
 * last block can change, and parsing `src.slice(last.start)` alone gives that block
 * and what follows it, the same as parsing the whole text (an even number of fences
 * comes before a paragraph's start; a code block starts at its own opening fence).
 */
export function markdownBlocks(src: string): MarkdownBlock[] {
  const out: MarkdownBlock[] = [];
  let at = 0;
  src.split("```").forEach((part, i) => {
    const start = at;
    at += part.length + 3;
    if (i % 2) {
      out.push({ html: `<pre>${esc(part.replace(/^[a-z]*\n/, ""))}</pre>`, start: start - 3 });
      return;
    }
    const gap = /\n{2,}/g;
    let from = 0;
    for (;;) {
      const m = gap.exec(part);
      const html = paragraph(part.slice(from, m ? m.index : part.length));
      if (html) out.push({ html, start: start + from });
      if (!m) break;
      from = m.index + m[0].length;
    }
  });
  return out;
}

/** **bold**, *italic*, `code`, code blocks, lists, headings, paragraphs. */
export function markdown(src: string): string {
  return markdownBlocks(src).map((b) => b.html).join("");
}
