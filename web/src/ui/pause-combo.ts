/**
 * The shortest pause that is cut, as a field with a list: a value is picked from
 * the list or typed in seconds ("0,5", ".5", "1.5 s"). Used by the Text step's
 * cuts panel and the "Cut pauses" popover (web/src/ui/text-screen.ts).
 */
import { fmtNumber, t } from "../../../src/i18n/index.js";
import { h } from "./dom.js";
import { inlineIcon } from "./icons.js";
import { openMenu } from "./menu.js";

/** The shortest and the longest value the field takes (s). */
export const PAUSE_LOWEST = 0.2;
export const PAUSE_HIGHEST = 600;
/** The list's values (s). */
export const PAUSE_CHOICES = [0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10];

const fmt = (v: number) => fmtNumber(v, { maximumFractionDigits: 2 });

/** The first number in what was typed ("> 1,5 s" → 1.5, ".5" → 0.5), inside the field's limits; null when there is none. */
export function parsePause(s: string): number | null {
  const m = /(\d+(?:[.,]\d+)?|[.,]\d+)/.exec(s);
  if (!m) return null;
  const v = Number.parseFloat(m[1].replace(",", "."));
  if (!Number.isFinite(v) || v <= 0) return null;
  return Math.min(PAUSE_HIGHEST, Math.max(PAUSE_LOWEST, Math.round(v * 100) / 100));
}

export function pauseCombo(value: number, set: (v: number) => void, o: { act?: string } = {}): HTMLElement {
  let now = value;
  const input = h("input", { type: "text", class: "pc-input", inputmode: "decimal", "aria-label": t("textCuts.pauseMin"), value: fmt(value) }) as HTMLInputElement;
  const open = h("button", { type: "button", class: "pc-open", "aria-label": t("textCuts.pauseMin"), "aria-haspopup": "menu", tabindex: "-1" }, inlineIcon("down", 12)) as HTMLButtonElement;
  const el = h("span", { class: "pause-combo", "data-tip": t("textCuts.pauseMin"), ...(o.act ? { "data-act": o.act } : {}) }, h("span", { class: "pc-sign" }, ">"), input, h("span", { class: "pc-unit" }, "s"), open);
  const commit = (v: number | null) => {
    if (v === null || v === now) {
      input.value = fmt(now);
      return;
    }
    now = v;
    input.value = fmt(v);
    set(v);
  };
  input.addEventListener("focus", () => input.select());
  input.addEventListener("change", () => commit(parsePause(input.value)));
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") (e.preventDefault(), input.blur());
    else if (e.key === "Escape") ((input.value = fmt(now)), input.blur());
    else if (e.key === "ArrowDown" && e.altKey) open.click();
  });
  // The row around it is a label (its switch): a click here is not a click on the switch.
  el.addEventListener("click", (e) => e.preventDefault());
  input.addEventListener("click", (e) => e.stopPropagation());
  open.addEventListener("mousedown", (e) => e.preventDefault());
  open.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const r = el.getBoundingClientRect();
    const list = PAUSE_CHOICES.includes(now) ? PAUSE_CHOICES : [...PAUSE_CHOICES, now].sort((a, b) => a - b);
    openMenu(
      r.left,
      r.bottom + 2,
      list.map((v) => ({ label: `> ${fmt(v)} s`, icon: v === now ? "check" : undefined, run: () => commit(v) })),
    );
    document.querySelector(".ctx-menu")?.classList.add("pc-menu");
  };
  return el;
}
