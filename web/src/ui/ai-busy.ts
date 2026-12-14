/**
 * The loading patterns of everything that depends on the AI or takes time
 * (docs/TEXT-JOURNEY.md, section 4): busy button, busy card with stages, skeleton
 * cards, row by row, top chip, and the slow / failed variants. Each says what is
 * being done, for how long (elapsed m:ss, a percentage when known) and has a Cancel.
 *
 * Scaffold: these option and handle types are a first cut the loading-components
 * package may refine (nothing uses them yet); the functions throw until it is built.
 * `topJobs` draws its chips in the top bar's `#topJobs` (left of the Assistant button).
 */

/** A button or link of a loading pattern ("Go on without waiting", "Try again", "Go on and cut by hand"). */
export interface BusyAction {
  label: string;
  icon?: string;
  act?: string;
  onClick(): void;
}

/** Pattern 6, failed: the reason in plain words, Try again and a way forward without the AI. */
export interface BusyFailure {
  reason: string;
  retry?(): void;
  forward?: BusyAction;
}

// ---------- 1. busy button

export interface BusyButtonOptions {
  /** "Looking for passages…" */
  label: string;
  /** Usual time (s): past twice this, the slow variant. */
  usual?: number;
  onCancel(): void;
}
export interface BusyButton {
  /** Done: check + the result ("3 passages marked") for 6 s, with Undo when given. */
  done(result: string, o?: { onUndo?(): void }): void;
  fail(f: BusyFailure): void;
  /** Back to the plain button at once. */
  reset(): void;
}
export function busyButton(button: HTMLButtonElement, o: BusyButtonOptions): BusyButton {
  void button;
  void o;
  throw new Error("not implemented: busyButton");
}

// ---------- 2. busy card with stages

export interface BusyStage {
  id: string;
  label: string;
  state: "done" | "running" | "waiting" | "failed";
  /** Running: what it does now ("reading take-02.mp4"); done: the count. */
  detail?: string;
  count?: string;
}
export interface BusyCardOptions {
  title: string;
  stages?: BusyStage[];
  /** 0..1, or null when unknown. */
  progress?: number | null;
  /** Usual time (s), shown as "usually under 1 min"; past twice this, the slow variant. */
  usual?: number;
  /** Extra actions next to Cancel ("Go on without waiting"). */
  actions?: BusyAction[];
  onCancel(): void;
}
export interface BusyCard {
  el: HTMLElement;
  update(o: Partial<BusyCardOptions>): void;
  fail(f: BusyFailure): void;
  destroy(): void;
}
export function busyCard(o: BusyCardOptions): BusyCard {
  void o;
  throw new Error("not implemented: busyCard");
}

// ---------- 3. skeleton cards

export interface SkeletonCards {
  el: HTMLElement;
  fail(f: BusyFailure): void;
  destroy(): void;
}
export function skeletonCards(n: number, o: { label: string; usual?: number; onCancel(): void }): SkeletonCards {
  void n;
  void o;
  throw new Error("not implemented: skeletonCards");
}

// ---------- 4. row by row

export interface RowBusy {
  done(result?: Node | string): void;
  fail(reason: string): void;
}
/** One row of a list being filled by the AI: a spinner until it is ready. */
export function rowBusy(row: HTMLElement): RowBusy {
  void row;
  throw new Error("not implemented: rowBusy");
}
/** The header line of a row-by-row list: "12 of 41" and a Cancel. */
export function rowsHeader(o: { total: number; onCancel(): void }): { el: HTMLElement; update(done: number): void; destroy(): void } {
  void o;
  throw new Error("not implemented: rowsHeader");
}

// ---------- 5. top chip

export interface TopJob {
  id: string;
  /** "Cuts" */
  label: string;
  /** 0..1, or null when unknown. */
  progress?: number | null;
  /** A click goes to the screen of that job. */
  onOpen?(): void;
  onCancel(): void;
}
export const topJobs = {
  add(job: TopJob): void {
    void job;
    throw new Error("not implemented: topJobs.add");
  },
  update(id: string, patch: Partial<Omit<TopJob, "id">>): void {
    void id;
    void patch;
    throw new Error("not implemented: topJobs.update");
  },
  /** Done: a check for 6 s; with `error`, the failed look. */
  done(id: string, o?: { error?: string }): void {
    void id;
    void o;
    throw new Error("not implemented: topJobs.done");
  },
};
