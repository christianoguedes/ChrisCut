/** A small in-memory job queue (proxies, renders…) with progress events and lanes (see LANE_OF). */
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";

/** The `code` of an error that has one (ProjectTooNewError: "project_too_new"). */
function errorCodeOf(e: unknown): { errorCode?: string } {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === "string" ? { errorCode: code } : {};
}

export type JobStatus = "queued" | "running" | "done" | "error" | "canceled";

export interface Job {
  id: string;
  type: "proxy" | "render" | "transcribe" | "export" | "drive" | "voice" | "speech" | "cutout";
  label: string;
  status: JobStatus;
  progress: number;
  stage?: string;
  result?: unknown;
  error?: string;
  /** A machine-readable reason, when the error has one (e.g. "project_too_new"). */
  errorCode?: string;
  createdAt: number;
  finishedAt?: number;
  /** Asset the job works on (transcribe jobs). */
  assetId?: string;
  /** Background work the editor already shows elsewhere (an animation's render when idle: on its clip): no notice unless it fails. */
  quiet?: boolean;
}

type Task = (ctx: { progress: (f: number, stage?: string) => void; signal: AbortSignal }) => Promise<unknown>;

/**
 * Lanes: jobs of one lane never wait for jobs of another, so work the person
 * asked for (a render, a transcription, "Improve voice"…) starts at once even
 * while a long list of background work is queued.
 *
 * - "main": everything not listed below (`concurrency` at a time).
 * - "background": preview copies (proxies), one at a time.
 * - "speech": the quiet voice detection of the ducking, one at a time.
 * - any other name a caller gives (`lane`): one at a time unless the queue was
 *   created with another limit (e.g. "local": transcription on this computer).
 */
const LANE_OF: Partial<Record<Job["type"], string>> = { proxy: "background", speech: "speech" };

export interface JobOptions {
  assetId?: string;
  quiet?: boolean;
  /** The lane it waits in (default: by type, see LANE_OF). */
  lane?: string;
  /**
   * Order inside the lane: the waiting job with the lowest rank starts first
   * (ties: the oldest). Asked again each time a slot frees, so it can follow
   * what the person is doing (the playhead). Default 0.
   */
  rank?: () => number;
}

/** Finished jobs kept for /api/jobs (results, errors): the newest of each kind. */
const KEEP_DONE = 200;
const KEEP_DONE_QUIET = 50;

interface Pending {
  job: Job;
  task: Task;
  lane: string;
  rank?: () => number;
}

export class JobQueue extends EventEmitter {
  private jobs = new Map<string, Job>();
  private pending: Pending[] = [];
  private controllers = new Map<string, AbortController>();
  private running = new Map<string, number>();
  /** Queued or running, so "is anything of this type going on" never looks at finished jobs. */
  private open = new Set<Job>();
  /** Lanes whose next start is being held until the batch of ranked jobs being added is complete. */
  private ranking = new Set<string>();
  /** Finished, oldest first: background ones (proxies, quiet jobs) and the ones the person asked for. */
  private doneQuiet: Job[] = [];
  private done: Job[] = [];

  constructor(
    private readonly concurrency = 2,
    private readonly lanes: Record<string, number> = {},
  ) {
    super();
  }

  list(): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  /** Is a job of one of these types queued or running? */
  active(...types: Job["type"][]): boolean {
    for (const j of this.open) if (types.includes(j.type)) return true;
    return false;
  }

  add(type: Job["type"], label: string, task: Task, extra: JobOptions = {}): Job {
    const { lane = LANE_OF[type] ?? "main", rank, ...fields } = extra;
    const job: Job = { id: randomUUID(), type, label, status: "queued", progress: 0, createdAt: Date.now(), ...fields };
    this.jobs.set(job.id, job);
    this.open.add(job);
    this.pending.push({ job, task, lane, rank });
    this.emit("job", job);
    if (this.ranking.has(lane)) return job;
    if (!rank) this.pump(lane);
    else {
      // Ranked jobs come in batches (every file of a project at once): the first to start is chosen
      // once the batch is in, not the first one added.
      this.ranking.add(lane);
      queueMicrotask(() => {
        this.ranking.delete(lane);
        this.pump(lane);
      });
    }
    return job;
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (job.status === "queued") {
      this.pending = this.pending.filter((p) => p.job.id !== id);
      this.finish(job, "canceled");
      return true;
    }
    this.controllers.get(id)?.abort();
    return job.status === "running";
  }

  private finish(job: Job, status: JobStatus, extra: Partial<Job> = {}): void {
    Object.assign(job, { status, finishedAt: Date.now() }, extra);
    this.open.delete(job);
    // Old finished jobs are dropped: a long session makes thousands (one per preview copy, per animation version…).
    const quiet = job.quiet || job.type === "proxy" || job.type === "speech";
    const kept = quiet ? this.doneQuiet : this.done;
    kept.push(job);
    while (kept.length > (quiet ? KEEP_DONE_QUIET : KEEP_DONE)) this.jobs.delete(kept.shift()!.id);
    this.emit("job", job);
  }

  private limit(lane: string): number {
    return lane === "main" ? this.concurrency : (this.lanes[lane] ?? 1);
  }

  /** The waiting job of a lane to start now, if it has a free slot: the lowest rank, then the oldest. */
  private next(lane: string): Pending | undefined {
    if ((this.running.get(lane) ?? 0) >= this.limit(lane)) return undefined;
    let best: Pending | undefined;
    let bestRank = 0;
    for (const p of this.pending) {
      if (p.lane !== lane) continue;
      const rank = p.rank?.() ?? 0;
      if (!best || rank < bestRank) {
        best = p;
        bestRank = rank;
      }
    }
    return best;
  }

  private pump(lane: string): void {
    for (let p = this.next(lane); p; p = this.next(lane)) {
      const { job, task } = p;
      this.pending.splice(this.pending.indexOf(p), 1);
      const ctl = new AbortController();
      this.controllers.set(job.id, ctl);
      this.running.set(lane, (this.running.get(lane) ?? 0) + 1);
      job.status = "running";
      this.emit("job", job);
      let lastEmit = 0;
      task({
        signal: ctl.signal,
        progress: (f, stage) => {
          job.progress = f;
          if (stage) job.stage = stage;
          const now = Date.now();
          if (now - lastEmit > 200 || f >= 1) {
            lastEmit = now;
            this.emit("job", job);
          }
        },
      })
        .then((result) => this.finish(job, "done", { progress: 1, result }))
        .catch((e: Error) =>
          this.finish(job, ctl.signal.aborted ? "canceled" : "error", ctl.signal.aborted ? {} : { error: e.message, ...errorCodeOf(e) }),
        )
        .finally(() => {
          this.running.set(lane, (this.running.get(lane) ?? 1) - 1);
          this.controllers.delete(job.id);
          this.pump(lane);
        });
    }
  }
}
