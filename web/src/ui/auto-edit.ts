/**
 * Auto edit: the card in the chat panel (opened by the green wand button of the
 * timeline toolbar, web/src/ui/timeline.ts).
 *
 * Three faces, in the chat's slot above the conversation:
 *   - setup: what auto edit does (two short sentences), the state of the
 *     timeline's media (files, "transcribed n/m", "visual log n/m"), the option
 *     chips (toggles; "Duration" has a field in seconds; "more…" shows the
 *     rest), a request box and the green "Edit" button. Sending posts a chat
 *     message with `autoEdit` (the options): the server writes the
 *     `<auto-edit>` block for the model and saves the checkpoint.
 *   - run: the steps the assistant reports (`auto_edit_progress`), each with
 *     its state mark and progress; the normal conversation goes on below.
 *   - done: one compact line (the state, the run's title, "Undo auto edit" as
 *     an icon and an arrow that opens the rest): the steps, the report,
 *     refinement chips (each sends a follow-up message) and "Undo auto edit"
 *     (the server restores the checkpoint; the project comes back through the
 *     usual project event, so Ctrl+Z still works).
 *
 * Each auto edit is a conversation of its own, like an animation: the
 * timeline's button starts a new one (the current one stays in the history).
 * The run's card shows in the conversation that holds an auto edit request
 * (or while one starts or runs), not over the others.
 *
 * The chip choices are remembered per project in `localStorage`
 * (`chrisCut.autoEdit`, by project file). The run comes from
 * `GET /api/auto-edit` and the `auto-edit` events of the socket.
 */
import {
  AUTO_EDIT_CHIPS,
  autoEditContext,
  autoEditCounts,
  autoEditDefaults,
  chipOn,
  parseAutoEditOptions,
  reframeTarget,
  type AutoEditChip,
  type AutoEditChipId,
  type AutoEditOptions,
  type AutoEditRun,
  type AutoEditStep,
} from "../../../src/core/auto-edit.js";
import { t, tn, type MessageKey } from "../../../src/i18n/index.js";
import { frameSize } from "../../../src/schema/project.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";

export interface AutoEditEnv {
  store: EditorStore;
  /** Sends a chat message (with the auto edit options, for the request itself); false when it could not be sent. */
  send(text: string, options?: AutoEditOptions): Promise<boolean>;
  /** The assistant is working on a turn. */
  busy(): boolean;
  /** The open conversation is the one the last auto edit was asked in (its follow-ups make sense there). */
  inConversation(): boolean;
  /** The chat's markdown (the report). */
  markdown(src: string): string;
  message(text: string, kind?: "error" | "warn" | "info"): void;
}

const PREFS = "chrisCut.autoEdit";
/** The run whose card the person hid. */
const HIDDEN = "chrisCut.autoEditHidden";
const REFINEMENTS = ["shorter", "dynamic", "calmer", "music", "captions", "opening"] as const;

interface Saved {
  options: AutoEditOptions;
  /** The last length typed, kept while the chip is off. */
  seconds: number;
  more: boolean;
}

const DURATION = AUTO_EDIT_CHIPS.find((c) => c.id === "duration")!.number!;

/** The visual log states of the snapshot: another feature's field, absent in an editor without it. */
type VisualLogs = Record<string, { state?: string } | undefined>;

function chipLabel(c: AutoEditChip, format: string): string {
  return c.id === "reframe" ? t("autoEdit.chip.reframe", { format }) : t(`autoEdit.chip.${c.id}` as MessageKey);
}
function chipTip(c: AutoEditChip, format: string): string {
  return c.id === "reframe" ? t("autoEdit.tip.reframe", { format }) : t(`autoEdit.tip.${c.id}` as MessageKey);
}

/** The mark on the person's message in the conversation: it was an auto edit, with the options that were on as small tags. */
export function autoEditMark(o: AutoEditOptions): HTMLElement {
  const tags = AUTO_EDIT_CHIPS.filter((c) => chipOn(o, c.id)).map((c) =>
    h("span", { class: "ae-tag", "data-chip": c.id }, c.id === "duration" ? `${o.duration} ${t("autoEdit.seconds")}` : c.id === "reframe" ? t("autoEdit.reframeTag") : t(`autoEdit.chip.${c.id}` as MessageKey)),
  );
  return h("div", { class: "ae-sent" }, h("span", { class: "ae-sent-title" }, inlineIcon("wand", 12), t("autoEdit.title")), ...tags);
}

