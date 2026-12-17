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
 * Under the chips, one compact row: the creativity level (four buttons) and the style of
 * the video. The marks, the level and the style are the last ones the person used, whatever
 * the project (`learning.autoEdit` of `GET /api/learning`, written through
 * `PATCH /api/learning/auto-edit`); the old per-project marks of `localStorage`
 * (`chrisCut.autoEdit`) are read once, while there is nothing remembered yet. Which row an
 * option sits in follows its use (`chipPlacement`); options that cannot apply to this
 * timeline are not drawn (`inapplicableChips`) and are sent as off, their mark kept for the
 * next project. Options made by the assistant (`save_auto_edit_chip`) or by the person (the
 * "＋" of the "more…" row) come after the built-in ones. The run comes from
 * `GET /api/auto-edit` and the `auto-edit` events of the socket.
 */
import {
  AUTO_EDIT_CHIPS,
  AUTO_EDIT_STYLES,
  autoEditContext,
  autoEditCounts,
  autoEditDefaults,
  chipOn,
  inapplicableChips,
  lastFromOptions,
  optionsFromLast,
  parseAutoEditOptions,
  reframeTarget,
  withoutInapplicable,
  type AutoEditChip,
  type AutoEditChipId,
  type AutoEditContext,
  type AutoEditCreativity,
  type AutoEditCustom,
  type AutoEditOptions,
  type AutoEditRun,
  type AutoEditStep,
  type AutoEditStyle,
} from "../../../src/core/auto-edit.js";
import { chipPlacement, chipsFor, type CustomChip, type LastOptions, type Learning } from "../../../src/core/learning.js";
import { t, tn, type MessageKey } from "../../../src/i18n/index.js";
import { frameSize } from "../../../src/schema/project.js";
import { api } from "../api.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";
import { iconButton, inlineIcon } from "./icons.js";
import { memoryTags } from "./memory-tags.js";

export interface AutoEditEnv {
  store: EditorStore;
  /** Sends a chat message (with the auto edit options, for the request itself); false when it could not be sent. */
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

const PREFS = "chrisCut.autoEdit";
/** The run whose card the person hid. */
const HIDDEN = "chrisCut.autoEditHidden";
/** The fixed follow-ups, in the order they are kept when there is no room for all (the run's own come first). */
const REFINEMENTS = ["shorter", "creative", "simpler", "dynamic", "calmer", "music", "captions", "opening"] as const;
/** Never dropped for lack of room. */
const KEPT_REFINEMENTS: readonly string[] = ["shorter", "creative"];
const MAX_REFINEMENTS = 6;
/** The marks are written this long after the last change. */
const SAVE_MS = 300;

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
  for (const c of o.custom ?? []) tags.push(h("span", { class: "ae-tag", "data-chip": c.id, "data-tip": c.meaning }, c.label));
  // The level and the style only when they are not the usual ones.
  if (o.creativity && o.creativity !== 2) tags.push(h("span", { class: "ae-tag", "data-creativity": String(o.creativity) }, t(`autoEdit.creativity.${o.creativity}` as MessageKey)));
  if (o.style && o.style !== "auto") tags.push(h("span", { class: "ae-tag", "data-style": o.style }, t(`autoEdit.style.${o.style}` as MessageKey)));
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
  /** What the app remembers of how the person works (GET /api/learning). */
  private learning: Learning | null = null;
  /** Narration can run here (an ElevenLabs key is set). */
  private narration = true;
  /** The "new option" form is open, with what was typed. */
  private draft: { label: string; meaning: string; scope: "global" | "project" } | null = null;
  /** The marks changed and are not written yet (timer), or are being written. */
  private saveTimer: number | null = null;
  private writing = 0;
  /** What decides which chips are drawn: they are drawn again only when it changes. */
  private drawn = "";
  /** A finished run's card shows its details (steps, report, follow-ups), not only its line. */
  private expanded = false;

