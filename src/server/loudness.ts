/**
 * How loud each file is, for "Level volume" (`clips[].audio.level`).
 *
 * The file's first audio stream is measured by ffmpeg's `ebur128` (integrated
 * loudness in LUFS and the true peak) and the result kept per file in
 * `.chris-cache/loudness/<hash>.json`, keyed by the file's content key (path,
 * size, date): a file is measured once. The gain itself is worked out by
 * src/core/loudness.ts and stored on the clip, so the preview and the render
 * never measure anything.
 *
 * The page asks `GET /api/loudness/:assetId` and applies the gain itself (one
 * undo step); the assistant has `level_volume`, which measures and writes the
 * clips in one `updateProject`.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { hashString } from "../core/content-key.js";
import { runFfmpeg } from "../core/ffmpeg.js";
import { applyLevel, LEVEL_TARGET, levelApplies, parseEbur128, removeLevel, type LoudnessMeasure } from "../core/loudness.js";
import type { MediaInfo } from "../core/probe.js";
import { CACHE_DIR } from "../core/proxy.js";
import { fileKeyOf } from "../core/speech.js";
import { t } from "../i18n/index.js";
import type { Project } from "../schema/project.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";

/** Bump when the measurement changes: older results are made again. */
const LOUDNESS_VERSION = 1;
/** The cache folder inside `.chris-cache`. */
export const LOUDNESS_DIR = "loudness";

/** Measures a file's first audio stream. A file with no sound to read measures as silence. `progress`: how far it is (0 to 1), when the file's length is given. */
export async function measureLoudness(file: string, signal?: AbortSignal, progress?: (fraction: number) => void, seconds?: number): Promise<LoudnessMeasure> {
  let log = "";
  await runFfmpeg(["-i", file, "-map", "0:a:0", "-vn", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"], {
    signal,
    onLog: (text) => (log = text),
    ...(progress && seconds ? { onProgress: progress, totalSeconds: seconds } : {}),
  });
  return parseEbur128(log) ?? { lufs: null, peak: null };
}

export interface LoudnessHost {
  dir(): string;
  project(): Project;
  /** Probes of the project's files, by asset id. */
  media(): Map<string, MediaInfo>;
  /** Read-modify-write of the project, the same path as PUT /api/project. */
  update(fn: (current: Project) => Project, reason: string): Promise<void>;
  /** Measures a file (tests script it). Default: ffmpeg. */
  measure?: (file: string, signal?: AbortSignal, progress?: (fraction: number) => void, seconds?: number) => Promise<LoudnessMeasure>;
  /** A file asked for by the page is being measured: how far it is (0 to 1), told once per whole percent. */
  progress?: (assetId: string, fraction: number) => void;
}

export class Loudness {
  /** Measurements in course, by cache file: two askers of the same file share one run. */
  private running = new Map<string, Promise<LoudnessMeasure>>();

  constructor(private host: LoudnessHost) {}

  private cacheFile(info: MediaInfo): string {
    return path.join(this.host.dir(), CACHE_DIR, LOUDNESS_DIR, `${hashString(`${LOUDNESS_VERSION}:${fileKeyOf(info)}`)}.json`);
  }

