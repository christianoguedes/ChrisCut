/**
 * "Multicam" (docs/PLAN-MULTICAM.md): the window where the person says which
 * files recorded the same conversation, which one has the sound, and which
 * person each camera shows. Opened from a library file's menu (Multicam…);
 * a file of a set the project already has opens with that set's choices.
 *
 * One row per video or sound file of the library: a switch (part of it or
 * not), its picture, its name, the "sound" mark (one file), the role of a
 * camera (a person, everyone, not shown) and a state mark whose tooltip says
 * where the file starts on the sound's clock, or that it could not be lined
 * up. The analysis (POST /api/multicam/analyze, the `multicam` job) runs
 * again whenever the choice of files or the sound changes; its proposal fills
 * the roles the person has not touched. "Create" is POST /api/multicam/apply:
 * one undo step. No sentence on screen but the one the person must read when
 * the cuts cannot be made (no transcript with speakers).
 */
import { fmtNumber, t, type MessageKey } from "../../../src/i18n/index.js";
import { isAnimationAsset, type Project } from "../../../src/schema/project.js";
import type { JobSummary, MulticamAnalysis, MulticamReport } from "../../../src/server/types.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import { loadThumb } from "./thumbs.js";
import "../styles/multicam.css";

export interface MulticamDialogEnv {
  store: EditorStore;
  message(text: string, kind?: "error" | "info"): void;
}

type Asset = Project["assets"][number];
/** A camera's role in the list: "" not shown, "wide", or a speaker id. */
type Role = string;

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data as T;
}

/** The files a multicam can take: videos and sound files that are found and have sound. */
export function multicamFiles(store: EditorStore): Asset[] {
  return store.project.assets.filter((a) => !isAnimationAsset(a) && (a.type === "video" || a.type === "audio") && store.media[a.id]?.hasAudio === true);
}

/** Whether "Multicam…" is offered for a file. */
export function canMulticam(store: EditorStore, assetId: string): boolean {
  const files = multicamFiles(store);
  return files.length >= 2 && files.some((a) => a.id === assetId) && files.some((a) => a.type === "video");
}

let current: { close(): void } | null = null;

export function closeMulticamDialog(): void {
  current?.close();
}

