/**
 * Local (offline) transcription with whisper.cpp.
 *
 * - The binary, `whisper-cli`, ships with the installers
 *   (scripts/get-whisper.mjs): CHRIS_WHISPER (set by the Electron app), then
 *   `vendor/whisper` (npm run whisper), then the PATH.
 * - The model, Whisper large-v3-turbo quantized to q5_0 (~550 MB), is
 *   downloaded on demand from the official whisper.cpp model repository into
 *   `<settings folder>/whisper/` (Settings › Transcription): with progress,
 *   resumable (an interrupted download keeps its `.part` and continues with an
 *   HTTP Range request), cancellable, checked against the SHA-1 published in
 *   whisper.cpp's models/README.md before it is used, and removable.
 * - A transcription runs `whisper-cli` on a 16 kHz mono WAV with one segment
 *   per word (`--max-len 1 --split-on-word`) and the full JSON output; its
 *   progress lines (`--print-progress`, stderr) feed the job. The segments
 *   become the same `TranscriptWord`s ElevenLabs gives (src/core/transcript.ts).
 *
 * HTTP API (registerWhisperRoutes):
 *   GET    /api/settings/whisper            WhisperModelStatus
 *   POST   /api/settings/whisper/download   starts (or resumes) the download → 202 WhisperModelStatus
 *   DELETE /api/settings/whisper/download   cancels it (the part is kept) → WhisperModelStatus
 *   DELETE /api/settings/whisper            removes the model (and any part) → WhisperModelStatus
 *
 * Tests use a fake whisper-cli (test/fake-whisper.mjs) and a fake model
 * server: never the real model.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Express, NextFunction, Request as HttpRequest, Response as HttpResponse } from "express";
import { cpuCount, ffmpegThreads, lowerPriority } from "../core/performance.js";
import type { TranscriptWord } from "../core/transcript.js";
import { t } from "../i18n/index.js";
import { netFetch } from "./net.js";
import type { WhisperModelStatus } from "./types.js";

export interface WhisperModelSpec {
  /** Model name as whisper.cpp calls it. */
  name: string;
  /** File name in the model folder. */
  file: string;
  url: string;
  /** SHA-1 of the file (whisper.cpp's models/README.md lists these). */
  sha1: string;
  /** Expected size in bytes (shown before the download; the server's Content-Length wins). */
  size: number;
}

/**
 * Whisper large-v3-turbo, q5_0. SHA-1 from whisper.cpp v1.9.2 models/README.md
 * ("large-v3-turbo-q5_0 | 547 MiB | e050f797…").
 */
export const WHISPER_MODEL: WhisperModelSpec = {
  name: "large-v3-turbo-q5_0",
  file: "ggml-large-v3-turbo-q5_0.bin",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
  sha1: "e050f7970618a659205450ad97eb95a18d69c9ee",
  size: 547 * 1024 * 1024,
};

/** Model name stored in transcripts made with it. */
export const whisperModelId = (spec: WhisperModelSpec = WHISPER_MODEL): string => `whisper-${spec.name}`;

const exe = process.platform === "win32" ? ".exe" : "";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The `whisper-cli` binary, or null when there is none (see the module comment for the order). */
export function whisperPath(): string | null {
  const env = process.env.CHRIS_WHISPER;
  if (env) return existsSync(env) ? env : null;
  const vendored = path.join(repoRoot, "vendor", "whisper", "whisper-cli" + exe);
  if (existsSync(vendored)) return vendored;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const f = path.join(dir, "whisper-cli" + exe);
    try {
      if (statSync(f).isFile()) return f;
    } catch {
      /* not here */
    }
  }
  return null;
}

export type ModelFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export interface WhisperModelOptions {
  /** <settings folder>/whisper */
  dir: string;
  /** Tests: a fake model server. */
  fetch?: ModelFetch;
  /** Tests: a small fake model. */
  spec?: WhisperModelSpec;
}

