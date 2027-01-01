// Shape of the automation hook exposed by the UI (web/src/main.ts), for page.evaluate() in tests.
interface Window {
  chrisCut: {
    engine: {
      seek(t: number): void;
      play(): void;
      pause(): void;
      ready(timeoutMs?: number): Promise<void>;
      preferLive: boolean;
      /** Paused, the original takes the proxy's place a moment after the stop. */
      hqWhenPaused: boolean;
      waitForVideo: boolean;
      readonly liveSupported: boolean;
      readonly liveClips: string[];
      timeline: { clips: { clip: import("../src/schema/project.js").Clip }[] } | null;
      /** The playhead, in seconds. */
      readonly time: number;
      /** Clip shown without its colour for now. */
      plainColor: string | null;
      grades: {
        file(lut: string): { state: "loading" | "ready" | "error"; error?: string };
        /** What a clip's colour is drawn with at a time from its start: one table, or two and the second's share. */
        at(clip: import("../src/schema/project.js").Clip, local: number): { key: string; to?: { key: string }; mix?: number } | undefined;
      };
    };
    store: {
      project: import("../src/schema/project.js").Project;
      apply(p: import("../src/schema/project.js").Project): boolean;
      transient(p: import("../src/schema/project.js").Project): void;
      commit(): void;
      cancel(): void;
      readonly canUndo: boolean;
      readonly canRedo: boolean;
      /** Puts the undo steps away for the page that opens next in this tab (a reload by a change of language). */
      keepHistory(): void;
      select(sel: unknown): void;
      undo(): void;
      redo(): void;
      saveState: string;
      flush(): Promise<void>;
      setView(v: { in?: number; out?: number }): void;
      readonly view: { in?: number; out?: number };
    };
    sequence: {
      isOpen: boolean;
      state: { assetId: string | null; clipId: string | null; time: number; selection: unknown; hash: string };
      open(clipId: string): Promise<boolean>;
      close(): void;
      seek(t: number): void;
      play(): void;
      stopPlayback(): void;
      chatContext: import("../src/server/types.js").ChatSequenceContext | undefined;
      run(ops: import("../src/core/hf-edit.js").SequenceOp[], label: string): Promise<boolean>;
      code: { state: { visible: boolean; file: string | null; dirty: boolean; text: string }; show(file?: string): Promise<void>; hide(): void };
    };
    text: { text: string; isOpen: boolean; onJob(job: import("../src/server/types.js").JobSummary): void; makeCaptions(): void };
    /** Text mode's shell (web/src/ui/text-mode.ts). */
    textMode: { isOpen: boolean; screen: string | null; open(o?: { screen?: string; params?: Record<string, unknown> }): void; go(screen: string, params?: Record<string, unknown>): void; close(): void };
    journey: {
      isOpen: boolean;
      screen: string | null;
      open(o?: { newVideo?: boolean; stretch?: string }): Promise<void>;
      go(screen: string): void;
      hasDraft(): boolean;
      building(): boolean;
      undo(redo?: boolean): void;
      draft(): { newVideo: boolean; request: { text: string; scope: "video" | "stretch"; range?: { start: number; end: number }; rangeFrom?: "marks"; material: string[] }; plan?: { id: string } | null; build?: { run: string; state: string; basic?: boolean } | null; screen: string };
      leave(how: "keep" | "discard" | "timeline"): void;
    };
    /** The assistant panel docked in another screen (the Text screen) and back. */
    assistant: { enter(host: HTMLElement): void; leave(): void };
    seek(t: number): Promise<void>;
    state(): { time: number; duration: number; playing: boolean; rate: number; clips: number; saveState: string; selection: unknown };
    /** Auto reframe: opens the person-choice dialog of a clip. */
    reframe(clipId: string, initial?: Partial<import("../src/core/reframe.js").ReframeSettings>): void;
  };
}

interface Window {
  chrisDesktop?: { pickFolder(start?: string): Promise<string | null> };
}
