/** Tiny DOM helpers for the panels. */
import { t } from "../../../src/i18n/index.js";

type Props = Record<string, unknown> & { class?: string; style?: string | Partial<CSSStyleDeclaration> };
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = String(v);
    // A string goes in as CSS text (Object.assign would copy its characters as indexed properties and throw).
    else if (k === "style") {
      if (typeof v === "string") el.style.cssText = v;
      else Object.assign(el.style, v);
    }
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el && typeof v !== "string") (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function fmtSec(t: number): string {
  return (Math.round(t * 1000) / 1000).toString();
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

/** "2:10 left" for a job's seconds left (JobSummary.left); "" when the server cannot tell yet. */
export function leftText(seconds: number | undefined): string {
  if (!seconds || seconds < 1) return "";
  const s = Math.round(seconds);
  const time = s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  return t("main.timeLeft", { time });
}

export function fmtDuration(t: number): string {
  // The whole length is rounded first: rounding the seconds alone wrote 59.6 s as "0:60".
  const n = Math.max(0, Math.round(t));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}
