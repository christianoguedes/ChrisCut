/**
 * Updates in the editor (docs/PLAN-AUTO-UPDATE.md):
 *
 *  - the mark in the top bar, next to the background mark, only while a newer
 *    version is there (downloading with its %, ready, to download, or on the
 *    site): a dot when the version has highlights or is important; a click
 *    opens the card with the latest version's first highlights (or "Fixes and
 *    improvements · N changes"), the versions skipped as one line, and the
 *    action ("Restart and update", "On quit", "Download", "Download page");
 *  - "What's new" once after an update: the version's highlights and, when the
 *    person wants to hear of them, the models it brings, each with its size;
 *  - Settings › Updates (`updatesSection`): the state, "Check now", the switches.
 *
 * The state comes from GET /api/app-update and the `app-update` events
 * (`appUpdateState`). In the browser (`chriscut serve`) the updater does not
 * exist: nothing here shows.
 */
import "../styles/app-update.css";
import { highlightsIn, noticeKind, NOTICE_HIGHLIGHTS, versionResources, type AppUpdateView, type UpdateResourceView } from "../../../src/core/app-update.js";
import { fmtDate, getLocale, t, tn } from "../../../src/i18n/index.js";
import { APP_RELEASES_URL } from "../../../src/schema/doc-version.js";
import type { ServerEvent, SettingsView } from "../../../src/server/types.js";
import { api } from "../api.js";
import { h } from "./dom.js";
import { icon, iconButton, info, inlineIcon } from "./icons.js";
import { stateBadge } from "./inspector.js";
import { fmtMB } from "./whisper-panel.js";

// ------------------------------------------------------------------ the state

let current: AppUpdateView | null = null;
const listeners = new Set<(v: AppUpdateView) => void>();