export class AutoEditCard {
  private root = h("div", { class: "ae-card", hidden: true });
  private mode: "hidden" | "setup" | "run" = "hidden";
  private run: AutoEditRun | null = null;
  /** This editor makes visual logs (the server has the tool). */
  private hasVisualLog = false;
  private transcribed = new Set<string>();
  private saved: Saved | null = null;
  private busyNow = false;
  /** A request was sent and its run has not arrived yet (the card says it is starting, not the last run). */
  private pending = false;
  /** A finished run's card shows its details (steps, report, follow-ups), not only its line. */
  private expanded = false;

  // The setup face is built once: its parts are updated in place (the request box keeps its text and focus),
  // and it is kept while closed (what was typed is there the next time).
  private marks = h("div", { class: "ae-marks" });
  private chips = h("div", { class: "ae-chips" });
  private request = h("textarea", { class: "ae-request", rows: 3, placeholder: t("autoEdit.placeholder"), "aria-label": t("autoEdit.placeholder") });
  private go = h("button", { type: "button", class: "ae-go", "data-act": "go", "data-tip": t("autoEdit.goTip") }, inlineIcon("wand", 14), h("span", {}, t("autoEdit.go")));
  private emptyNote = h("p", { class: "ae-empty", hidden: true }, t("autoEdit.empty"));
  private setupEl: HTMLElement;
  private runEl = h("div", { class: "ae-run" });

