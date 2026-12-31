/**
 * Transcription of library videos and the suggested cuts.
 *
 * A "transcribe" job, with one of two engines:
 *   - "elevenlabs": extracts the audio (ffmpeg, 16 kHz mono AAC, small
 *     upload) → ElevenLabs Scribe with key failover (elevenlabs.ts);
 *   - "local": ffmpeg → 16 kHz mono WAV → whisper.cpp on this computer
 *     (whisper.ts; the model is downloaded in Settings), offline;
 * then Claude's analysis (transcript-analysis.ts: readable text, cut candidates and
 * the suggestions for each step of the Text workspace, given the suggestions
 * already cached for the project's other files). The result is stored per asset in
 * <project>/.chris-cache/transcricoes/<assetId>.json as a TranscriptBundle;
 * the media file's content key (path, size, mtime) is saved with it, so a
 * changed file is transcribed again. The engine is stored too
 * (`transcript.engine`): asking for the other engine transcribes again. Every store emits
 * ServerEvent {type: "transcript", assetId}; while the analysis runs, after each chunk
 * but the last, {type: "transcript", assetId, partial} carries the cuts found so far
 * (nothing is stored for those).
 *
 * HTTP API (registered by registerTranscriptRoutes):
 *   GET  /api/transcripts                       [{assetId, hasAnalysis, createdAt}]
 *   GET  /api/transcripts/:assetId              TranscriptBundle | 404
 *   POST /api/transcripts/:assetId {force?, language?, engine?}   → JobSummary
 *   GET  /api/transcribe/engines                TranscribeEngines (what can transcribe now)
 *   POST /api/transcripts/:assetId/analyze {instructions?} → JobSummary
 *   DELETE /api/transcripts/:assetId/job        {canceled} (stops the file's transcription or analysis;
 *                                               a transcript already stored stays)
 */
import { localizedPath } from "./localized-paths.js";
import type { Express, NextFunction, Request, Response } from "express";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { contentKey } from "../core/content-key.js";
import { runFfmpeg } from "../core/ffmpeg.js";
import type { MediaInfo } from "../core/probe.js";
import { assetPath } from "../core/project-io.js";
import { CACHE_DIR } from "../core/proxy.js";
import { detectSpeech } from "../core/speech.js";
import { tightenWords, trimWordsToSpeech, type Transcript, type TranscriptBundle } from "../core/transcript.js";
import { speechIslands, type AudioEnvelope } from "../core/audio-envelope.js";
import { ENVELOPE_VERSION } from "../core/audio-envelope-node.js";
import type { Project } from "../schema/project.js";
import type { AgentQuery } from "./chat.js";
import { noKeysMessage, scribe, withKeyFailover, type ElevenFetch } from "./elevenlabs.js";
import type { Job, JobQueue } from "./jobs.js";
import type { UserSettings } from "./settings.js";
import { analyzeTranscript, titleKey, type EarlierSuggestion } from "./transcript-analysis.js";
import type { JobSummary, ServerEvent, TranscribeEngine, TranscribeEngines } from "./types.js";
import { whisperModelId, whisperPath, whisperTranscribe, type WhisperModel } from "./whisper.js";
import { t } from "../i18n/index.js";

/** `.chris-cache/<transcripts>`: named in the app's language, found in any (src/core/folder-names.ts). */

export interface TranscriptHost {
  dir(): string;
  project(): Project;
  /** Probe of an asset's file (undefined: missing). */
  media(assetId: string): MediaInfo | undefined;
  settings: UserSettings;
  jobs: JobQueue;
  fetch: ElevenFetch;
  /** The local engine's model (downloaded on demand). */
  whisper: WhisperModel;
  agent: { query?: AgentQuery; executable?: () => string | undefined; env?: () => Record<string, string> };
  emit(ev: ServerEvent): void;
  /**
   * The asset's loudness envelope when it is already known (never measured for this): a voice
   * envelope tightens the words to where the voice sounds (`tightenWords`), once per version.
   */
  envelope?: (assetId: string) => AudioEnvelope | undefined;
}

