/**
 * The editor's Captions tab (docs/TEXT-JOURNEY.md, E2): one row per caption as it
 * will appear, its line row (split, join, next long line, key words, translate) and
 * text fixes that never cut the video. Mounted by the editor (text-screen.ts) under
 * its Captions tab.
 *
 * Scaffold: the signatures are final; the class throws until it is built.
 */
import type { EditorStore } from "../state/store.js";
import type { TextCtx } from "./text-mode.js";

/** What the Captions tab gets: the shell's context of the editor screen (playback, scripts, doc, message, timeline, events). */
export type CaptionLinesEnv = TextCtx;

export class CaptionLines {
  constructor(host: HTMLElement, store: EditorStore, env: CaptionLinesEnv) {
    void host;
    void store;
    void env;
    throw new Error("not implemented: CaptionLines");
  }
  /** The line row (split, join, next long line, key words, translate), placed by the editor. */
  toolbar(): HTMLElement {
    throw new Error("not implemented: CaptionLines.toolbar");
  }
  /** Shows the list, optionally with a caption selected (by its index in `subtitles.items`). */
  show(at?: { index?: number }): void {
    void at;
    throw new Error("not implemented: CaptionLines.show");
  }
  hide(): void {
    throw new Error("not implemented: CaptionLines.hide");
  }
}
