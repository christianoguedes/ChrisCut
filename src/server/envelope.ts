/**
 * Loudness envelopes of the project's files (src/core/audio-envelope.ts), so
 * every cut of speech lands where it is quiet (src/core/cut-refine.ts). Made
 * once per file (cache `.chris-cache/envelope`), normally right after its
 * transcription, and awaited by every server path that cuts speech: a cut on
 * the server never runs without it.
 *
 * `GET /api/envelope/:assetId` hands it to the Text screen, which cuts in the
 * browser with the same code.
 */
import type { Express } from "express";
import type { AudioEnvelope } from "../core/audio-envelope.js";
import { ensureEnvelope } from "../core/audio-envelope-node.js";
import type { MediaInfo } from "../core/probe.js";
import { fileKeyOf } from "../core/speech.js";
import { isAnimationAsset, type Project } from "../schema/project.js";
import type { ScriptSources } from "../core/script.js";

export interface EnvelopeHost {
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  /** Tests: the envelope of an asset, instead of measuring the file (undefined: none). */
  envelopeOf?: (assetId: string) => AudioEnvelope | undefined;
}

/** Set to "off" (the tests' setup does) to never measure a file: cuts then follow the word times only. */
const enabled = () => process.env.CHRISCUT_ENVELOPE !== "off";

export class Envelopes {
  /** Envelopes in memory, by asset id, with the content key of the file they were made from. */
  private known = new Map<string, { key: string; env: AudioEnvelope }>();

  constructor(private readonly host: EnvelopeHost) {}

  /** The asset's envelope (measured now when missing); undefined when it has no sound or cannot be read. */
  async of(assetId: string, signal?: AbortSignal): Promise<AudioEnvelope | undefined> {
    if (this.host.envelopeOf) return this.host.envelopeOf(assetId);
    if (!enabled()) return undefined;
    const asset = this.host.project().assets.find((a) => a.id === assetId);
    const info = this.host.media().get(assetId);
    if (!asset || isAnimationAsset(asset) || asset.type === "image" || !info?.hasAudio) return undefined;
    const key = fileKeyOf(info);
    const k = this.known.get(assetId);
    if (k?.key === key) return k.env;
    try {
      const env = await ensureEnvelope(this.host.dir(), info, signal);
      this.known.set(assetId, { key, env });
      return env;
    } catch {
      return undefined;
    }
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
