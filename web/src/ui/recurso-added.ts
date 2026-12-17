/**
 * After adding to the library, only when something was noticed: a file on a
 * solid background colour (its key colour, measured on this computer by
 * src/server/recurso-detect.ts) gets a switch, on by default, to carry that
 * chroma key; a file that was already there gets a switch, off by default, to
 * add it anyway. Done applies the switches; closing otherwise applies nothing
 * more (what was copied stays).
 */
import { api } from "../api.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import type { RecursosAddResult } from "../../../src/server/types.js";
import { CHROMA_PRESETS } from "../../../src/schema/project.js";
import { t } from "../../../src/i18n/index.js";

export function showAdded(r: RecursosAddResult, env: { message(text: string, kind?: "error" | "warn" | "info"): void; again(names: string[]): Promise<void> }): void {
  const sw = (on: boolean, label: string) => {
    const input = h("input", { type: "checkbox", checked: on, "aria-label": label });
    return { input, el: h("label", { class: "rec-added-sw" }, h("span", {}, label), h("span", { class: "sw" }, input, h("i", {}))) };
  };
  const chroma = (r.noticed ?? []).map((n) => {
    const s = sw(true, t("recursos.pChroma"));
    const hex = (CHROMA_PRESETS as Record<string, string>)[n.chroma.color] ?? n.chroma.color;
    const row = h(
      "div",
      { class: "rec-added-row", "data-path": n.path },
      h("img", { class: "rec-thumb", src: api.recursoUrl(n.path), alt: "", onerror: (e: Event) => ((e.target as HTMLElement).style.visibility = "hidden") }),
      h("span", { class: "name" }, n.path.split("/").pop() ?? n.path),
      h("span", { class: "rec-swatch", "data-tip": t("recursos.noticedChroma", { color: n.chroma.color }), style: `background:${hex}` }),
      s.el,
    );
    return { n, input: s.input, row };
  });
  const dups = (r.duplicates ?? []).map((d) => {
    const s = sw(false, t("recursos.addAnyway"));
    const row = h("div", { class: "rec-added-row dup" }, h("span", { class: "name" }, d.name), inlineIcon("warning", 14, t("recursos.duplicateTip", { existing: d.existing })), s.el);
    return { d, input: s.input, row };
  });
  const dlg = h("dialog", { class: "rec-dialog rec-added" });
  const done = h(
    "button",
    {
      class: "btn primary sm rec-done",
      onclick: async () => {
        done.disabled = true;
        try {
          for (const c of chroma) if (c.input.checked) await api.recursosMeta(c.n.path, { preset: { chromaKey: c.n.chroma } });
          const again = dups.filter((d) => d.input.checked).map((d) => d.d.name);
          if (again.length) await env.again(again);
        } catch (e) {
          env.message((e as Error).message, "error");
        }
        dlg.close();
      },
    },
    t("recursos.done"),
  );
  dlg.append(
    h("header", {}, h("h2", {}, t("recursos.addTip2")), iconButton("close", t("common.close"), () => dlg.close(), { cls: "flat" })),
    h("div", { class: "body" }, ...chroma.map((c) => c.row), ...dups.map((d) => d.row)),
    h("footer", {}, h("span", { class: "spacer" }), done),
  );
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
