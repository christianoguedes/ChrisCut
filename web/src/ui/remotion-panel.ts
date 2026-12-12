/**
 * Remotion animations: install Remotion (it never ships inside the app) and
 * declare the license, the free one (individuals, companies of up to 3
 * people, non-profits) or a Company License key. Used by Settings ›
 * Remotion animations.
 *
 * Polls while the download runs (the page may have no WebSocket).
 */
import type { RemotionStatus } from "../../../src/server/types.js";
import { api } from "../api.js";
import { h } from "./dom.js";
import { inlineIcon } from "./icons.js";
import { t } from "../../../src/i18n/index.js";
import { secretField } from "./secret-field.js";

export const REMOTION_LICENSE_URL = "https://www.remotion.dev/license";

export interface RemotionPanel {
  el: HTMLElement;
  refresh(): Promise<void>;
  dispose(): void;
}

export function remotionPanel(message: (text: string, kind?: "ok" | "error") => void): RemotionPanel {
  const el = h("div", { class: "rm-panel set-card" });
  let st: RemotionStatus | null = null;
  let busy = false;
  let timer: number | undefined;
  let disposed = false;

  const radio = (value: "free" | "company", label: string, hint: string) =>
    h(
      "label",
      { class: "rm-opt" },
      h("input", { type: "radio", name: "rm-license", value }),
      h("span", {}, h("b", {}, label), h("small", {}, hint)),
    );
  const free = radio("free", t("remotion.licFree"), t("remotion.licFreeHint"));
  const company = radio("company", t("remotion.licCompany"), t("remotion.licCompanyHint"));
  const key = h("input", { type: "password", class: "rm-key", placeholder: t("remotion.keyPlaceholder"), autocomplete: "off", spellcheck: "false" }) as HTMLInputElement;
  const accept = h("input", { type: "checkbox", class: "rm-accept" }) as HTMLInputElement;
  const terms = h("a", { href: REMOTION_LICENSE_URL, target: "_blank", rel: "noreferrer" }, t("remotion.terms"));
  const acceptRow = h("label", { class: "rm-accept-row" }, accept, h("span", {}, t("remotion.accept"), " ", terms));
  const install = h("button", { class: "btn primary rm-install" }, inlineIcon("download", 14), h("span", {}, t("remotion.install"))) as HTMLButtonElement;
  const saveLicense = h("button", { class: "btn rm-save" }, t("remotion.saveLicense")) as HTMLButtonElement;
  const remove = h("button", { class: "btn rm-remove" }, t("remotion.remove")) as HTMLButtonElement;
  const state = h("div", { class: "rm-state" });
  const bar = h("div", { class: "rm-bar" }, h("i", {}));

  const keyField = secretField(key);
  const choice = (): "free" | "company" | null => (el.querySelector<HTMLInputElement>('input[name="rm-license"]:checked')?.value as "free" | "company" | undefined) ?? null;
  const syncForm = () => {
    const c = choice();
    keyField.hidden = c !== "company";
    const ready = !!c && (c === "free" || key.value.trim().length > 0) && accept.checked;
    install.disabled = busy || !ready;
    saveLicense.disabled = busy || !c || (c === "company" && !key.value.trim());
  };
  el.addEventListener("change", syncForm);
  key.addEventListener("input", syncForm);

  const run = async (fn: () => Promise<RemotionStatus>, ok?: string) => {
    busy = true;
    syncForm();
    poll();
    try {
      st = await fn();
      if (ok) message(ok, "ok");
    } catch (e) {
      message((e as Error).message, "error");
    } finally {
      busy = false;
      await refresh();
    }
  };
  install.addEventListener("click", () => {
    const c = choice();
    if (c) void run(() => api.remotionInstall(c, c === "company" ? key.value.trim() : undefined), t("remotion.installed"));
  });
  saveLicense.addEventListener("click", () => {
    const c = choice();
    if (c) void run(() => api.remotionLicense(c, c === "company" ? key.value.trim() : undefined), t("remotion.licenseSaved"));
  });
  remove.addEventListener("click", () => {
    if (confirm(t("remotion.removeConfirm"))) void run(() => api.remotionUninstall());
  });

  function poll(): void {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      if (disposed) return;
      try {
        st = await api.remotion();
        render();
      } catch {
        /* next refresh */
      }
      if (busy || st?.installing) poll();
    }, 400);
  }

  function render(): void {
    if (!st) return;
    const inst = st.installing;
    let text: string;
    if (inst) text = t("remotion.downloading", { done: inst.done, count: inst.count, mb: (inst.received / 1e6).toFixed(1) });
    else if (st.installed) text = t("remotion.stateInstalled", { version: st.version, license: st.license === "company" ? t("remotion.licCompany") : t("remotion.licFree") });
    else if (st.installedVersion) text = t("remotion.stateOld", { old: st.installedVersion, version: st.version });
    else text = t("remotion.stateNone");
    state.replaceChildren(inlineIcon(st.installed ? "check" : "motion", 14), h("span", {}, text));
    state.classList.toggle("ok", st.installed);
    bar.hidden = !inst;
    (bar.firstChild as HTMLElement).style.width = inst ? `${Math.round((inst.done / Math.max(1, inst.count)) * 100)}%` : "0";
    install.querySelector("span")!.textContent = st.installedVersion && !st.installed ? t("remotion.update") : t("remotion.install");
    install.hidden = st.installed;
    acceptRow.hidden = st.installed;
    saveLicense.hidden = !st.installed;
    remove.hidden = !st.installed && !st.installedVersion;
    if (st.error && !inst) state.append(h("span", { class: "rm-error" }, st.error));
    syncForm();
  }

  async function refresh(): Promise<void> {
    try {
      st = await api.remotion();
    } catch (e) {
      message((e as Error).message, "error");
      return;
    }
    // The saved license is selected (the key itself never comes back).
    if (st.license && !choice()) (st.license === "free" ? free : company).querySelector("input")!.checked = true;
    render();
    if (st.installing) poll();
  }

  el.append(
    state,
    bar,
    h("p", { class: "hint" }, t("remotion.lead")),
    h("div", { class: "rm-opts" }, free, company),
    keyField,
    acceptRow,
    h("div", { class: "rm-actions" }, install, saveLicense, remove),
  );
  syncForm();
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