/** The updater's last state, shared by the mark, "What's new" and Settings. */
export const appUpdateState = {
  get: (): AppUpdateView | null => current,
  set(v: AppUpdateView): void {
    current = v;
    for (const l of listeners) l(v);
  },
  on(fn: (v: AppUpdateView) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  async load(): Promise<AppUpdateView | null> {
    const v = await api.appUpdate().catch(() => null);
    if (v) this.set(v);
    return v;
  },
};

const RESOURCE_LABEL: Record<string, () => string> = {
  whisperModel: () => t("appUpdate.res.whisperModel"),
  reframeModel: () => t("appUpdate.res.reframeModel"),
  faceModel: () => t("appUpdate.res.faceModel"),
  footageModel: () => t("appUpdate.res.footageModel"),
  meaningModel: () => t("appUpdate.res.meaningModel"),
  screenTextModel: () => t("appUpdate.res.screenTextModel"),
};

const pct = (p?: { received: number; total: number }) => (p && p.total ? Math.min(100, Math.floor((p.received / p.total) * 100)) : 0);
const bytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toLocaleString(getLocale(), { maximumFractionDigits: 1 })} GB` : fmtMB(n));
const ext = (href: string, text: string, cls = "upd-link") => h("a", { href, target: "_blank", rel: "noreferrer", class: cls }, text);

/** Something newer to tell about (the mark shows). */
const pending = (v: AppUpdateView | null): v is AppUpdateView & { latest: NonNullable<AppUpdateView["latest"]> } =>
  !!v?.supported && !!v.latest && ["downloading", "ready", "available", "manual"].includes(v.phase);

function kindLabel(v: AppUpdateView & { latest: NonNullable<AppUpdateView["latest"]> }): string {
  const k = noticeKind(v.latest.notes);
  return k === "important" ? t("appUpdate.kind.important") : k === "features" ? t("appUpdate.kind.features") : t("appUpdate.kind.fixes");
}

function tipOf(v: AppUpdateView & { latest: NonNullable<AppUpdateView["latest"]> }): string {
  const version = v.latest.version;
  if (v.phase === "downloading") {
    const hold = v.progress?.holding;
    return hold ? `${t("appUpdate.tipAvailable", { version })} · ${hold === "battery" ? t("appUpdate.waitBattery") : t("appUpdate.waitBusy")}` : t("appUpdate.tipDownloading", { version, pct: pct(v.progress) });
  }
  if (v.phase === "ready") return t("appUpdate.tipReady", { version });
  if (v.phase === "manual") return t("appUpdate.tipManual", { version });
  return t("appUpdate.tipAvailable", { version });
}

function manualText(v: AppUpdateView): string {
  const r = v.manual ?? "platform";
  return r === "dmg" ? t("appUpdate.manual.dmg") : r === "translocated" ? t("appUpdate.manual.translocated") : r === "readonly" ? t("appUpdate.manual.readonly") : r === "package" ? t("appUpdate.manual.package") : t("appUpdate.manual.platform");
}

/** The main action for the state: restart, download, or the site. */
function actionButtons(v: AppUpdateView & { latest: NonNullable<AppUpdateView["latest"]> }, o: { close?: () => void; message: (text: string, kind?: "error" | "warn" | "info") => void }): HTMLElement[] {
  // "On quit" only closes the card (Settings has the switch for it).
  const run = (fn: () => Promise<AppUpdateView>) => () =>
    void fn()
      .then((s) => appUpdateState.set(s))
      .catch((e: Error) => o.message(e.message, "error"));
  if (v.phase === "ready") {
    const out: HTMLElement[] = [h("button", { type: "button", class: "btn primary", "data-act": "update-restart", ...(v.systemPackage ? { "data-tip": t("appUpdate.restartPasswordTip") } : {}), onclick: run(() => api.appUpdateInstall()) }, t("appUpdate.restart"))];
    if (v.installOnQuit && o.close) out.push(h("button", { type: "button", class: "btn", "data-act": "update-on-quit", "data-tip": t("appUpdate.onQuitTip"), onclick: () => o.close?.() }, t("appUpdate.onQuit")));
    return out;
  }
  if (v.phase === "available") return [h("button", { type: "button", class: "btn primary", "data-act": "update-download", onclick: run(() => api.appUpdateDownload()) }, t("appUpdate.download"))];
  if (v.phase === "manual") return [ext(APP_RELEASES_URL, t("appUpdate.downloadPage"), "btn primary")];
  return [];
}

// ------------------------------------------------------------------ the mark and its card

export class AppUpdateMark {
  private readonly ico = h("span", { class: "upm-ico" });
  private readonly pct = h("span", { class: "upm-n", hidden: true });
  private readonly dot = h("span", { class: "upm-dot", hidden: true });
  readonly el = h("button", { type: "button", class: "upm", "data-act": "app-update", hidden: true }, this.ico, this.pct, this.dot);
  private card: HTMLElement | null = null;
  private shownWhatsNew = false;
  private drawn = "";

  constructor(private readonly o: { message(text: string, kind?: "error" | "warn" | "info"): void }) {
    this.el.onclick = () => (this.card ? this.closeCard() : this.openCard());
    appUpdateState.on(() => this.render());
  }

  async load(): Promise<void> {
    await appUpdateState.load();
  }

  onEvent(ev: ServerEvent): void {
    if (ev.type === "app-update") appUpdateState.set(ev.state);
  }

  private render(): void {
    const v = appUpdateState.get();
    if (v?.whatsNew && !this.shownWhatsNew) {
      this.shownWhatsNew = true;
      // After the editor has drawn itself.
      setTimeout(() => openWhatsNew(this.o.message), 800);
    }
    if (!pending(v)) {
      this.el.hidden = true;
      this.drawn = "";
      this.closeCard();
      return;
    }
    const tip = tipOf(v);
    this.el.hidden = false;
    this.el.dataset.tip = tip;
    this.el.setAttribute("aria-label", tip);
    this.el.dataset.state = v.phase;
    this.el.dataset.hold = v.progress?.holding ?? "";
    const mode = v.phase === "downloading" && !v.progress?.holding ? "spin" : v.phase === "ready" ? "ready" : "plain";
    if (mode !== this.drawn) {
      this.drawn = mode;
      this.ico.innerHTML = icon(mode === "spin" ? "refresh" : "download", 13);
    }
    const n = v.phase === "downloading" && !v.progress?.holding ? `${pct(v.progress)}%` : "";
    this.pct.textContent = n;
    this.pct.hidden = !n;
    this.dot.hidden = noticeKind(v.latest.notes) === "fixes" || v.phase === "downloading";
    if (this.card) this.fillCard();
  }

  private openCard(): void {
    if (!pending(appUpdateState.get())) return;
    this.card = h("div", { class: "upd-pop", role: "dialog", "aria-label": t("appUpdate.section") });
    document.body.append(this.card);
    this.fillCard();
    const r = this.el.getBoundingClientRect();
    this.card.style.top = `${Math.round(r.bottom + 8)}px`;
    this.card.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right - 8))}px`;
    setTimeout(() => {
      document.addEventListener("pointerdown", this.outside, true);
      document.addEventListener("keydown", this.esc, true);
    });
  }

  private readonly outside = (e: PointerEvent) => {
    if (this.card?.contains(e.target as Node) || this.el.contains(e.target as Node)) return;
    this.closeCard();
  };
  private readonly esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    this.closeCard();
  };

  private closeCard(): void {
    document.removeEventListener("pointerdown", this.outside, true);
    document.removeEventListener("keydown", this.esc, true);
    this.card?.remove();
    this.card = null;
  }

  private fillCard(): void {
    const v = appUpdateState.get();
    if (!this.card || !pending(v)) return;
    const l = v.latest;
    const hl = highlightsIn(l.notes, getLocale(), NOTICE_HIGHLIGHTS);
    const body: (HTMLElement | null)[] = [
      h("header", {}, h("b", {}, `ChrisCut ${l.version}`), h("span", { class: `upd-kind ${noticeKind(l.notes)}` }, kindLabel(v))),
      hl.length ? h("ul", { class: "upd-hl" }, ...hl.map((x) => h("li", {}, x.title))) : h("p", { class: "upd-note" }, `${t("appUpdate.kind.fixes")} · ${tn("appUpdate.changes", l.changes)}`),
      l.skipped.length ? h("p", { class: "upd-note" }, t("appUpdate.alsoIncludes", { versions: l.skipped.join(", ") })) : null,
    ];
    if (v.phase === "downloading") {
      const p = pct(v.progress);
      const hold = v.progress?.holding;
      body.push(
        h("div", { class: "upd-bar" }, h("i", { style: { width: `${p}%` } })),
        h("p", { class: "upd-note" }, hold ? (hold === "battery" ? t("appUpdate.waitBattery") : t("appUpdate.waitBusy")) : t("appUpdate.downloadingPct", { pct: p })),
      );
    }
    if (v.phase === "manual") body.push(h("p", { class: "upd-note" }, manualText(v)));
    if (v.error && v.phase !== "downloading") body.push(h("p", { class: "upd-err" }, v.error));
    body.push(h("div", { class: "upd-acts" }, ...actionButtons(v, { close: () => this.closeCard(), message: this.o.message }), ext(l.url, t("appUpdate.fullNotes"))));
    this.card.replaceChildren(...body.filter((x): x is HTMLElement => !!x));
  }
}

