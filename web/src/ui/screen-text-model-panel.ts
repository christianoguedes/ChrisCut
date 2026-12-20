/**
 * Settings › Performance › Local models: the model that reads the text on
 * screen (PP-OCRv6 small, three files, about 31 MB, downloaded on demand into
 * the settings folder). One row under the meaning model's,
 * in the same style (its own class names): the model's state and icon buttons
 * to download, pause and remove it. No switch of its own: "Index in the
 * background" governs it too. Polls while a download runs.
 */
import type { ScreenTextModelStatus } from "../../../src/server/types.js";
import { t } from "../../../src/i18n/index.js";
import { api } from "../api.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon, info } from "./icons.js";
import { stateBadge } from "./inspector.js";
import { fmtMB } from "./whisper-panel.js";

export interface ScreenTextModelPanel {
  /** The row, to put in the "Local models" card. */
  rows: HTMLElement[];
  refresh(): Promise<void>;
  dispose(): void;
}

export function screenTextModelPanel(o: { message: (text: string, kind?: "ok" | "error") => void }): ScreenTextModelPanel {
  let st: ScreenTextModelStatus | null = null;
  let timer: number | undefined;
  let disposed = false;
  let wasDownloading = false;
  let lastBadge = "";
  /** One of the line's buttons was just pressed: the keys stay in the line when that button goes away. */
  let acted = false;

  const state = h("span", { class: "stm-state ftm-state" });
  const retitle = (b: HTMLElement, tip: string) => {
    b.dataset.tip = tip;
    b.setAttribute("aria-label", tip);
  };
  const downloadBtn = iconButton("download", t("reframe.modelDownload", { size: "" }), () => void act(() => api.screenTextModelDownload()), { cls: "sm flat", data: { act: "screen-text-model-download" } });
  const cancelBtn = iconButton("pause", t("reframe.modelPause"), () => void act(() => api.screenTextModelCancel()), { cls: "sm flat", data: { act: "screen-text-model-cancel" } });
  const removeBtn = iconButton(
    "trash",
    t("screenText.modelRemoved"),
    () => {
      if (confirm(t("screenText.modelRemoveConfirm"))) void act(() => api.screenTextModelRemove(), t("screenText.modelRemoved"));
    },
    { cls: "sm flat", data: { act: "screen-text-model-remove" } },
  );
  for (const b of [downloadBtn, cancelBtn, removeBtn]) b.hidden = true;
  const actions = h("span", { class: "wh-actions" }, downloadBtn, cancelBtn, removeBtn);
  const bar = h("div", { class: "rm-bar stm-bar" }, h("i", {}));
  bar.hidden = true;
  const tip = info(t("screenText.onboardingTip"));

  const act = async (fn: () => Promise<ScreenTextModelStatus>, ok?: string) => {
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
        st = await api.screenTextModel();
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
    if (dl) badge = stateBadge("stm-badge", "working", t("reframe.modelProgress", { received: fmtMB(dl.received), total: fmtMB(dl.total) }), `${pct}%`);
    else if (st.installed) badge = stateBadge("stm-badge", "ready", t("reframe.stateInstalled", { size }), size);
    else if (st.error) badge = stateBadge("stm-badge", "error", st.error, st.partial ? t("reframe.statePartial", { pct }) : t("reframe.stateNone"));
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
    if (wasDownloading && !dl && st.installed) o.message(t("screenText.modelDownloaded"), "ok");
    wasDownloading = !!dl;
  }

  async function refresh(): Promise<void> {
    try {
      st = await api.screenTextModel();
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
      { class: "set-row stm-row" },
      h("span", {}, t("screenText.title"), " ", tip),
      h("div", { class: "set-field wh-line" }, inlineIcon("textTool", 16), h("code", {}, "PP-OCRv6 small"), state, h("span", { class: "spacer" }), actions),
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
