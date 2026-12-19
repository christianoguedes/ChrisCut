/**
 * "Improve voice" in the editor: keeps, for every clip with `audio.voice`, a
 * cleaned copy of what it plays (src/core/voice.ts) and its state, which the
 * project snapshot carries (`voice`: clip id → ready / working / error).
 *
 * `sync()` runs after every change of the project or its media: a clip whose
 * cleaned file is cached is ready at once; otherwise a "voice" job makes it
 * (one per file, settings and range: two clips of the same part share it). A
 * failure stays on the clip until the settings change or `retry()`, so a
 * missing engine or an empty ElevenLabs account is not tried over and over.
 * The render asks `ensure()`, which waits for the job or makes the file.
 *
 * Cleaned files are served at /voice/<name>.flac (registerVoiceRoutes).
 */
import type { Express } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import type { MediaInfo } from "../core/probe.js";
import { resolveTimeline, type ResolvedClip } from "../core/timeline.js";
import { findVoiceFile, makeVoiceFile, pruneVoiceFiles, voiceFolder, voiceRange, voiceTagFor, type VoiceFile, type VoiceRange, type VoiceSettings } from "../core/voice.js";
import type { Project } from "../schema/project.js";
import { isolateVoice, withKeyFailover, type ElevenFetch } from "./elevenlabs.js";
import type { JobQueue } from "./jobs.js";
import type { UserSettings } from "./settings.js";
import type { VoiceStatus } from "./types.js";
import { t } from "../i18n/index.js";

export interface VoiceHost {
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  settings: UserSettings;
  jobs: JobQueue;
  fetch: ElevenFetch;
  /** A cleaned file became ready, or failed: send a new snapshot. */
  changed(): void;
}

/** What one clip needs. */
interface Need {
  clipId: string;
  info: MediaInfo;
  voice: VoiceSettings;
  tag: string;
  range: VoiceRange;
  /** Identifies the work: same tag and range, same file. */
  key: string;
}

const NAME = /^[0-9a-f]+_\d+_\d+\.flac$/;

export class Voices {
  private status = new Map<string, VoiceStatus>();
  /** Work in progress, by Need.key. */
  private making = new Map<string, { promise: Promise<VoiceFile>; progress: number; jobId: string }>();
  /** Failures, by Need.key (cleared by retry). */
  private failed = new Map<string, string>();
  private generation = 0;

  constructor(private readonly host: VoiceHost) {}

  /** Clip id → state, for the snapshot. */
  snapshot(): Record<string, VoiceStatus> {
    return Object.fromEntries(this.status);
  }

  private needs(): Need[] {
    const media = this.host.media();
    let clips: ResolvedClip[];
    try {
      clips = resolveTimeline(this.host.project(), media, { skipMissing: true }).clips;
    } catch {
      return [];
    }
    const out: Need[] = [];
    for (const c of clips) {
      const voice = c.clip.audio.voice;
      const info = media.get(c.asset.id);
      // A clip played in reverse plays its own sound backwards (the cleaned copy only plays forwards).
      if (!voice || c.reverse || !info || !info.hasAudio || info.hyperframes || (info.kind !== "video" && info.kind !== "audio")) continue;
      const tag = voiceTagFor(info, voice);
      const range = voiceRange(c.srcIn, c.duration * c.speed, info.duration);
      out.push({ clipId: c.clip.id, info, voice, tag, range, key: `${tag}_${range.start}_${range.end}` });
    }
    return out;
  }

