/** The contracts between the journey's shell (journey-mode.ts) and its screens (docs/AI-JOURNEY.md 6.1). */
import type { JourneyDraft, JourneyScreenId } from "../../../../src/core/journey-draft.js";
import type { JourneyStart, StepId, Stretch } from "../../../../src/core/journey.js";
import type { JourneyBuild } from "../../api.js";
import type { ScriptDoc, ScriptSources } from "../../../../src/core/script.js";
import type { SourceInfo } from "../../../../src/core/timeline.js";
import type { ServerEvent } from "../../../../src/server/types.js";
import type { Project, SubtitleStyle } from "../../../../src/schema/project.js";
import type { EditorStore } from "../../state/store.js";
import type { TextPlayback } from "../text-mode.js";

export interface JourneyFooter {
  back?: { label: string; onClick(): void } | null;
  remove?: { label: string; tip: string; onClick(): void };
  count?: string;
  next: { label: string; onClick(): void; busy?: boolean; disabled?: boolean; tip?: string; build?: boolean; act?: string; icon?: string };
  extra?: HTMLElement;
}

export type SettingsSection = "assistentes" | "transcricao" | "memorias" | "desempenho";

export interface JourneyCtx {
  store: EditorStore;
  draft(): JourneyDraft;
  /** Replaces the draft (one history entry), saves it, repaints the trail and the footer. `key`: a control that changes often (typing, dragging) joins its entries for 800 ms. */
  update(fn: (d: JourneyDraft) => JourneyDraft, key?: string): void;
  go(screen: JourneyScreenId): void;
  next(): void;
  back(): void;
  setFooter(f: JourneyFooter | null): void;
  scripts(): ScriptSources;
  /** Loads the transcripts (and envelopes) of the project's files; resolves when they are in. */
  loadScripts(): Promise<void>;
  sources(): Map<string, SourceInfo>;
  /** The Text step's doc (the material as placed, before this step's cuts). */
  doc(): ScriptDoc;
  /** What the preview shows before the build: the draft's project. */
  project(): Project;
  playback: TextPlayback;
  message(text: string, kind?: "error" | "warn" | "info"): void;
  onEvent(fn: (ev: ServerEvent) => void): () => void;
  start(): JourneyStart | null;
  /** Fetches GET /api/journey/start again (after a memory or a habit was forgotten). */
  refreshStart(): Promise<void>;
  openSettings(section: SettingsSection): void;
  canAsk(): boolean;
  /** Moves the preview (stage and transport) into `host`; `captions` makes the captions on the fly (Captions screen). */
  /** `onCaption`: the caption moved or resized on the preview (one change at the end of the drag); without it the preview is only looked at. */
  showPreview(host: HTMLElement, o?: { captions?: boolean; onCaption?(patch: Partial<SubtitleStyle>): void }): void;
  /** Builds the edit (S9). */
  build(): Promise<void>;
  /** The selected clips when the journey opened. */
  selection(): string[];
  /** The timeline's marks (I / O). */
  marks(): { in?: number; out?: number };
  leave(how: "keep" | "discard" | "timeline"): void;
  /** Marks elements as just changed (6.5): a soft green outline for 2.5 s. */
  flash(els: Iterable<Element | null | undefined>): void;
  chat: {
    newConversation(): Promise<boolean>;
    /** Sends in the open conversation; throws the server's refusal (409 busy/stale, 400). */
    send(text: string, o: { journey?: JourneyBuild; refine?: string }): Promise<{ run?: string }>;
    stop(): Promise<void>;
    busy(): boolean;
  };
  /** The older stretch reviewed read-only (18.2), or null. */
  stretch(): Stretch | null;
  addStep(id: StepId): void;
  removeStep(id: StepId): void;
  setAssistant(on: boolean): void;
  /** The step has the assistant at the bottom of the side column (17.3), small; its box asks `where`. */
  talk(o: { where: { step?: string }; placeholder: string }): void;
  /** After the build: back to a step (18.1), keeping a copy to put back; `beat` opens that line. */
  reopen(screen: JourneyScreenId, beat?: string): void;
  /** The line to open on mount (set by `reopen`), once. */
  takeFocus(): string | null;
  /** Leaves the journey for the Text editor (Captions tab). */
  openText(params: Record<string, unknown>): void;
  /** "Edit the text" (11.5): the Text editor with this step's cuts as its proposals; back here after. */
  editText(): Promise<void>;
  /** "Redo this stretch" (18.2): a new journey on the stretch's range and files with its request. */
  redoStretch(s: Stretch): void;
}

export interface JourneyScreenModule {
  id: JourneyScreenId;
  mount(host: { main: HTMLElement; side: HTMLElement }, ctx: JourneyCtx): () => void;
}
