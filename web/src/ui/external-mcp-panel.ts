/**
 * Settings › AI assistants › Other programs (MCP): the switch that lets an
 * assistant the person runs outside ChrisCut use the editor's tools
 * (src/server/external-mcp.ts). Off: one line with the switch. On: the state
 * mark, the address, and icon buttons to copy the connection (with the key)
 * and to make a new key. The key is never drawn: it is only copied.
 */
import type { ExternalMcpStatus } from "../../../src/server/types.js";
import { t } from "../../../src/i18n/index.js";
import { api } from "../api.js";
import { h } from "./dom.js";
import { iconButton, info } from "./icons.js";
import { stateBadge } from "./inspector.js";

export interface ExternalMcpPanel {
  el: HTMLElement;
  refresh(): Promise<void>;
  dispose(): void;
}

/** The JSON most MCP clients take for a server over HTTP. */
export function connectionJson(st: { url: string; token: string | null }): string {
  return JSON.stringify({ mcpServers: { chriscut: { type: "http", url: st.url, headers: { Authorization: `Bearer ${st.token ?? ""}` } } } }, null, 2);
}

/** The command that adds it to Claude Code. */
export function claudeCommand(st: { url: string; token: string | null }): string {
  return `claude mcp add --transport http chriscut ${st.url} --header "Authorization: Bearer ${st.token ?? ""}"`;
}

export function externalMcpPanel(o: { message: (text: string, kind?: "ok" | "error") => void }): ExternalMcpPanel {
  let st: ExternalMcpStatus | null = null;
  let timer: number | undefined;
  let disposed = false;

  const toggle = h("input", { type: "checkbox", class: "xm-switch" });
  const state = h("span", { class: "xm-state" });
  const address = h("code", { class: "xm-url" });
  const port = h("input", { type: "number", class: "xm-port", min: 1024, max: 65535, step: 1, "aria-label": t("externalMcp.port") });
  port.dataset.tip = t("externalMcp.port");

  const act = async (fn: () => Promise<ExternalMcpStatus>, ok?: string) => {
    try {
      st = await fn();
      if (ok) o.message(ok, "ok");
    } catch (e) {
      o.message((e as Error).message, "error");
    }
    render();
    // The listener starts right after the answer: look once more.
    if (st?.enabled && !st.listening && !st.error) poll();
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      o.message(t("externalMcp.copied"), "ok");
    } catch (e) {
      o.message((e as Error).message, "error");
    }
  };
  const copyBtn = iconButton("copy", t("externalMcp.copy"), () => st && void copy(connectionJson(st)), { cls: "sm flat", data: { act: "external-mcp-copy" } });
  const commandBtn = iconButton("code", t("externalMcp.copyCommand"), () => st && void copy(claudeCommand(st)), { cls: "sm flat", data: { act: "external-mcp-command" } });
  const keyBtn = iconButton(
    "refresh",
    t("externalMcp.newKey"),
    () => {
      if (confirm(t("externalMcp.newKeyConfirm"))) void act(() => api.newExternalMcpKey(), t("externalMcp.newKeyDone"));
    },
    { cls: "sm flat", data: { act: "external-mcp-key" } },
  );
  const detail = h("div", { class: "set-row xm-detail" }, h("span", {}, state), h("div", { class: "set-field" }, address, port, h("span", { class: "wh-actions" }, copyBtn, commandBtn, keyBtn)));
  detail.hidden = true;

  toggle.onchange = () => void act(() => api.setExternalMcp({ enabled: toggle.checked }));
  port.onchange = () => {
    const n = Math.round(Number(port.value));
    if (st && n === st.port) return;
    void act(() => api.setExternalMcp({ port: n }));
  };

  function poll(): void {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!disposed) void refresh();
    }, 300);
  }

  function render(): void {
    if (!st) return;
    toggle.checked = st.enabled;
    detail.hidden = !st.enabled;
    if (!st.enabled) return;
    address.textContent = st.url;
    if (document.activeElement !== port) port.value = String(st.port);
    const badge = st.error
      ? stateBadge("xm-badge", "error", st.error)
      : st.listening
        ? stateBadge("xm-badge", "ready", t("externalMcp.ready", { tools: st.tools }))
        : stateBadge("xm-badge", "working", t("externalMcp.starting"));
    state.replaceChildren(badge);
    for (const b of [copyBtn, commandBtn, keyBtn]) b.disabled = !st.token;
  }

  async function refresh(): Promise<void> {
    try {
      st = await api.externalMcp();
      render();
      if (st.enabled && !st.listening && !st.error) poll();
    } catch {
      /* the next opening of Settings */
    }
  }

  const el = h(
    "div",
    { class: "set-card xm-card" },
    h("label", { class: "set-row" }, h("span", {}, t("externalMcp.title")), h("div", { class: "set-field" }, toggle, info(t("externalMcp.tip")))),
    detail,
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