  /** The file's loudness: from the cache when this file was measured before. */
  async of(info: MediaInfo, signal?: AbortSignal, progress?: (fraction: number) => void): Promise<LoudnessMeasure> {
    const file = this.cacheFile(info);
    try {
      const hit = JSON.parse(await readFile(file, "utf8")) as LoudnessMeasure;
      if (hit && "lufs" in hit && "peak" in hit) return { lufs: hit.lufs, peak: hit.peak };
    } catch {
      /* not measured yet */
    }
    const going = this.running.get(file);
    if (going) return going;
    const run = (async () => {
      const m = await (this.host.measure ?? measureLoudness)(info.path, signal, progress, info.duration);
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(m), "utf8");
      await rename(tmp, file);
      return m;
    })();
    this.running.set(file, run);
    try {
      return await run;
    } finally {
      this.running.delete(file);
    }
  }

  /** The loudness of an asset's file; null when the asset has no sound to measure. */
  async ofAsset(assetId: string, signal?: AbortSignal): Promise<LoudnessMeasure | null> {
    const a = this.host.project().assets.find((x) => x.id === assetId);
    const info = this.host.media().get(assetId);
    if (!a || !info || (a.type !== "video" && a.type !== "audio") || !info.hasAudio) return null;
    // One event per whole percent: ffmpeg reports several times a second, the page needs a number to show.
    let told = -1;
    const tell = this.host.progress;
    return this.of(
      info,
      signal,
      tell &&
        ((fraction) => {
          const pct = Math.floor(Math.max(0, Math.min(1, fraction)) * 100);
          if (pct === told) return;
          told = pct;
          tell(assetId, pct / 100);
        }),
    );
  }

  /** The assistant's tool. */
  extension(): ChatExtension {
    const h = this.host;
    return {
      tools: {
        level_volume: {
          description:
            `Turns "Level volume" on (or off) for clips: each clip plays at the standard loudness for speech (${LEVEL_TARGET} LUFS) whatever level its file was recorded at, so every voice sounds equally loud. The file of each clip is measured once (local, free, a few seconds per file the first time) and ONE constant gain is stored on the clip (audio.level.gain, dB, on top of audio.volume): nothing is compressed, fades, ducking and volume keyframes keep working, and every clip of the same file gets the same gain. The gain never clips: it stops where the file's loudest peak would pass the ceiling. Use it when people or files sound at different volumes ("the interviewer is too quiet", "make all the voices the same volume"). \`clips\`: the clip ids; omit for every clip of a video or audio file that is not background music (clips with audio.duck are left alone). \`off: true\` turns it off for those clips. One undo step. Returns { levelled: [{ clip, gain, lufs }], skipped? } (skipped: no sound to measure, muted, or not a video or audio file). Do not write audio.level by hand: the gain must come from a measurement. The loudness of the FINISHED video is another thing: the render's "Standard volume" brings the whole mix to -14 LUFS.`,
          shape: {
            clips: z.array(z.string()).optional().describe("Clip ids; omit for every clip with sound that is not ducked music"),
            off: z.boolean().optional().describe("true: turn it off for these clips"),
          },
          run: async (i) => {
            const p = h.project();
            const asked = Array.isArray(i.clips) ? i.clips.map(String) : undefined;
            const unknown = asked?.filter((id) => !p.clips.some((c) => c.id === id)) ?? [];
            if (unknown.length) return errorResult(`Unknown clip(s): ${unknown.join(", ")}. Nothing changed.`);
            const ids = asked ?? p.clips.filter((c) => levelApplies(p, c) && !c.audio.duck).map((c) => c.id);
            if (!ids.length) return errorResult("There is no clip with sound to level. Nothing changed.");
            if (i.off === true) {
              await h.update((cur) => removeLevel(cur, ids), "level");
              return textResult({ off: ids });
            }
            const measures: Record<string, LoudnessMeasure | undefined> = {};
            for (const id of ids) {
              const asset = p.clips.find((c) => c.id === id)!.asset;
              if (asset in measures) continue;
              measures[asset] = (await this.ofAsset(asset)) ?? undefined;
            }
            let done: ReturnType<typeof applyLevel> | undefined;
            await h.update((cur) => (done = applyLevel(cur, ids, measures)).project, "level");
            const r = done!;
            if (!r.levelled.length) return errorResult("None of these clips has sound that can be measured (silent, muted, or not a video or audio file). Nothing changed.");
            return textResult({ levelled: r.levelled, ...(r.skipped.length ? { skipped: r.skipped } : {}) });
          },
        },
      },
      label: (name, i) => (name === "level_volume" ? t(i.off === true ? "level.toolOff" : "level.toolOn") : undefined),
    };
  }
}
