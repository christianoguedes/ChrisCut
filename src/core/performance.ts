/**
 * How much of the computer a render may use.
 *
 * - "max" (Maximum): every core (ffmpeg's own thread count, HyperFrames
 *   workers "auto"), normal priority.
 * - "balanced" (Balanced): about half the cores and a lower OS priority
 *   for the child processes, so the computer stays usable while it renders.
 */
import os from "node:os";

export type PerformanceMode = "max" | "balanced";

export function isPerformanceMode(v: unknown): v is PerformanceMode {
  return v === "max" || v === "balanced";
}

/** Logical cores (at least 1). */
export function cpuCount(): number {
  return Math.max(1, os.availableParallelism?.() ?? os.cpus().length);
}

/** Threads ffmpeg may use in balanced mode (undefined: ffmpeg decides, i.e. all). */
export function ffmpegThreads(mode: PerformanceMode | undefined, cpus = cpuCount()): number | undefined {
  return mode === "balanced" ? Math.max(1, Math.floor(cpus / 2)) : undefined;
}

/**
 * Global ffmpeg options of a mode (go before the inputs): the filter graph's
 * threads. The encoder's are set with `-threads` before the output (see
 * encoderThreadArgs).
 */
export function ffmpegGlobalThreadArgs(mode: PerformanceMode | undefined, complex: boolean, cpus = cpuCount()): string[] {
  const n = ffmpegThreads(mode, cpus);
  return n ? [complex ? "-filter_complex_threads" : "-filter_threads", String(n)] : [];
}

/** `-threads n` for the encoder (an output option). */
export function encoderThreadArgs(mode: PerformanceMode | undefined, cpus = cpuCount()): string[] {
  const n = ffmpegThreads(mode, cpus);
  return n ? ["-threads", String(n)] : [];
}

/**
 * HyperFrames `--workers`: "auto" in max mode; in balanced mode about half of
 * what its auto sizing would pick (cores - 2, capped at max(6, cores / 8)), at least 1.
 */
export function hyperframesWorkers(mode: PerformanceMode | undefined, cpus = cpuCount()): string {
  if (mode !== "balanced") return "auto";
  const auto = Math.max(1, Math.min(cpus - 2, Math.max(6, Math.min(16, Math.floor(cpus / 8)))));
  return String(Math.max(1, Math.floor(auto / 2)));
}

/** Lowers a child process's priority (balanced mode). Failures are ignored. */
export function lowerPriority(pid: number | undefined): void {
  if (!pid) return;
  try {
    os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    /* not allowed or already gone: it just runs at normal priority */
  }
}

/** Cores the render's own processes may keep busy in a mode. */
export function renderCores(mode: PerformanceMode | undefined, cpus = cpuCount()): number {
  return mode === "balanced" ? Math.max(1, Math.floor(cpus / 2)) : cpus;
}

/**
 * Memory the ffmpeg runs of one render may hold together (bytes): half of the computer's,
 * at least 2 GB. A render made in pieces sizes them and how many run at once by it.
 */
export function renderMemoryBudget(total = os.totalmem()): number {
  return Math.max(2 * 1024 ** 3, Math.floor(total / 2));
}

/** How busy the processor is: the cores every program together kept busy between two readings. */
export class CpuMeter {
  private last = cpuTimes();

  /** Busy cores since the last reading (undefined when the system does not say). */
  read(): number | undefined {
    const now = cpuTimes();
    const total = now.total - this.last.total;
    const idle = now.idle - this.last.idle;
    const cores = now.cores;
    this.last = now;
    return total > 0 && cores > 0 ? Math.max(0, 1 - idle / total) * cores : undefined;
  }
}

function cpuTimes(): { idle: number; total: number; cores: number } {
  let idle = 0;
  let total = 0;
  const cpus = os.cpus();
  for (const c of cpus) {
    idle += c.times.idle;
    total += c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle;
  }
  return { idle, total, cores: cpus.length };
}
