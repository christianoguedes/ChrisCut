/**
 * Auto edit: the run's card in the chat panel. Since Edit with AI (docs/AI-JOURNEY.md 3.4, J12)
 * the request is made in the journey; the card only shows a run, in the chat's slot above the
 * conversation:
 *   - running: the steps the assistant reports (`auto_edit_progress`), each with its state mark
 *     and progress; the normal conversation goes on below.
 *   - done: one compact line (the state, the run's title, "Undo auto edit" as an icon and an
 *     arrow that opens the rest): the steps, the report, refinement chips (each sends a
 *     follow-up message) and "Undo auto edit" (the server restores the checkpoint; the project
 *     comes back through the usual project event, so Ctrl+Z still works).
 *
 * The run's card shows in the conversation that holds the request (or while one runs), not over
 * the others. The run comes from `GET /api/auto-edit` and the `auto-edit` events of the socket.
 * `autoEditMark` still draws the mark of an older conversation's request with its options.
 */
import { AUTO_EDIT_CHIPS, chipOn, type AutoEditOptions, type AutoEditRun, type AutoEditStep } from "../../../src/core/auto-edit.js";
import { t, type MessageKey } from "../../../src/i18n/index.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import { memoryTags } from "./memory-tags.js";

export interface AutoEditEnv {
  store: EditorStore;
  /** Sends a follow-up chat message; false when it could not be sent. */
  send(text: string, options?: AutoEditOptions, more?: { shown?: string[]; refine?: string }): Promise<boolean>;
  /** The assistant is working on a turn. */
  busy(): boolean;
  /** The open conversation is the one the last auto edit was asked in (its follow-ups make sense there). */
  inConversation(): boolean;
  /** The chat's markdown (the report). */
  markdown(src: string): string;
  message(text: string, kind?: "error" | "warn" | "info"): void;
  /** Opens Settings on the memories (a memory tag was clicked). */
  openMemories?(): void;
}

/** The run whose card the person hid. */
const HIDDEN = "chrisCut.autoEditHidden";
/** The fixed follow-ups, in the order they are kept when there is no room for all (the run's own come first). */
const REFINEMENTS = ["shorter", "creative", "simpler", "dynamic", "calmer", "music", "captions", "opening"] as const;
/** Never dropped for lack of room. */
const KEPT_REFINEMENTS: readonly string[] = ["shorter", "creative"];
const MAX_REFINEMENTS = 6;

/** The mark on the person's message in an older conversation: an auto edit, with the options that were on as small tags. */
export function autoEditMark(o: AutoEditOptions): HTMLElement {
  const tags = AUTO_EDIT_CHIPS.filter((c) => chipOn(o, c.id)).map((c) =>
    h("span", { class: "ae-tag", "data-chip": c.id }, c.id === "duration" ? `${o.duration} ${t("autoEdit.seconds")}` : c.id === "reframe" ? t("autoEdit.reframeTag") : t(`autoEdit.chip.${c.id}` as MessageKey)),
  );
  for (const c of o.custom ?? []) tags.push(h("span", { class: "ae-tag", "data-chip": c.id, "data-tip": c.meaning }, c.label));
  // The level and the style only when they are not the usual ones.
  if (o.creativity && o.creativity !== 2) tags.push(h("span", { class: "ae-tag", "data-creativity": String(o.creativity) }, t(`autoEdit.creativity.${o.creativity}` as MessageKey)));
  if (o.style && o.style !== "auto") tags.push(h("span", { class: "ae-tag", "data-style": o.style }, t(`autoEdit.style.${o.style}` as MessageKey)));
  return h("div", { class: "ae-sent" }, h("span", { class: "ae-sent-title" }, inlineIcon("wand", 12), t("autoEdit.title")), ...tags);
}

export class AutoEditCard {
  private root = h("div", { class: "ae-card", hidden: true });
  private mode: "hidden" | "run" = "hidden";
  private run: AutoEditRun | null = null;
  private busyNow = false;
  /** Narration can run here (an ElevenLabs key is set). */
  private narration = true;
  /** A finished run's card shows its details (steps, report, follow-ups), not only its line. */
  private expanded = false;
  private runEl = h("div", { class: "ae-run" });

