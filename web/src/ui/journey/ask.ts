/** The "ask for a change" input (docs/AI-JOURNEY.md 6.5): a change said with words, applied to the draft. */
import { withRevision } from "../../../../src/core/journey-draft.js";
import type { JourneyPlan } from "../../../../src/core/journey.js";
import { t } from "../../../../src/i18n/index.js";
import { api } from "../../api.js";
import { spinner } from "../ai-busy.js";
import { h } from "../dom.js";
import { icon, inlineIcon } from "../icons.js";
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

export function askInput(o: { placeholder: string; where: { step?: string; beat?: string }; ctx: JourneyCtx; onDone?(plan: JourneyPlan): void; autofocus?: boolean }): HTMLElement {
  const { ctx } = o;
  const input = h("input", { type: "text", "data-act": "ask-input", maxlength: String(ASK_MAX), placeholder: o.placeholder, "aria-label": o.placeholder }) as HTMLInputElement;
  const send = h("button", { type: "submit", class: "ib sm flat", "data-act": "ask-send", "aria-label": t("journey.ask.send"), "data-tip": t("journey.ask.send") }) as HTMLButtonElement;
  send.innerHTML = icon("send", 15);
  const form = h("form", { class: "jm-ask" }, inlineIcon("sparkle", 14), input, send);
  const off = !ctx.canAsk();
  if (off) {
    form.classList.add("off");
    form.dataset.tip = t("journey.ask.off");
    input.readOnly = true;
    send.disabled = true;
    input.onclick = () => ctx.openSettings("assistentes");
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || off || form.classList.contains("busy")) return;
    form.classList.add("busy");
    form.classList.remove("failed");
    input.disabled = true;
    send.disabled = true;
    send.replaceChildren(spinner(14));
    try {
      const r = await revise(ctx, o.where, text);
      input.value = "";
      send.innerHTML = icon("send", 15);
      send.dataset.tip = t("journey.ask.send");
      o.onDone?.(r.plan);
    } catch (err) {
      form.classList.add("failed");
      send.innerHTML = icon("warning", 15);
      send.dataset.tip = t("journey.ask.failed", { error: (err as Error).message || "?" });
    } finally {
      form.classList.remove("busy");
      input.disabled = false;
      send.disabled = false;
    }
  };
  if (o.autofocus) window.setTimeout(() => input.focus(), 0);
  return form;
}
