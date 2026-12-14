/**
 * Text mode: the full-screen workspace next to the Timeline mode (docs/TEXT-JOURNEY.md,
 * sections 3 and 6.6). The shell owns the layout (content, preview and assistant
 * columns), the step bar, the footer, the assistant's chips and the compact
 * timeline; every screen is a module that registers itself here and draws only
 * inside the content column. Screens never touch web/src/main.ts.
 */
import type { JourneyState, StepSuggestion, TextScreenId } from "../../../src/core/text-journey.js";
import type { ScriptDoc, ScriptSources } from "../../../src/core/script.js";
import type { ServerEvent } from "../../../src/server/types.js";
import type { EditorStore } from "../state/store.js";
import type { TextTimelineRow } from "./text-timeline.js";

export type { TextScreenId } from "../../../src/core/text-journey.js";

export interface FooterSpec {
  back?: { label: string; onClick(): void };
  secondary?: { label: string; icon?: string; onClick(): void };
  next: { step: string; what?: string; onClick(): void; busy?: boolean; disabled?: boolean; tip?: string };
}

/** The preview's playback, for screens that play from a word or listen to a passage. */
export interface TextPlayback {
  time(): number;
  seek(t: number): void;
  play(): void;
  pause(): void;
  toggle(): void;
  playing(): boolean;
  /** Called on every playhead move while the screen is mounted; returns the unsubscribe. */
  onTime(fn: (t: number) => void): () => void;
}

/** A second tab of the assistant column (E1.5 "Suggestions · N"), drawn by the screen. */
export interface SidePanel {
  label: string;
  count?: number;
  /** Draws the tab's content in `host`; returns its cleanup. */
  mount(host: HTMLElement): () => void;
}

export interface TextCtx {
  store: EditorStore;
  journey: JourneyState; // 6.3, mutable
  scripts(): ScriptSources; // cached bundles, kept fresh by the "transcript" events
  doc(): ScriptDoc; // buildScript of the current project
  go(screen: TextScreenId, params?: Record<string, unknown>): void;
  finish(): void; // leave Text mode (E4)
  message(text: string, kind?: "error" | "warn" | "info"): void;
  setStep(step: 1 | 2 | 3 | null, note?: string): void; // step bar; null hides it
  setFooter(f: FooterSpec | null): void;
  setChips(fixed: { title: string; prompt: string }[], step?: StepSuggestion["step"]): void; // AI ones are added by the shell
  timeline: { setRows(rows: TextTimelineRow[]): void; setScan(fraction: number | null): void; setSelection(a: number, b: number): void; clearSelection(): void };
  onEvent(fn: (e: ServerEvent) => void): () => void; // server events while mounted
  // ---- beyond the 6.6 contract (needed by the screens; see docs/text-journey/handoff/P1.md)
  /** The preview's playback (the column at the side). */
  playback: TextPlayback;
  /** The editor's toolbars, in the row under the top bar where the journey's step bar goes; null clears it. */
  setToolbar(el: HTMLElement | null): void;
  /** The assistant column's second tab (E1, E2); null removes it. */
  setSidePanel(p: SidePanel | null): void;
}
export interface TextScreenModule {
  id: TextScreenId;
  mount(host: HTMLElement, ctx: TextCtx, params?: Record<string, unknown>): () => void; // returns unmount
}

const screens = new Map<TextScreenId, TextScreenModule>();

export function registerTextScreen(m: TextScreenModule): void {
  screens.set(m.id, m);
}

/** The registered module of a screen; one that is not registered falls back to the editor. */
export function textScreen(id: TextScreenId): TextScreenModule | undefined {
  return screens.get(id) ?? screens.get("editor");
}
