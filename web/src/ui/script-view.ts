/**
 * ScriptView: the read-only text of a script doc (docs/TEXT-JOURNEY.md, 6.5), used by
 * the journey screens (Automatic, Passages, Transcribing, Finding cuts, Review).
 * Marks (struck, dotted, wavy, pick, dim, reading), word clicks, mark clicks and
 * drag ranges; lazy paragraphs so 10 000 words stay fast. The editor keeps its own
 * renderer (text-screen.ts).
 *
 * Scaffold: the signatures are final; the class throws until it is built.
 */
import type { ScriptDoc } from "../../../src/core/script.js";

export type MarkLook = "struck" | "dotted" | "wavy" | "pick" | "dim" | "reading";
export interface ScriptViewOptions {
  doc: ScriptDoc;
  marks?: Map<string, { look: MarkLook; color?: string; id?: string }>; // by token key
  times?: boolean; // time of each paragraph in the margin (default true)
  fileHeaders?: boolean; // file name above its first paragraph (default true)
  onWord?(key: string, ev: MouseEvent): void; // plain click
  onMark?(id: string, anchor: HTMLElement): void; // click on a marked stretch (S2c popover)
  onRange?(keys: string[]): void; // click-and-drag selection (S1b)
}
export class ScriptView {
  constructor(host: HTMLElement, o: ScriptViewOptions) {
    void host;
    void o;
    throw new Error("not implemented: ScriptView");
  }
  /** Repaints only what changed. */
  update(o: Partial<ScriptViewOptions>): void {
    void o;
    throw new Error("not implemented: ScriptView.update");
  }
  /** Highlights the word being played. */
  setPlayhead(tokenKey: string | null): void {
    void tokenKey;
    throw new Error("not implemented: ScriptView.setPlayhead");
  }
  /** Scrolls it into view. */
  reveal(tokenKey: string): void {
    void tokenKey;
    throw new Error("not implemented: ScriptView.reveal");
  }
  destroy(): void {
    throw new Error("not implemented: ScriptView.destroy");
  }
}
