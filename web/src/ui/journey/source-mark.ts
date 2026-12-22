/**
 * Source marks (docs/AI-JOURNEY.md 6.6): where a pre-filled value came from, why, and how to
 * forget it or go back to it. The screens' side of the plan's contract (AI plan 9.8).
 */
import { setField, value } from "../../../../src/core/journey-draft.js";
import type { PlanField, PrefillSource } from "../../../../src/core/journey.js";
import { valueKey } from "../../../../src/core/journey.js";
import { t } from "../../../../src/i18n/index.js";
import { api } from "../../api.js";
import { h } from "../dom.js";
import { iconButton, inlineIcon } from "../icons.js";
import { fmtClock } from "../script-view.js";
import type { JourneyCtx } from "./types.js";

export type SourceGroup = "request" | "project" | "memory" | "habit" | "suggested" | "material";

export const SOURCE_GROUP: Record<PrefillSource, SourceGroup | null> = {
  request: "request",
  example: "request",
  project: "project",
  "project-memory": "memory",
  "global-memory": "memory",
  profile: "habit",
  "last-edit": "habit",
  suggested: "suggested",
  material: "material",
  default: null,
};
const GROUP_ICON: Record<SourceGroup, string> = { request: "ask", project: "film", memory: "bookmark", habit: "history", suggested: "sparkle", material: "eye" };

/** A field's value as a label (6.6: never the registry's raw value). */
export function valueLabel(field: string, v: string | undefined): string {
  if (v === undefined) return "";
  if (v === "yes" || v === "no") return t(`journey.value.${v}` as "journey.value.yes");
  if (field === "text.target") return Number(v) > 0 ? fmtClock(Number(v)) : t("journey.text.targetFree");
  const key = valueKey(field, v);
  const s = t(key as "journey.value.yes");
  return s === key ? v : s;
}

let pop: { el: HTMLElement; close(): void } | null = null;
function closePop(): void {
  pop?.close();
}

/** Undo toast for a forgetting (8 s). */
export function forgotToast(ctx: JourneyCtx, undo?: () => Promise<void>): void {
  document.querySelector(".jm-toast")?.remove();
  const el = h("div", { class: "jm-toast", role: "status" }, h("span", {}, t("journey.source.forgotten")));
  if (undo) {
    const b = h("button", { type: "button", class: "btn sm", "data-act": "toast-undo" }, t("journey.undo"));
    b.onclick = () => {
      el.remove();
      void undo().catch((e) => ctx.message((e as Error).message, "error"));
    };
    el.append(b);
  }
  document.querySelector(".jm")?.append(el);
  window.setTimeout(() => el.remove(), 8000);
}

/** Resolves the plan again without the model (after a forgetting), keeping what the person chose. */
export async function reresolve(ctx: JourneyCtx): Promise<void> {
  const plan = ctx.draft().plan;
  if (!plan) return;
  try {
    const next = await api.journeyResolve(plan.id);
    ctx.update((d) => {
      const fields = { ...d.fields };
      for (const [id, f] of Object.entries(next.fields)) {
        const cur = fields[id];
        if (cur && cur.how !== "kept") continue;
        if (f.value === undefined) delete fields[id];
        else fields[id] = { final: f.value, how: "kept" };
      }
      return { ...d, plan: { ...next, script: d.plan?.script ?? next.script }, fields };
    });
  } catch {
    /* the server no longer holds it: the page keeps its plan */
  }
  await ctx.refreshStart();
}

/** Forgets the memory or habit behind a field, then resolves again. */
async function forget(ctx: JourneyCtx, f: PlanField): Promise<void> {
  const d = ctx.draft();
  const group = f.source ? SOURCE_GROUP[f.source] : null;
  if (group === "memory" && f.ref) {
    await api.memoryUndo(f.ref);
    forgotToast(ctx);
  } else if (group === "habit" && d.plan) {
    const v = value(d, f.id) ?? f.value ?? "";
    const r = await api.styleForget(d.plan.kind, f.id, v);
    forgotToast(ctx, async () => {
      await api.learningUndo(r.undo);
      await reresolve(ctx);
    });
  }
  await reresolve(ctx);
}

