/**
 * Settings › Performance › Local models: the model that finds what is said by
 * its meaning (gte-multilingual-base, two files, about 345 MB, downloaded on
 * demand into the settings folder). One row under the footage search model's,
 * in the same style (its own class names): the model's state and icon buttons
 * to download, pause and remove it. No switch of its own: "Index in the
 * background" governs both indexes. Polls while a download runs.
 */
import type { MeaningModelStatus } from "../../../src/server/types.js";
import { t } from "../../../src/i18n/index.js";
import { api } from "../api.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon, info } from "./icons.js";
import { stateBadge } from "./inspector.js";
import { fmtMB } from "./whisper-panel.js";

export interface MeaningModelPanel {
  /** The row, to put in the "Local models" card. */
  rows: HTMLElement[];
  refresh(): Promise<void>;
  dispose(): void;
}

export function meaningModelPanel(o: { message: (text: string, kind?: "ok" | "error") => void }): MeaningModelPanel {
  let st: MeaningModelStatus | null = null;
  let timer: number | undefined;
  let disposed = false;
  let wasDownloading = false;
  let lastBadge = "";
  /** One of the line's buttons was just pressed: the keys stay in the line when that button goes away. */
  let acted = false;

  const state = h("span", { class: "mnm-state ftm-state" });
  const retitle = (b: HTMLElement, tip: string) => {
    b.dataset.tip = tip;
    b.setAttribute("aria-label", tip);
  };
  const downloadBtn = iconButton("download", t("reframe.modelDownload", { size: "" }), () => void act(() => api.meaningModelDownload()), { cls: "sm flat", data: { act: "meaning-model-download" } });
  const cancelBtn = iconButton("pause", t("reframe.modelPause"), () => void act(() => api.meaningModelCancel()), { cls: "sm flat", data: { act: "meaning-model-cancel" } });
  const removeBtn = iconButton(
    "trash",
    t("meaning.modelRemoved"),
    () => {
      if (confirm(t("meaning.modelRemoveConfirm"))) void act(() => api.meaningModelRemove(), t("meaning.modelRemoved"));
    },
    { cls: "sm flat", data: { act: "meaning-model-remove" } },
  );
  for (const b of [downloadBtn, cancelBtn, removeBtn]) b.hidden = true;
  const actions = h("span", { class: "wh-actions" }, downloadBtn, cancelBtn, removeBtn);
  const bar = h("div", { class: "rm-bar mnm-bar" }, h("i", {}));
  bar.hidden = true;
  const tip = info(t("meaning.onboardingTip"));

  const act = async (fn: () => Promise<MeaningModelStatus>, ok?: string) => {
    acted = true;
    try {
      st = await fn();
      if (ok) o.message(ok, "ok");
    } catch (e) {
      o.message((e as Error).message, "error");
    }
    render();
    if (st?.downloading) poll();
  };

  function poll(): void {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      if (disposed) return;
      try {
        st = await api.meaningModel();
        render();
      } catch {
        /* next refresh */
      }
      if (st?.downloading) poll();
    }, 400);
  }

  function render(): void {
    if (!st) return;
    const size = fmtMB(st.size);
    const dl = st.downloading;
    const pct = dl ? Math.floor((dl.received / Math.max(1, dl.total)) * 100) : st.partial ? Math.floor((st.partial / Math.max(1, st.size)) * 100) : 0;
    let badge: HTMLElement;
    if (dl) badge = stateBadge("mnm-badge", "working", t("reframe.modelProgress", { received: fmtMB(dl.received), total: fmtMB(dl.total) }), `${pct}%`);
    else if (st.installed) badge = stateBadge("mnm-badge", "ready", t("reframe.stateInstalled", { size }), size);
    else if (st.error) badge = stateBadge("mnm-badge", "error", st.error, st.partial ? t("reframe.statePartial", { pct }) : t("reframe.stateNone"));
    else badge = h("small", { class: "ftm-none" }, st.partial ? t("reframe.statePartial", { pct }) : t("reframe.stateNone"));
    const key = badge.outerHTML;
    if (key !== lastBadge) state.replaceChildren(badge);
    lastBadge = key;
    state.dataset.state = st.state;
    bar.hidden = !dl;
    (bar.firstChild as HTMLElement).style.width = `${pct}%`;
    // The buttons stay (only shown, hidden and retitled): re-creating them would move them under the mouse.
    const focused = acted || actions.contains(document.activeElement);
    acted = false;
    cancelBtn.hidden = !dl;
    downloadBtn.hidden = !!dl || st.installed;
    retitle(downloadBtn, st.partial ? t("reframe.modelResume", { pct }) : t("reframe.modelDownload", { size }));
    removeBtn.hidden = !(st.installed || (st.partial && !dl));
    retitle(removeBtn, t("reframe.modelRemove", { size: st.installed ? size : fmtMB(st.partial ?? 0) }));
    // The button just pressed may be gone (or a question took the keys away): they stay in this line, and Esc still closes Settings.
    const at = document.activeElement as HTMLElement | null;
    if (focused && (!at || at === document.body || at.hidden)) [downloadBtn, cancelBtn, removeBtn].find((b) => !b.hidden)?.focus();
    if (wasDownloading && !dl && st.installed) o.message(t("meaning.modelDownloaded"), "ok");
    wasDownloading = !!dl;
  }

  async function refresh(): Promise<void> {
    try {
      st = await api.meaningModel();
    } catch (e) {
      o.message((e as Error).message, "error");
      return;
    }
    render();
    if (st.downloading) poll();
  }

  const rows = [
    h(
      "div",
      { class: "set-row mnm-row" },
      h("span", {}, t("meaning.title"), " ", tip),
      h("div", { class: "set-field wh-line" }, inlineIcon("ask", 16), h("code", {}, "gte-multilingual-base"), state, h("span", { class: "spacer" }), actions),
    ),
    bar,
  ];
  void refresh();
  return {
    rows,
    refresh,
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
