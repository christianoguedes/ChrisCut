/**
 * The bigger view of the chat's pictures (docs/PLAN-FRAME-MARKUP.md): a second
 * floating window with one picture, arrows (and Left/Right) through the
 * conversation's pictures, and the pencil that opens the markup window on it.
 */
import { t } from "../../../../src/i18n/index.js";
import { h } from "../dom.js";
import { iconButton, inlineIcon } from "../icons.js";
import "../../styles/markup.css";

export interface ViewerImage {
  src: string;
  label?: string;
  /** Opens the markup window on this picture (the viewer closes first). */
  edit?: () => void;
}

export function openImageViewer(images: ViewerImage[], index: number): void {
  if (!images.length) return;
  let i = Math.max(0, Math.min(images.length - 1, index));
  const img = h("img", { alt: "" });
  const label = h("span", { class: "iv-label" });
  const counter = h("span", { class: "iv-counter", "data-counter": "" });
  const prev = iconButton("left", t("markup.prev"), () => go(-1), { cls: "iv-nav prev", key: "←", data: { act: "prev" } });
  const next = iconButton("right", t("markup.next"), () => go(1), { cls: "iv-nav next", key: "→", data: { act: "next" } });
  const edit = iconButton("pencil", t("markup.edit"), () => {
    const e = images[i].edit;
    dlg.close();
    e?.();
  }, { cls: "flat", data: { act: "img-edit" } });
  const dlg = h(
    "dialog",
    { class: "iv-dlg", "aria-label": t("markup.viewer"), "data-index": "0" },
    h("header", {}, h("span", { class: "mk-head-ico" }, inlineIcon("image", 16)), h("h2", {}, t("markup.viewer")), label, h("span", { class: "spacer" }), counter, edit, iconButton("close", t("markup.close"), () => dlg.close(), { cls: "flat", key: "Esc", data: { act: "close" } })),
    h("div", { class: "iv-body" }, prev, img, next),
  );
  function show(): void {
    const it = images[i];
    img.src = it.src;
    img.alt = it.label ?? "";
    label.textContent = it.label ?? "";
    counter.textContent = t("markup.counter", { i: i + 1, n: images.length });
    prev.hidden = next.hidden = images.length < 2;
    prev.disabled = i === 0;
    next.disabled = i === images.length - 1;
    edit.hidden = !it.edit;
    dlg.dataset.index = String(i);
  }
  function go(d: number): void {
    const n = i + d;
    if (n < 0 || n >= images.length) return;
    i = n;
    show();
  }
  // On the document while open: a button that went disabled (the last picture's arrow) drops the focus out of the dialog.
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") go(-1);
    else if (e.key === "ArrowRight") go(1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  document.addEventListener("keydown", onKey, true);
  dlg.addEventListener("close", () => {
    document.removeEventListener("keydown", onKey, true);
    dlg.remove();
  });
  document.body.appendChild(dlg);
  dlg.showModal();
  show();
}