/** The downloadable model: state, download (resumable, cancellable, checked), removal. */
export class WhisperModel {
  readonly spec: WhisperModelSpec;
  private readonly fetchFn: ModelFetch;
  private progress: { received: number; total: number } | null = null;
  private error: string | undefined;
  private abort: AbortController | null = null;
  private job: Promise<void> | null = null;
  private listeners = new Set<() => void>();

  constructor(private readonly o: WhisperModelOptions) {
    this.spec = o.spec ?? WHISPER_MODEL;
    this.fetchFn = o.fetch ?? ((url, init) => netFetch(url, init));
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed(): void {
    for (const l of this.listeners) l();
  }

  private get final(): string {
    return path.join(this.o.dir, this.spec.file);
  }
  private get part(): string {
    return `${this.final}.part`;
  }

  /** The model file, when it is downloaded (and was checked). */
  file(): string | null {
    return existsSync(this.final) ? this.final : null;
  }

  status(): WhisperModelStatus {
    const size = (f: string) => {
      try {
        return statSync(f).size;
      } catch {
        return 0;
      }
    };
    const installed = !!this.file();
    const partial = !installed && !this.progress ? size(this.part) : 0;
    return {
      model: this.spec.name,
      installed,
      size: installed ? size(this.final) : this.progress?.total || this.spec.size,
      binary: !!whisperPath(),
      ...(this.progress ? { downloading: { ...this.progress } } : {}),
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

  /** Removes the model and any part. */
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
      if (!res.ok || !res.body) throw new Error(t("whisper.downloadFailed", { status: res.status }));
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
      const sum = await sha1(this.part);
      if (sum !== this.spec.sha1) {
        await rm(this.part, { force: true });
        throw new Error(t("whisper.badChecksum"));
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

function sha1(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha1");
    createReadStream(file)
      .on("data", (d) => h.update(d))
      .on("error", reject)
      .on("end", () => resolve(h.digest("hex")));
  });
}

/** ISO 639-1 code whisper.cpp understands ("pt-br" → "pt", "por" → "pt"); undefined: detect. */
export function whisperLanguage(lang: string | undefined): string | undefined {
  if (!lang) return undefined;
  const base = lang.toLowerCase().split(/[-_]/)[0];
  const three: Record<string, string> = { por: "pt", eng: "en", spa: "es", zho: "zh", cmn: "zh", fra: "fr", fre: "fr", deu: "de", ger: "de", ita: "it", jpn: "ja", kor: "ko", rus: "ru" };
  if (base.length === 3) return three[base];
  return base.length === 2 ? base : undefined;
}

interface WhisperJson {
  result?: { language?: string };
  transcription?: { text?: string; offsets?: { from?: number; to?: number } }[];
}

/**
 * whisper.cpp's JSON (one segment per word) → transcript words. A segment
 * with several words shares its time by length; punctuation alone joins the
 * word before; "[BLANK_AUDIO]" and special tokens are dropped; other text in
 * brackets or parentheses ("[Música]", "(risos)") is an audio event.
 */
export function whisperWords(json: WhisperJson): TranscriptWord[] {
  const out: TranscriptWord[] = [];
  const ms = (x: number) => Math.round(x * 1000) / 1000;
  const push = (text: string, start: number, end: number, type: TranscriptWord["type"]) => out.push({ id: out.length, text, start: ms(start), end: ms(Math.max(start, end)), type });
  for (const seg of json.transcription ?? []) {
    const text = String(seg.text ?? "").trim();
    const from = Number(seg.offsets?.from);
    const to = Number(seg.offsets?.to);
    if (!text || !Number.isFinite(from) || !Number.isFinite(to)) continue;
    const start = from / 1000;
    const end = to / 1000;
    if (/^\[\s*(BLANK_AUDIO|_[A-Z_]+_?|SOT|EOT)\s*\]$/i.test(text) || /^\[_\w+\]$/.test(text)) continue;
    if (/^[([*][^)\]*]*[)\]*]$/.test(text)) {
      push(text, start, end, "event");
      continue;
    }
    if (/^[\p{P}\p{S}]+$/u.test(text)) {
      const prev = out[out.length - 1];
      if (prev && prev.type === "word") {
        prev.text += text;
        prev.end = Math.max(prev.end, end);
      }
      continue;
    }
    const parts = text.split(/\s+/);
    const total = parts.reduce((n, p) => n + p.length, 0) || 1;
    let at = start;
    for (const p of parts) {
      const len = ((end - start) * p.length) / total;
      push(p, at, at + len, "word");
      at += len;
    }
  }
  return out;
}

export interface WhisperRun {
  bin: string;
  model: string;
  /** 16 kHz mono WAV. */
  wav: string;
  /** Output path without extension (whisper-cli adds ".json"). */
  outBase: string;
  language?: string;
  signal?: AbortSignal;
  /** 0..1 */
  onProgress?: (f: number) => void;
}

/**
 * Threads for whisper-cli: half the logical cores (the editor's "balanced"
 * rule, see core/performance.ts), at most 8. That leaves the other half to
 * the preview while a transcription runs, and it is about what whisper.cpp
 * uses best anyway: the physical cores of a machine with hyper-threading,
 * the performance cores of an Apple Silicon Mac.
 */
export function whisperThreads(cpus = cpuCount()): number {
  return Math.min(8, ffmpegThreads("balanced", cpus)!);
}

/** Runs whisper-cli and reads its JSON: the detected language and the words. */
export async function whisperTranscribe(o: WhisperRun): Promise<{ language: string; words: TranscriptWord[] }> {
  const threads = whisperThreads();
  const lang = whisperLanguage(o.language) ?? "auto";
  const args = ["-m", o.model, "-f", o.wav, "-l", lang, "-t", String(threads), "--output-json-full", "--max-len", "1", "--split-on-word", "--print-progress", "-of", o.outBase];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(o.bin, args, { windowsHide: true, signal: o.signal });
    // A transcription takes minutes and the person keeps editing meanwhile: the preview comes first.
    lowerPriority(child.pid);
    let tail = "";
    let buf = "";
    const onData = (d: Buffer) => {
      const s = d.toString();
      tail = (tail + s).slice(-4000);
      buf += s;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const m = /progress\s*=\s*(\d+)\s*%/.exec(line);
        if (m) o.onProgress?.(Math.min(1, Number(m[1]) / 100));
      }
    };
    child.stderr.on("data", onData);
    child.stdout.on("data", () => {});
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (o.signal?.aborted) return reject(err);
      reject(new Error(err.code === "ENOENT" ? t("whisper.noBinary") : t("whisper.failed", { message: err.message })));
    });
    child.on("close", (code) => {
      if (o.signal?.aborted) return reject(o.signal.reason ?? new Error("aborted"));
      if (code === 0) return resolve();
      const why = tail.split(/\r?\n/).filter((l) => l.trim() && !/progress\s*=/.test(l)).slice(-3).join(" ").slice(-300);
      reject(new Error(t("whisper.failed", { message: why || `exit ${code}` })));
    });
  });
  let json: WhisperJson;
  try {
    json = JSON.parse(await readFile(`${o.outBase}.json`, "utf8")) as WhisperJson;
  } catch (e) {
    throw new Error(t("whisper.failed", { message: (e as Error).message }));
  }
  return { language: json.result?.language || lang.replace("auto", ""), words: whisperWords(json) };
}

export function registerWhisperRoutes(app: Express, model: WhisperModel): void {
  const wrap = (fn: (req: HttpRequest, res: HttpResponse) => Promise<unknown>) => (req: HttpRequest, res: HttpResponse, next: NextFunction) => fn(req, res).catch(next);
  app.get("/api/settings/whisper", (_req, res) => {
    res.json(model.status());
  });
  app.post("/api/settings/whisper/download", (_req, res) => {
    void model.download();
    res.status(202).json(model.status());
  });
  app.delete(
    "/api/settings/whisper/download",
    wrap(async (_req, res) => {
      await model.cancel();
      res.json(model.status());
    }),
  );
  app.delete(
    "/api/settings/whisper",
    wrap(async (_req, res) => {
      await model.remove();
      res.json(model.status());
    }),
  );
}
