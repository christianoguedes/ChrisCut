/**
 * "Remove background" in the editor: keeps, for every video clip with
 * `cutout`, the mask and preview copy of what it plays, and for every photo
 * clip its cut-out PNG (src/core/cutout.ts)
 * and its state, which the project snapshot carries (`cutout`: clip id →
 * ready / working / error).
 *
 * `sync()` runs after every change of the project or its media: a clip whose
 * files are cached is ready at once; otherwise a "cutout" job makes them (one
 * per file and range: two clips of the same part share it). A failure stays on
 * the clip until `retry()`. The render asks `ensure()`, which waits for the
 * job or makes the files.
 *
 * Preview copies are served at /cutout/<name>.webm and cut-out photos at
 * /cutout/<tag>.png (registerCutoutRoutes).
 */
import type { Express } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { getAcceleration } from "../core/gpu.js";
import {
  cutoutFolder, cutoutImageTagFor, cutoutRange, cutoutTagFor, findCutoutFile, findCutoutImage, makeCutoutFile, makeCutoutImage, pruneCutoutFiles,
  type CutoutFile, type CutoutRange,
} from "../core/cutout.js";
import type { MediaInfo } from "../core/probe.js";
import { resolveTimeline, type ResolvedClip } from "../core/timeline.js";
import type { Project } from "../schema/project.js";
import type { JobQueue } from "./jobs.js";
import type { CutoutStatus } from "./types.js";
import { t } from "../i18n/index.js";

export interface CutoutHost {
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  jobs: JobQueue;
  /** A mask became ready, or failed: send a new snapshot. */
  changed(): void;
}

/** What one clip needs. */
interface Need {
  clipId: string;
  info: MediaInfo;
  tag: string;
  range: CutoutRange;
  /** A photo: one cut-out PNG, no range. */
  image: boolean;
  /** Identifies the work: same tag and range, same files. */
  key: string;
}

/** What the browser may fetch: preview copies of videos, and cut-out photos. */
const NAME = /^[0-9a-f]+(_\d+_\d+\.webm|\.png)$/;

/** Clips that can remove their background: video files and photos (not animations, which already have transparency). */
export function canCutout(info: MediaInfo | undefined): info is MediaInfo {
  return !!info && (info.kind === "video" || info.kind === "image") && !info.hyperframes && info.width > 0 && info.height > 0;
}

export class Cutouts {
  private status = new Map<string, CutoutStatus>();
  private making = new Map<string, { promise: Promise<CutoutFile | string>; progress: number }>();
  private failed = new Map<string, string>();
  private generation = 0;

  constructor(private readonly host: CutoutHost) {}

