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
import { existsSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Express, NextFunction, Request as HttpRequest, Response as HttpResponse } from "express";
import type { TranscriptWord } from "../core/transcript.js";
import { t } from "../i18n/index.js";
import { ModelDownload, type ModelFetch } from "./model-download.js";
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

export type { ModelFetch };

export interface WhisperModelOptions {
  /** <settings folder>/whisper */
  dir: string;
  /** Tests: a fake model server. */
  fetch?: ModelFetch;
  /** Tests: a small fake model. */
  spec?: WhisperModelSpec;
}

/** The downloadable model: state, download (resumable, cancellable, checked), removal (see model-download.ts). */
export class WhisperModel extends ModelDownload {
  declare readonly spec: WhisperModelSpec;

  constructor(o: WhisperModelOptions) {
    super({
      dir: o.dir,
      spec: o.spec ?? WHISPER_MODEL,
      fetch: o.fetch,
      messages: { downloadFailed: (status) => t("whisper.downloadFailed", { status }), badChecksum: () => t("whisper.badChecksum") },
    });
  }

  status(): WhisperModelStatus {
    return { ...super.status(), binary: !!whisperPath() };
  }
}

/** The model's folder next to the settings file. */
export const whisperModelDir = (settingsFile: string) => path.join(path.dirname(settingsFile), "whisper");

const shared = new Map<string, WhisperModel>();

/**
 * The model of a folder, shared by every server of the process and the
 * updater's extra resources (two downloads into the same file never run at
 * once). Options that replace the download (tests: `fetch`, `spec`) make a
 * new, unshared instance.
 */
export function whisperModelFor(o: WhisperModelOptions): WhisperModel {
  if (o.fetch || o.spec) return new WhisperModel(o);
  const key = path.resolve(o.dir);
  let m = shared.get(key);
  if (!m) shared.set(key, (m = new WhisperModel({ dir: key })));
  return m;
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
  transcription?: { text?: string; offsets?: { from?: number; to?: number }; tokens?: { text?: string }[] }[];
}

/** A timestamp token of whisper.cpp's full JSON: it closes one of the model's own segments (a sentence, most of the time). */
const SEGMENT_END = /^\[_TT_\d+\]$/;

/**
 * whisper.cpp's JSON (one segment per word) → transcript words. A segment
 * with several words shares its time by length; punctuation alone joins the
 * word before; "[BLANK_AUDIO]" and special tokens are dropped; other text in
 * brackets or parentheses ("[Música]", "(risos)") is an audio event.
 *
 * The model often writes no full stop: with one segment per word, where its own
 * segments ended only shows as a timestamp token after the word. A word that
 * closes one, has no punctuation and is followed by a capital letter (or by
 * nothing) gets the full stop, so the text reads in sentences and captions
 * break at them, as with the online engine.
 */
export function whisperWords(json: WhisperJson): TranscriptWord[] {
  const out: TranscriptWord[] = [];
  const ms = (x: number) => Math.round(x * 1000) / 1000;
  const push = (text: string, start: number, end: number, type: TranscriptWord["type"]) => out.push({ id: out.length, text, start: ms(start), end: ms(Math.max(start, end)), type });
  /** Ids of the words that close one of the model's segments. */
  const closes = new Set<number>();
  // The closing timestamp comes after the word's own tokens, or alone (before them it would open a segment).
  const closing = (seg: NonNullable<WhisperJson["transcription"]>[number]) => {
    const tokens = seg.tokens ?? [];
    return tokens.some((k, i) => (i > 0 || tokens.length === 1) && SEGMENT_END.test(String(k.text ?? "").trim()));
  };
  let closed = false;
  for (const seg of json.transcription ?? []) {
    // The segment before this one closed a sentence: its last word (the last one so far) is the one.
    if (closed && out.length) closes.add(out.length - 1);
    closed = closing(seg);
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
  if (closed && out.length) closes.add(out.length - 1);
  for (const n of closes) {
    const w = out[n];
    if (!w || w.type !== "word" || /[\p{P}\p{S}]$/u.test(w.text)) continue;
    const next = out.slice(n + 1).find((x) => x.type === "word");
    if (!next || /^\p{Lu}/u.test(next.text)) w.text += ".";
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

/** Runs whisper-cli and reads its JSON: the detected language and the words. */
export async function whisperTranscribe(o: WhisperRun): Promise<{ language: string; words: TranscriptWord[] }> {
  const threads = Math.max(1, Math.min(8, (os.availableParallelism?.() ?? os.cpus().length) - 1));
  const lang = whisperLanguage(o.language) ?? "auto";
  const args = ["-m", o.model, "-f", o.wav, "-l", lang, "-t", String(threads), "--output-json-full", "--max-len", "1", "--split-on-word", "--print-progress", "-of", o.outBase];
  // The sound's length, from the WAV's size (16 kHz, mono, 16 bits), to place the words whisper-cli writes as it goes.
  const seconds = await stat(o.wav).then((s) => Math.max(0, s.size - 44) / 32_000, () => 0);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(o.bin, args, { windowsHide: true, signal: o.signal });
    let tail = "";
    let buf = "";
    let done = 0;
    const tell = (f: number) => {
      if (!(f > done)) return;
      done = Math.min(1, f);
      o.onProgress?.(done);
    };
    const onData = (d: Buffer) => {
      const s = d.toString();
      tail = (tail + s).slice(-4000);
      buf += s;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const m = /progress\s*=\s*(\d+)\s*%/.exec(line);
        if (m) tell(Number(m[1]) / 100);
      }
    };
    child.stderr.on("data", onData);
    // whisper-cli says its progress only every 5% of the file (minutes apart in a long one); the
    // words it prints after each 30 seconds of sound say where it is much more often.
    let out = "";
    child.stdout.on("data", (d: Buffer) => {
      if (!seconds) return;
      out = (out + d.toString()).slice(-2000);
      const all = [...out.matchAll(/-->\s*(\d+):(\d\d):(\d\d)[.,](\d{3})\]/g)];
      const m = all[all.length - 1];
      if (m) tell(Math.min(0.99, (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000) / seconds));
    });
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
