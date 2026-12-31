/**
 * Settings › Performance › Project cache: how much disk each kind of thing in
 * the open project's `.chris-cache` takes, and cleaning what is checked
 * (server/cache-usage.ts).
 *
 * Compact: a row per kind that holds something (check box, name, size), the
 * total beside the title and one "Clean" button. Every kind starts checked;
 * what cost money or long work (transcripts, text to speech, the ElevenLabs
 * voice isolator, unknown files) is named, with the reason, in a question
 * before it goes. A kind a job is writing shows a working mark and is left
 * alone. Sentences live in tooltips.
 */
import type { CacheKindUsage, CacheUsage } from "../../../src/server/types.js";
import { api } from "../api.js";
import { fmtBytes, h } from "./dom.js";
import { iconButton, info } from "./icons.js";
import { stateBadge } from "./inspector.js";
import { t, type MessageKey } from "../../../src/i18n/index.js";

/** Names of the kinds (a kind added on the server gets its line here; an unknown one shows its id). */
const LABEL: Record<string, MessageKey> = {
  proxies: "cache.kindProxies",
  animations: "cache.kindAnimations",
  transcripts: "cache.kindTranscripts",
  speech: "cache.kindSpeech",
  voice: "cache.kindVoice",
  voiceIsolator: "cache.kindVoiceIsolator",
  cutout: "cache.kindCutout",
  reversed: "cache.kindReversed",
  reframe: "cache.kindReframe",
  tts: "cache.kindTts",
  waveforms: "cache.kindWaveforms",
  envelope: "cache.kindEnvelope",
  beats: "cache.kindBeats",
  sounds: "cache.kindSounds",
  loudness: "cache.kindLoudness",
  visualLog: "cache.kindVisualLog",
  footageIndex: "cache.kindFootageIndex",
  meaningIndex: "cache.kindMeaningIndex",
  screenText: "cache.kindScreenText",
  autoEdit: "cache.kindAutoEdit",
  animationVersions: "cache.kindAnimationVersions",
  captions: "cache.kindCaptions",
  temp: "cache.kindTemp",
  other: "cache.kindOther",
};
/** Why a costly kind is not cleaned with the rest. */
const COSTLY: Record<string, MessageKey> = {
  transcripts: "cache.costlyTranscripts",
  tts: "cache.costlyTts",
  sounds: "cache.costlySounds",
  voiceIsolator: "cache.costlyVoiceIsolator",
  visualLog: "cache.costlyVisualLog",
  footageIndex: "cache.costlyFootageIndex",
  screenText: "cache.costlyScreenText",
  autoEdit: "cache.costlyAutoEdit",
  other: "cache.costlyOther",
};
const label = (id: string) => (LABEL[id] ? t(LABEL[id]) : id);
const whyCostly = (id: string) => t(COSTLY[id] ?? "cache.costlyOther");

export interface CachePanel {
  el: HTMLElement;
  refresh(): Promise<void>;
  dispose(): void;
}

export function cachePanel(o: { message: (text: string, kind?: "ok" | "error") => void }): CachePanel {
  let usage: CacheUsage | null = null;
  let disposed = false;
  let working = false;
  /** What the person checked or unchecked (a kind not here is checked). */
  const choice = new Map<string, boolean>();
  const checked = (k: CacheKindUsage) => !k.busy && (choice.get(k.id) ?? true);

  const total = h("small", { class: "cache-total" });
  const rows = h("div", { class: "cache-rows" });
  const cleanBtn = h("button", { type: "button", class: "btn sm", "data-act": "cache-clean", "data-tip": t("cache.cleanTip"), onclick: () => void clean() }, t("cache.clean"));
  const refreshBtn = iconButton("refresh", t("cache.refreshTip"), () => void refresh(), { cls: "sm flat", data: { act: "cache-refresh" } });

  function render(): void {
    if (!usage) return;
    total.textContent = fmtBytes(usage.bytes);
    const kinds = usage.kinds.filter((k) => k.bytes > 0 || k.files > 0);
    if (!kinds.length) rows.replaceChildren(h("p", { class: "hint cache-empty" }, t("cache.empty")));
    else
      rows.replaceChildren(
        ...kinds.map((k) => {
          const box = h("input", { type: "checkbox", checked: checked(k), disabled: !!k.busy || working });
          box.onchange = () => {
            choice.set(k.id, box.checked);
            update();
          };
          return h(
            "label",
            { class: `cache-row${k.busy ? " busy" : ""}`, "data-kind": k.id },
            box,
            h("span", { class: "n" }, label(k.id)),
            k.busy ? stateBadge("cache-busy", "working", t("cache.busyTip")) : null,
            h("span", { class: "sz" }, fmtBytes(k.bytes)),
          );
        }),
      );
    update();
  }

  function update(): void {
    cleanBtn.disabled = working || !usage?.kinds.some((k) => (k.bytes > 0 || k.files > 0) && checked(k));
  }

  async function refresh(): Promise<void> {
    try {
      usage = await api.cache();
    } catch (e) {
      if (!disposed) o.message((e as Error).message, "error");
      return;
    }
    if (!disposed) render();
  }

  async function clean(): Promise<void> {
    if (!usage || working) return;
    const picked = usage.kinds.filter((k) => (k.bytes > 0 || k.files > 0) && checked(k));
    if (!picked.length) return;
    const costly = picked.filter((k) => k.costly);
    // What cost money or long work is named, with the reason, before it goes.
    if (costly.length && !confirm(t("cache.confirm", { list: costly.map((k) => `${label(k.id)} (${fmtBytes(k.bytes)}): ${whyCostly(k.id)}`).join("\n\n") }))) return;
    working = true;
    render();
    try {
      const r = await api.cleanCache(picked.map((k) => k.id));
      usage = r.usage;
      const freed = r.cleaned.reduce((n, c) => n + c.bytes, 0);
      if (r.skipped.length) o.message(t("cache.skipped", { list: r.skipped.map((s) => label(s.id)).join(", ") }), freed ? "ok" : "error");
      else o.message(t("cache.done", { size: fmtBytes(freed) }), "ok");
    } catch (e) {
      o.message((e as Error).message, "error");
    }
    working = false;
    if (!disposed) render();
  }

  const el = h(
    "div",
    { class: "set-card cache-panel" },
    h("div", { class: "cache-head" }, h("span", { class: "set-label" }, t("cache.title"), " ", info(t("cache.tip"))), total, h("span", { class: "spacer" }), refreshBtn, cleanBtn),
    rows,
  );
  update();
  void refresh();
  return {
    el,
    refresh,
    dispose() {
      disposed = true;
    },
  };
}
