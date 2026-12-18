/**
 * Loudness envelopes of the project's files (src/core/audio-envelope.ts), so
 * every cut of speech lands where it is quiet (src/core/cut-refine.ts). Made
 * once per file (cache `.chris-cache/envelope`), normally right after its
 * transcription, and awaited by every server path that cuts speech: a cut on
 * the server never runs without it.
 *
 * Measured from the voice alone when DeepFilterNet is on this computer
 * (src/core/audio-envelope-node.ts), as a quiet `envelope` job: about a seventh
 * of the file's length. When one is made, the transcript's words are tightened
 * to it (`ready`, src/server/transcribe.ts) and the pages fetch it again (the
 * job's end).
 *
 * `GET /api/envelope/:assetId` hands it to the Text screen, which cuts in the
 * browser with the same code.
 */
import path from "node:path";
import type { Express } from "express";
import type { AudioEnvelope } from "../core/audio-envelope.js";
import { cachedEnvelope, ensureEnvelope, envelopeCurrent } from "../core/audio-envelope-node.js";
import type { MediaInfo } from "../core/probe.js";
import { fileKeyOf } from "../core/speech.js";
import { isAnimationAsset, type Project } from "../schema/project.js";
import type { ScriptSources } from "../core/script.js";
import type { Job, JobQueue } from "./jobs.js";

export interface EnvelopeHost {
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  /** Tests: the envelope of an asset, instead of measuring the file (undefined: none). */
  envelopeOf?: (assetId: string) => AudioEnvelope | undefined;
  /** Measuring runs as a quiet job here (the voice alone takes about a seventh of the file's length). */
  jobs?: JobQueue;
  /** An envelope was made (not read from the cache): the asset's transcript can be tightened, the pages fetch it again. */
  ready?: (assetId: string, env: AudioEnvelope) => void;
}

/** Set to "off" (the tests' setup does) to never measure a file: cuts then follow the word times only. */
const enabled = () => process.env.CHRISCUT_ENVELOPE !== "off";

export class Envelopes {
  /** Envelopes in memory, by asset id, with the content key of the file they were made from. */
  private known = new Map<string, { key: string; env: AudioEnvelope }>();
  /** Measurements running, by the file's content key. */
  private making = new Map<string, Promise<AudioEnvelope | undefined>>();
  private toldMissing = false;

  constructor(private readonly host: EnvelopeHost) {}

  /** The asset's envelope when it is already in memory (never measures). */
  knownOf(assetId: string): AudioEnvelope | undefined {
    if (this.host.envelopeOf) return this.host.envelopeOf(assetId);
    const k = this.known.get(assetId);
    const info = this.host.media().get(assetId);
    return k && info && k.key === fileKeyOf(info) ? k.env : undefined;
  }

  /**
   * The asset's envelope: in memory, else cached, else measured now as a quiet
   * `envelope` job (awaited); undefined when it has no sound or cannot be read.
   */
  async of(assetId: string, _signal?: AbortSignal): Promise<AudioEnvelope | undefined> {
    if (this.host.envelopeOf) return this.host.envelopeOf(assetId);
    if (!enabled()) return undefined;
    const asset = this.host.project().assets.find((a) => a.id === assetId);
    const info = this.host.media().get(assetId);
    if (!asset || isAnimationAsset(asset) || asset.type === "image" || !info?.hasAudio) return undefined;
    const key = fileKeyOf(info);
    const k = this.known.get(assetId);
    if (k?.key === key) return k.env;
    const cached = await cachedEnvelope(this.host.dir(), info).catch(() => null);
    if (cached && envelopeCurrent(cached)) {
      this.known.set(assetId, { key, env: cached });
      return cached;
    }
    return this.make(assetId, info, key);
  }

  private make(assetId: string, info: MediaInfo, key: string): Promise<AudioEnvelope | undefined> {
    let p = this.making.get(key);
    if (p) return p;
    p = new Promise<AudioEnvelope | undefined>((resolve) => {
      let job: Job | undefined;
      const done = (env: AudioEnvelope | undefined) => {
        this.making.delete(key);
        if (onJob) this.host.jobs?.off("job", onJob);
        resolve(env);
      };
      // A job canceled before it ran never runs its task.
      const onJob = this.host.jobs
        ? (j: Job) => {
            if (j.id === job?.id && (j.status === "canceled" || j.status === "error")) done(undefined);
          }
        : undefined;
      const task = async ({ progress, signal }: { progress: (f: number) => void; signal: AbortSignal }) => {
        try {
          const env = await ensureEnvelope(this.host.dir(), info, signal, { onProgress: (f) => progress(f) });
          this.known.set(assetId, { key, env });
          if (env.cleaner === "missing" && !this.toldMissing) {
            this.toldMissing = true;
            console.log("[envelope] deep-filter not found: cuts are placed by the loudness of the whole mix (npm run deepfilter)");
          }
          done(env);
          this.host.ready?.(assetId, env);
        } catch {
          // Never a failed job of its own: the cut falls back to the word times.
          done(undefined);
        }
      };
      if (this.host.jobs) {
        this.host.jobs.on("job", onJob!);
        job = this.host.jobs.add("envelope", path.basename(info.path), task, { quiet: true, assetId });
      } else void task({ progress: () => {}, signal: new AbortController().signal });
    });
    this.making.set(key, p);
    return p;
  }

  /** Sets each entry's envelope (awaited: the cuts made with `scripts` next need it). */
  async fill(scripts: ScriptSources): Promise<ScriptSources> {
    await Promise.all(
      [...scripts].map(async ([id, s]) => {
        const env = await this.of(id);
        if (env) s.envelope = env;
      }),
    );
    return scripts;
  }

  /** The cache folder was cleaned: nothing in memory says an envelope still exists. */
  forget(): void {
    this.known.clear();
  }
}

export function registerEnvelopeRoutes(app: Express, envelopes: Envelopes, project: () => Project): void {
  app.get("/api/envelope/:assetId", async (req, res) => {
    const id = String(req.params.assetId);
    if (!project().assets.some((a) => a.id === id)) return void res.status(404).json({ error: "unknown asset" });
    const env = await envelopes.of(id);
    if (!env) return void res.status(404).json({ error: "no sound" });
    res.json(env);
  });
}
