/** The "ask for a change" input (docs/AI-JOURNEY.md 6.5): a change said with words, applied to the draft. */
import { withRevision } from "../../../../src/core/journey-draft.js";
import type { JourneyPlan } from "../../../../src/core/journey.js";
import { t } from "../../../../src/i18n/index.js";
import { api } from "../../api.js";
import { spinner } from "../ai-busy.js";
import { h } from "../dom.js";
import { icon, inlineIcon } from "../icons.js";
import { markdown } from "../markdown.js";
import type { JourneyCtx } from "./types.js";

export const ASK_MAX = 500;

/** Sends a revise with the draft's working copy; applies the answer. Throws on failure. */
export async function revise(ctx: JourneyCtx, where: { step?: string; beat?: string }, text: string): Promise<{ plan: JourneyPlan; changed: string[] }> {
  const d = ctx.draft();
  if (!d.plan) throw new Error("no plan");
  const r = await api.journeyRevise({ plan: d.plan, where, text, ...(d.script ? { script: d.script } : {}), ordered: !!d.ordered });
  const before = ctx.draft().script;
  ctx.update((x) => withRevision(x, r.plan, r.changed));
  // What changed is shown where it changed: the controls of the changed fields and the changed lines.
  window.requestAnimationFrame(() => {
    const els: Element[] = [];
    for (const f of r.changed) els.push(...document.querySelectorAll(`.jm [data-field="${CSS.escape(f)}"]`));
    const after = ctx.draft().script;
    for (const b of after?.beats ?? []) {
      const old = before?.beats.find((x) => x.id === b.id);
      if (!old || JSON.stringify(old) !== JSON.stringify(b)) els.push(...document.querySelectorAll(`.jm [data-beat="${CSS.escape(b.id)}"]`));
    }
    ctx.flash(els);
  });
  return r;
}

/**
 * The conversation, whole and scrolled to its end, above the ask box (17.3): the request, the
 * editor's plan, each change asked and, after the build, the build. Read only: the box below
 * writes; the drawer (the expand icon) gives it more room. Hidden while it is empty.
 */
function conversation(ctx: JourneyCtx): HTMLElement {
  const log = h("div", { class: "jm-log", "data-act": "journey-log", hidden: true, "aria-live": "polite" });
  let timer = 0;
  const load = async () => {
    const st = await api.chat().catch(() => null);
    if (!st || !log.isConnected) return;
    const msgs = st.items.filter((it): it is Extract<typeof it, { kind: "user" | "assistant" }> => (it.kind === "user" || it.kind === "assistant") && !!it.text.trim());
    const end = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
    log.replaceChildren(
      ...msgs.map((m) => {
        const el = h("div", { class: `jm-log-msg ${m.kind}` });
        if (m.kind === "assistant") el.innerHTML = markdown(m.text);
        else el.textContent = m.text;
        return el;
      }),
    );
    log.hidden = !msgs.length;
    // Follows the end unless the person scrolled up to read.
    if (end || !log.dataset.seen) log.scrollTop = log.scrollHeight;
    log.dataset.seen = "1";
  };
  const off = ctx.onEvent((ev) => {
    if (!log.isConnected) {
      if (log.dataset.seen) off();
      return;
    }
    if (ev.type !== "chat") return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void load(), 120);
  });
  window.setTimeout(() => void load(), 0);
  return log;
}

export function askInput(o: { placeholder: string; where: { step?: string; beat?: string }; ctx: JourneyCtx; onDone?(plan: JourneyPlan): void; autofocus?: boolean }): HTMLElement {
  const { ctx } = o;
  // A box to write in (several lines), not a one-line field: Enter sends, Shift+Enter breaks the line.
  const input = h("textarea", { "data-act": "ask-input", rows: 2, maxlength: String(ASK_MAX), placeholder: o.placeholder, "aria-label": o.placeholder }) as HTMLTextAreaElement;
  const send = h("button", { type: "submit", class: "ib sm jm-ask-send", "data-act": "ask-send", "aria-label": t("journey.ask.send"), "data-tip": t("journey.ask.send") }) as HTMLButtonElement;
  send.innerHTML = icon("send", 15);
  const open = h("button", { type: "button", class: "ib sm jm-ask-open", "data-act": "ask-open", "aria-label": t("journey.ask.open"), "data-tip": t("journey.ask.open") }, inlineIcon("expand", 14)) as HTMLButtonElement;
  open.onclick = () => ctx.setAssistant(true);
  const error = h("div", { class: "jm-ask-error", role: "alert", hidden: true });
  const form = h("form", { class: "jm-ask" }, input, h("div", { class: "jm-ask-bar" }, inlineIcon("sparkle", 14), open, h("span", { class: "jm-gap" }), send), error);
  const grow = () => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  };
  input.oninput = grow;
  input.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  };
  const off = !ctx.canAsk();
  if (off) {
    form.classList.add("off");
    form.dataset.tip = t("journey.ask.off");
    input.readOnly = true;
    send.disabled = true;
    open.hidden = true;
    input.onclick = () => ctx.openSettings("assistentes");
  }
  let last = "";
  const run = async (text: string) => {
    form.classList.add("busy");
    form.classList.remove("failed");
    error.hidden = true;
    input.disabled = true;
    send.disabled = true;
    send.replaceChildren(spinner(14));
    try {
      const r = await revise(ctx, o.where, text);
      input.value = "";
      grow();
      o.onDone?.(r.plan);
    } catch (err) {
      // Said where it can be read, with a way to try again (never only a tooltip).
      last = text;
      form.classList.add("failed");
      const again = h("button", { type: "button", class: "btn sm", "data-act": "ask-retry" }, t("journey.ask.retry"));
      again.onclick = () => void run(last);
      error.replaceChildren(inlineIcon("warning", 13), h("span", {}, t("journey.ask.failed", { error: (err as Error).message || "?" })), again);
      error.hidden = false;
    } finally {
      send.innerHTML = icon("send", 15);
      form.classList.remove("busy");
      input.disabled = false;
      send.disabled = false;
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || off || form.classList.contains("busy")) return;
    void run(text);
  };
  if (o.autofocus) window.setTimeout(() => input.focus(), 0);
  // A box on one line of the script asks about that line only: no conversation above it.
  if (o.where.beat) return form;
  return h("div", { class: "jm-talk" }, conversation(ctx), form);
}
