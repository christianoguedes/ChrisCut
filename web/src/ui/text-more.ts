/**
 * The editor's "More actions" panel and Highlights (docs/TEXT-JOURNEY.md, E3): four
 * groups of items, each opening one step alone ("Back to the text"), and the
 * highlights for short videos.
 *
 * Scaffold: a first cut of the API (the editor package owns both this file and
 * text-screen.ts, its only user, and may reshape it); it throws until it is built.
 */
import type { TextCtx } from "./text-mode.js";

export class TextMore {
  constructor(host: HTMLElement, ctx: TextCtx) {
    void host;
    void ctx;
    throw new Error("not implemented: TextMore");
  }
  /** Opens the panel under the editor's toolbar. */
  open(): void {
    throw new Error("not implemented: TextMore.open");
  }
  /** Opens the Highlights. */
  highlights(): void {
    throw new Error("not implemented: TextMore.highlights");
  }
  close(): void {
    throw new Error("not implemented: TextMore.close");
  }
}