function openPop(anchor: HTMLElement, f: PlanField, ctx: JourneyCtx): void {
  closePop();
  const group = f.source ? SOURCE_GROUP[f.source] : null;
  const el = h("div", { class: "jm-src-pop", role: "dialog" });
  // Only an offer (the person's usual, not applied): its own reason, not the value's.
  const offer = group || !f.alternatives?.length ? null : f.alternatives[0];
  const named = offer ? "habit" : group;
  el.append(h("div", { class: "jm-src-pop-name" }, inlineIcon(named ? GROUP_ICON[named] : "info", 13), h("b", {}, named ? t(`journey.source.${named}` as "journey.source.request") : "")));
  if (offer) el.append(h("p", { class: "jm-src-because" }, offer.because));
  else if (f.because) el.append(h("p", { class: "jm-src-because" }, f.because));
  if (group === "memory" || group === "habit") {
    const b = h("button", { type: "button", class: "btn sm", "data-act": "source-forget" }, inlineIcon("trash", 13), t("journey.source.forget"));
    b.onclick = () => {
      closePop();
      void forget(ctx, f).catch((e) => ctx.message((e as Error).message, "error"));
    };
    el.append(b);
  }
  if (group === "memory") {
    const b = h("button", { type: "button", class: "btn sm flat", "data-act": "source-memories" }, t("journey.source.openMemories"));
    b.onclick = () => {
      closePop();
      ctx.openSettings("memorias");
    };
    el.append(b);
  }
  for (const alt of f.alternatives ?? []) {
    const b = h("button", { type: "button", class: "btn sm flat", "data-act": "source-alt" }, inlineIcon("history", 13), t("journey.source.usual", { value: valueLabel(f.id, alt.value) }));
    b.onclick = () => {
      closePop();
      ctx.update((d) => setField(d, f.id, alt.value, "chose"));
    };
    el.append(b);
  }
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, r.left))}px`;
  el.style.top = `${Math.min(window.innerHeight - el.offsetHeight - 8, r.bottom + 6)}px`;
  const close = () => {
    el.remove();
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", esc, true);
    if (pop?.el === el) pop = null;
  };
  const outside = (e: Event) => {
    if (!el.contains(e.target as Node) && e.target !== anchor) close();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", esc, true);
  pop = { el, close };
}

/** The mark of a field (6.6), or null when there is nothing to say. */
export function sourceMark(o: { field: string; ctx: JourneyCtx; size?: 12 | 14; control?: HTMLElement }): HTMLElement | null {
  const d = o.ctx.draft();
  const f = d.plan?.fields[o.field];
  const st = d.fields[o.field];
  if (!f) return null;
  const size = o.size ?? 14;
  if (st && st.how !== "kept") {
    if (f.value === undefined || f.value === st.final) return null;
    const group = f.source ? SOURCE_GROUP[f.source] : null;
    const tip = t("journey.source.restore", { value: valueLabel(o.field, f.value), source: group ? t(`journey.source.${group}` as "journey.source.request") : t("journey.source.default") });
    const b = iconButton("undo", tip, (e) => {
      e.stopPropagation();
      o.ctx.update((x) => setField(x, o.field, f.value!, "chose"));
    }, { cls: "sm flat jm-restore", data: { act: "source-restore", field: o.field } });
    return b;
  }
  const group = f.source ? SOURCE_GROUP[f.source] : null;
  if (!group || f.value === undefined) {
    // The person's usual, offered and not applied: one click away.
    const alt = f.alternatives?.[0];
    if (!alt) return null;
    const tip = t("journey.source.usual", { value: valueLabel(o.field, alt.value) });
    const a = h("button", { type: "button", class: "jm-src src-habit offer", "data-act": "source", "data-field": o.field, "data-tip": tip, "aria-label": tip }, inlineIcon("history", size === 12 ? 11 : 13));
    a.onclick = (e) => {
      e.stopPropagation();
      openPop(a, f, o.ctx);
    };
    return h("span", { class: "jm-src-wrap" }, a);
  }
  const wrap = h("span", { class: "jm-src-wrap" });
  const b = h("button", { type: "button", class: `jm-src src-${group}`, "data-act": "source", "data-field": o.field, "data-tip": f.because ?? "", "aria-label": `${t(`journey.source.${group}` as "journey.source.request")}: ${f.because ?? ""}` });
  b.innerHTML = "";
  b.append(inlineIcon(GROUP_ICON[group], size === 12 ? 11 : 13));
  b.onclick = (e) => {
    e.stopPropagation();
    openPop(b, f, o.ctx);
  };
  wrap.append(b);
  if (f.confidence === "guess") {
    wrap.append(h("span", { class: "jm-src-guess", "data-tip": t("journey.source.guess") }, "?"));
    o.control?.classList.add("jm-guess");
  }
  if (f.note === "custom-animation") wrap.append(inlineIcon("warning", 13, t("journey.source.customAnimation")));
  return wrap;
}

/** Label + control + mark (+ restore), one row (6.6). */
export function markedControl(label: string, control: HTMLElement, field: string, ctx: JourneyCtx): HTMLElement {
  const row = h("div", { class: "jm-row", "data-field": field }, h("span", { class: "jm-row-label" }, label), control);
  const m = sourceMark({ field, ctx, control });
  if (m) row.append(m);
  return row;
}
