/**
 * Settings › Memories, what the app learned from the person's edits (docs/AI-JOURNEY.md 19.2; AI plan
 * 11.4): three collapsed sections under the memory lists. "Recent edits" (GET /api/edits; the trash
 * forgets one, with an undo), "Your style" (the habits per kind of video, worked out here from
 * `learning.style.obs` by the same `styleDefault` the plan uses; ✕ forgets one value), "Forgotten"
 * (the tombstones, each with "Allow again") and "Forget everything I learned".
 */
import { EDIT_KINDS, type EditKind } from "../../../src/core/edit-digest.js";
import { JOURNEY_FIELDS, valueKey } from "../../../src/core/journey.js";
import type { Learning } from "../../../src/core/learning.js";
import { styleDefault } from "../../../src/core/style-profile.js";
import { fmtDate, t, tn } from "../../../src/i18n/index.js";
import { api, type EditListItem } from "../api.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";

type Say = (text: string, kind?: "error" | "info") => void;

const label = (key: string, fallback: string): string => {
  const s = t(key as "journey.title");
  return s === key ? fallback : s;
};
const fieldLabel = (id: string) => label(`journey.field.${id}`, id);
const valueLabel = (field: string, v: string) => (v === "yes" || v === "no" ? t(`journey.value.${v}`) : label(valueKey(field, v), v));
const kindLabel = (k: EditKind) => t(`journey.kindName.${k}` as "journey.kindName.talk");
const dateOf = (at: number) => fmtDate(at, { day: "numeric", month: "short", year: "numeric" });
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