// ------------------------------------------------------------------ "What's new"

const workingBadge = (r: UpdateResourceView) => stateBadge("upd-res-state", "working", `${pct(r.downloading)}%`, `${pct(r.downloading)}%`);

/** The models of the version, with a button to download each (and all). */
function resourceList(list: UpdateResourceView[], message: (text: string, kind?: "error" | "warn" | "info") => void): HTMLElement {
  const get = (ids: string[]) =>
    void api
      .appUpdateResources(ids)
      .then((s) => appUpdateState.set(s))
      .catch((e: Error) => message(e.message, "error"));
  const rows = list.map((r) =>
    h(
      "div",
      { class: "upd-res-row", "data-res": r.id },
      h("span", { class: "upd-res-name" }, RESOURCE_LABEL[r.id]?.() ?? r.id),
      h("span", { class: "upd-res-size" }, bytes(r.size)),
      r.installed
        ? stateBadge("upd-res-state", "ready", t("appUpdate.installed"))
        : r.downloading
          ? workingBadge(r)
          : r.queued
            ? h("span", { class: "upd-res-size" }, t("appUpdate.queued"))
            : r.error
              ? stateBadge("upd-res-state", "error", t("appUpdate.resFailed", { message: r.error }))
              : null,
      r.installed || r.downloading || r.queued
        ? null
        : h("button", { type: "button", class: "btn sm", "data-act": "update-resource", onclick: () => get([r.id]) }, r.error ? t("appUpdate.tryAgain") : t("appUpdate.download")),
    ),
  );
  const missing = list.filter((r) => !r.installed && !r.downloading && !r.queued);
  return h(
    "section",
    { class: "upd-res" },
    h("h3", {}, t("appUpdate.newResources"), info(t("appUpdate.resourcesTip"))),
    ...rows,
    missing.length > 1
      ? h("button", { type: "button", class: "btn sm upd-all", "data-act": "update-resources-all", onclick: () => get(missing.map((r) => r.id)) }, t("appUpdate.downloadAll", { size: bytes(missing.reduce((s, r) => s + r.size, 0)) }))
      : null,
  );
}