  constructor(host: HTMLElement, private readonly env: AutoEditEnv) {
    this.root.append(this.runEl);
    host.append(this.root);
    void this.load();
  }

  /** The current or last run, from the server (at start and whenever the socket comes back). */
  async load(): Promise<void> {
    try {
      const r = await api.autoEdit();
      this.narration = r.capabilities?.narration ?? true;
      this.onRun(r.run);
    } catch {
      /* an older server: no auto edit */
    }
  }

  /** The assistant started or ended a turn. */
  setBusy(busy: boolean): void {
    if (busy === this.busyNow) return;
    this.busyNow = busy;
    if (this.mode === "run") this.renderRun();
  }

  /** The conversation changed (another one opened, a new one started): the card follows it. */
  conversationChanged(): void {
    this.show(this.runFace());
  }

  /** The run's card, where it belongs (its conversation, or while it runs). */
  private runFace(): "run" | "hidden" {
    const run = this.run;
    if (!run || this.isHidden(run.id)) return "hidden";
    return run.state === "running" || this.env.inConversation() ? "run" : "hidden";
  }

  /** Runs whose card the person closed (the last few, of any project). */
  private hidden(): string[] {
    try {
      const v = JSON.parse(localStorage.getItem(HIDDEN) ?? "[]") as unknown;
      return Array.isArray(v) ? v.map(String) : [];
    } catch {
      return [];
    }
  }
  private isHidden(id: string): boolean {
    return this.hidden().includes(id);
  }
  private setHidden(id: string, on: boolean): void {
    const rest = this.hidden().filter((x) => x !== id);
    localStorage.setItem(HIDDEN, JSON.stringify(on ? [...rest, id].slice(-20) : rest));
  }

  /** A run event from the server (a new run, its steps, its report, undone). */
  onRun(run: AutoEditRun | null): void {
    const fresh = !!run && run.id !== this.run?.id;
    this.run = run;
    if (fresh) this.expanded = false;
    if (fresh && run!.state === "running") this.setHidden(run!.id, false);
    this.show(fresh && run!.state === "running" ? "run" : this.runFace());
  }

  /** Narration can run here (an ElevenLabs key is set): the chat's start screen offers it only then. */
  get narrationReady(): boolean {
    return this.narration;
  }

  private show(mode: "hidden" | "run"): void {
    this.mode = mode;
    this.root.hidden = mode === "hidden";
    this.root.dataset.mode = mode;
    this.runEl.hidden = mode !== "run";
    if (mode === "run") this.renderRun();
  }

  // ------------------------------------------------------------ run

  private stepEl(s: AutoEditStep): HTMLElement {
    const icon = s.state === "done" ? "check" : s.state === "error" ? "warning" : s.state === "running" ? "refresh" : "dot";
    const tip = t(s.state === "done" ? "autoEdit.stepDone" : s.state === "error" ? "autoEdit.stepError" : s.state === "running" ? "autoEdit.stepRunning" : "autoEdit.stepPending");
    const pct = s.state === "running" && typeof s.progress === "number" ? Math.round(s.progress * 100) : null;
    return h(
      "li",
      { class: `ae-step ${s.state}`, "data-step": s.id, "data-state": s.state },
      h("span", { class: "ae-step-mark", "data-tip": tip, "aria-label": tip, role: "img" }, inlineIcon(icon, 13)),
      h("span", { class: "ae-step-label" }, s.label),
      s.note ? h("span", { class: "ae-step-note" }, s.note) : null,
      pct !== null ? h("span", { class: "ae-step-pct" }, `${pct}%`) : null,
      pct !== null ? h("span", { class: "ae-step-bar" }, h("i", { style: `width:${pct}%` })) : null,
    );
  }

