/**
 * "What goes in the edit" (docs/AI-JOURNEY.md 9.3b): the chips of the Request screen, made from
 * this person's own videos and requests (src/core/journey-chips.ts says which and which are on).
 * A click turns one on or off; the ▾ chooses its value where there is something to choose; the
 * star is the person's usual. The places never change: a click or a word changes the marks.
 */
import { allOff, ASK_FILES, chipHabit, chipIcon, chipLabel, chipOptions, chipsRequest, chipStates, chipValueLabel, MAX_NEW_CHIPS, parseLength, setUsual, usualLine, usualOn, type ChipChoice, type ChipState } from "../../../../src/core/journey-chips.js";
import { stepApplies, type EditKind, type JourneyContext } from "../../../../src/core/journey.js";
import { ASK_LABEL_MAX } from "../../../../src/core/learning.js";
import { t, tn } from "../../../../src/i18n/index.js";
import { frameSize } from "../../../../src/schema/project.js";
import { api, type JourneyPlanBody } from "../../api.js";
import { h } from "../dom.js";
import { iconButton, inlineIcon } from "../icons.js";
import { switchEl } from "./controls.js";
import { forgotToast } from "./source-mark.js";
import type { JourneyCtx } from "./types.js";

/** The kind of video the marked material points to. */
export function materialKind(ctx: JourneyCtx): EditKind {
  const marked = new Set(ctx.draft().request.material);
  const files = (ctx.start()?.material ?? []).filter((m) => marked.has(m.id));
  if (!files.length) return "animated";
  return files.some((m) => m.speech === "yes" || m.transcript) ? "talk" : "footage";
}

/** The chips as they are now; null until the start arrives. */
export function chipsNow(ctx: JourneyCtx): ChipState[] | null {
  const s = ctx.start();
  if (!s) return null;
  const r = ctx.draft().request;
  const kind = materialKind(ctx);
  const marked = new Set(r.material);
  const size = frameSize(ctx.store.project);
  const about = { scope: "video", material: s.material.filter((m) => marked.has(m.id)), frame: { aspect: "", width: size.width, height: size.height } } as unknown as JourneyContext;
  const states = chipStates({ kind, chips: s.chips[kind], choice: r.chips ?? {}, text: r.text, example: s.edits.find((e) => e.id === r.example)?.chips, voices: s.ready.voices.filter((v) => v.usable) });
  // What this material cannot have is not offered: framing footage that already has the frame's shape.
  return states.filter((c) => (c.id === "set:framing" ? stepApplies("framing", about, {}, kind).ok : true));
}

/** What the plan is asked with, from the marks. */
export function chipsPlan(ctx: JourneyCtx): Pick<JourneyPlanBody, "chosen" | "asks" | "not" | "only"> {
  const r = ctx.draft().request;
  const states = chipsNow(ctx);
  if (!states) return { chosen: r.chosen };
  const b = chipsRequest(states, r.chips ?? {});
  return { chosen: { ...b.chosen, ...r.chosen }, ...(b.asks.length ? { asks: b.asks } : {}), ...(b.not.length ? { not: b.not } : {}), ...(b.only ? { only: true } : {}) };
}

