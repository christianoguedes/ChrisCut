/**
 * A model file downloaded on demand into the settings folder (the Whisper
 * model of local transcription, the YOLOX detector of the auto reframe):
 * with progress, resumable (an interrupted download keeps its `.part` and
 * continues with an HTTP Range request), cancellable, checked against a
 * published SHA-1 and/or SHA-256 before it is used, and removable.
 *
 * Callers wrap it (WhisperModel in whisper.ts, the reframe model in
 * reframe-model.ts) and give it their messages, so the errors name the model.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { netFetch } from "./net.js";
import type { ModelDownloadStatus } from "./types.js";

export interface ModelSpec {
  /** Model name shown in the status (e.g. "large-v3-turbo-q5_0", "yolox_s"). */
  name: string;
  /** File name in the model folder. */
  file: string;
  url: string;
  /** SHA-1 of the file (hex). At least one of sha1/sha256 is checked. */
  sha1?: string;
  /** SHA-256 of the file (hex). */
  sha256?: string;
  /** Expected size in bytes (shown before the download; the server's Content-Length wins). */
  size: number;
}

export type ModelFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export interface ModelDownloadOptions {
  /** Folder the model is downloaded into. */
  dir: string;
  spec: ModelSpec;
  /** Tests: a fake model server. */
  fetch?: ModelFetch;
  /**
   * A model file to use instead of the downloaded one (e.g. an env variable for
   * development); it is never downloaded over nor removed.
   */
  override?: () => string | null;
  /** The errors, in the app's language. */
  messages: { downloadFailed(status: number): string; badChecksum(): string };
}

/** A downloadable model: state, download (resumable, cancellable, checked), removal. */
export class ModelDownload {
  readonly spec: ModelSpec;
  private readonly fetchFn: ModelFetch;
  private progress: { received: number; total: number } | null = null;
  private error: string | undefined;
  private abort: AbortController | null = null;
  private job: Promise<void> | null = null;
  private listeners = new Set<() => void>();

  constructor(private readonly o: ModelDownloadOptions) {
    if (!o.spec.sha1 && !o.spec.sha256) throw new Error(`model ${o.spec.name}: no checksum`);
    this.spec = o.spec;
    this.fetchFn =
      o.fetch ??
      ((url, init) => {
        // The test suite turns real model downloads off (test/setup-env.ts): finishing a setup in a test must not fetch a model.
        if (process.env.CHRISCUT_MODEL_DOWNLOADS === "off") return Promise.reject(new Error(`model downloads are off (CHRISCUT_MODEL_DOWNLOADS): ${url}`));
        return netFetch(url, init);
      });
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  protected changed(): void {
    for (const l of this.listeners) l();
  }

  private get final(): string {
    return path.join(this.o.dir, this.spec.file);
  }
  private get part(): string {
    return `${this.final}.part`;
  }

  /** The model file, when it is downloaded (and was checked), or the override. */
  file(): string | null {
    const over = this.o.override?.();
    if (over) return over;
    return existsSync(this.final) ? this.final : null;
  }

  /** A download is running. */
  get downloading(): boolean {
    return !!this.progress;
  }

  status(): ModelDownloadStatus {
    const size = (f: string) => {
      try {
        return statSync(f).size;
      } catch {
        return 0;
      }
    };
    const file = this.file();
    const installed = !!file;
    const partial = !installed && !this.progress ? size(this.part) : 0;
    return {
      model: this.spec.name,
      installed,
      size: file ? size(file) : this.progress?.total || this.spec.size,
      // (the file is in its place a moment before the download's own end is noted: installed is not downloading)
      ...(this.progress && !installed ? { downloading: { ...this.progress } } : {}),
      ...(partial ? { partial } : {}),
      ...(this.error && !this.progress ? { error: this.error } : {}),
    };
  }

  /** Starts (or resumes) the download in the background; resolves when it is over (also on failure). */
  download(): Promise<void> {
    if (this.file()) return Promise.resolve();
    this.job ??= this.run().finally(() => {
      this.job = null;
    });
    return this.job;
  }

  /** Stops a running download; its part stays, for the next one to resume. */
  async cancel(): Promise<void> {
    this.abort?.abort();
    await this.job;
  }

  /** Removes the downloaded model and any part (never an override file). */
  async remove(): Promise<void> {
    await this.cancel();
    await rm(this.final, { force: true });
    await rm(this.part, { force: true });
    this.error = undefined;
    this.changed();
  }

  private async run(): Promise<void> {
    const ac = new AbortController();
    this.abort = ac;
    this.error = undefined;
    this.progress = { received: 0, total: this.spec.size };
    this.changed();
    try {
      await mkdir(this.o.dir, { recursive: true });
      let have = (await stat(this.part).catch(() => null))?.size ?? 0;
      let res = await this.fetchFn(this.spec.url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: ac.signal });
      if (res.status === 416 && have) {
        // The part is already whole (or the server forgot it): start again.
        await res.body?.cancel().catch(() => {});
        await rm(this.part, { force: true });
        have = 0;
        res = await this.fetchFn(this.spec.url, { signal: ac.signal });
      }
      if (!res.ok || !res.body) throw new Error(this.o.messages.downloadFailed(res.status));
      // 200 to a Range request: the server sends the whole file again.
      if (res.status !== 206) have = 0;
      const length = Number(res.headers.get("content-length")) || 0;
      this.progress = { received: have, total: length ? have + length : this.spec.size };
      this.changed();
      const fh = await open(this.part, have ? "a" : "w");
      let last = 0;
      try {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          await fh.write(value);
          this.progress.received += value.length;
          if (Date.now() - last > 250) {
            last = Date.now();
            this.changed();
          }
        }
      } finally {
        await fh.close();
      }
      const want = { sha1: this.spec.sha1?.toLowerCase(), sha256: this.spec.sha256?.toLowerCase() };
      const sums = await hashFile(this.part, Object.keys(want).filter((k) => want[k as keyof typeof want]) as HashAlgo[]);
      if ((want.sha1 && sums.sha1 !== want.sha1) || (want.sha256 && sums.sha256 !== want.sha256)) {
        await rm(this.part, { force: true });
        throw new Error(this.o.messages.badChecksum());
      }
      await rename(this.part, this.final);
    } catch (e) {
      // Cancelled: no error, the part stays.
      if (!ac.signal.aborted) this.error = (e as Error).message;
    } finally {
      this.abort = null;
      this.progress = null;
      this.changed();
    }
  }
}

type HashAlgo = "sha1" | "sha256";

/** The asked hashes of a file (hex), in one read. */
export function hashFile(file: string, algos: HashAlgo[] = ["sha1", "sha256"]): Promise<Partial<Record<HashAlgo, string>>> {
  return new Promise((resolve, reject) => {
    const hs = algos.map((a) => [a, createHash(a)] as const);
    createReadStream(file)
      .on("data", (d) => {
        for (const [, h] of hs) h.update(d);
      })
      .on("error", reject)
      .on("end", () => resolve(Object.fromEntries(hs.map(([a, h]) => [a, h.digest("hex")]))));
  });
}
