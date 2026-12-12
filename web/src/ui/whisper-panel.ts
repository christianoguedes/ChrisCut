/**
 * Settings › Transcription: the local Whisper model (downloaded on demand,
 * ~0.6 GB, into the settings folder) and the default transcription engine.
 *
 * One line for the model: its state (not downloaded / paused at N% /
 * downloading N% / downloaded, with the size) and icon buttons to download,
 * pause and remove it; the sentences go in tooltips. Polls while a download
 * runs (the page may have no WebSocket).
 */
import type { SettingsView, TranscribeEngine, WhisperModelStatus } from "../../../src/server/types.js";
import { api } from "../api.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon, info } from "./icons.js";
import { stateBadge } from "./inspector.js";
import { fmtNumber, t } from "../../../src/i18n/index.js";

/** "574 MB" */
export function fmtMB(bytes: number): string {
  return `${fmtNumber(bytes / 1e6, { maximumFractionDigits: 0 })} MB`;
}

export interface WhisperPanel {
  el: HTMLElement;
  refresh(): Promise<void>;
  dispose(): void;
}

export function whisperPanel(o: {
  settings: () => SettingsView;
  saveEngine: (engine: TranscribeEngine) => Promise<void>;
  message: (text: string, kind?: "ok" | "error") => void;
}): WhisperPanel {
  let st: WhisperModelStatus | null = null;
  let timer: number | undefined;
  let disposed = false;
  let wasDownloading = false;

  let lastBadge = "";
  const state = h("span", { class: "wh-state" });
  const retitle = (b: HTMLElement, tip: string) => {
    b.dataset.tip = tip;
    b.setAttribute("aria-label", tip);
  };
  const downloadBtn = iconButton("download", t("whisper.resume"), () => void act(() => api.whisperDownload()), { cls: "sm flat", data: { act: "whisper-download" } });
  const cancelBtn = iconButton("pause", t("whisper.cancel"), () => void act(() => api.whisperCancel()), { cls: "sm flat", data: { act: "whisper-cancel" } });
  const removeBtn = iconButton(
    "trash",
    t("whisper.removed"),
    () => {
      if (confirm(t("whisper.removeConfirm"))) void act(() => api.whisperRemove(), t("whisper.removed"));
    },
    { cls: "sm flat", data: { act: "whisper-remove" } },
  );
  for (const b of [downloadBtn, cancelBtn, removeBtn]) b.hidden = true;
  const actions = h("span", { class: "wh-actions" }, downloadBtn, cancelBtn, removeBtn);
  const bar = h("div", { class: "rm-bar wh-bar" }, h("i", {}));
  const tip = info("");
  const engine = h(
    "select",
    { class: "set-engine" },
    h("option", { value: "elevenlabs" }, t("whisper.engineEleven")),
    h("option", { value: "local" }, t("whisper.engineLocal")),
  );
  engine.value = o.settings().transcribeEngine ?? "elevenlabs";
  engine.onchange = () => void o.saveEngine(engine.value as TranscribeEngine);

  const act = async (fn: () => Promise<WhisperModelStatus>, ok?: string) => {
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
        st = await api.whisper();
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
    tip.dataset.tip = t("whisper.localTip", { size });
    tip.setAttribute("aria-label", tip.dataset.tip);
    const dl = st.downloading;
    const pct = dl ? Math.floor((dl.received / Math.max(1, dl.total)) * 100) : st.partial ? Math.floor((st.partial / Math.max(1, st.size)) * 100) : 0;
    let badge: HTMLElement;
    if (dl) badge = stateBadge("wh-badge", "working", t("whisper.stateDownloading", { received: fmtMB(dl.received), total: fmtMB(dl.total) }), `${pct}%`);
    else if (st.installed && !st.binary) badge = stateBadge("wh-badge", "error", t("whisper.noBinary"), size);
    else if (st.installed) badge = stateBadge("wh-badge", "ready", t("whisper.stateInstalled", { size }), size);
    else if (st.error) badge = stateBadge("wh-badge", "error", st.error, st.partial ? t("whisper.statePartial", { pct }) : t("whisper.stateNone"));
    else badge = h("small", { class: "wh-none" }, st.partial ? t("whisper.statePartial", { pct }) : t("whisper.stateNone"));
    const key = badge.outerHTML;
    if (key !== lastBadge) state.replaceChildren(badge);
    lastBadge = key;
    state.dataset.state = dl ? "downloading" : st.installed ? "installed" : st.partial ? "partial" : "none";
    bar.hidden = !dl;
    (bar.firstChild as HTMLElement).style.width = `${pct}%`;
    // The buttons stay (only shown, hidden and retitled): re-creating them would move them under the mouse.
    cancelBtn.hidden = !dl;
    downloadBtn.hidden = !!dl || st.installed;
    retitle(downloadBtn, st.partial ? t("whisper.resume") : t("whisper.download", { size }));
    removeBtn.hidden = !(st.installed || (st.partial && !dl));
    retitle(removeBtn, t("whisper.remove", { size: st.installed ? size : fmtMB(st.partial ?? 0) }));
    if (wasDownloading && !dl && st.installed) o.message(t("whisper.downloaded"), "ok");
    wasDownloading = !!dl;
  }

  async function refresh(): Promise<void> {
    try {
      st = await api.whisper();
    } catch (e) {
      o.message((e as Error).message, "error");
      return;
    }
    render();
    if (st.downloading) poll();
  }

  const el = h(
    "div",
    { class: "set-card wh-panel" },
    h(
      "div",
      { class: "set-row" },
      h("span", {}, t("whisper.local"), " ", tip),
      h("div", { class: "set-field wh-line" }, inlineIcon("laptop", 16), h("code", {}, "Whisper large-v3-turbo"), state, h("span", { class: "spacer" }), actions),
    ),
    bar,
    h("label", { class: "set-row" }, h("span", {}, t("whisper.defaultEngine")), h("div", { class: "set-field" }, engine)),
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
