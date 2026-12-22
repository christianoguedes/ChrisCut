/**
 * The assistant's steps in the chat: its reasoning and the tools it runs, one quiet line each,
 * with the rest (the whole reasoning, the command, what came back) a click away.
 */
import { t } from "../../../src/i18n/index.js";
import type { ChatItem } from "../../../src/server/types.js";
import { h } from "./dom.js";
import { inlineIcon } from "./icons.js";
import { markdown } from "./markdown.js";

type Thinking = Extract<ChatItem, { kind: "thinking" }>;
type Tool = Extract<ChatItem, { kind: "tool" }>;

/** The reasoning's line: while it goes on, what it is at now; afterwards, how it began. */
export function thinkingPeek(text: string, live: boolean): string {
  const lines = text.split("\n").map((l) => l.replace(/[*_`#>]+/g, "").trim()).filter(Boolean);
  const line = (live ? lines[lines.length - 1] : lines[0]) ?? "";
  // The end of a long paragraph is what is new: the line shows its last sentence.
  const said = live && line.length > 90 ? (line.split(/(?<=[.!?…。！？])\s+/).pop() ?? line) : line;
  return said.length > 160 ? said.slice(0, 159) + "…" : said;
}

const chevron = () => h("span", { class: "chev" }, inlineIcon("right", 12));

/** The reasoning. Its text goes in the page only while it is open: a long one costs nothing closed. */
export function thinkingEl(item: Thinking): HTMLDetailsElement {
  const d = h("details", { class: "msg thinking" }, h("summary", {}, h("span", { class: "ico" }, inlineIcon("bulb", 13)), h("span", { class: "step-name" }, t("chat.thinking")), h("span", { class: "peek" }), chevron())) as HTMLDetailsElement;
  d.append(h("div", { class: "think-body" }));
  let shown = "";
  d.addEventListener("toggle", () => {
    if (d.open) fill();
  });
  const fill = () => {
    if (shown === item.text) return;
    shown = item.text;
    d.lastElementChild!.innerHTML = markdown(item.text);
  };
  updaters.set(d, (now) => {
    if (now) item = now;
    d.querySelector(".peek")!.textContent = thinkingPeek(item.text, d.classList.contains("live"));
    if (d.open) fill();
  });
  updateThinking(d);
  return d;
}
const updaters = new WeakMap<HTMLElement, (now?: Thinking) => void>();
/** The reasoning grew, or ended: its line (and its text, when open) again. */
export function updateThinking(el: HTMLElement, item?: Thinking): void {
  updaters.get(el)?.(item);
}

/** A tool call: a line; with more to see (the whole command, what came back), it opens. */
export function toolEl(item: Tool, picture: HTMLElement | null = null): HTMLElement {
  const ico = h("span", { class: "ico" }, inlineIcon(item.status === "running" ? "refresh" : item.status === "ok" ? "check" : "close", 14));
  const cls = `msg tool ${item.status}`;
  if (!item.detail && !item.call) return h("div", { class: cls }, ico, h("span", {}, item.summary), picture);
  return h(
    "details",
    { class: cls },
    h("summary", {}, ico, h("span", { class: "step-line" }, item.summary), chevron()),
    item.call ? h("div", { class: "call" }, item.call) : null,
    item.detail ? h("div", { class: "detail" }, item.detail) : null,
    picture,
  );
}
