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
  type: "proxy" | "render" | "transcribe" | "export" | "drive" | "voice" | "speech" | "cutout" | "reframe" | "visual-log" | "footage" | "narration" | "envelope" | "reverse" | "multicam";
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
  /** Seconds left, by how fast the progress has moved lately; absent until that can be told. */
  left?: number;
}

/** How far back the pace is read: long enough to be steady, short enough to follow a slower stage. */
const LEFT_WINDOW_MS = 45_000;
/** Progress in rare steps: the pace of this many of them (one alone is too uneven). */
const LEFT_STEPS = 3;
/** A mark of the progress is read this long after it was made (see `pump`). */
const MARK_SETTLE_MS = 1000;
/** Nothing is said before the progress has been watched this long. */
const LEFT_AFTER_MS = 5_000;

/**
 * The seconds a job still takes, from the pace of its progress (`marks`: when, in ms, the
 * fraction done got to each value, oldest first; `now` is the last one's time or later):
 * the pace of the last `LEFT_WINDOW_MS`, or of the last `LEFT_STEPS` steps when the progress
 * comes in rare ones (a local transcription says where it is once per 30 seconds of sound).
 * Undefined while there is too little to go by.
 */
export function timeLeft(marks: { at: number; f: number }[], now: number): number | undefined {
  const last = marks[marks.length - 1];
  if (!last || marks.length < 2 || last.f >= 1) return undefined;
  if (now - marks[0]!.at < LEFT_AFTER_MS) return undefined;
  const inWindow = marks.findIndex((m) => last.at - m.at <= LEFT_WINDOW_MS);
  const from = marks[Math.min(inWindow, Math.max(0, marks.length - 1 - LEFT_STEPS))]!;
  const span = now - from.at;
  const done = last.f - from.f;
  if (span < LEFT_AFTER_MS || done <= 0) return undefined;
  const left = ((1 - last.f) / done) * span;
  return left > 24 * 3600_000 ? undefined : Math.max(1, Math.round(left / 1000));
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
      // The pace: when the progress got to each value (one mark a second at most), for `timeLeft`.
      // A mark is read a second after it was made: progress written in a burst (the words of one
      // stretch, together) has all arrived by then, and that reading tells where the burst ended.
      let marks: { at: number; f: number }[] = [{ at: Date.now(), f: 0 }];
      let settle: NodeJS.Timeout | null = null;
      const read = () => {
        settle = null;
        if (job.status !== "running") return;
        const left = timeLeft(marks, Date.now());
        if (left === undefined) delete job.left;
        else job.left = left;
        lastEmit = Date.now();
        this.emit("job", job);
      };
      task({
        signal: ctl.signal,
        progress: (f, stage) => {
          const now = Date.now();
          const newStage = !!stage && stage !== job.stage;
          const lastMark = marks[marks.length - 1]!;
          if (newStage || f < lastMark.f) {
            // Another stage has another pace, and progress that went back is a new pass: the count starts again.
            marks = [{ at: now, f }];
            delete job.left;
          } else if (f > lastMark.f) {
            if (now - lastMark.at >= 1000 || marks.length === 1) {
              marks.push({ at: now, f });
              while (marks.length > LEFT_STEPS + 1 && now - marks[1]!.at > LEFT_WINDOW_MS) marks.shift();
              settle ??= setTimeout(read, MARK_SETTLE_MS);
            } else lastMark.f = f;
          }
          job.progress = f;
          if (stage) job.stage = stage;
          // (a new stage is always told: it may be the last thing said for a long while)
          if (now - lastEmit > 200 || f >= 1 || newStage) {
            lastEmit = now;
            this.emit("job", job);
          }
        },
      })
        .finally(() => {
          if (settle) clearTimeout(settle);
        })
        .then((result) => this.finish(job, "done", { progress: 1, result, left: undefined }))
        .catch((e: Error) =>
          this.finish(job, ctl.signal.aborted ? "canceled" : "error", ctl.signal.aborted ? { left: undefined } : { error: e.message, left: undefined, ...errorCodeOf(e) }),
        )
        .finally(() => {
          this.running--;
          this.controllers.delete(job.id);
          this.pump();
        });
    }
  }
}