/** The ▾'s list, under its chip: values, then a length typed by hand. */
function openValues(anchor: HTMLElement, items: { value: string; label: string; on: boolean; usual: boolean }[], pick: (v: string) => void, length: boolean): void {
  document.querySelector(".jm-c-menu")?.remove();
  const close = () => {
    el.remove();
    removeEventListener("pointerdown", away, true);
    removeEventListener("keydown", key, true);
    removeEventListener("wheel", close, true);
  };
  const away = (e: Event) => {
    if (!el.contains(e.target as Node)) close();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
    anchor.focus();
  };
  const el = h("div", { class: "ctx-menu jm-c-menu", role: "menu" });
  for (const it of items) {
    const b = h("button", { type: "button", class: `ctx-item${it.on ? " on" : ""}`, role: "menuitemradio", "aria-checked": String(it.on), "data-act": "chip-option", "data-value": it.value }, h("span", { class: "ctx-label" }, it.label), it.usual ? h("span", { class: "jm-c-star", "data-tip": t("journey.chips.starTip") }, inlineIcon("star", 12)) : null);
    b.onclick = () => {
      close();
      pick(it.value);
    };
    el.append(b);
  }
  if (length) {
    const input = h("input", { type: "text", class: "jm-c-length", "data-act": "chip-length", placeholder: t("journey.chips.length"), "aria-label": t("journey.chips.length"), maxlength: "8" }) as HTMLInputElement;
    input.onkeydown = (e) => {
      if (e.key !== "Enter") return;
      const n = parseLength(input.value);
      input.classList.toggle("bad", n === null);
      if (n === null) return;
      close();
      pick(String(n));
    };
    el.append(input);
  }
  document.body.append(el);
  const a = anchor.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(a.left, innerWidth - r.width - 4))}px`;
  el.style.top = `${a.bottom + 6 + r.height > innerHeight ? Math.max(4, a.top - r.height - 6) : a.bottom + 6}px`;
  addEventListener("pointerdown", away, true);
  addEventListener("keydown", key, true);
  addEventListener("wheel", close, true);
  (el.querySelector<HTMLElement>(".ctx-item.on") ?? el.querySelector<HTMLElement>(".ctx-item"))?.focus({ preventScroll: true });
}

export interface ChipsPanel {
  el: HTMLElement;
  paint(): void;
}

/** The section: "My usual", the chips, "Turn all off". `changed` after every change made here. */
export function chipsPanel(ctx: JourneyCtx, changed: () => void): ChipsPanel {
  const off = h("button", { type: "button", class: "btn sm flat jm-c-off", "data-act": "chips-off" }, inlineIcon("close", 13), t("journey.chips.off"));
  const mem = iconButton("bookmark", t("journey.chips.memories"), () => ctx.openSettings("memorias"), { cls: "sm flat", data: { act: "memories" } });
  const usual = h("div", { class: "jm-usual-card" });
  const list = h("div", { class: "jm-cs" });
  const el = h("section", { class: "jm-goes" }, h("div", { class: "jm-goes-head" }, h("h2", { class: "jm-h3" }, t("journey.chips.title")), h("span", { class: "jm-gap" }), mem, off), usual, list);
  let drawn = "";
  let typing = false;

  const set = (fn: (c: ChipChoice) => ChipChoice) => {
    ctx.update((d) => ({ ...d, request: { ...d.request, chips: fn(d.request.chips ?? {}) } }));
    paint();
    changed();
  };
  const mark = (id: string, m: { on?: boolean; value?: string }) => set((c) => ({ ...c, marks: { ...c.marks, [id]: { ...c.marks?.[id], ...m } } }));
  off.onclick = () => set((c) => allOff(chipsNow(ctx) ?? [], c));

  const forget = async (c: ChipState) => {
    if (c.fresh) return set((x) => ({ ...x, added: (x.added ?? []).filter((a) => a !== c.label), marks: { ...x.marks, [c.id]: { on: false } } }));
    try {
      const habit = chipHabit(c);
      const r = c.id.startsWith("ask:") ? await api.askForget(c.id.slice(4)) : habit ? await api.styleForget(materialKind(ctx), habit.field, habit.value) : null;
      if (!r) return;
      forgotToast(ctx, async () => {
        await api.learningUndo(r.undo);
        await ctx.refreshStart();
      });
      await ctx.refreshStart();
    } catch (e) {
      ctx.message((e as Error).message, "error");
    }
  };

  /** The values of a chip's ▾, as they read. */
  const values = (c: ChipState): { items: { value: string; label: string; on: boolean; usual: boolean }[]; length: boolean } => {
    const s = ctx.start()!;
    const own = s.chips[materialKind(ctx)].find((x) => x.id === c.id);
    const item = (value: string, label: string) => ({ value, label, on: c.value === value, usual: !!own?.usual && own.value === value });
    if (c.id.startsWith("set:")) {
      const o = chipOptions(c.id, s.ready.voices);
      const all = [...o.values];
      // A length of theirs that is not in the list.
      if (o.length) for (const v of [own?.value, c.value]) if (v && /^\d+$/.test(v) && !all.includes(v)) all.push(v);
      if (o.length) all.sort((a, b) => (Number(a) || 0) - (Number(b) || 0));
      return { items: all.map((v) => item(v, v === "clean" ? t("journey.chip.clean") : chipValueLabel(c, v, s.ready.voices))), length: o.length };
    }
    const types = ASK_FILES[c.type ?? "other"];
    const files = types ? s.material.filter((m) => types.includes(m.type)) : [];
    if (!own?.file && !files.length) return { items: [], length: false };
    return { items: [...(own?.file ? [item("own", own.file)] : []), ...files.map((m) => item(m.id, m.name)), { value: "none", label: t("journey.chips.noFile"), on: !c.value || c.value === "none", usual: false }], length: false };
  };

  const chipEl = (c: ChipState): HTMLElement => {
    const s = ctx.start()!;
    const label = chipLabel(c);
    const v = values(c);
    const choose = v.items.length > 0 || v.length;
    const asset = c.id.startsWith("set:") || !c.value || c.value === "own" ? undefined : s.material.find((m) => m.id === c.value)?.name;
    const text = asset ?? chipValueLabel(c, c.value, s.ready.voices);
    const tip = c.uses ? tn(c.id.startsWith("ask:") ? "journey.chips.asked" : "journey.chips.used", c.uses, { last: c.last ?? "" }) : c.fresh ? t("journey.chips.fresh") : "";
    const main = h(
      "button",
      { type: "button", class: "jm-c-main", "data-act": "chip", "aria-pressed": String(c.on), ...(tip ? { "data-tip": tip } : {}) },
      h("span", { class: "jm-c-ic" }, inlineIcon(c.on ? "check" : chipIcon(c), c.on ? 13 : 16)),
      h("b", {}, label),
      // Off: the value belongs to the click that turns it on; the star takes the ▾'s place.
      ...(c.on || !text ? [] : [h("span", { class: "jm-c-v" }, text)]),
      ...(!c.on && (c.usual || choose) ? [h("span", { class: `jm-c-star${c.usual ? "" : " ghost"}` }, inlineIcon("star", 12))] : []),
      ...(c.on && c.usual && !choose ? [h("span", { class: "jm-c-star ghost" }, inlineIcon("star", 12))] : []),
    );
    main.onclick = () => mark(c.id, { on: !c.on });
    const kids: HTMLElement[] = [main];
    if (c.on && choose) {
      const b = h("button", { type: "button", class: "jm-c-value", "data-act": "chip-value", "aria-label": t("journey.chips.value", { name: label }), "aria-haspopup": "menu" }, ...(text ? [h("span", { class: "jm-c-v" }, text)] : []), inlineIcon("down", 12));
      b.onclick = () => openValues(b, v.items, (value) => mark(c.id, { on: true, value }), v.length);
      kids.push(b);
    }
    if (c.uses || c.fresh || c.id.startsWith("ask:")) {
      const x = iconButton("close", t("journey.chips.remove"), () => void forget(c), { cls: "jm-c-x", data: { act: "chip-remove" } });
      kids.push(x);
    }
    return h("div", { class: `jm-c${c.on ? " on" : ""}${c.fresh && c.on ? " fresh" : ""}`, "data-chip": c.id }, ...kids);
  };

  const otherEl = (): HTMLElement => {
    if (!typing) {
      const b = h("button", { type: "button", class: "jm-c other", "data-act": "chip-other" }, inlineIcon("plus", 15), h("b", {}, t("journey.chips.other")));
      b.onclick = () => {
        typing = true;
        drawn = "";
        paint();
        list.querySelector<HTMLInputElement>("[data-act=chip-new]")?.focus();
      };
      return b;
    }
    const input = h("input", { type: "text", class: "jm-c other", "data-act": "chip-new", placeholder: t("journey.chips.otherHint"), "aria-label": t("journey.chips.other"), maxlength: String(ASK_LABEL_MAX) }) as HTMLInputElement;
    const done = (add: boolean) => {
      if (!typing) return;
      typing = false;
      drawn = "";
      const label = input.value.replace(/\s+/g, " ").trim();
      if (add && label.length > 1) set((c) => ({ ...c, added: [...(c.added ?? []).filter((x) => x !== label), label.charAt(0).toUpperCase() + label.slice(1)].slice(-MAX_NEW_CHIPS) }));
      else paint();
    };
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") done(true);
      if (e.key === "Escape") done(false);
    };
    input.onblur = () => done(true);
    return input;
  };

  const paint = (): void => {
    const states = chipsNow(ctx);
    if (typing && list.querySelector("[data-act=chip-new]")) return;
    // The same picture is not drawn again: a focus, a tooltip or an open list stays.
    const sig = JSON.stringify([states, typing, ctx.start()?.material.map((m) => m.id)]);
    if (sig === drawn) return;
    const first = !drawn;
    drawn = sig;
    if (!states) {
      off.disabled = true;
      usual.className = "jm-usual-card jm-wait";
      usual.replaceChildren();
      list.replaceChildren(...[150, 190, 160, 140, 130, 170, 150, 180].map((w) => h("div", { class: "jm-c jm-wait", style: `width:${w}px` })));
      return;
    }
    const any = states.some((c) => c.usual);
    const on = usualOn(states);
    off.disabled = !states.some((c) => c.on);
    usual.className = `jm-usual-card${on ? " on" : ""}${any ? "" : " none"}`;
    const sw = switchEl(on, (v) => set((c) => setUsual(chipsNow(ctx) ?? [], c, v)), { act: "usual-switch", label: t("journey.chips.usual"), disabled: !any });
    usual.replaceChildren(
      h("span", { class: "jm-usual-star" }, inlineIcon("star", 22)),
      h("div", { class: "jm-usual-main" }, h("b", { "data-tip": t("journey.chips.usualTip") }, t("journey.chips.usual")), h("span", {}, any ? usualLine(states, ctx.start()!.ready.voices) : t("journey.chips.usualEmpty"))),
      sw,
    );
    usual.onclick = any ? () => sw.click() : null;
    const focused = !first && document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? [document.activeElement.closest<HTMLElement>("[data-chip]")?.dataset.chip, document.activeElement.dataset.act] : null;
    list.replaceChildren(...states.map(chipEl), otherEl());
    if (focused?.[0]) (list.querySelector<HTMLElement>(`[data-chip="${CSS.escape(focused[0])}"] [data-act="${focused[1]}"]`) ?? list.querySelector<HTMLElement>(`[data-chip="${CSS.escape(focused[0])}"] [data-act="chip"]`))?.focus({ preventScroll: true });
  };
  paint();
  return { el, paint };
}
