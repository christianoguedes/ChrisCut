/** A small in-memory job queue (proxies, renders) with progress events. */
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
  type: "proxy" | "render" | "transcribe" | "export" | "drive" | "voice" | "speech" | "cutout" | "reframe" | "visual-log" | "footage" | "narration" | "envelope" | "reverse";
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

export class JobQueue extends EventEmitter {
  private jobs = new Map<string, Job>();
  private pending: { job: Job; task: Task; background?: boolean }[] = [];
  private controllers = new Map<string, AbortController>();
  private running = 0;

  constructor(private readonly concurrency = 2) {
    super();
  }

  list(): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  /**
   * `background`: work the app queued on its own (the proxies of an import). While it waits,
   * anything the person asked for (a render, a transcription…) starts before it.
   */
  add(type: Job["type"], label: string, task: Task, { background, ...extra }: { assetId?: string; quiet?: boolean; background?: boolean } = {}): Job {
    const job: Job = { id: randomUUID(), type, label, status: "queued", progress: 0, createdAt: Date.now(), ...extra };
    this.jobs.set(job.id, job);
    this.pending.push({ job, task, background });
    this.emit("job", job);
    this.pump();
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
    this.emit("job", job);
  }

  private pump(): void {
    while (this.running < this.concurrency && this.pending.length) {
      const [{ job, task }] = this.pending.splice(Math.max(0, this.pending.findIndex((p) => !p.background)), 1);
      const ctl = new AbortController();
      this.controllers.set(job.id, ctl);
      this.running++;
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
          this.running--;
          this.controllers.delete(job.id);
          this.pump();
        });
    }
  }
}