  /** Brings every clip's state up to date and starts the work that is missing. */
  async sync(): Promise<void> {
    const gen = ++this.generation;
    const dir = this.host.dir();
    const next = new Map<string, VoiceStatus>();
    const keep = new Set<string>();
    for (const n of this.needs()) {
      const cached = await findVoiceFile(dir, n.tag, n.range);
      if (gen !== this.generation) return;
      if (cached) {
        keep.add(cached.file);
        next.set(n.clipId, { state: "ready", url: `/voice/${encodeURIComponent(path.basename(cached.file))}`, start: cached.start });
        continue;
      }
      const err = this.failed.get(n.key);
      if (err) {
        next.set(n.clipId, { state: "error", error: err, engine: n.voice.engine });
        continue;
      }
      const m = this.making.get(n.key) ?? this.start(n);
      next.set(n.clipId, { state: "working", progress: m.progress, engine: n.voice.engine });
    }
    this.status = next;
    // Cleaned files no clip uses: kept while work is running (a clip may come back with undo).
    if (!this.making.size && keep.size) await pruneVoiceFiles(dir, keep).catch(() => {});
  }

  private start(n: Need): { promise: Promise<VoiceFile>; progress: number; jobId: string } {
    const dir = this.host.dir();
    // The interface writes "Improve voice: <file>" in its language.
    const label = path.basename(n.info.path);
    let resolve!: (f: VoiceFile) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<VoiceFile>((a, b) => {
      resolve = a;
      reject = b;
    });
    promise.catch(() => {});
    const entry = { promise, progress: 0, jobId: "" };
    const job = this.host.jobs.add("voice", label, async ({ progress, signal }) => {
      try {
        const f = await makeVoiceFile(dir, n.info.path, n.tag, n.voice, n.range, {
          signal,
          onProgress: (p) => {
            entry.progress = p;
            progress(p);
          },
          isolate: n.voice.engine === "elevenlabs" ? this.isolate(signal) : undefined,
        });
        resolve(f);
        return { file: path.basename(f.file) };
      } catch (e) {
        reject(e);
        if (!signal.aborted) this.failed.set(n.key, (e as Error).message);
        throw e;
      } finally {
        this.making.delete(n.key);
        await this.sync().catch(() => {});
        this.host.changed();
      }
    });
    entry.jobId = job.id;
    this.making.set(n.key, entry);
    return entry;
  }

  private isolate(signal: AbortSignal) {
    return (audio: { name: string; type: string; data: Uint8Array }) =>
      withKeyFailover(this.host.settings, (k) => isolateVoice(this.host.fetch, k.key, audio, signal), signal);
  }

  /** Tries the clip's cleaning again after a failure. */
  async retry(clipId: string): Promise<boolean> {
    const n = this.needs().find((x) => x.clipId === clipId);
    if (!n) return false;
    this.failed.delete(n.key);
    await this.sync();
    this.host.changed();
    return true;
  }

  /**
   * The cleaned file of a clip for the render (waits for the job, or makes
   * it). `clip.audio.voice` must be set.
   */
  async ensure(c: ResolvedClip, info: MediaInfo, signal?: AbortSignal): Promise<VoiceFile> {
    const voice = c.clip.audio.voice!;
    const tag = voiceTagFor(info, voice);
    const range = voiceRange(c.srcIn, c.duration * c.speed, info.duration);
    const cached = await findVoiceFile(this.host.dir(), tag, range);
    if (cached) return cached;
    const key = `${tag}_${range.start}_${range.end}`;
    const running = this.making.get(key);
    if (running) return running.promise;
    return makeVoiceFile(this.host.dir(), info.path, tag, voice, range, { signal, isolate: voice.engine === "elevenlabs" ? this.isolate(signal ?? new AbortController().signal) : undefined });
  }
}

export function registerVoiceRoutes(app: Express, voices: Voices, dir: () => string): void {
  app.get("/voice/:name", (req, res) => {
    const name = String(req.params.name);
    const file = path.join(voiceFolder(dir()), name);
    if (!NAME.test(name) || !existsSync(file)) return void res.status(404).end();
    // The cache folder starts with a dot: allow it (the name was checked above).
    res.sendFile(file, { dotfiles: "allow", headers: { "Cache-Control": "no-cache" } });
  });
  app.post("/api/voice/:clipId/retry", (req, res, next) => {
    voices
      .retry(String(req.params.clipId))
      .then((ok) => (ok ? res.json({ ok: true }) : res.status(404).json({ error: t("voice.noClip") })))
      .catch(next);
  });
}
