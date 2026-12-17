/**
 * After "Who speaks" (src/server/reframe.ts): the pieces whose person was not
 * clear go to the assistant, in the conversation that is open, as one message
 * with the `speakerCheck` option (the server writes the `<speaker-check>`
 * block, src/server/reframe-chat.ts). When no assistant can take a message
 * now (none signed in, or a turn running) nothing is sent: the "?" marks stay
 * on the timeline and a toast offers to show the first one.
 *
 * While the assistant's turn runs, the pieces it was given show a spinner on
 * the timeline (`checkingClip`). A job the assistant started itself
 * (`result.by === "assistant"`) is never sent back to it.
 */
import { SPEAKER_CHECK_MAX } from "../../../src/core/reframe-speaker.js";
import { t, tn } from "../../../src/i18n/index.js";
import type { JobSummary, ReframeSpeakerResult } from "../../../src/server/types.js";
import type { EditorStore } from "../state/store.js";
import { h } from "./dom.js";

export interface ReframeCheckEnv {
  store: EditorStore;
  chat: {
    /** An assistant is signed in and no turn runs. */
    readonly ready: boolean;
    sendMessage(text: string, o: { speakerCheck: { clips: string[] } }): Promise<boolean>;
  };
  /** Shows the assistant (its panel or column). */
  openChat(): void;
  message(text: string, kind: "error" | "warn" | "info", action?: HTMLElement): void;
  /** The timeline draws the marks again. */
  redraw(): void;
}

const checking = new Set<string>();

/** The assistant is checking who speaks in this piece (its turn runs). */
export function checkingClip(clipId: string): boolean {
  return checking.has(clipId);
}

export class ReframeCheck {
  private done = new Set<string>();
  constructor(private env: ReframeCheckEnv) {}

  /** A job event: a "Who speaks" job that just ended selects its first piece and sends the unclear ones. */
  onJob(job: JobSummary): void {
    if (job.type !== "reframe" || job.status !== "done" || this.done.has(job.id)) return;
    const res = job.result as Partial<ReframeSpeakerResult> | undefined;
    if (!res || !Array.isArray(res.pieces)) return;
    this.done.add(job.id);
    if (res.by === "assistant") return;
    const { store } = this.env;
    const first = res.pieces.find((id) => store.project.clips.some((c) => c.id === id));
    if (first) store.select({ kind: "clip", id: first });
    const unsure = (res.unsure ?? []).filter((id) => store.project.clips.some((c) => c.id === id && c.reframe?.unsure));
    if (unsure.length) void this.ask(unsure);
  }

  /** The assistant's turn ended: no piece is being checked any more. */
  onBusy(busy: boolean): void {
    if (busy || !checking.size) return;
    checking.clear();
    this.env.redraw();
  }

  private async ask(unsure: string[]): Promise<void> {
    const clips = unsure.slice(0, SPEAKER_CHECK_MAX);
    if (this.env.chat.ready) {
      this.env.openChat();
      if (await this.env.chat.sendMessage(t("reframe.checkAsk"), { speakerCheck: { clips } })) {
        for (const id of clips) checking.add(id);
        this.env.redraw();
        return;
      }
    }
    const show = h("button", { type: "button", class: "btn sm", "data-act": "reframe-unsure-show" }, t("reframe.unsureShow"));
    show.onclick = () => {
      const id = unsure.find((x) => this.env.store.project.clips.some((c) => c.id === x));
      if (id) this.env.store.select({ kind: "clip", id });
    };
    this.env.message(tn("reframe.unsureToast", unsure.length), "warn", show);
  }
}