/** "What's new" after an update (once: closing it marks the version as seen). */
export function openWhatsNew(message: (text: string, kind?: "error" | "warn" | "info") => void): void {
  const v = appUpdateState.get();
  const w = v?.whatsNew;
  if (!v || !w || document.querySelector("dialog.upd-new")) return;
  const offerResources = v.notifyResources && !v.extras && versionResources(w.notes, v.resources).some((r) => !r.installed);
  const resBox = h("div", {});
  let drawn = "";
  const drawResources = () => {
    const s = appUpdateState.get();
    if (!offerResources || !s) return;
    const list = versionResources(w.notes, s.resources);
    // Only the % moved: the buttons stay the same elements, so a click under way is not lost.
    const shape = JSON.stringify(list.map((r) => ({ ...r, downloading: !!r.downloading })));
    if (shape === drawn) {
      for (const r of list) if (r.downloading) resBox.querySelector(`[data-res="${r.id}"] .upd-res-state`)?.replaceWith(workingBadge(r));
      return;
    }
    drawn = shape;
    resBox.replaceChildren(resourceList(list, message));
  };
  drawResources();
  const off = appUpdateState.on(drawResources);
  const dlg = h(
    "dialog",
    { class: "upd-new" },
    h("header", {}, h("h2", {}, t("appUpdate.whatsNewTitle", { version: w.version })), iconButton("close", t("common.close"), () => dlg.close(), { cls: "flat", key: "Esc" })),
    h(
      "div",
      { class: "body" },
      w.skipped.length ? h("p", { class: "upd-note" }, t("appUpdate.alsoIncludes", { versions: w.skipped.join(", ") })) : null,
      h("ul", { class: "upd-hl full" }, ...highlightsIn(w.notes, getLocale()).map((x) => h("li", {}, h("b", {}, x.title), h("span", {}, x.text)))),
      resBox,
    ),
    h(
      "footer",
      {},
      ext(`${APP_RELEASES_URL}/tag/v${w.version}`, t("appUpdate.fullNotes")),
      h("button", { type: "button", class: "btn primary", "data-act": "whats-new-ok", onclick: () => dlg.close() }, t("appUpdate.gotIt")),
    ),
  );
  dlg.addEventListener("close", () => {
    off();
    dlg.remove();
    void api
      .appUpdateSeen()
      .then((s) => appUpdateState.set(s))
      .catch(() => {});
  });
  document.body.append(dlg);
  dlg.showModal();
}

// ------------------------------------------------------------------ Settings › Updates

/** "today at 14:05", "on 03/12/2026". */
function when(ms: number): string {
  const d = new Date(ms);
  return new Date().toDateString() === d.toDateString() ? t("settings.todayAt", { time: fmtDate(d, { hour: "2-digit", minute: "2-digit" }) }) : t("settings.onDate", { date: fmtDate(d) });
}

export interface UpdatesSection {
  /** The section's cards. */
  els: HTMLElement[];
  dispose(): void;
}

