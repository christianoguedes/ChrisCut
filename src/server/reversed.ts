/**
 * Clips played in reverse, in the editor: the preview plays a reversed copy of the video's
 * proxy, made once per file (src/core/reverse.ts, in chunks) and cached in
 * `.chris-cache/reversed/<proxy name>.mp4`. The project snapshot carries each file's state
 * (`reversed`: asset id → ready (with the copy's url and length) / working / error).
 *
 * `sync()` runs after every change of the project or its media: a file a reversed clip uses
 * whose copy is cached is ready at once; otherwise a "reverse" job makes it (it waits for the
 * proxy first). A failure stays on the file until the cache is cleaned. Copies no clip uses
 * stay (undo may bring the clip back) until the cache is cleaned.
 *
 * The copy holds grid frames 0..hi of the proxy, last first (hi + 1 = `frameCount`); the
 * preview shows source time p at element time `duration − p` (src/engine/video-pool.ts).
 */
import type { Express } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { CACHE_DIR, ensureProxy, proxyFps, proxyPath } from "../core/proxy.js";
import type { MediaInfo } from "../core/probe.js";
import { makeReversed, pruneReverseParts } from "../core/reverse.js";
import { fpsValue, resolveTimeline } from "../core/timeline.js";
import type { Project } from "../schema/project.js";
import type { JobQueue } from "./jobs.js";
import type { ReversedStatus } from "./types.js";

export interface ReversedHost {
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  jobs: JobQueue;
  /** A copy became ready, or failed: send a new snapshot. */
  changed(): void;
}

const NAME = /^[\w.-]+\.mp4$/;

/** Folder of the reversed preview copies. */
export function reversedFolder(dir: string): string {
  return path.join(dir, CACHE_DIR, "reversed");
}

/** Where the reversed copy of a video's proxy goes (named after the proxy: same file, size and proxy size, same copy). */
export function reversedPath(dir: string, info: MediaInfo): string {
  return path.join(reversedFolder(dir), path.basename(proxyPath(dir, info)));
}

/** Frames of the copy: the proxy's grid frames that start before the file's end. */
export function reversedFrames(info: Pick<MediaInfo, "duration" | "fps">): number {
  return Math.max(1, Math.ceil(info.duration * fpsValue(proxyFps(info)) - 1e-6));
}

export class Reversals {
  private status = new Map<string, ReversedStatus>();
  private making = new Map<string, { progress: number }>();
  private failed = new Map<string, string>();
  private generation = 0;

  constructor(private readonly host: ReversedHost) {}

  /** Asset id → state, for the snapshot. */
  snapshot(): Record<string, ReversedStatus> {
    return Object.fromEntries(this.status);
  }

  /** Videos played in reverse by some clip. */
  private needs(): { assetId: string; info: MediaInfo }[] {
    const media = this.host.media();
    let clips;
    try {
      clips = resolveTimeline(this.host.project(), media, { skipMissing: true }).clips;
    } catch {
      return [];
    }
    const out = new Map<string, MediaInfo>();
    for (const c of clips) {
      const info = media.get(c.asset.id);
      if (c.reverse && info && info.kind === "video" && !info.hyperframes && info.width > 0) out.set(c.asset.id, info);
    }
    return [...out].map(([assetId, info]) => ({ assetId, info }));
  }

  /** Brings every file's state up to date and starts the work that is missing. */
  async sync(): Promise<void> {
    const gen = ++this.generation;
    const dir = this.host.dir();
    const next = new Map<string, ReversedStatus>();
    for (const { assetId, info } of this.needs()) {
      const file = reversedPath(dir, info);
      if (existsSync(file)) {
        const frames = reversedFrames(info);
        next.set(assetId, {
          state: "ready",
          url: `/reversed/${encodeURIComponent(path.basename(file))}`,
          duration: frames / fpsValue(proxyFps(info)),
        });
        continue;
      }
      const err = this.failed.get(file);
      if (err) {
        next.set(assetId, { state: "error", error: err });
        continue;
      }
      const m = this.making.get(file) ?? this.start(assetId, info, file);
      next.set(assetId, { state: "working", progress: m.progress });
    }
    if (gen !== this.generation) return;
    this.status = next;
    // Copies no clip uses stay (a clip may come back with undo; Settings › Performance cleans the cache).
    if (!this.making.size) await pruneReverseParts(reversedFolder(dir)).catch(() => {});
  }

  /** Forgets what was said about the cache (it was cleaned): the copies are made again when needed. */
  forget(): void {
    this.failed.clear();
    void this.sync().catch(() => {});
  }

  private start(assetId: string, info: MediaInfo, file: string): { progress: number } {
    const dir = this.host.dir();
    const entry = { progress: 0 };
    let lastSent = 0;
    this.host.jobs.add(
      "reverse",
      path.basename(info.path),
      async ({ progress, signal }) => {
        try {
          const proxy = (await ensureProxy(dir, info, undefined, signal)) ?? info.path;
          const rate = proxyFps(info);
          await makeReversed(proxy, file, {
            lo: 0,
            hi: reversedFrames(info) - 1,
            rate,
            // The proxy's size (shortest side at most 1080): bounded chunks whatever the original.
            width: Math.min(info.width, 1920),
            height: Math.min(info.height, 1920),
            kind: "preview",
            audio: info.hasAudio,
            signal,
            performance: "balanced",
            onProgress: (p) => {
              entry.progress = p;
              progress(p);
              if (p - lastSent >= 0.05) {
                lastSent = p;
                const s = this.status.get(assetId);
                if (s?.state === "working") {
                  this.status.set(assetId, { state: "working", progress: p });
                  this.host.changed();
                }
              }
            },
          });
          return { file: path.basename(file) };
        } catch (e) {
          if (!signal.aborted) this.failed.set(file, (e as Error).message);
          throw e;
        } finally {
          this.making.delete(file);
          await this.sync().catch(() => {});
          this.host.changed();
        }
      },
      { assetId, background: true },
    );
    this.making.set(file, entry);
    return entry;
  }
}

export function registerReversedRoutes(app: Express, dir: () => string): void {
  app.get("/reversed/:name", (req, res) => {
    const name = String(req.params.name);
    const file = path.join(reversedFolder(dir()), name);
    if (!NAME.test(name) || !existsSync(file)) return void res.status(404).end();
    // The cache folder starts with a dot: allow it (the name was checked above).
    res.sendFile(file, { dotfiles: "allow", acceptRanges: true, headers: { "Cache-Control": "no-cache" } });
  });
}
