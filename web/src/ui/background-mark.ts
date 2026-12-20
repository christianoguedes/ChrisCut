/**
 * The one activity mark for the work the app does on its own (the background
 * lane: the footage index, the automatic visual log), in the top bar on the right, next to
 * the preview copies mark (away from "Saved"). It is there only while the lane has work or is paused:
 *
 *  - working: a spinner with the progress of the file being done;
 *  - holding: a pause mark;
 *  - its tooltip says what is running (the kind of work and the file), how
 *    many more wait and why it holds (paused by the person, on battery, or
 *    waiting for the person's own tasks to finish);
 *  - a click pauses or resumes it (POST /api/background).
 *
 * The lane's state comes with the `background` events; how many files still
 * wait for their index comes with the footage state (the `footage` events and
 * the project snapshot), since the index keeps only one file in the lane.
 */
import "../styles/footage.css";
import type { BackgroundState, FootageFileStatus, ServerEvent } from "../../../src/server/types.js";
import { t, tn } from "../../../src/i18n/index.js";
import { api } from "../api.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";

export class BackgroundMark {
  private readonly ico = h("span", { class: "bgw-ico" });
  private readonly pct = h("span", { class: "bgw-n", hidden: true });
  readonly el = h("button", { type: "button", class: "bgw", "data-act": "background", hidden: true }, this.ico, this.pct);
  private state: BackgroundState | null = null;
  private files: Record<string, FootageFileStatus> = {};
  private drawn = "";

  constructor(private readonly o: { message(text: string, kind?: "error" | "warn" | "info"): void }) {
    this.el.onclick = () => void this.toggle();
  }

  /** Reads the lane and the index's state (at start, and when the connection comes back). */
  async load(): Promise<void> {
    const [state, footage] = await Promise.all([api.background().catch(() => null), api.footage().catch(() => null)]);
    if (state) this.state = state;
    if (footage) this.files = footage.files;
    this.render();
  }

  onEvent(ev: ServerEvent): void {
    if (ev.type === "background") this.state = ev.state;
    else if (ev.type === "footage") this.files = ev.state.files;
    else if (ev.type === "project") this.files = ev.snapshot.footage ?? {};
    else return;
    this.render();
  }

  private async toggle(): Promise<void> {
    if (!this.state) return;
    try {
      this.state = await api.setBackground(!this.state.paused);
    } catch (e) {
      this.o.message((e as Error).message, "error");
    }
    this.render();
  }

  private render(): void {
    const s = this.state;
    const run = s?.running ?? null;
    // Files that wait for their index are not in the lane yet (it holds one at a time); the one the lane
    // has taken but not started still counts as waiting there, and is not counted twice.
    const files = Object.values(this.files);
    const taken = run?.kind === "footage" && !files.some((f) => f.state === "running") ? 1 : 0;
    const waiting = s ? s.queued + Math.max(0, files.filter((f) => f.state === "queued").length - taken) : 0;
    const on = !!s && (!!run || waiting > 0 || !!s.hold);
    this.el.hidden = !on;
    if (!s || !on) {
      this.drawn = "";
      return;
    }
    const pct = Math.round((run?.progress ?? 0) * 100);
    const lines = [t("footageUi.bgTitle")];
    if (run) lines.push(run.kind === "footage" ? t("footageUi.bgFootage", { label: run.label, pct }) : run.kind === "visual-log" ? t("footageUi.bgVisualLog", { label: run.label, pct }) : run.kind === "meaning" ? t("meaning.bg", { label: run.label, pct }) : run.kind === "screen-text" ? t("screenText.bg", { label: run.label, pct }) : t("footageUi.bgOther", { label: run.label, pct }));
    if (waiting > 0) lines.push(tn("footageUi.bgWaiting", waiting));
    if (s.hold) lines.push(s.hold === "user" ? t("footageUi.bgHoldUser") : s.hold === "battery" ? t("footageUi.bgHoldBattery") : t("footageUi.bgHoldBusy"));
    lines.push(s.paused ? t("footageUi.bgResume") : t("footageUi.bgPause"));
    const tip = lines.join("\n");
    const mode = s.hold ? "held" : "working";
    const text = !s.hold && run ? `${pct}%` : "";
    this.el.dataset.tip = tip;
    this.el.dataset.state = mode;
    this.el.dataset.hold = s.hold ?? "";
    this.el.setAttribute("aria-label", tip);
    this.el.setAttribute("aria-pressed", String(s.paused));
    // The icon is drawn again only when it changes: the spinner keeps turning between progress events.
    if (mode !== this.drawn) {
      this.drawn = mode;
      this.ico.innerHTML = icon(s.hold ? "pause" : "refresh", 13);
    }
    this.pct.textContent = text;
    this.pct.hidden = !text;
  }
}