  /** Clip id → state, for the snapshot. */
  snapshot(): Record<string, CutoutStatus> {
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
      const info = media.get(c.asset.id);
      // A clip played in reverse keeps its background (the copy only plays forwards).
      if (!c.clip.cutout || !canCutout(info) || c.reverse) continue;
      if (info.kind === "image") {
        const tag = cutoutImageTagFor(info);
        out.push({ clipId: c.clip.id, info, tag, range: { start: 0, end: 0 }, image: true, key: `${tag}_image` });
        continue;
      }
      const tag = cutoutTagFor(info);
      const range = cutoutRange(c.srcIn, c.duration * c.speed, info.duration);
      out.push({ clipId: c.clip.id, info, tag, range, image: false, key: `${tag}_${range.start}_${range.end}` });
    }
    return out;
  }

  /** Brings every clip's state up to date and starts the work that is missing. */
  async sync(): Promise<void> {
    const gen = ++this.generation;
    const dir = this.host.dir();
    const next = new Map<string, CutoutStatus>();
    const keep = new Set<string>();
    for (const n of this.needs()) {
      if (n.image) {
        const png = findCutoutImage(dir, n.tag);
        if (png) {
          keep.add(png);
          next.set(n.clipId, { state: "ready", url: `/cutout/${encodeURIComponent(path.basename(png))}`, start: 0 });
          continue;
        }
      }
      const cached = n.image ? null : await findCutoutFile(dir, n.tag, n.range);
      if (gen !== this.generation) return;
      if (cached) {
        keep.add(cached.matte);
        next.set(n.clipId, { state: "ready", url: `/cutout/${encodeURIComponent(path.basename(cached.preview))}`, start: cached.start });
        continue;
      }
      const err = this.failed.get(n.key);
      if (err) {
        next.set(n.clipId, { state: "error", error: err });
        continue;
      }
      const m = this.making.get(n.key) ?? this.start(n);
      next.set(n.clipId, { state: "working", progress: m.progress });
    }
    this.status = next;
    // Masks no clip uses: kept while work is running (a clip may come back with undo).
    if (!this.making.size && keep.size) await pruneCutoutFiles(dir, keep).catch(() => {});
  }

  private start(n: Need): { promise: Promise<CutoutFile | string>; progress: number } {
    const dir = this.host.dir();
    let resolve!: (f: CutoutFile | string) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<CutoutFile | string>((a, b) => {
      resolve = a;
      reject = b;
    });
    promise.catch(() => {});
    const entry = { promise, progress: 0 };
    let lastSent = 0;
    // The interface writes "Remove background: <file>" in its language.
    this.host.jobs.add("cutout", path.basename(n.info.path), async ({ progress, signal }) => {
      try {
        const opts = {
          signal,
          gpu: getAcceleration() === "gpu",
          onProgress: (p: number) => {
            entry.progress = p;
            progress(p);
            // The inspector shows the percentage: a new snapshot every 5%.
            if (p - lastSent >= 0.05) {
              lastSent = p;
              const s = this.status.get(n.clipId);
              if (s?.state === "working") {
                this.status.set(n.clipId, { state: "working", progress: p });
                this.host.changed();
              }
            }
          },
        };
        const f = n.image ? await makeCutoutImage(dir, n.info, n.tag, opts) : await makeCutoutFile(dir, n.info, n.tag, n.range, opts);
        resolve(f);
        return { file: path.basename(typeof f === "string" ? f : f.preview) };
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
    this.making.set(n.key, entry);
    return entry;
  }

  /** Tries the clip's background removal again after a failure. */
  async retry(clipId: string): Promise<boolean> {
    const n = this.needs().find((x) => x.clipId === clipId);
    if (!n) return false;
    this.failed.delete(n.key);
    await this.sync();
    this.host.changed();
    return true;
  }

  /** The mask of a clip for the render (waits for the job, or makes it). `clip.cutout` must be set. */
  async ensure(c: ResolvedClip, info: MediaInfo, signal?: AbortSignal): Promise<CutoutFile> {
    const tag = cutoutTagFor(info);
    const range = cutoutRange(c.srcIn, c.duration * c.speed, info.duration);
    const cached = await findCutoutFile(this.host.dir(), tag, range);
    if (cached) return cached;
    const running = this.making.get(`${tag}_${range.start}_${range.end}`);
    if (running) return running.promise as Promise<CutoutFile>;
    return makeCutoutFile(this.host.dir(), info, tag, range, { signal, gpu: getAcceleration() === "gpu" });
  }

  /** The cut-out PNG of a photo for the render (waits for the job, or makes it). */
  async ensureImage(info: MediaInfo, signal?: AbortSignal): Promise<string> {
    const tag = cutoutImageTagFor(info);
    const cached = findCutoutImage(this.host.dir(), tag);
    if (cached) return cached;
    const running = this.making.get(`${tag}_image`);
    if (running) return running.promise as Promise<string>;
    return makeCutoutImage(this.host.dir(), info, tag, { signal, gpu: getAcceleration() === "gpu" });
  }
}

export function registerCutoutRoutes(app: Express, cutouts: Cutouts, dir: () => string): void {
  app.get("/cutout/:name", (req, res) => {
    const name = String(req.params.name);
    const file = path.join(cutoutFolder(dir()), name);
    if (!NAME.test(name) || !existsSync(file)) return void res.status(404).end();
    // The cache folder starts with a dot: allow it (the name was checked above).
    res.sendFile(file, { dotfiles: "allow", headers: { "Cache-Control": "no-cache" } });
  });
  app.post("/api/cutout/:clipId/retry", (req, res, next) => {
    cutouts
      .retry(String(req.params.clipId))
      .then((ok) => (ok ? res.json({ ok: true }) : res.status(404).json({ error: t("cutout.noClip") })))
      .catch(next);
  });
}