export function openMulticamDialog(env: MulticamDialogEnv, assetId: string): void {
  current?.close();
  const { store } = env;
  const files = multicamFiles(store);
  const stored = store.project.multicam?.find((m) => m.sound === assetId || m.cameras.some((c) => c.asset === assetId));
  const chosen = new Set<string>(stored ? [stored.sound, ...stored.cameras.map((c) => c.asset)].filter((id) => files.some((a) => a.id === id)) : [assetId]);
  let sound: string | null = stored && chosen.has(stored.sound) ? stored.sound : null;
  /** Roles the person picked (they win over the proposal). */
  const picked = new Map<string, Role>();
  let analysis: MulticamAnalysis | null = null;
  let working = false;
  let failed = "";
  let run = 0;
  let closed = false;
  let applying = false;

  const soundId = () => sound ?? [...chosen].find((id) => files.find((a) => a.id === id)?.type === "audio") ?? [...chosen][0] ?? null;
  const isVideo = (id: string) => files.find((a) => a.id === id)?.type === "video";
  const fileOf = (id: string) => analysis?.files.find((f) => f.asset === id);
  const roleOf = (id: string): Role => {
    if (picked.has(id)) return picked.get(id)!;
    const s = analysis?.suggestion[id];
    return s?.wide ? "wide" : (s?.shows ?? "");
  };
  const secs = (v: number) => fmtNumber(Math.abs(v), { maximumFractionDigits: 2, minimumFractionDigits: 1 });

  const list = h("div", { class: "mc-list" });
  const note = h("span", { class: "mc-note" });
  const cancel = h("button", { class: "btn", type: "button", onclick: () => close() }, t("common.cancel"));
  const go = h("button", { class: "btn primary mc-go", type: "button", "data-act": "multicam-go", onclick: () => void apply() }, inlineIcon("layers", 14), t("multicam.create"));
  const dlg = h(
    "dialog",
    { class: "multicam-dlg", "aria-label": t("multicam.title") },
    h(
      "header",
      {},
      h("span", { class: "mc-head-ico" }, inlineIcon("layers", 16)),
      h("h2", {}, t("multicam.title")),
      h("span", { class: "mc-info", "data-tip": t("multicam.tip"), "aria-label": t("multicam.tip") }, inlineIcon("info", 14)),
      h("span", { class: "spacer" }),
      iconButton("close", t("common.close"), () => close(), { cls: "flat", key: "Esc" }),
    ),
    h("div", { class: "body" }, list),
    h("footer", {}, note, h("span", { class: "spacer" }), cancel, go),
  );

  function close(): void {
    if (closed) return;
    closed = true;
    run++;
    if (dlg.open) dlg.close();
    dlg.remove();
    if (current?.close === close) current = null;
  }
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  current = { close };

  /** The state mark of a row: lined up (where it starts), not sure, or being read. */
  function mark(id: string): HTMLElement | null {
    if (!chosen.has(id)) return null;
    const badge = (state: "ready" | "error" | "working", tip: string) => h("span", { class: `state-badge mc-state ${state}`, "data-state": state, "data-tip": tip, "aria-label": tip, role: "status" }, inlineIcon(state === "ready" ? "check" : state === "error" ? "warning" : "refresh", 13));
    if (working) return badge("working", t("multicam.reading"));
    const f = fileOf(id);
    if (!f) return null;
    if (id === analysis!.sound) return null;
    if (!f.sure) return badge("error", t("multicam.unsure"));
    const drift = f.drift ? ` ${t("multicam.drift", { ms: fmtNumber(Math.abs(f.drift) * 3600 * 1000, { maximumFractionDigits: 0 }) })}` : "";
    return badge("ready", (Math.abs(f.offset) < 0.02 ? t("multicam.startsSame") : t(f.offset > 0 ? "multicam.startsAfter" : "multicam.startsBefore", { s: secs(f.offset) })) + drift);
  }

  function roleSelect(id: string): HTMLElement | null {
    if (!chosen.has(id) || !isVideo(id)) return null;
    const people = analysis?.people ?? [];
    const value = roleOf(id);
    const sel = h(
      "select",
      {
        class: "mc-role",
        "data-role": id,
        "data-tip": t("multicam.roleTip"),
        "aria-label": t("multicam.roleTip"),
        disabled: working || !analysis,
        onchange: () => {
          picked.set(id, sel.value);
          draw();
        },
      },
      h("option", { value: "" }, t("multicam.roleNone")),
      ...people.map((p) => h("option", { value: p.speaker }, p.name)),
      h("option", { value: "wide" }, t("multicam.roleWide")),
    );
    sel.value = value === "wide" || people.some((p) => p.speaker === value) ? value : "";
    return sel;
  }

  function row(a: Asset): HTMLElement {
    const on = chosen.has(a.id);
    const img = h("img", { class: "mc-thumb", alt: "", draggable: false });
    const pic = a.type === "video" && loadThumb(img, api.footageThumbUrl(a.id, 1)) ? h("span", { class: "mc-pic" }, img) : h("span", { class: "mc-pic" }, inlineIcon(a.type === "audio" ? "audio" : "video", 18));
    const isSound = on && soundId() === a.id;
    const soundBtn = iconButton("volume", t(isSound ? "multicam.soundIs" : "multicam.soundUse"), () => {
      sound = a.id;
      analyse();
    }, { cls: `flat sm mc-sound${isSound ? " on" : ""}`, disabled: !on, data: { sound: a.id } });
    soundBtn.setAttribute("aria-pressed", String(isSound));
    return h(
      "label",
      { class: `mc-row${on ? " on" : ""}`, "data-file": a.id },
      h("input", {
        type: "checkbox",
        checked: on,
        "data-pick": a.id,
        onchange: (e: Event) => {
          if ((e.target as HTMLInputElement).checked) chosen.add(a.id);
          else {
            chosen.delete(a.id);
            if (sound === a.id) sound = null;
          }
          analyse();
        },
      }),
      pic,
      h("span", { class: "mc-name" }, a.name ?? a.id),
      mark(a.id),
      roleSelect(a.id),
      soundBtn,
    );
  }

  /** What the button will do, and the one sentence the person must read when the cuts cannot be made. */
  function draw(): void {
    list.replaceChildren(...files.map(row));
    const enough = chosen.size >= 2 && [...chosen].some((id) => isVideo(id));
    let warn: MessageKey | null = null;
    if (failed) note.replaceChildren(inlineIcon("warning", 13), failed);
    else if (enough && analysis && !working) {
      const roles = [...chosen].filter((id) => isVideo(id) && (fileOf(id)?.sure || picked.get(id))).map(roleOf);
      if (!analysis.who) warn = analysis.transcribed ? "multicam.noSpeakers" : "multicam.noTranscript";
      else if (!(roles.filter(Boolean).length >= 2 && roles.some((r) => r && r !== "wide"))) warn = "multicam.pickRoles";
      note.replaceChildren(...(warn ? [inlineIcon("warning", 13), t(warn)] : []));
    } else note.replaceChildren();
    note.classList.toggle("warn", !!warn || !!failed);
    go.disabled = !enough || working || !analysis || applying;
    go.dataset.mode = warn ? "stack" : "cut";
    go.dataset.tip = t(warn ? "multicam.createStackTip" : "multicam.createTip");
  }

  async function jobDone(id: string, mine: number): Promise<JobSummary | null> {
    for (;;) {
      if (closed || mine !== run) return null;
      const j = await api.job(id);
      if (j.status === "done" || j.status === "error" || j.status === "canceled") return j;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  /** Lines the chosen files up again (the choice or the sound changed). */
  function analyse(): void {
    const mine = ++run;
    analysis = null;
    failed = "";
    const ids = [...chosen];
    const enough = ids.length >= 2 && ids.some((id) => isVideo(id));
    working = enough;
    draw();
    if (!enough) return;
    void (async () => {
      try {
        const { job } = await call<{ job: JobSummary }>("POST", "/api/multicam/analyze", { assets: ids, sound: soundId() });
        const done = await jobDone(job.id, mine);
        if (!done) return;
        if (done.status !== "done") throw new Error(done.error || t("multicam.canceled"));
        analysis = done.result as MulticamAnalysis;
      } catch (e) {
        if (closed || mine !== run) return;
        failed = (e as Error).message;
      }
      if (closed || mine !== run) return;
      working = false;
      draw();
    })();
  }

  async function apply(): Promise<void> {
    if (!analysis || applying) return;
    applying = true;
    draw();
    const ids = [...chosen];
    const cameras = ids.filter((id) => isVideo(id)).map((id) => {
      const r = roleOf(id);
      return { asset: id, ...(r === "wide" ? { wide: true } : r ? { shows: r } : {}) };
    });
    // A file that could not be lined up is used only when the person gave it a role by hand.
    const force = ids.filter((id) => fileOf(id)?.sure === false && !!picked.get(id));
    try {
      const r = await call<MulticamReport>("POST", "/api/multicam/apply", { assets: ids, sound: analysis.sound, cameras, force });
      close();
      env.message(r.mode === "cut" ? t("multicam.done", { cuts: r.cuts }) : t("multicam.doneStack"), "info");
    } catch (e) {
      applying = false;
      failed = (e as Error).message;
      draw();
    }
  }

  document.body.appendChild(dlg);
  dlg.showModal();
  analyse();
}