/** An error with the HTTP status the routes answer with. */
export class TranscriptError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Content key of a media file: changes when the file does. */
export function mediaKey(info: Pick<MediaInfo, "path" | "size" | "mtimeMs">): string {
  return contentKey({ path: path.resolve(info.path), size: info.size, mtime: Math.round(info.mtimeMs) });
}

export class Transcripts {
  /** Transcribe jobs per asset (only one at a time for each). */
  private running = new Map<string, Job>();
  /** Jobs asked to stop whose work has not ended yet. */
  private stopping = new Set<string>();
  /**
   * The post-transcription AI passes run one after the other (the transcriptions themselves
   * still run side by side): from the second file on, a pass reads the suggestions the earlier
   * ones made, so it only adds what is new (6.2). The tail of that line.
   */
  private passLine: Promise<void> = Promise.resolve();

  constructor(private readonly host: TranscriptHost) {}

  private folder(): string {
    return localizedPath(path.join(this.host.dir(), CACHE_DIR), "transcripts");
  }

  file(assetId: string): string {
    return path.join(this.folder(), `${assetId}.json`);
  }

  /**
   * The asset's file was found again somewhere else (relinked): a transcript made for the same
   * file at its old place (same size and date) goes on counting, instead of being paid for again.
   */
  async moved(assetId: string, oldFile: string, info: Pick<MediaInfo, "path" | "size" | "mtimeMs">): Promise<boolean> {
    const f = this.file(assetId);
    if (!existsSync(f)) return false;
    try {
      const b = JSON.parse(await readFile(f, "utf8")) as TranscriptBundle;
      if (!b.transcript?.contentKey || b.transcript.contentKey !== mediaKey({ ...info, path: oldFile })) return false;
      b.transcript.contentKey = mediaKey(info);
      const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, JSON.stringify(b), "utf8");
      await rename(tmp, f);
      return true;
    } catch {
      return false;
    }
  }

  private asset(assetId: string) {
    const a = this.host.project().assets.find((x) => x.id === assetId);
    if (!a) throw new TranscriptError(404, t("server.assetMissing", { assetId: assetId }));
    return a;
  }

  /** Content key of the asset's file as it is on disk now (null: missing). */
  private async currentKey(assetId: string): Promise<string | null> {
    const a = this.host.project().assets.find((x) => x.id === assetId);
    if (!a) return null;
    const file = assetPath(this.host.dir(), a.path);
    const st = await stat(file).catch(() => null);
    return st ? mediaKey({ path: file, size: st.size, mtimeMs: st.mtimeMs }) : null;
  }

  /** The stored bundle, if it still matches the media file (null otherwise). */
  async read(assetId: string): Promise<TranscriptBundle | null> {
    if (!this.host.project().assets.some((a) => a.id === assetId)) return null;
    const f = this.file(assetId);
    if (!existsSync(f)) return null;
    let b: TranscriptBundle;
    try {
      b = JSON.parse(await readFile(f, "utf8")) as TranscriptBundle;
    } catch {
      return null;
    }
    const key = await this.currentKey(assetId);
    if (!b.transcript || (key && b.transcript.contentKey && b.transcript.contentKey !== key)) return null;
    return this.withPauses(assetId, b);
  }

  /**
   * Transcripts whose words do not show the pauses yet, fixed once and stored: with the file's
   * voice envelope the words are tightened to where the voice sounds (both engines, W3 of
   * docs/PLAN-AUDIO-CUTS-2.md); without it, local transcripts made before the words were
   * trimmed to the speech are trimmed to the voice detector's.
   */
  private trimming = new Map<string, Promise<TranscriptBundle>>();
  private untrimmable = new Set<string>();
  private withPauses(assetId: string, b: TranscriptBundle): Promise<TranscriptBundle> | TranscriptBundle {
    const tr = b.transcript;
    const env = this.host.envelope?.(assetId);
    const tighten = !!env?.voice && tr.tightened !== ENVELOPE_VERSION;
    const mark = `${assetId}:${tr.createdAt}:${tighten ? "voice" : "vad"}`;
    if (!tighten && (tr.engine !== "local" || tr.trimmed || tr.tightened)) return b;
    if (this.untrimmable.has(mark)) return b;
    let run = this.trimming.get(mark);
    if (!run) {
      run = (async () => {
        try {
          const a = this.host.project().assets.find((x) => x.id === assetId);
          if (!a) return b;
          const next: TranscriptBundle = tighten
            ? { ...b, transcript: { ...tr, words: tightenWords(tr.words, speechIslands(env!)), tightened: ENVELOPE_VERSION } }
            : { ...b, transcript: { ...tr, words: trimWordsToSpeech(tr.words, await detectSpeech(assetPath(this.host.dir(), a.path))), trimmed: true } };
          // Only when the stored one is still the one that was read (a new transcription may have replaced it).
          const now = JSON.parse(await readFile(this.file(assetId), "utf8")) as TranscriptBundle;
          if (now.transcript?.createdAt !== tr.createdAt) return b;
          await this.write({ ...now, transcript: next.transcript });
          return { ...now, transcript: next.transcript };
        } catch {
          this.untrimmable.add(mark);
          return b;
        } finally {
          this.trimming.delete(mark);
        }
      })();
      this.trimming.set(mark, run);
    }
    return run;
  }

  async list(): Promise<{ assetId: string; hasAnalysis: boolean; createdAt: string }[]> {
    const names = await readdir(this.folder()).catch(() => [] as string[]);
    const out: { assetId: string; hasAnalysis: boolean; createdAt: string }[] = [];
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      const b = await this.read(n.slice(0, -5));
      if (b) out.push({ assetId: b.transcript.assetId, hasAnalysis: !!b.analysis, createdAt: b.transcript.createdAt });
    }
    return out.sort((a, b) => a.assetId.localeCompare(b.assetId));
  }

  private async write(b: TranscriptBundle): Promise<void> {
    await mkdir(this.folder(), { recursive: true });
    const f = this.file(b.transcript.assetId);
    const tmp = `${f}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(b), "utf8");
    await rename(tmp, f);
    this.host.emit({ type: "transcript", assetId: b.transcript.assetId });
  }

  /**
   * Keeps a transcript made elsewhere, without an analysis (narration: the words and their
   * times come from the text to speech), where the transcriptions are: the script, the
   * captions and the ducking read it like any other.
   */
  async store(transcript: Transcript): Promise<void> {
    await this.write({ transcript, analysis: null });
  }

  /**
   * The transcribe job running for an asset. A job asked to stop is not one any more, even
   * while its work winds down (it still reads "running" until then): a new start gets a new job.
   */
  job(assetId: string): Job | undefined {
    const j = this.running.get(assetId);
    return j && (j.status === "queued" || j.status === "running") && !this.stopping.has(j.id) ? j : undefined;
  }

  /**
   * Stops the asset's running transcribe job (transcription or analysis). A transcript
   * already stored stays; an analysis that was running leaves nothing behind. False: nothing ran.
   */
  cancel(assetId: string): boolean {
    this.asset(assetId);
    const j = this.job(assetId);
    if (!j) return false;
    const stopped = this.host.jobs.cancel(j.id);
    if (stopped && (j.status === "queued" || j.status === "running")) {
      this.stopping.add(j.id);
      // Forgotten once the job has ended (it ends as "canceled" when its work stops).
      const off = (x: Job) => {
        if (x.id !== j.id || x.status === "queued" || x.status === "running") return;
        this.stopping.delete(j.id);
        this.host.jobs.off("job", off);
      };
      this.host.jobs.on("job", off);
    }
    return stopped;
  }

  /**
   * The suggestions already cached for the project's other files, in the project's
   * file order, without repeated titles: sent with the analysis so it only adds.
   */
  async earlierSuggestions(assetId: string): Promise<EarlierSuggestion[]> {
    const out: EarlierSuggestion[] = [];
    const seen = new Set<string>();
    for (const a of this.host.project().assets) {
      if (a.id === assetId || (a.type !== "video" && a.type !== "audio")) continue;
      const b = await this.read(a.id).catch(() => null);
      for (const s of b?.analysis?.suggestions ?? []) {
        if (typeof s?.title !== "string" || typeof s.step !== "string") continue;
        const key = titleKey(s.title);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({ step: s.step, title: s.title });
      }
    }
    return out;
  }

  /** The job's label: the file name alone; the job list adds "Transcription:" (as for every other job type). */
  private label(assetId: string): string {
    const a = this.asset(assetId);
    return a.name ?? path.basename(a.path);
  }

  private checkMedia(assetId: string): MediaInfo {
    const a = this.asset(assetId);
    if (a.type !== "video" && a.type !== "audio") throw new TranscriptError(400, t("transcribeSrv.onlyAv"));
    const info = this.host.media(assetId);
    if (!info) throw new TranscriptError(404, t("transcribeSrv.fileMissing", { assetId: assetId }));
    if (!info.hasAudio) throw new TranscriptError(400, t("transcribeSrv.noAudio"));
    return info;
  }

  /** Which engines can transcribe right now. */
  engines(): TranscribeEngines {
    const localModel = !!this.host.whisper.file();
    const localBinary = !!whisperPath();
    return {
      elevenlabs: this.host.settings.elevenLabsKeys.length > 0,
      local: localModel && localBinary,
      default: this.host.settings.value.transcribeEngine,
      localModel,
      localBinary,
    };
  }

  /**
   * Transcribes (unless a valid transcript exists and !force) and analyses
   * (unless the stored transcript already has an analysis and !force).
   * `engine` defaults to the one chosen in Settings (or the other one when only
   * that one is ready); a stored transcript made
   * by another engine is only reused when no engine is asked for.
   * `analysis: false` stops once the transcript is stored (auto edit: the assistant
   * reads the words itself, so the cut-suggestion pass is not run).
   */
  async start(assetId: string, o: { force?: boolean; language?: string; engine?: TranscribeEngine; analysis?: boolean } = {}): Promise<JobSummary> {
    const info = this.checkMedia(assetId);
    const running = this.job(assetId);
    if (running) return running;
    let engine = o.engine ?? this.host.settings.value.transcribeEngine;
    if (!o.engine) {
      // No engine asked for: the default, or the other one when only that one is ready.
      const ready = this.engines();
      const other: TranscribeEngine = engine === "local" ? "elevenlabs" : "local";
      if (!ready[engine] && ready[other]) engine = other;
    }
    let cached = o.force ? null : await this.read(assetId);
    if (cached && o.engine && (cached.transcript.engine ?? "elevenlabs") !== o.engine) cached = null;
    if (!cached) {
      if (engine === "elevenlabs" && !this.host.settings.elevenLabsKeys.length) throw new TranscriptError(400, noKeysMessage());
      if (engine === "local") {
        if (!whisperPath()) throw new TranscriptError(400, t("whisper.noBinary"));
        if (!this.host.whisper.file()) throw new TranscriptError(400, t("whisper.noModel"));
      }
    }
    const job = this.host.jobs.add("transcribe", this.label(assetId), async ({ progress, signal }) => {
      let bundle = cached;
      if (!bundle) {
        const transcript = engine === "local" ? await this.transcribeLocal(assetId, info, o.language, progress, signal) : await this.transcribe(assetId, info, o.language, progress, signal);
        bundle = { transcript, analysis: null };
        await this.write(bundle);
      }
      if (o.analysis === false) {
        progress(1, t("agents.ready"));
        return { assetId, analysis: !!bundle.analysis };
      }
      if (bundle.analysis && !o.force) {
        progress(1, t("agents.ready"));
        return { assetId, analysis: true };
      }
      // Transcribed: the AI pass's stage, also while it waits for the passes ahead of it.
      progress(0.6, t("transcribeSrv.stageAnalysis"));
      const ready = bundle;
      return this.inLine(signal, () => this.runAnalysis(ready, undefined, progress, signal));
    }, { assetId });
    this.running.set(assetId, job);
    return job;
  }

  /** Re-runs only Claude's analysis of the stored transcript. */
  async analyze(assetId: string, o: { instructions?: string } = {}): Promise<JobSummary> {
    this.asset(assetId);
    if (this.job(assetId)) throw new TranscriptError(409, t("transcribeSrv.running"));
    const bundle = await this.read(assetId);
    if (!bundle) throw new TranscriptError(404, t("transcribeSrv.notYet"));
    const job = this.host.jobs.add("transcribe", this.label(assetId), ({ progress, signal }) => this.runAnalysis(bundle, o.instructions, progress, signal), { assetId });
    this.running.set(assetId, job);
    return job;
  }

  private async transcribe(assetId: string, info: MediaInfo, language: string | undefined, progress: (f: number, stage?: string) => void, signal: AbortSignal): Promise<Transcript> {
    progress(0, t("transcribeSrv.stageAudio"));
    const key = (await this.currentKey(assetId)) ?? mediaKey(info);
    await mkdir(this.folder(), { recursive: true });
    const audio = path.join(this.folder(), `${assetId}.${process.pid}.m4a`);
    try {
      await runFfmpeg(["-i", info.path, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "aac", "-b:a", "48k", audio], {
        signal,
        totalSeconds: info.duration || undefined,
        onProgress: (f) => progress(f * 0.15, t("transcribeSrv.stageAudio")),
      });
      progress(0.2, t("transcribeSrv.stageStt"));
      const data = await readFile(audio);
      const r = await withKeyFailover(
        this.host.settings,
        (k) => scribe(this.host.fetch, k.key, { name: "audio.m4a", type: "audio/mp4", data }, { language, signal }),
        signal,
      );
      return {
        assetId,
        language: r.language,
        duration: info.duration,
        words: r.words,
        model: r.model,
        engine: "elevenlabs",
        createdAt: new Date().toISOString(),
        contentKey: key,
      };
    } finally {
      await rm(audio, { force: true });
    }
  }

  /** whisper.cpp on this computer: ffmpeg → 16 kHz mono WAV → whisper-cli (JSON with one segment per word). */
  private async transcribeLocal(assetId: string, info: MediaInfo, language: string | undefined, progress: (f: number, stage?: string) => void, signal: AbortSignal): Promise<Transcript> {
    const bin = whisperPath();
    const model = this.host.whisper.file();
    if (!bin) throw new Error(t("whisper.noBinary"));
    if (!model) throw new Error(t("whisper.noModel"));
    progress(0, t("transcribeSrv.stageAudio"));
    const key = (await this.currentKey(assetId)) ?? mediaKey(info);
    await mkdir(this.folder(), { recursive: true });
    const base = path.join(this.folder(), `${assetId}.${process.pid}.whisper`);
    const wav = `${base}.wav`;
    try {
      await runFfmpeg(["-i", info.path, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], {
        signal,
        totalSeconds: info.duration || undefined,
        onProgress: (f) => progress(f * 0.1, t("transcribeSrv.stageAudio")),
      });
      progress(0.1, t("transcribeSrv.stageLocal"));
      const r = await whisperTranscribe({ bin, model, wav, outBase: base, language, signal, onProgress: (f) => progress(0.1 + f * 0.5, t("transcribeSrv.stageLocal")) });
      // whisper.cpp's words run back to back (the silences inside them): trimmed to the speech, the pauses show.
      const speech = await detectSpeech(wav, signal).catch(() => null);
      return {
        assetId,
        language: r.language,
        duration: info.duration,
        words: speech ? trimWordsToSpeech(r.words, speech) : r.words,
        ...(speech ? { trimmed: true } : {}),
        model: whisperModelId(this.host.whisper.spec),
        engine: "local",
        createdAt: new Date().toISOString(),
        contentKey: key,
      };
    } finally {
      await rm(wav, { force: true });
      await rm(`${base}.json`, { force: true });
    }
  }

  /**
   * Runs `fn` once every post-transcription pass started before it has ended. A stop ends the
   * wait, and a stopped pass lets the next one go at once (its late answer is not stored).
   */
  private async inLine<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    const before = this.passLine;
    let release!: () => void;
    const mine = new Promise<void>((res) => (release = res));
    this.passLine = before.then(() => mine);
    signal.addEventListener("abort", () => release(), { once: true });
    try {
      if (signal.aborted) throw new Error("cancelado");
      await new Promise<void>((res, rej) => {
        const stop = () => rej(new Error("cancelado"));
        signal.addEventListener("abort", stop, { once: true });
        void before.then(() => {
          signal.removeEventListener("abort", stop);
          res();
        });
      });
      return await fn();
    } finally {
      release();
    }
  }

  private async runAnalysis(bundle: TranscriptBundle, instructions: string | undefined, progress: (f: number, stage?: string) => void, signal: AbortSignal) {
    progress(0.6, t("transcribeSrv.stageAnalysis"));
    const s = this.host.settings.value;
    const assetId = bundle.transcript.assetId;
    const next: TranscriptBundle = { transcript: bundle.transcript, analysis: bundle.analysis };
    try {
      const earlier = await this.earlierSuggestions(assetId);
      next.analysis = await analyzeTranscript(
        bundle.transcript,
        { ...this.host.agent, model: s.model, effort: s.effort, cwd: this.host.dir() },
        {
          instructions,
          signal,
          earlier,
          onProgress: (f) => progress(0.6 + f * 0.4, t("transcribeSrv.stageAnalysis")),
          onPartial: (p) => {
            if (!signal.aborted) this.host.emit({ type: "transcript", assetId, partial: { assetId, ...p } });
          },
        },
      );
    } catch (e) {
      if (signal.aborted) throw e;
      next.analysisError = (e as Error).message;
    }
    // Stopped while it answered: a pass started after it may be writing its own answer.
    if (signal.aborted) throw new Error("cancelado");
    await this.write(next);
    return { assetId, analysis: !!next.analysis && !next.analysisError, analysisError: next.analysisError };
  }
}

export function registerTranscriptRoutes(app: Express, tt: Transcripts): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((e: unknown) => {
      if (e instanceof TranscriptError) res.status(e.status).json({ error: e.message });
      else next(e);
    });
  const lang = (v: unknown) => (typeof v === "string" && /^[a-zA-Z-]{2,8}$/.test(v.trim()) ? v.trim().toLowerCase() : undefined);

  app.get("/api/transcribe/engines", (_req, res) => {
    res.json(tt.engines());
  });
  app.get(
    "/api/transcripts",
    wrap(async (_req, res) => {
      res.json(await tt.list());
    }),
  );
  app.get(
    "/api/transcripts/:assetId",
    wrap(async (req, res) => {
      const b = await tt.read(String(req.params.assetId));
      if (!b) throw new TranscriptError(404, t("transcribeSrv.notYet"));
      res.json(b);
    }),
  );
  app.post(
    "/api/transcripts/:assetId",
    wrap(async (req, res) => {
      const engine = req.body?.engine === "local" || req.body?.engine === "elevenlabs" ? (req.body.engine as TranscribeEngine) : undefined;
      res.status(202).json(await tt.start(String(req.params.assetId), { force: req.body?.force === true, language: lang(req.body?.language), engine }));
    }),
  );
  app.delete(
    "/api/transcripts/:assetId/job",
    wrap(async (req, res) => {
      res.json({ canceled: tt.cancel(String(req.params.assetId)) });
    }),
  );
  app.post(
    "/api/transcripts/:assetId/analyze",
    wrap(async (req, res) => {
      const instructions = typeof req.body?.instructions === "string" ? req.body.instructions.slice(0, 2000) : undefined;
      res.status(202).json(await tt.analyze(String(req.params.assetId), { instructions }));
    }),
  );
}
