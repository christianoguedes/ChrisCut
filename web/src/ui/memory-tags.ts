/**
 * The small tags of the memories the assistant says it is following (`memory_applied`):
 * one per item, with its scope mark and the start of its text (the whole text in the
 * tooltip). The same in the chat's "applied" line (web/src/ui/chat.ts) and on the Auto edit
 * card (web/src/ui/auto-edit.ts). A click opens Settings on the memories.
 */
import { t } from "../../../src/i18n/index.js";
import { h } from "./dom.js";
import { inlineIcon } from "./icons.js";

export interface MemoryTag {
  scope: "global" | "project";
  id: string;
  text: string;
}

/** "Project" / "General", as a small mark. */
export function scopeMark(scope: "global" | "project"): HTMLElement {
  return h("span", { class: `mem-scope ${scope}`, "data-scope": scope }, t(scope === "global" ? "memory.scopeGlobal" : "memory.scopeProject"));
}

const short = (text: string) => (text.length > 40 ? `${text.slice(0, 40).trimEnd()}…` : text);

/** The row: the memory icon (its tooltip says what the row is), then one tag per item. */
export function memoryTags(items: readonly MemoryTag[], open?: () => void, o: { label?: boolean } = {}): HTMLElement {
  return h(
    "div",
    { class: "mem-applied" },
    h("span", { class: "mem-ico", "data-tip": t("memory.applied"), role: "img", "aria-label": t("memory.applied") }, inlineIcon("bookmark", 13)),
    o.label ? h("span", { class: "mem-applied-label" }, t("memory.applied")) : null,
    ...items.map((m) => h("button", { type: "button", class: "mem-tag", "data-memory": m.id, "data-tip": m.text, onclick: () => open?.() }, scopeMark(m.scope), h("span", {}, short(m.text)))),
  );
}
