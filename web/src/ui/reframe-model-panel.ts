/**
 * Settings › Performance › Local models: the auto reframe model (the YOLOX-s
 * person detector, ~36 MB, downloaded on demand into the settings folder) and
 * the face model "Who speaks" reads the mouths with (MediaPipe, ~5 MB).
 *
 * One line each, like the Whisper model (whisper-panel.ts): its state (not
 * downloaded / paused at N% / downloading N% / downloaded, with the size) and
 * icon buttons to download, pause and remove it; the sentences go in
 * tooltips. Polls while a download runs (the page may have no WebSocket).
 */
import type { ModelDownloadStatus } from "../../../src/server/types.js";
import { api } from "../api.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon, info } from "./icons.js";
import { stateBadge } from "./inspector.js";
import { fmtMB } from "./whisper-panel.js";
import { t, type MessageKey } from "../../../src/i18n/index.js";

export interface ReframeModelPanel {
  el: HTMLElement;
  refresh(): Promise<void>;
  dispose(): void;
}

/** What differs between the two lines: the routes, the texts and the `data-act` prefix. */
interface ModelLine {
  act: string;
  status(): Promise<ModelDownloadStatus>;
  download(): Promise<ModelDownloadStatus>;
  cancel(): Promise<ModelDownloadStatus>;
  remove(): Promise<ModelDownloadStatus>;
  tip: MessageKey;
  remove_: MessageKey;
  removeConfirm: MessageKey;
  removed: MessageKey;
  downloaded: MessageKey;
}

const call = async (method: string, url: string): Promise<ModelDownloadStatus> => {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${r.status}`);
  return data as ModelDownloadStatus;
};

const REFRAME_LINE: ModelLine = {
  act: "reframe-model",
  status: () => api.reframeModel(),
  download: () => api.reframeModelDownload(),
  cancel: () => api.reframeModelCancel(),
  remove: () => api.reframeModelRemove(),
  tip: "reframe.modelTip",
  remove_: "reframe.modelRemove",
  removeConfirm: "reframe.modelRemoveConfirm",
  removed: "reframe.modelRemoved",
  downloaded: "reframe.modelDownloaded",
};

const FACE_LINE: ModelLine = {
  act: "face-model",
  status: () => call("GET", "/api/settings/face-model"),
  download: () => call("POST", "/api/settings/face-model/download"),
  cancel: () => call("DELETE", "/api/settings/face-model/download"),
  remove: () => call("DELETE", "/api/settings/face-model"),
  tip: "reframe.faceModelTip",
  remove_: "reframe.faceModelRemove",
  removeConfirm: "reframe.faceModelRemoveConfirm",
  removed: "reframe.faceModelRemoved",
  downloaded: "reframe.faceModelDownloaded",
};

export function reframeModelPanel(o: { message: (text: string, kind?: "ok" | "error") => void }): ReframeModelPanel {
  const lines = [modelLine(REFRAME_LINE, o, t("reframe.title"), "YOLOX-s", "target"), modelLine(FACE_LINE, o, t("reframe.faceModelName"), "MediaPipe", "name")];
  const el = h("div", { class: "set-card rfm-panel" }, h("div", { class: "set-label" }, t("reframe.localModels")), ...lines.map((l) => l.el));
  return {
    el,
    refresh: async () => {
      await Promise.all(lines.map((l) => l.refresh()));
    },
    dispose() {
      for (const l of lines) l.dispose();
    },
  };
}

function modelLine(L: ModelLine, o: { message: (text: string, kind?: "ok" | "error") => void }, name: string, code: string, icon: string) {
  let st: ModelDownloadStatus | null = null;
  let timer: number | undefined;
  let disposed = false;
  let wasDownloading = false;
  let lastBadge = "";

  const state = h("span", { class: "wh-state" });
  const retitle = (b: HTMLElement, tip: string) => {
    b.dataset.tip = tip;
    b.setAttribute("aria-label", tip);
  };
  const downloadBtn = iconButton("download", t("reframe.modelDownload", { size: "" }), () => void act(() => L.download()), { cls: "sm flat", data: { act: `${L.act}-download` } });
  const cancelBtn = iconButton("pause", t("reframe.modelPause"), () => void act(() => L.cancel()), { cls: "sm flat", data: { act: `${L.act}-cancel` } });
  const removeBtn = iconButton(
    "trash",
    t(L.removed),
    () => {
      if (confirm(t(L.removeConfirm))) void act(() => L.remove(), t(L.removed));
    },
    { cls: "sm flat", data: { act: `${L.act}-remove` } },
  );
  for (const b of [downloadBtn, cancelBtn, removeBtn]) b.hidden = true;
  const actions = h("span", { class: "wh-actions" }, downloadBtn, cancelBtn, removeBtn);
  const bar = h("div", { class: "rm-bar wh-bar" }, h("i", {}));
  bar.hidden = true;
  const tip = info("");

  const act = async (fn: () => Promise<ModelDownloadStatus>, ok?: string) => {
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
        st = await L.status();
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
    tip.dataset.tip = t(L.tip, { size });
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
    retitle(removeBtn, t(L.remove_, { size: st.installed ? size : fmtMB(st.partial ?? 0) }));
    if (wasDownloading && !dl && st.installed) o.message(t(L.downloaded), "ok");
    wasDownloading = !!dl;
  }

  async function refresh(): Promise<void> {
    try {
      st = await L.status();
    } catch (e) {
      o.message((e as Error).message, "error");
      return;
    }
    render();
    if (st.downloading) poll();
  }

  const el = h(
    "div",
    { class: "rfm-line", "data-model": L.act },
    h(
      "div",
      { class: "set-row" },
      h("span", {}, name, " ", tip),
      h("div", { class: "set-field wh-line" }, inlineIcon(icon, 16), h("code", {}, code), state, h("span", { class: "spacer" }), actions),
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