  constructor(host: HTMLElement, private readonly env: AutoEditEnv) {
    this.go.onclick = () => void this.submit();
    this.request.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void this.submit();
      } else if (e.key === "Escape") this.close();
    });
    this.setupEl = h(
      "div",
      { class: "ae-setup" },
      h(
        "div",
        { class: "ae-head" },
        h("span", { class: "ae-title" }, inlineIcon("wand", 15), t("autoEdit.title")),
        h("span", { class: "spacer" }),
        iconButton("close", t("autoEdit.close"), () => this.close(), { cls: "sm flat", data: { act: "close" } }),
      ),
      h("p", { class: "ae-explain" }, t("autoEdit.explain")),
      this.emptyNote,
      this.marks,
      this.chips,
      this.request,
      h("div", { class: "ae-actions" }, this.go),
    );
    // The setup face is in the page only while it shows: the chat's own message box stays the panel's only one otherwise.
    this.root.append(this.runEl);
    host.append(this.root);
    env.store.on(() => this.mode === "setup" && this.renderMedia());
    void this.load();
  }

  /** The current or last run, from the server (at start and whenever the socket comes back). */
  async load(): Promise<void> {
    try {
      const r = await api.autoEdit();
      this.hasVisualLog = r.visualLog;
      this.onRun(r.run);
    } catch {
      /* an older server: no auto edit */
    }
  }

  /** The asset ids that have a transcript (what the editor already lists). */
  setTranscribed(ids: Iterable<string>): void {
    this.transcribed = new Set(ids);
    if (this.mode === "setup") this.renderMedia();
  }

  /** The assistant started or ended a turn. */
  setBusy(busy: boolean): void {
    if (busy === this.busyNow) return;
    this.busyNow = busy;
    // The turn ended and no run ever came (the request failed before its checkpoint): no card left saying "starting".
    if (!busy && this.pending) {
      this.pending = false;
      if (this.mode === "run") return this.show(this.runFace());
    }
    if (this.mode === "setup") this.renderMedia();
    else if (this.mode === "run") this.renderRun();
  }

  /** The conversation changed (another one opened, a new one started): the follow-up chips follow it. */
  conversationChanged(): void {
    if (this.mode !== "setup") this.show(this.runFace());
  }

  /** The face out of the setup: the run, where it belongs (its conversation, or while it starts or runs). */
  private runFace(): "run" | "hidden" {
    if (this.pending) return "run";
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
    if (fresh) {
      this.pending = false;
      this.expanded = false;
    }
    if (fresh && run!.state === "running") this.setHidden(run!.id, false);
    // While the person is choosing options, a finished run stays out of the way; a new one takes the card.
    if (this.mode === "setup" && !(fresh && run!.state === "running")) return;
    this.show(fresh && run!.state === "running" ? "run" : this.runFace());
  }

  /** The timeline's button: the setup face, with the choices this project had last time. */
  open(): void {
    if (this.mode === "setup") return void this.request.focus();
    this.saved = this.readSaved();
    this.show("setup");
    this.request.focus();
  }

  get isOpen(): boolean {
    return this.mode === "setup";
  }

  /** Leaves the setup face, when it is open (the animation guide takes the conversation's place). */
  dismiss(): void {
    if (this.mode === "setup") this.close();
  }

  private close(): void {
    this.show(this.runFace());
  }

  private show(mode: "hidden" | "setup" | "run"): void {
    this.mode = mode;
    this.root.hidden = mode === "hidden";
    this.root.dataset.mode = mode;
    if (mode === "setup") this.root.prepend(this.setupEl);
    else this.setupEl.remove();
    this.runEl.hidden = mode !== "run";
    if (mode === "setup") {
      this.renderChips();
      this.renderMedia();
    } else if (mode === "run") this.renderRun();
  }

  // ------------------------------------------------------------ setup

  private key(): string {
    return this.env.store.snapshot?.file ?? "";
  }

  private readSaved(): Saved {
    const fresh: Saved = { options: autoEditDefaults(), seconds: DURATION.suggested, more: false };
    try {
      const all = JSON.parse(localStorage.getItem(PREFS) ?? "{}") as Record<string, Partial<Saved> | undefined>;
      const s = all[this.key()];
      if (!s) return fresh;
      const options = parseAutoEditOptions(s.options);
      return { options, seconds: Number(s.seconds) > 0 ? Number(s.seconds) : (options.duration ?? fresh.seconds), more: !!s.more || AUTO_EDIT_CHIPS.some((c) => c.more && chipOn(options, c.id)) };
    } catch {
      return fresh; // a broken value starts over
    }
  }

  private save(): void {
    if (!this.saved) return;
    let all: Record<string, Saved> = {};
    try {
      all = JSON.parse(localStorage.getItem(PREFS) ?? "{}") ?? {};
    } catch {
      /* starts over */
    }
    all[this.key()] = this.saved;
    localStorage.setItem(PREFS, JSON.stringify(all));
  }

  /** The format the reframe chip names ("9:16" from a horizontal edit, "16:9" from a vertical one). */
  private target(): string {
    const p = this.env.store.project;
    return p ? reframeTarget(frameSize(p)).aspect : "9:16";
  }

  private seconds(n: number): number {
    return Math.min(DURATION.max, Math.max(DURATION.min, Math.round(n) || DURATION.suggested));
  }

  private toggle(c: AutoEditChip): void {
    const s = this.saved!;
    if (c.id === "duration") s.options = { ...s.options, duration: s.options.duration === null ? this.seconds(s.seconds) : null };
    else {
      const on = !s.options[c.id];
      s.options = { ...s.options, [c.id]: on, ...(on && c.excludes ? { [c.excludes]: false } : {}) };
    }
    this.save();
    this.renderChips();
    if (c.id === "duration" && s.options.duration !== null) this.chips.querySelector<HTMLInputElement>(".ae-seconds input")?.select();
  }

  private renderChips(): void {
    const s = (this.saved ??= this.readSaved());
    const format = this.target();
    const chip = (c: AutoEditChip): HTMLElement => {
      const on = chipOn(s.options, c.id);
      const b = h(
        "button",
        { type: "button", class: `ae-chip${on ? " on" : ""}`, "data-chip": c.id, "aria-pressed": String(on), "data-tip": chipTip(c, format), onclick: () => this.toggle(c) },
        inlineIcon(on ? "check" : "plus", 11),
        h("span", {}, chipLabel(c, format)),
      );
      if (c.id !== "duration" || !on) return b;
      const field = h("input", { type: "number", min: String(DURATION.min), max: String(DURATION.max), step: "1", value: String(s.options.duration), "aria-label": t("autoEdit.durationField") });
      const commit = () => {
        const n = this.seconds(Number(field.value));
        field.value = String(n);
        s.seconds = n;
        s.options = { ...s.options, duration: n };
        this.save();
      };
      field.addEventListener("change", commit);
      field.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          this.request.focus();
        }
      });
      return h("span", { class: "ae-chip-group" }, b, h("label", { class: "ae-seconds", "data-tip": t("autoEdit.durationField") }, field, h("span", {}, t("autoEdit.seconds"))));
    };
    const more = h(
      "button",
      {
        type: "button",
        class: "ae-chip ae-more",
        "data-act": "more",
        "aria-expanded": String(s.more),
        onclick: () => {
          s.more = !s.more;
          this.save();
          this.renderChips();
        },
      },
      s.more ? t("autoEdit.less") : t("autoEdit.more"),
    );
    this.chips.replaceChildren(...AUTO_EDIT_CHIPS.filter((c) => !c.more || s.more).map(chip), more);
  }

  /** The marks of the timeline's media, the empty state and whether "Edit" can be pressed. */
  private renderMedia(): void {
    const { store } = this.env;
    if (!store.project) return;
    const logs = (store.snapshot as { visualLog?: VisualLogs }).visualLog;
    const ready = logs ? Object.keys(logs).filter((id) => logs[id]?.state === "ready") : [];
    const ctx = autoEditContext(store.project, store.media, { transcribed: this.transcribed, visualLogs: this.hasVisualLog || logs ? ready : null }, frameSize(store.project));
    const n = autoEditCounts(ctx);
    const empty = !ctx.clips.length;
    const mark = (cls: string, text: string, tip: string, c?: { ready: number; total: number }) =>
      h("span", { class: `ae-mark ${cls}${c && c.ready >= c.total ? " ready" : ""}`, "data-tip": tip, ...(c ? { "data-ready": String(c.ready), "data-total": String(c.total) } : {}) }, inlineIcon(cls === "files" ? "video" : c && c.ready >= c.total ? "check" : cls === "transcribed" ? "transcript" : "eye", 12), text);
    this.marks.replaceChildren(
      mark("files", tn("autoEdit.files", n.files), t("autoEdit.filesTip")),
      n.transcripts.total ? mark("transcribed", t("autoEdit.transcribed", { ready: n.transcripts.ready, total: n.transcripts.total }), t("autoEdit.transcribedTip"), n.transcripts) : "",
      n.visualLogs.total ? mark("visual-log", t("autoEdit.visualLog", { ready: n.visualLogs.ready, total: n.visualLogs.total }), t("autoEdit.visualLogTip"), n.visualLogs) : "",
    );
    this.marks.hidden = empty;
    this.emptyNote.hidden = !empty;
    this.go.disabled = empty || this.busyNow || this.env.busy();
  }

  private async submit(): Promise<void> {
    if (this.go.disabled || !this.saved) return;
    let options: AutoEditOptions;
    try {
      options = parseAutoEditOptions(this.saved.options);
    } catch (e) {
      return this.env.message(t("autoEdit.error", { message: (e as Error).message }), "error");
    }
    this.go.disabled = true;
    const text = this.request.value.trim();
    const before = this.run?.id;
    if (await this.env.send(text, options)) {
      this.request.value = "";
      this.pending = this.run?.id === before;
      // The run's event may be here already; until it is, the card says it is starting.
      if (this.mode === "setup") this.show("run");
    } else this.renderMedia();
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
    const run = this.pending ? null : this.run;
    if (!run) {
      // Sent, the server's event not here yet.
      this.runEl.replaceChildren(h("div", { class: "ae-head" }, h("span", { class: "ae-title" }, inlineIcon("wand", 15), t("autoEdit.running")), h("span", { class: "ae-state" }, t("autoEdit.starting"))));
      this.root.dataset.state = "running";
      return;
    }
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
      // The follow-ups are messages to the assistant that made the edit: only in that conversation.
      if (state === "done" && this.env.inConversation())
        parts.push(
          h(
            "div",
            { class: "ae-refine" },
            ...REFINEMENTS.map((id) =>
              h("button", { type: "button", class: "ae-chip", "data-refine": id, disabled: busy, onclick: () => void this.env.send(t(`autoEdit.refineMsg.${id}` as MessageKey)) }, t(`autoEdit.refine.${id}` as MessageKey)),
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