export function learnedPanel(say: Say): HTMLElement {
  const edits = h("div", { class: "lp-list", "data-list": "edits" });
  const style = h("div", { class: "lp-list", "data-list": "style" });
  const forgotten = h("div", { class: "lp-list", "data-list": "forgotten" });
  const reset = h("button", { type: "button", class: "btn sm danger", "data-act": "learning-reset" }, t("journey.settings.reset"));
  const coll = (key: string, tip: string, body: HTMLElement, ...more: HTMLElement[]) =>
    h("details", { class: "set-card lp-sec", "data-sec": key }, h("summary", {}, h("span", {}, t(`journey.settings.${key}` as "journey.settings.edits")), h("span", { class: "info", "data-tip": tip }, inlineIcon("info", 13))), body, ...more);

  let learning: Learning | null = null;

  /** An undo toast for 8 seconds (the forget routes answer an undo token). */
  const toast = (undo?: string) => {
    document.querySelector(".lp-toast")?.remove();
    const el = h("div", { class: "lp-toast", role: "status" }, h("span", {}, t("journey.settings.forgot")));
    if (undo) {
      const b = h("button", { type: "button", class: "btn sm", "data-act": "toast-undo" }, t("journey.undo"));
      b.onclick = () => {
        el.remove();
        void api.learningUndo(undo).then(() => load(), (e) => say((e as Error).message, "error"));
      };
      el.append(b);
    }
    // Inside the Settings dialog: a modal dialog is above everything else on the page.
    (root.closest("dialog") ?? document.body).append(el);
    window.setTimeout(() => el.remove(), 8000);
  };

  const paintEdits = (list: EditListItem[]) => {
    edits.replaceChildren();
    if (!list.length) return void edits.append(h("p", { class: "hint" }, t("journey.settings.editsEmpty")));
    for (const e of list) {
      const x = iconButton("trash", t("journey.settings.editForget"), () => {
        row.classList.add("gone");
        void api.editForget(e.id).then((r) => (toast(r.undo), load()), (err) => say((err as Error).message, "error"));
      }, { cls: "sm flat lp-x", data: { act: "edit-forget", id: e.id } });
      const meta = `${dateOf(e.rendered)} · ${kindLabel(e.kind as EditKind)} · ${clock(e.duration)}`;
      const row = h(
        "div",
        { class: "lp-row", "data-id": e.id },
        h("div", { class: "lp-main" }, h("b", {}, e.title || t("journey.settings.edit", { id: e.id })), h("small", {}, meta), e.line ? h("small", { class: "lp-line" }, e.line) : null),
        e.missing ? h("span", { class: "lp-warn", "data-tip": t("journey.settings.missing"), "aria-label": t("journey.settings.missing") }, inlineIcon("warning", 13)) : null,
        x,
      );
      edits.append(row);
    }
  };

  const paintStyle = (l: Learning) => {
    style.replaceChildren();
    const now = Date.now();
    let any = false;
    for (const kind of EDIT_KINDS) {
      const rows: HTMLElement[] = [];
      for (const f of JOURNEY_FIELDS) {
        const d = styleDefault(l.style.obs, kind, f.id, { crossKind: false, now, forgotten: l.forgotten });
        if (!d) continue;
        const x = iconButton("close", t("journey.source.forget"), () => {
          row.classList.add("gone");
          void api.styleForget(kind, f.id, d.value).then((r) => (toast(r.undo), load()), (err) => say((err as Error).message, "error"));
        }, { cls: "sm flat lp-x", data: { act: "style-forget", kind, field: f.id, value: d.value } });
        const row = h(
          "div",
          { class: "lp-row" },
          h("div", { class: "lp-main" }, h("span", {}, `${fieldLabel(f.id)}: ${valueLabel(f.id, d.value)}`)),
          h("small", { class: "lp-count" }, t("journey.settings.styleCount", { support: d.support, of: d.of })),
          x,
        );
        rows.push(row);
      }
      if (!rows.length) continue;
      any = true;
      style.append(h("div", { class: "lp-kind" }, kindLabel(kind)), ...rows);
    }
    // What was asked beyond the editor's settings: the chips of the Request screen.
    if (l.asks.length) {
      any = true;
      const rows = [...l.asks]
        .sort((a, b) => b.uses.length - a.uses.length)
        .map((a) => {
          const x = iconButton("close", t("journey.source.forget"), () => {
            row.classList.add("gone");
            void api.askForget(a.id).then((r) => (toast(r.undo), load()), (err) => say((err as Error).message, "error"));
          }, { cls: "sm flat lp-x", data: { act: "ask-forget", ask: a.id } });
          const row = h("div", { class: "lp-row", "data-tip": a.meaning }, h("div", { class: "lp-main" }, h("span", {}, a.label)), h("small", { class: "lp-count" }, tn("journey.settings.askCount", a.uses.length)), x);
          return row;
        });
      style.append(h("div", { class: "lp-kind" }, t("journey.settings.asks")), ...rows);
    }
    if (l.style.summary?.text) style.append(h("p", { class: "hint lp-summary" }, l.style.summary.text));
    if (!any && !l.style.summary?.text) style.append(h("p", { class: "hint" }, t("journey.settings.styleEmpty")));
  };

  const paintForgotten = (l: Learning) => {
    forgotten.replaceChildren();
    const list = [...l.forgotten].sort((a, b) => b.at - a.at);
    if (!list.length) forgotten.append(h("p", { class: "hint" }, t("journey.settings.forgottenEmpty")));
    for (const f of list) {
      let text = f.key;
      if (f.what === "style") {
        const [kind, field, value] = f.key.split("|");
        text = `${kindLabel(kind as EditKind)} · ${fieldLabel(field)}: ${valueLabel(field, value ?? "")}`;
      } else if (f.what === "edit") {
        text = t("journey.settings.edit", { id: f.key });
      }
      const allow = h("button", { type: "button", class: "btn sm", "data-act": "forgotten-allow" }, t("journey.settings.allow"));
      allow.onclick = () => void api.learningAllow(f.what, f.key).then(() => load(), (e) => say((e as Error).message, "error"));
      forgotten.append(h("div", { class: "lp-row" }, h("div", { class: "lp-main" }, h("s", {}, text), h("small", {}, dateOf(f.at))), allow));
    }
  };

  reset.onclick = () => {
    if (!confirm(t("journey.settings.resetConfirm"))) return;
    void api.learningReset().then((r) => (toast(r.undo), load()), (e) => say((e as Error).message, "error"));
  };

  const load = async (): Promise<void> => {
    const [list, l] = await Promise.all([api.edits().catch(() => [] as EditListItem[]), api.learning().catch(() => null)]);
    learning = l;
    paintEdits(list);
    if (learning) {
      paintStyle(learning);
      paintForgotten(learning);
    }
  };
  void load();

  const root = h(
    "div",
    { class: "lp" },
    coll("edits", t("journey.settings.editsTip"), edits),
    coll("style", t("journey.settings.styleTip"), style),
    coll("forgotten", t("journey.settings.forgottenTip"), forgotten, h("div", { class: "lp-reset" }, reset)),
  );
  return root;
}