export function updatesSection(o: {
  settings: SettingsView;
  save: (patch: Partial<Pick<SettingsView, "updateCheck" | "updateDownload" | "updateInstallOnQuit" | "updateOnBattery" | "updateNotifyResources" | "updateExtras">>, what: string) => Promise<void>;
  message: (text: string, kind?: "error" | "warn" | "info") => void;
}): UpdatesSection {
  const state = h("span", { class: "upd-state" });
  const actions = h("span", { class: "upd-set-acts" });
  const err = h("p", { class: "upd-err", hidden: true });
  let checking = false;
  const check = iconButton(
    "refresh",
    t("appUpdate.checkNow"),
    () => {
      checking = true;
      draw();
      void api
        .appUpdateCheck()
        .then((s) => appUpdateState.set(s))
        .catch((e: Error) => o.message(e.message, "error"))
        .finally(() => {
          checking = false;
          draw();
        });
    },
    { cls: "sm flat", data: { act: "update-check" } },
  );
  const draw = () => {
    const v = appUpdateState.get();
    if (!v) return;
    // One mark with a short label; the sentence (and the last check) in its tooltip.
    const last = v.lastCheck ? `\n${t("appUpdate.lastCheck", { when: when(v.lastCheck) })}` : "";
    let badge: HTMLElement;
    if (checking || v.phase === "checking") badge = stateBadge("upd-badge", "working", t("appUpdate.state.checking"), t("appUpdate.state.checking"));
    else if (pending(v)) {
      // A newer version: the spinner while it downloads, else the download arrow (never the "up to date" check).
      const tip = tipOf(v) + last;
      badge =
        v.phase === "downloading" && !v.progress?.holding
          ? stateBadge("upd-badge", "working", tip, `${v.latest.version} · ${pct(v.progress)}%`)
          : h("span", { class: `state-badge upd-badge new`, "data-state": v.phase, "data-tip": tip, "aria-label": tip, role: "status" }, inlineIcon("download", 13), h("small", {}, v.latest.version));
    } else badge = stateBadge("upd-badge", v.error ? "error" : "ready", (v.error ?? t("appUpdate.state.upToDate")) + last, t("appUpdate.state.upToDate"));
    state.replaceChildren(badge);
    actions.replaceChildren(...(pending(v) ? actionButtons(v, { message: o.message }) : []), check);
    err.textContent = v.error ?? "";
    err.hidden = !v.error;
  };
  const off = appUpdateState.on(draw);
  draw();

  const toggle = (key: "updateCheck" | "updateDownload" | "updateInstallOnQuit" | "updateOnBattery" | "updateNotifyResources" | "updateExtras", label: string, tip: string) => {
    const box = h("input", { type: "checkbox", class: `set-${key}`, checked: o.settings[key] });
    box.onchange = () => void o.save({ [key]: box.checked }, label);
    return h("label", { class: "set-row" }, h("span", {}, label), h("div", { class: "set-field" }, box, info(tip)));
  };
  const els = [
    h("div", { class: "set-card upd-set" }, h("label", { class: "set-row" }, h("span", {}, t("appUpdate.version", { version: appUpdateState.get()?.current ?? o.settings.version })), h("div", { class: "set-field" }, state, actions)), err),
    h(
      "div",
      { class: "set-card" },
      toggle("updateCheck", t("appUpdate.set.check"), t("appUpdate.set.checkTip")),
      toggle("updateDownload", t("appUpdate.set.download"), t("appUpdate.set.downloadTip")),
      // A system package (Ubuntu) asks for the password to install: never by itself at quit.
      appUpdateState.get()?.systemPackage ? null : toggle("updateInstallOnQuit", t("appUpdate.set.installOnQuit"), t("appUpdate.set.installOnQuitTip")),
      toggle("updateOnBattery", t("appUpdate.set.onBattery"), t("appUpdate.set.onBatteryTip")),
      toggle("updateNotifyResources", t("appUpdate.set.notifyResources"), t("appUpdate.set.notifyResourcesTip")),
      toggle("updateExtras", t("appUpdate.set.extras"), t("appUpdate.set.extrasTip")),
    ),
  ];
  return { els, dispose: off };
}
