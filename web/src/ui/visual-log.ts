/**
 * Visual log ("decupagem") in the library: what is seen in a video or image,
 * scene by scene, as the assistant described it (src/server/visual-log.ts).
 *
 *  - the mark of a library item: a tiny badge on its type icon whose tooltip
 *    says the state (waiting, being made with its %, ready with the scene
 *    count, failed and why); it spins while the log is being made;
 *  - the item's context menu: open the log, make it, make it again;
 *  - the dialog: the scenes (time, caption, tags) and the summary.
 *
 * The state comes with the project snapshot (`visualLog`, by asset id); the
 * log itself is fetched when the dialog opens.
 */
import "../styles/visual-log.css";
import type { VisualLog } from "../../../src/core/visual-log.js";
import type { VisualLogStatus } from "../../../src/server/types.js";
import { fmtDate, t, tn } from "../../../src/i18n/index.js";
import { h } from "./dom.js";
import { iconButton, info, inlineIcon } from "./icons.js";
import type { MenuItem } from "./menu.js";

export interface VisualLogEnv {
  message(text: string, kind?: "error" | "warn" | "info"): void;
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data as T;
}

const urlOf = (assetId: string) => `/api/visual-log/${encodeURIComponent(assetId)}`;

/** Asks for the log of a file (again, with `redo`); the state then arrives with the snapshot. */
export async function makeVisualLog(assetId: string, redo: boolean, env: VisualLogEnv): Promise<void> {
  try {
    await call<VisualLogStatus>("POST", urlOf(assetId), { redo });
  } catch (e) {
    env.message((e as Error).message, "error");
  }
}

/** The state's sentence, for the mark's tooltip. */
function tipOf(s: VisualLogStatus): string {
  if (s.state === "ready") return tn("visualLog.markReady", s.scenes ?? 0);
  if (s.state === "running") return t("visualLog.markRunning", { pct: Math.round((s.progress ?? 0) * 100) });
  if (s.state === "error") return t("visualLog.markError", { error: s.error ?? "" });
  return t("visualLog.markQueued");
}

/** The mark of one file: nothing when it has no log and none is on the way. */
function mark(assetId: string, name: string, s: VisualLogStatus | undefined, env: VisualLogEnv): HTMLElement | null {
  if (!s) return null;
  const tip = tipOf(s);
  const working = s.state === "running";
  // `title=""` keeps the item's own (native) tooltip from showing over this one.
  const attrs = { class: `state-badge vl-mark ${s.state}${working ? " working" : ""}`, "data-state": s.state, "data-tip": tip, "aria-label": tip, title: "" };
  const ico = inlineIcon(working ? "refresh" : s.state === "error" ? "warning" : "eye", 11);
  if (s.state !== "ready") return h("span", { ...attrs, role: "status" }, ico);
  return h("button", { ...attrs, type: "button", onclick: (e: MouseEvent) => (e.stopPropagation(), void openVisualLog(assetId, name, env)) }, ico);
}

/** The place of the mark in a library item (kept, so the mark changes without rebuilding the list). */
export function visualLogSlot(assetId: string, name: string, s: VisualLogStatus | undefined, env: VisualLogEnv): HTMLElement {
  const slot = h("span", { class: "vl-slot", "data-vl": assetId, "data-vl-name": name });
  fill(slot, s, env);
  return slot;
}

function fill(slot: HTMLElement, s: VisualLogStatus | undefined, env: VisualLogEnv): void {
  const key = s ? JSON.stringify(s) : "";
  if (slot.dataset.vlState === key) return;
  slot.dataset.vlState = key;
  slot.replaceChildren(...[mark(slot.dataset.vl!, slot.dataset.vlName ?? "", s, env)].filter((x): x is HTMLElement => !!x));
}

/** Brings every mark under `root` up to date with the snapshot. */
export function syncVisualLogSlots(root: HTMLElement, states: Record<string, VisualLogStatus> | undefined, env: VisualLogEnv): void {
  for (const slot of root.querySelectorAll<HTMLElement>(".vl-slot")) fill(slot, states?.[slot.dataset.vl!], env);
}

/** The context menu's entries of a video or image. */
export function visualLogMenu(assetId: string, name: string, s: VisualLogStatus | undefined, env: VisualLogEnv): MenuItem[] {
  const busy = s?.state === "queued" || s?.state === "running";
  if (s?.state === "ready")
    return [
      { label: t("visualLog.menuOpen"), icon: "eye", run: () => void openVisualLog(assetId, name, env) },
      { label: t("visualLog.menuRedo"), icon: "refresh", run: () => void makeVisualLog(assetId, true, env) },
    ];
  return [{ label: s?.state === "error" ? t("visualLog.menuRedo") : t("visualLog.menuMake"), icon: "eye", disabled: busy, run: () => void makeVisualLog(assetId, s?.state === "error", env) }];
}

/** 65.3 → "1:05" (scenes are at least a second long). */
function clock(s: number): string {
  const n = Math.max(0, Math.floor(s));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}

/** The assistant's name, as Settings shows it (the log only keeps its id). */
async function assistantName(id: string): Promise<string> {
  try {
    const r = await call<{ agents?: { id: string; name: string }[] }>("GET", "/api/agents");
    return r.agents?.find((a) => a.id === id)?.name ?? id;
  } catch {
    return id;
  }
}

/** Opens the dialog with the log of a file. */
export async function openVisualLog(assetId: string, name: string, env: VisualLogEnv): Promise<void> {
  let log: VisualLog;
  try {
    log = await call<VisualLog>("GET", urlOf(assetId));
  } catch (e) {
    env.message((e as Error).message, "error");
    return;
  }
  document.querySelector("dialog.vl-dlg")?.remove();
  const timed = log.duration > 0;
  const madeBy = (by: string) => t("visualLog.madeBy", { by, date: log.at ? fmtDate(new Date(log.at), { dateStyle: "medium" }) : "" });
  const about = info(madeBy(log.by));
  // The name takes a request (the list of assistants checks their sign-in): the dialog does not wait for it.
  void assistantName(log.by).then((by) => {
    about.dataset.tip = madeBy(by);
    about.setAttribute("aria-label", madeBy(by));
  });
  const dlg = h(
    "dialog",
    { class: "vl-dlg", "data-asset": assetId },
    h(
      "header",
      {},
      h("span", { class: "vl-head-ico" }, inlineIcon("eye", 18)),
      h("h2", {}, t("visualLog.title")),
      h("span", { class: "vl-sub" }, name),
      about,
      h("span", { class: "spacer" }),
      iconButton("close", t("common.close"), () => dlg.close(), { cls: "flat", data: { act: "close" } }),
    ),
    h(
      "div",
      { class: "body" },
      log.summary ? h("section", { class: "vl-summary" }, h("h3", {}, t("visualLog.summary")), h("p", {}, log.summary)) : null,
      h(
        "ol",
        { class: `vl-scenes${timed ? "" : " still"}` },
        ...log.scenes.map((sc) =>
          h(
            "li",
            { class: "vl-scene", "data-scene": String(sc.index) },
            timed ? h("span", { class: "vl-time" }, `${clock(sc.start)} – ${clock(sc.end)}`) : null,
            h(
              "div",
              { class: "vl-what" },
              h("p", {}, sc.caption),
              sc.tags?.length ? h("div", { class: "vl-tags" }, ...sc.tags.map((tag) => h("span", {}, tag))) : null,
            ),
          ),
        ),
      ),
    ),
  );
  dlg.addEventListener("close", () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
}
