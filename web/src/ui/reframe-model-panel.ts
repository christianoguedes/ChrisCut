/**
 * Settings › Performance › Local models: the auto reframe model (the YOLOX-s
 * person detector, ~36 MB, downloaded on demand into the settings folder).
 *
 * One line, like the Whisper model (whisper-panel.ts): its state (not
 * downloaded / paused at N% / downloading N% / downloaded, with the size) and
 * icon buttons to download, pause and remove it; the sentences go in
 * tooltips. Polls while a download runs (the page may have no WebSocket).
 */
import type { ReframeModelStatus } from "../../../src/server/types.js";
import { api } from "../api.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon, info } from "./icons.js";
import { stateBadge } from "./inspector.js";
import { fmtMB } from "./whisper-panel.js";
import { t } from "../../../src/i18n/index.js";

export interface ReframeModelPanel {
  el: HTMLElement;
  refresh(): Promise<void>;
  dispose(): void;
}

export function reframeModelPanel(o: { message: (text: string, kind?: "ok" | "error") => void }): ReframeModelPanel {
  let st: ReframeModelStatus | null = null;
  let timer: number | undefined;
  let disposed = false;
  let wasDownloading = false;
  let lastBadge = "";

  const state = h("span", { class: "wh-state" });
  const retitle = (b: HTMLElement, tip: string) => {
    b.dataset.tip = tip;
    b.setAttribute("aria-label", tip);
  };
  const downloadBtn = iconButton("download", t("reframe.modelDownload", { size: "" }), () => void act(() => api.reframeModelDownload()), { cls: "sm flat", data: { act: "reframe-model-download" } });
  const cancelBtn = iconButton("pause", t("reframe.modelPause"), () => void act(() => api.reframeModelCancel()), { cls: "sm flat", data: { act: "reframe-model-cancel" } });
  const removeBtn = iconButton(
    "trash",
    t("reframe.modelRemoved"),
    () => {
      if (confirm(t("reframe.modelRemoveConfirm"))) void act(() => api.reframeModelRemove(), t("reframe.modelRemoved"));
    },
    { cls: "sm flat", data: { act: "reframe-model-remove" } },
  );
  for (const b of [downloadBtn, cancelBtn, removeBtn]) b.hidden = true;
  const actions = h("span", { class: "wh-actions" }, downloadBtn, cancelBtn, removeBtn);
  const bar = h("div", { class: "rm-bar wh-bar" }, h("i", {}));
  bar.hidden = true;
  const tip = info("");

  const act = async (fn: () => Promise<ReframeModelStatus>, ok?: string) => {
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
        st = await api.reframeModel();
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
    tip.dataset.tip = t("reframe.modelTip", { size });
    tip.setAttribute("aria-label", tip.dataset.tip);
    const dl = st.downloading;
    const pct = dl ? Math.floor((dl.received / Math.max(1, dl.total)) * 100) : st.partial ? Math.floor((st.partial / Math.max(1, st.size)) * 100) : 0;
    let badge: HTMLElement;
    if (dl) badge = stateBadge("wh-badge", "working", t("reframe.modelProgress", { received: fmtMB(dl.received), total: fmtMB(dl.total) }), `${pct}%`);
    else if (st.installed) badge = stateBadge("wh-badge", "ready", t("reframe.stateInstalled", { size }), size);
    else if (st.error) badge = stateBadge("wh-badge", "error", st.error, st.partial ? t("reframe.statePartial", { pct }) : t("reframe.stateNone"));
    else badge = h("small", { class: "wh-none" }, st.partial ? t("reframe.statePartial", { pct }) : t("reframe.stateNone"));
    const key = badge.outerHTML;
    if (key !== lastBadge) state.replaceChildren(badge);
    lastBadge = key;
    state.dataset.state = dl ? "downloading" : st.installed ? "installed" : st.partial ? "partial" : "none";
    bar.hidden = !dl;
    (bar.firstChild as HTMLElement).style.width = `${pct}%`;
    // The buttons stay (only shown, hidden and retitled): re-creating them would move them under the mouse.
    cancelBtn.hidden = !dl;
    downloadBtn.hidden = !!dl || st.installed;
    retitle(downloadBtn, st.partial ? t("reframe.modelResume", { pct }) : t("reframe.modelDownload", { size }));
    removeBtn.hidden = !(st.installed || (st.partial && !dl));
    retitle(removeBtn, t("reframe.modelRemove", { size: st.installed ? size : fmtMB(st.partial ?? 0) }));
    if (wasDownloading && !dl && st.installed) o.message(t("reframe.modelDownloaded"), "ok");
    wasDownloading = !!dl;
  }

  async function refresh(): Promise<void> {
    try {
      st = await api.reframeModel();
    } catch (e) {
      o.message((e as Error).message, "error");
      return;
    }
    render();
    if (st.downloading) poll();
  }

  const el = h(
    "div",
    { class: "set-card rfm-panel" },
    h("div", { class: "set-label" }, t("reframe.localModels")),
    h(
      "div",
      { class: "set-row" },
      h("span", {}, t("reframe.title"), " ", tip),
      h("div", { class: "set-field wh-line" }, inlineIcon("target", 16), h("code", {}, "YOLOX-s"), state, h("span", { class: "spacer" }), actions),
    ),
    bar,
  );
  void refresh();
  return {
    el,
    refresh,
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
