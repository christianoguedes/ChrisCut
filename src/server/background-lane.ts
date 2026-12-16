/**
 * The background lane: work the app does on its own (the footage index, the
 * automatic visual log), one task at a time, that always gives way.
 *
 * Rules (docs/PLAN-SEMANTIC-SEARCH.md, 7.6): what the person asked for runs
 * first (proxies, renders, transcriptions: `busy`), a computer on battery is
 * left alone (`onBattery`), and the person can pause everything. A task is
 * cooperative: it calls `await ctx.turn()` between units of work (a batch of
 * frames, one contact sheet…), which waits while the lane must hold, so
 * nothing is killed half way and nothing is redone.
 */
export type LaneHold = "user" | "battery" | "busy";

export interface LaneTaskContext {
  signal: AbortSignal;
  /** Waits until the lane may work; throws when the task was canceled. */
  turn(): Promise<void>;
  progress(fraction: number): void;
}

export interface LaneState {
  /** Why the lane holds now (null: free to work). */
  hold: LaneHold | null;
  /** Paused by the person. */
  paused: boolean;
  running: { key: string; kind: string; label: string; progress: number } | null;
  queued: number;
}

export interface LaneOptions {
  /** The person's own work is running or waiting (the main job queue). */
  busy?: () => boolean;
  /** The computer runs on battery (desktop app; false when unknown). */
  onBattery?: () => boolean;
  /** Work on battery too (a user setting). */
  allowBattery?: () => boolean;
  /** The lane's state changed (queue, hold, progress): the snapshot should go out. */
  changed?: () => void;
  /** How often a held task looks again (ms). */
  pollMs?: number;
}

interface Entry {
  key: string;
  kind: string;
  label: string;
  task: (ctx: LaneTaskContext) => Promise<unknown>;
  ctl: AbortController;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  progress: number;
}

export class LaneCanceled extends Error {
  constructor() {
    super("canceled");
  }
}

export class BackgroundLane {
  private pending: Entry[] = [];
  private current: Entry | null = null;
  private paused = false;
  private lastHold: LaneHold | null = null;
  private lastEmit = 0;

  constructor(private readonly o: LaneOptions = {}) {}

  /**
   * Queues a task; a task with the same key already queued or running is returned as it is.
   * `front`: before everything else that waits (the person asked for this one now).
   */
  add<T>(key: string, kind: string, label: string, task: (ctx: LaneTaskContext) => Promise<T>, o: { front?: boolean } = {}): Promise<T> {
    const same = this.current?.key === key ? this.current : this.pending.find((e) => e.key === key);
    if (same) {
      const at = o.front ? this.pending.indexOf(same) : -1;
      if (at > 0) this.pending.unshift(...this.pending.splice(at, 1));
      return (same as Entry & { promise: Promise<T> }).promise;
    }
    const ctl = new AbortController();
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<unknown>((res, rej) => ((resolve = res), (reject = rej)));
    promise.catch(() => {});
    const entry = Object.assign({ key, kind, label, task: task as Entry["task"], ctl, resolve, reject, progress: 0 }, { promise });
    if (o.front) this.pending.unshift(entry);
    else this.pending.push(entry);
    this.changed();
    void this.pump();
    return promise as Promise<T>;
  }

  has(key: string): boolean {
    return this.current?.key === key || this.pending.some((e) => e.key === key);
  }

  /** Drops a queued task or stops the running one at its next turn. */
  cancel(key: string): boolean {
    const i = this.pending.findIndex((e) => e.key === key);
    if (i >= 0) {
      const [e] = this.pending.splice(i, 1);
      e.reject(new LaneCanceled());
      this.changed();
      return true;
    }
    if (this.current?.key === key) {
      this.current.ctl.abort();
      return true;
    }
    return false;
  }

  /** Cancels everything (closing a project). */
  clear(): void {
    for (const e of this.pending.splice(0)) e.reject(new LaneCanceled());
    this.current?.ctl.abort();
    this.changed();
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.changed();
  }

  hold(): LaneHold | null {
    if (this.paused) return "user";
    if (this.o.onBattery?.() && !this.o.allowBattery?.()) return "battery";
    if (this.o.busy?.()) return "busy";
    return null;
  }

  state(): LaneState {
    const c = this.current;
    return {
      hold: c || this.pending.length ? this.hold() : this.paused ? "user" : null,
      paused: this.paused,
      running: c ? { key: c.key, kind: c.kind, label: c.label, progress: c.progress } : null,
      queued: this.pending.length,
    };
  }

  private changed(): void {
    this.o.changed?.();
  }

  private async turn(e: Entry): Promise<void> {
    for (;;) {
      if (e.ctl.signal.aborted) throw new LaneCanceled();
      const hold = this.hold();
      if (hold !== this.lastHold) {
        this.lastHold = hold;
        this.changed();
      }
      if (!hold) return;
      await new Promise((r) => setTimeout(r, this.o.pollMs ?? 500));
    }
  }

  private async pump(): Promise<void> {
    if (this.current) return;
    const e = this.pending.shift();
    if (!e) return;
    this.current = e;
    this.changed();
    try {
      await this.turn(e);
      const result = await e.task({
        signal: e.ctl.signal,
        turn: () => this.turn(e),
        progress: (f) => {
          e.progress = Math.max(0, Math.min(1, f));
          const now = Date.now();
          if (now - this.lastEmit > 400 || f >= 1) {
            this.lastEmit = now;
            this.changed();
          }
        },
      });
      e.resolve(result);
    } catch (err) {
      e.reject(e.ctl.signal.aborted ? new LaneCanceled() : err);
    } finally {
      this.current = null;
      this.changed();
      void this.pump();
    }
  }
}