  private renderRun(): void {
    const run = this.run;
    if (!run) return;
    const state = run.undone ? "undone" : run.state;
    this.root.dataset.state = state;
    const busy = this.busyNow || this.env.busy();
    const title = state === "undone" ? t("autoEdit.undone") : state === "running" ? t("autoEdit.running") : state === "done" ? t("autoEdit.done") : t("autoEdit.stopped");
    // A finished run is one line; its arrow opens the details.
    const compact = state !== "running";
    const open = !compact || this.expanded;
    this.root.classList.toggle("compact", compact && !open);
    const undoBtn = () => iconButton("undo", t("autoEdit.undo"), () => void this.undo(), { cls: "sm flat", data: { act: "undo" }, disabled: busy });
    const head = h(
      "div",
      { class: "ae-head" },
      h("span", { class: "ae-title" }, inlineIcon(state === "done" ? "check" : state === "undone" ? "undo" : "wand", 15), title),
      run.title && state !== "undone" ? h("span", { class: "ae-run-title", "data-tip": run.title }, run.title) : null,
      h("span", { class: "spacer" }),
      compact && !open && state !== "undone" ? undoBtn() : null,
      compact && state !== "undone"
        ? iconButton(open ? "up" : "down", open ? t("autoEdit.detailsHide") : t("autoEdit.details"), () => ((this.expanded = !open), this.renderRun()), { cls: "sm flat", data: { act: "expand" } })
        : null,
      iconButton("close", t("autoEdit.hide"), () => this.hide(), { cls: "sm flat", data: { act: "hide" } }),
    );
    const parts: (HTMLElement | null)[] = [head];
    if (state !== "undone" && open) {
      parts.push(run.steps.length ? h("ol", { class: "ae-steps" }, ...run.steps.map((s) => this.stepEl(s))) : state === "running" ? h("div", { class: "ae-state" }, t("autoEdit.starting")) : null);
      if (run.report) {
        const report = h("div", { class: "ae-report" });
        report.innerHTML = this.env.markdown(run.report);
        parts.push(report);
      }
      // The memories the assistant said it is following in this edit.
      if (run.memories?.length) parts.push(memoryTags(run.memories, () => this.env.openMemories?.()));
      // The follow-ups are messages to the assistant that made the edit: only in that conversation.
      if (state === "done" && this.env.inConversation())
        parts.push(
          h(
            "div",
            { class: "ae-refine" },
            ...this.refinements(run).map((r) =>
              h("button", { type: "button", class: "ae-chip", "data-refine": r.id, disabled: busy, "data-tip": r.own ? r.message : null, onclick: () => void this.env.send(r.message, undefined, { refine: r.label }) }, r.label),
            ),
          ),
        );
      if (state !== "running")
        parts.push(
          h(
            "div",
            { class: "ae-actions" },
            h("button", { type: "button", class: "btn sm ae-undo", "data-act": "undo", "data-tip": t("autoEdit.undoTip"), disabled: busy, onclick: () => void this.undo() }, inlineIcon("undo", 13), h("span", {}, t("autoEdit.undo"))),
          ),
        );
    }
    this.runEl.replaceChildren(...parts.filter((x): x is HTMLElement => !!x));
  }

  /**
   * The follow-up buttons: the ones the assistant made for this edit first, then the fixed
   * ones it did not cover, at most MAX_REFINEMENTS in all ("Shorter" and "More creative" always stay).
   */
  private refinements(run: AutoEditRun): { id: string; label: string; message: string; own: boolean }[] {
    const own = (run.refinements ?? []).slice(0, 4).map((r, i) => ({ id: `own-${i}`, label: r.label, message: r.message, own: true }));
    const covered = new Set(own.map((r) => r.label.trim().toLowerCase()));
    const fixed = REFINEMENTS.map((id) => ({ id: id as string, label: t(`autoEdit.refine.${id}` as MessageKey), message: t(`autoEdit.refineMsg.${id}` as MessageKey), own: false })).filter((r) => !covered.has(r.label.trim().toLowerCase()));
    while (own.length + fixed.length > MAX_REFINEMENTS) {
      let i = fixed.length - 1;
      while (i >= 0 && KEPT_REFINEMENTS.includes(fixed[i].id)) i--;
      if (i < 0) break;
      fixed.splice(i, 1);
    }
    return [...own, ...fixed];
  }

  private hide(): void {
    if (this.run) this.setHidden(this.run.id, true);
    this.show("hidden");
  }

  private async undo(): Promise<void> {
    if (!confirm(t("autoEdit.undoConfirm"))) return;
    try {
      this.onRun((await api.autoEditUndo()).run);
    } catch (e) {
      this.env.message(t("autoEdit.error", { message: (e as Error).message }), "error");
    }
  }
}
