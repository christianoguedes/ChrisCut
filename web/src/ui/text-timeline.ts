/**
 * The compact timeline at the bottom of Text mode (docs/TEXT-JOURNEY.md, 3.9): play
 * and all-tracks buttons, the time, and the rows suggestions / clips / words /
 * speech / captions, the whole duration always fitting the width, with the playhead,
 * the text's selection and the scan dimming of the AI steps.
 *
 * Scaffold: the signatures are final (the shell, web/src/ui/text-mode.ts, builds it
 * inside a `try`); the class throws until it is built.
 */
import type { JourneyState } from "../../../src/core/text-journey.js";
import type { ScriptDoc, ScriptSources } from "../../../src/core/script.js";
import type { EditorStore } from "../state/store.js";

export type TextTimelineRow = "suggestions" | "clips" | "words" | "speech" | "captions";

/** What the shell gives the compact timeline. */
export interface TextTimelineEnv {
  time(): number;
  seek(t: number): void;
  /** Play / pause (Space). */
  toggle(): void;
  /** Swaps the compact rows for the full timeline (all tracks) and back. */
  fullTimeline: { show(on: boolean): void };
  /** The data the rows draw, kept by the shell: the script doc of the project now, the cached transcripts, the journey (pending cuts in `review`, the Sources draft in `sources`). */
  doc(): ScriptDoc;
  scripts(): ScriptSources;
  journey(): JourneyState;
}

export class TextTimeline {
  constructor(host: HTMLElement, store: EditorStore, env: TextTimelineEnv) {
    void host;
    void store;
    void env;
    throw new Error("not implemented: TextTimeline");
  }
  setRows(rows: TextTimelineRow[]): void {
    void rows;
    throw new Error("not implemented: TextTimeline.setRows");
  }
  /** While the AI or the transcription works: how far it got (0..1), the rest dimmed; null = none. */
  setScan(fraction: number | null): void {
    void fraction;
    throw new Error("not implemented: TextTimeline.setScan");
  }
  /** The text's selection, in timeline seconds. */
  setSelection(a: number, b: number): void {
    void a;
    void b;
    throw new Error("not implemented: TextTimeline.setSelection");
  }
  clearSelection(): void {
    throw new Error("not implemented: TextTimeline.clearSelection");
  }
  setTime(t: number): void {
    void t;
    throw new Error("not implemented: TextTimeline.setTime");
  }
  render(): void {
    throw new Error("not implemented: TextTimeline.render");
  }
}
