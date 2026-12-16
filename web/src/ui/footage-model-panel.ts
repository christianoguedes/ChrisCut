/**
 * Settings › Performance › Local models: the footage search model (SigLIP 2,
 * three files, about 755 MB, downloaded on demand into the settings folder)
 * and the switch that lets the app index the footage on its own.
 *
 * Two rows for the "Local models" card, under the auto reframe model
 * (reframe-model-panel.ts) and in the same style (its own class names, so
 * what looks for that model's line does not find this one): the model's state (not
 * downloaded / paused at N% / downloading N% / downloaded, with the size) and
 * icon buttons to download, pause and remove it; a short label with a
 * checkbox for `footageIndexAuto`. The sentences go in tooltips. Polls while a
 * download runs.
 */
import type { FootageModelStatus, SettingsView } from "../../../src/server/types.js";
import { t } from "../../../src/i18n/index.js";
import { api, type SettingsPatch } from "../api.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon, info } from "./icons.js";
import { stateBadge } from "./inspector.js";
import { fmtMB } from "./whisper-panel.js";

export interface FootageModelPanel {
  /** The rows, to put in the "Local models" card. */
  rows: HTMLElement[];
  refresh(): Promise<void>;
  dispose(): void;
}

export function footageModelPanel(o: {
  settings: () => SettingsView;
  save: (patch: SettingsPatch, what: string) => Promise<void>;
  message: (text: string, kind?: "ok" | "error") => void;
}): FootageModelPanel {
  let st: FootageModelStatus | null = null;
  let timer: number | undefined;
  let disposed = false;
  let wasDownloading = false;
  let lastBadge = "";
  /** One of the line's buttons was just pressed: the keys stay in the line when that button goes away. */
  let acted = false;

  const state = h("span", { class: "ftm-state" });
  const retitle = (b: HTMLElement, tip: string) => {
    b.dataset.tip = tip;
    b.setAttribute("aria-label", tip);
  };
  const downloadBtn = iconButton("download", t("reframe.modelDownload", { size: "" }), () => void act(() => api.footageModelDownload()), { cls: "sm flat", data: { act: "footage-model-download" } });
  const cancelBtn = iconButton("pause", t("reframe.modelPause"), () => void act(() => api.footageModelCancel()), { cls: "sm flat", data: { act: "footage-model-cancel" } });
  const removeBtn = iconButton(
    "trash",
    t("footageUi.modelRemoved"),
    () => {
      if (confirm(t("footageUi.modelRemoveConfirm"))) void act(() => api.footageModelRemove(), t("footageUi.modelRemoved"));
    },
    { cls: "sm flat", data: { act: "footage-model-remove" } },
  );
  for (const b of [downloadBtn, cancelBtn, removeBtn]) b.hidden = true;
  const actions = h("span", { class: "wh-actions" }, downloadBtn, cancelBtn, removeBtn);
  const bar = h("div", { class: "rm-bar ftm-bar" }, h("i", {}));
  bar.hidden = true;
  const tip = info("");

  const act = async (fn: () => Promise<FootageModelStatus>, ok?: string) => {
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
        st = await api.footageModel();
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
    tip.dataset.tip = t("footageUi.modelTip", { size });
    tip.setAttribute("aria-label", tip.dataset.tip);
    const dl = st.downloading;
    const pct = dl ? Math.floor((dl.received / Math.max(1, dl.total)) * 100) : st.partial ? Math.floor((st.partial / Math.max(1, st.size)) * 100) : 0;
    let badge: HTMLElement;
    if (dl) badge = stateBadge("ftm-badge", "working", t("reframe.modelProgress", { received: fmtMB(dl.received), total: fmtMB(dl.total) }), `${pct}%`);
    else if (st.installed) badge = stateBadge("ftm-badge", "ready", t("reframe.stateInstalled", { size }), size);
    else if (st.error) badge = stateBadge("ftm-badge", "error", st.error, st.partial ? t("reframe.statePartial", { pct }) : t("reframe.stateNone"));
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
    if (wasDownloading && !dl && st.installed) o.message(t("footageUi.modelDownloaded"), "ok");
    wasDownloading = !!dl;
  }

  async function refresh(): Promise<void> {
    try {
      st = await api.footageModel();
    } catch (e) {
      o.message((e as Error).message, "error");
      return;
    }
    render();
    if (st.downloading) poll();
  }

  const auto = h("input", { type: "checkbox", class: "set-footage-auto", checked: o.settings().footageIndexAuto });
  auto.onchange = () => void o.save({ footageIndexAuto: auto.checked }, t("footageUi.auto"));

  const rows = [
    h(
      "div",
      { class: "set-row ftm-row" },
      h("span", {}, t("footage.title"), " ", tip),
      h("div", { class: "set-field wh-line" }, inlineIcon("search", 16), h("code", {}, "SigLIP 2"), state, h("span", { class: "spacer" }), actions),
    ),
    bar,
    h("label", { class: "set-row ftm-auto" }, h("span", {}, t("footageUi.auto")), h("div", { class: "set-field" }, auto, info(t("footageUi.autoTip")))),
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