  // The setup face is built once: its parts are updated in place (the request box keeps its text and focus),
  // and it is kept while closed (what was typed is there the next time).
  private marks = h("div", { class: "ae-marks" });
  private chips = h("div", { class: "ae-chips" });
  private tune = h("div", { class: "ae-tune" });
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
      this.tune,
      this.request,
      h("div", { class: "ae-actions" }, this.go),
    );
    // The setup face is in the page only while it shows: the chat's own message box stays the panel's only one otherwise.
    this.root.append(this.runEl);
    host.append(this.root);
    env.store.on(() => {
      if (this.mode !== "setup") return;
      this.renderMedia();
      // The timeline changed what can apply (speech came, the format flipped): the chips follow.
      if (this.shape() !== this.drawn && !this.typing()) this.renderChips();
    });
    // Marks changed a moment before the page goes away are written on the way out.
    window.addEventListener("pagehide", () => this.flush());
    void this.load();
    void this.loadLearning();
  }

  /** The current or last run, from the server (at start and whenever the socket comes back). */
  async load(): Promise<void> {
    try {
      const r = await api.autoEdit();
      this.hasVisualLog = r.visualLog;
      this.narration = r.capabilities?.narration ?? true;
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

  /**
   * What the app remembers changed (this card, another window, an option the assistant saved):
   * read it again. The marks on screen are replaced by the remembered ones, unless this card
   * has changes of its own on the way or the person is typing in one of its fields.
   */
  async loadLearning(): Promise<void> {
    let l: Learning;
    try {
      l = await api.learning();
    } catch {
      return; // an older server: the card works from its defaults
    }
    this.learning = l;
    if (this.mode !== "setup" || this.typing()) return;
    if (!this.dirty()) this.saved = this.readSaved();
    else this.dropMissingCustom();
    this.renderChips();
    this.renderTune();
  }

  /** The person is in one of the card's small fields (the length, the new option's form): nothing is drawn over it. */
  private typing(): boolean {
    const a = document.activeElement;
    return !!a && this.chips.contains(a) && (a.tagName === "INPUT" || a.tagName === "TEXTAREA");
  }

  private dirty(): boolean {
    return this.saveTimer !== null || this.writing > 0;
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

  /** The timeline's button: the setup face, with the choices of the last time (in any project). */
  open(): void {
    if (this.mode === "setup") return void this.request.focus();
    this.saved = this.readSaved();
    this.draft = null;
    this.show("setup");
    this.request.focus();
    void this.loadLearning();
  }

  get isOpen(): boolean {
    return this.mode === "setup";
  }

  /** Narration can run here (an ElevenLabs key is set): the chat's start screen offers it only then. */
  get narrationReady(): boolean {
    return this.narration;
  }

  /** Leaves the setup face, when it is open (the animation guide takes the conversation's place). */
  dismiss(): void {
    if (this.mode === "setup") this.close();
  }

  private close(): void {
    if (this.saveTimer !== null) void this.writeLast();
    this.show(this.runFace());
  }

  /** The page is leaving with marks not written yet: one request that outlives it. */
  private flush(): void {
    if (this.saveTimer === null || !this.saved) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      void fetch("/api/learning/auto-edit", { method: "PATCH", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ last: this.lastNow() }) }).catch(() => undefined);
    } catch {
      /* not remembered this time */
    }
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
      this.renderTune();
      this.renderMedia();
    } else if (mode === "run") this.renderRun();
  }

  // ------------------------------------------------------------ setup

  private key(): string {
    return this.env.store.snapshot?.file ?? "";
  }

  private frame(): { width: number; height: number } {
    const p = this.env.store.project;
    return p ? frameSize(p) : { width: 1920, height: 1080 };
  }

  /** The custom options that show in this project: the general ones and its own. */
  private customChips(): CustomChip[] {
    return this.learning ? chipsFor(this.learning, this.key()) : [];
  }

  /**
   * The card's marks: the ones remembered from the last time (any project). While nothing is
   * remembered yet, the marks this project had in the old per-project storage, else the
   * factory ones.
   */
  private readSaved(): Saved {
    const l = this.learning?.autoEdit;
    const tuned = (o: AutoEditOptions): AutoEditOptions => parseAutoEditOptions({ ...o, creativity: l?.creativity ?? o.creativity, style: l?.style ?? o.style });
    if (l?.last) {
      try {
        return optionsFromLast(l.last, { format: this.frame(), custom: this.customChips().map(asCustom), creativity: l.creativity, style: l.style });
      } catch {
        /* a value this version cannot read: the factory marks */
      }
    }
    const fresh: Saved = { options: autoEditDefaults(), seconds: DURATION.suggested, more: false };
    try {
      fresh.options = tuned(fresh.options);
      const all = JSON.parse(localStorage.getItem(PREFS) ?? "{}") as Record<string, Partial<Saved> | undefined>;
      const s = all[this.key()];
      if (!s) return fresh;
      const options = tuned(parseAutoEditOptions({ ...(s.options as object), custom: [] }));
      const old: Saved = { options, seconds: Number(s.seconds) > 0 ? Number(s.seconds) : (options.duration ?? fresh.seconds), more: !!s.more };
      // Once: from now on these are the remembered marks.
      if (this.learning) {
        this.saved = old;
        void this.writeLast();
      }
      return old;
    } catch {
      return fresh; // a broken value starts over
    }
  }

  /** What to remember of the marks: the ones on screen, plus the ones that do not show in this project (kept as they were). */
  private lastNow(): LastOptions {
    const s = this.saved!;
    const prev = this.learning?.autoEdit.last;
    const here = new Set(this.customChips().map((c) => c.id));
    const exists = new Set((this.learning?.autoEdit.chips ?? []).map((c) => c.id));
    const keep = (prev?.on ?? []).filter((id) => exists.has(id) && !here.has(id));
    const last = lastFromOptions(s.options, { seconds: s.seconds, more: s.more, format: this.frame(), keep });
    // "Reframe" marked for the other format (it does not show as on here): the mark waits for a project of that format.
    if (!s.options.reframe && prev?.on.includes("reframe") && prev.reframeTarget && prev.reframeTarget !== this.target()) {
      last.on.push("reframe");
      last.reframeTarget = prev.reframeTarget;
    }
    return last;
  }

  /** The marks changed: they are written a moment later (one write for a burst of clicks). */
  private save(): void {
    if (!this.saved) return;
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.writeLast(), SAVE_MS);
  }

  private async writeLast(more: { creativity?: AutoEditCreativity; style?: AutoEditStyle } = {}): Promise<void> {
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.saved) return;
    this.writing++;
    try {
      this.learning = await api.setAutoEditPrefs({ last: this.lastNow(), ...more });
    } catch {
      /* not remembered this time: the card goes on */
    } finally {
      this.writing--;
    }
  }

  /** A custom option that is no longer there (removed here or in another window) leaves the marks. */
  private dropMissingCustom(): void {
    if (!this.saved) return;
    const here = new Map(this.customChips().map((c) => [c.id, c]));
    this.saved.options = { ...this.saved.options, custom: this.saved.options.custom.filter((c) => here.has(c.id)).map((c) => asCustom(here.get(c.id)!)) };
  }

  /** The format the reframe chip names ("9:16" from a horizontal edit, "16:9" from a vertical one). */
  private target(): string {
    return reframeTarget(this.frame()).aspect;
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

  private toggleCustom(c: CustomChip): void {
    const s = this.saved!;
    const on = s.options.custom.some((x) => x.id === c.id);
    s.options = { ...s.options, custom: on ? s.options.custom.filter((x) => x.id !== c.id) : [...s.options.custom, asCustom(c)].slice(0, 12) };
    this.save();
    this.renderChips();
  }

  /** What the timeline holds, as the options see it. */
  private context(): AutoEditContext | null {
    const { store } = this.env;
    if (!store.project) return null;
    const logs = (store.snapshot as { visualLog?: VisualLogs }).visualLog;
    const ready = logs ? Object.keys(logs).filter((id) => logs[id]?.state === "ready") : [];
    return autoEditContext(store.project, store.media, { transcribed: this.transcribed, visualLogs: this.hasVisualLog || logs ? ready : null }, frameSize(store.project));
  }

  /** The built-in options that cannot apply to this timeline (not drawn, sent as off). */
  private hiddenChips(): AutoEditChipId[] {
    const ctx = this.context();
    // An empty timeline says so by itself: every option stays, for the person to see what there is.
    return ctx && ctx.clips.length ? inapplicableChips(ctx) : [];
  }

  private shape(): string {
    return `${this.hiddenChips().join(",")}|${this.target()}`;
  }

  /** The ids the card shows: the options that can apply here and this project's custom ones. */
  private shownIds(): string[] {
    const hidden = new Set<string>(this.hiddenChips());
    return [...AUTO_EDIT_CHIPS.filter((c) => !hidden.has(c.id)).map((c) => c.id as string), ...this.customChips().map((c) => c.id)];
  }

  private renderChips(): void {
    const s = (this.saved ??= this.readSaved());
    const format = this.target();
    this.drawn = this.shape();
    const hidden = new Set<string>(this.hiddenChips());
    const builtin = AUTO_EDIT_CHIPS.filter((c) => !hidden.has(c.id));
    const chip = (c: AutoEditChip): HTMLElement => {
      const on = chipOn(s.options, c.id);
      // Narration spends credits (a mark while it is on) and needs a key (a warning while there is none).
      const noKey = c.id === "narrator" && !this.narration;
      const b = h(
        "button",
        { type: "button", class: `ae-chip${on ? " on" : ""}`, "data-chip": c.id, "aria-pressed": String(on), "data-tip": noKey ? t("autoEdit.needsKey") : chipTip(c, format), onclick: () => this.toggle(c) },
        inlineIcon(on ? "check" : "plus", 11),
        h("span", {}, chipLabel(c, format)),
        noKey ? h("span", { class: "ae-chip-mark warn", "data-mark": "needs-key" }, inlineIcon("warning", 11)) : c.id === "narrator" && on ? h("span", { class: "ae-chip-mark", "data-mark": "credits" }, inlineIcon("credits", 11)) : null,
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
    // An option made by the assistant or the person: a toggle like the others, with a ✕ on hover.
    const custom = (c: CustomChip): HTMLElement => {
      const on = s.options.custom.some((x) => x.id === c.id);
      return h(
        "span",
        { class: "ae-chip-group ae-custom" },
        h(
          "button",
          { type: "button", class: `ae-chip${on ? " on" : ""}`, "data-chip": c.id, "data-custom": c.by, "aria-pressed": String(on), "data-tip": c.meaning, onclick: () => this.toggleCustom(c) },
          inlineIcon(on ? "check" : "plus", 11),
          h("span", {}, c.label),
          h("span", { class: "ae-chip-mark" }, inlineIcon("sparkle", 11)),
        ),
        h("button", { type: "button", class: "ae-chip-x", "data-act": "remove-chip", "data-tip": t("autoEdit.removeChip"), "aria-label": t("autoEdit.removeChip"), onclick: () => void this.removeChip(c) }, inlineIcon("close", 10)),
      );
    };
    // The row of each option follows its use; one that is on is always in the main row.
    const place = chipPlacement(
      this.learning?.autoEdit.runs ?? [],
      builtin,
      builtin.filter((c) => chipOn(s.options, c.id)).map((c) => c.id),
    );
    const main = new Set(place.main);
    const more = h(
      "button",
      {
        type: "button",
        class: "ae-chip ae-more",
        "data-act": "more",
        "aria-expanded": String(s.more),
        onclick: () => {
          s.more = !s.more;
          if (!s.more) this.draft = null;
          this.save();
          this.renderChips();
        },
      },
      s.more ? t("autoEdit.less") : t("autoEdit.more"),
    );
    const add = this.draft
      ? this.newChipForm()
      : h(
          "button",
          { type: "button", class: "ae-chip ae-add", "data-act": "new-chip", "data-tip": t("autoEdit.newChip"), "aria-label": t("autoEdit.newChip"), onclick: () => this.openDraft() },
          inlineIcon("plus", 11),
        );
    this.chips.replaceChildren(
      ...builtin.filter((c) => main.has(c.id)).map(chip),
      ...this.customChips().map(custom),
      ...(s.more ? [...builtin.filter((c) => !main.has(c.id)).map(chip), add] : []),
      more,
      iconButton("restore", t("autoEdit.resetMarks"), () => this.reset(), { cls: "sm flat ae-reset", data: { act: "reset" } }),
    );
  }

  // The person's own option: a name, what it should do, and where it shows.
  private openDraft(): void {
    this.draft = { label: "", meaning: "", scope: "global" };
    this.renderChips();
    this.chips.querySelector<HTMLInputElement>(".ae-new input")?.focus();
  }

  private newChipForm(): HTMLElement {
    const d = this.draft!;
    const ok = () => d.label.trim().length >= 2 && d.meaning.trim().length >= 10;
    const save = iconButton("check", t("autoEdit.newChipSave"), () => void this.addChip(), { cls: "sm", data: { act: "save-chip" } });
    save.disabled = !ok();
    const field = (key: "label" | "meaning", max: number, text: string) => {
      const el = h("input", { type: "text", class: `ae-new-${key}`, maxlength: String(max), placeholder: text, "aria-label": text, value: d[key] });
      el.addEventListener("input", () => {
        d[key] = el.value;
        save.disabled = !ok();
      });
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (ok()) void this.addChip();
        } else if (e.key === "Escape") {
          e.stopPropagation();
          this.closeDraft();
        }
      });
      return el;
    };
    const scope = (id: "project" | "global", label: string) =>
      h(
        "button",
        {
          type: "button",
          class: d.scope === id ? "on" : "",
          "data-scope": id,
          "aria-pressed": String(d.scope === id),
          onclick: () => {
            d.scope = id;
            this.renderChips();
          },
        },
        label,
      );
    return h(
      "div",
      { class: "ae-new" },
      field("label", 40, t("autoEdit.newChipLabel")),
      field("meaning", 300, t("autoEdit.newChipMeaning")),
      h("div", { class: "seg ae-new-scope" }, scope("global", t("autoEdit.newChipGlobal")), scope("project", t("autoEdit.newChipProject"))),
      save,
      iconButton("close", t("autoEdit.cancel"), () => this.closeDraft(), { cls: "sm flat", data: { act: "cancel-chip" } }),
    );
  }

  private closeDraft(): void {
    this.draft = null;
    this.renderChips();
  }

  private async addChip(): Promise<void> {
    const d = this.draft;
    if (!d) return;
    try {
      this.learning = await api.addChip({ label: d.label.trim(), meaning: d.meaning.trim(), scope: d.scope });
      // The new option starts marked: it was made to be used.
      const made = this.customChips().find((c) => c.label.toLowerCase() === d.label.trim().toLowerCase() && c.scope === d.scope);
      this.draft = null;
      if (made && this.saved && !this.saved.options.custom.some((c) => c.id === made.id)) this.toggleCustom(made);
      else this.renderChips();
    } catch (e) {
      this.env.message(t("autoEdit.error", { message: (e as Error).message }), "error");
    }
  }

  private async removeChip(c: CustomChip): Promise<void> {
    try {
      this.learning = await api.removeChip(c.id);
      this.dropMissingCustom();
      this.save();
      this.renderChips();
    } catch (e) {
      this.env.message(t("autoEdit.error", { message: (e as Error).message }), "error");
    }
  }

  /** Back to the factory marks, level and style. */
  private reset(): void {
    this.saved = { options: autoEditDefaults(), seconds: DURATION.suggested, more: false };
    this.draft = null;
    // The remembered marks are replaced whole: nothing of the old ones waits for another project.
    if (this.learning?.autoEdit.last) this.learning.autoEdit.last = { ...this.learning.autoEdit.last, on: [], reframeTarget: undefined };
    void this.writeLast({ creativity: 2, style: "auto" });
    this.renderChips();
    this.renderTune();
  }

  /** The creativity level and the style, in one compact row. */
  private renderTune(): void {
    const s = (this.saved ??= this.readSaved());
    const level = (n: AutoEditCreativity) =>
      h(
        "button",
        {
          type: "button",
          class: s.options.creativity === n ? "on" : "",
          "data-level": String(n),
          "aria-pressed": String(s.options.creativity === n),
          "data-tip": t(`autoEdit.creativityTip.${n}` as MessageKey),
          onclick: () => {
            s.options = { ...s.options, creativity: n };
            if (this.learning) this.learning.autoEdit.creativity = n;
            void api.setAutoEditPrefs({ creativity: n }).catch(() => undefined);
            this.renderTune();
          },
        },
        t(`autoEdit.creativity.${n}` as MessageKey),
      );
    const style = h(
      "select",
      { class: "ae-style", "data-tip": t("autoEdit.style"), "aria-label": t("autoEdit.style") },
      ...(["auto", ...AUTO_EDIT_STYLES] as AutoEditStyle[]).map((id) => h("option", { value: id, title: t(`autoEdit.styleTip.${id}` as MessageKey), ...(s.options.style === id ? { selected: true } : {}) }, t(`autoEdit.style.${id}` as MessageKey))),
    );
    style.value = s.options.style;
    style.onchange = () => {
      const id = style.value as AutoEditStyle;
      s.options = { ...s.options, style: id };
      if (this.learning) this.learning.autoEdit.style = id;
      void api.setAutoEditPrefs({ style: id }).catch(() => undefined);
    };
    this.tune.replaceChildren(
      h("span", { class: "ae-tune-ico", "data-tip": t("autoEdit.creativity"), role: "img", "aria-label": t("autoEdit.creativity") }, inlineIcon("sparkle", 14)),
      h("div", { class: "seg ae-creativity" }, level(1), level(2), level(3), level(4)),
      style,
    );
  }

  /** The marks of the timeline's media, the empty state and whether "Edit" can be pressed. */
  private renderMedia(): void {
    const ctx = this.context();
    if (!ctx) return;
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
      // What cannot apply to this timeline goes as off (its mark stays remembered); a custom option that left is not sent.
      const ctx = this.context();
      const here = new Set(this.customChips().map((c) => c.id));
      const marked = { ...this.saved.options, custom: this.saved.options.custom.filter((c) => here.has(c.id)) };
      options = parseAutoEditOptions(ctx ? withoutInapplicable(marked, ctx) : marked);
    } catch (e) {
      return this.env.message(t("autoEdit.error", { message: (e as Error).message }), "error");
    }
    this.go.disabled = true;
    const text = this.request.value.trim();
    const before = this.run?.id;
    // The marks as they are sent, without waiting for the pause after the last click.
    const written = this.writeLast();
    if (await this.env.send(text, options, { shown: this.shownIds() })) {
      this.request.value = "";
      this.pending = this.run?.id === before;
      // The run's event may be here already; until it is, the card says it is starting.
      if (this.mode === "setup") this.show("run");
    } else this.renderMedia();
    await written;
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

function asCustom(c: CustomChip): AutoEditCustom {
  return { id: c.id, label: c.label, meaning: c.meaning };
}
