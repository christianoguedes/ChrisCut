/**
 * Clips played in reverse, in the editor: the preview plays a reversed copy of the stretch of
 * the video's proxy a clip plays (src/core/reverse.ts, in chunks), cached in
 * `.chris-cache/reversed/<proxy name>_<first frame>_<last frame>.mp4`. The project snapshot
 * carries each clip's state (`reversed`: clip id → ready (with the copy's url and what it
 * covers) / working / error).
 *
 * A copy of the whole file cost about ten seconds of work per minute of video and a second
 * proxy on disk, for a clip that plays three seconds of an hour: so a copy holds what the clip
 * plays and `REVERSE_MARGIN` seconds on each side, and a trim moved outwards is already there.
 * Past the margin a new, wider copy is made as soon as the project changes; meanwhile the old
 * one still plays what it covers (`ready` with `more`) and the preview shows the rest from the
 * proxy, frame by frame. A copy inside a wider one is removed.
 *
 * `sync()` runs after every change of the project or its media: a clip whose stretch a cached
 * copy covers is ready at once; otherwise a "reverse" job makes the copy (it waits for the
 * proxy first). A failure stays on the copy until the cache is cleaned. Copies no clip uses
 * stay (undo may bring the clip back) until the cache is cleaned.
 *
 * A copy holds grid frames lo..hi of the proxy, last first; the preview shows source time p
 * at element time `mirror − p`, mirror = (hi + 1) / rate (src/engine/video-pool.ts). A copy of
 * the whole file made by an older version (`<proxy name>.mp4`) is still used.
 */
import type { Express } from "express";
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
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
  /** Seconds made on each side of what a clip plays (tests; `REVERSE_MARGIN` otherwise). */
  margin?: number;
}

/** Seconds of the file made on each side of what a clip plays: a trim moved outwards is already there. */
export const REVERSE_MARGIN = 30;

/** Grid frames lo..hi (both included) of a video's proxy. */
export interface ReversePiece {
  lo: number;
  hi: number;
}

/** Folder of the reversed preview copies. */
export function reversedFolder(dir: string): string {
  return path.join(dir, CACHE_DIR, "reversed");
}

/** Frames of a whole copy: the proxy's grid frames that start before the file's end. */
export function reversedFrames(info: Pick<MediaInfo, "duration" | "fps">): number {
  return Math.max(1, Math.ceil(info.duration * fpsValue(proxyFps(info)) - 1e-6));
}

/** The grid frames a clip playing the source seconds [from, to] shows (one to spare on each side), of `total`. */
export function playedPiece(from: number, to: number, fps: number, total: number): ReversePiece {
  const lo = Math.min(total - 1, Math.max(0, Math.floor(from * fps + 1e-6) - 1));
  return { lo, hi: Math.max(lo, Math.min(total - 1, Math.ceil(to * fps - 1e-6))) };
}

/** The copy made for a clip playing [from, to]: whole seconds, `margin` more on each side; never less than the clip shows. */
export function wantedPiece(from: number, to: number, fps: number, total: number, margin = REVERSE_MARGIN): ReversePiece {
  const played = playedPiece(from, to, fps, total);
  const lo = Math.min(played.lo, Math.max(0, Math.floor(Math.floor(from - margin) * fps + 1e-6)));
  return { lo, hi: Math.max(played.hi, Math.min(total - 1, Math.ceil(Math.ceil(to + margin) * fps - 1e-6) - 1)) };
}

const covers = (a: ReversePiece, b: ReversePiece) => a.lo <= b.lo && a.hi >= b.hi;
const size = (a: ReversePiece) => a.hi - a.lo + 1;
const shared = (a: ReversePiece, b: ReversePiece) => Math.max(0, Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) + 1);

/**
 * Which of the copies there are a clip plays from: `full` covers all it plays (the shortest
 * one); else `part` covers the most of it (none when no copy holds a frame of it).
 */
export function pieceFor<T extends ReversePiece>(pieces: T[], played: ReversePiece): { full?: T; part?: T } {
  let full: T | undefined;
  let part: T | undefined;
  for (const p of pieces) {
    if (covers(p, played)) {
      if (!full || size(p) < size(full)) full = p;
    } else if (shared(p, played) > 0 && (!part || shared(p, played) > shared(part, played))) part = p;
  }
  return full ? { full } : { part };
}

/** The copies that are inside another one (nothing is lost without them). */
export function redundantPieces<T extends ReversePiece>(pieces: T[]): T[] {
  return pieces.filter((p, i) => pieces.some((q, j) => j !== i && covers(q, p) && (size(q) > size(p) || j < i)));
}

type Cached = ReversePiece & { name: string };

/** Name of the copy of a piece of a video's proxy (named after the proxy: same file, size and proxy size, same copy). */
export function reversedName(dir: string, info: MediaInfo, piece: ReversePiece): string {
  return `${path.basename(proxyPath(dir, info), ".mp4")}_${piece.lo}_${piece.hi}.mp4`;
}

/** The copies of a video's proxy in the cache (an older version's copy of the whole file included). */
async function cachedPieces(dir: string, info: MediaInfo): Promise<Cached[]> {
  const base = path.basename(proxyPath(dir, info), ".mp4");
  const total = reversedFrames(info);
  const out: Cached[] = [];
  for (const name of await readdir(reversedFolder(dir)).catch(() => [] as string[])) {
    if (name === `${base}.mp4`) out.push({ name, lo: 0, hi: total - 1 });
    else if (name.startsWith(`${base}_`)) {
      const m = /^(\d+)_(\d+)\.mp4$/.exec(name.slice(base.length + 1));
      if (m && Number(m[1]) <= Number(m[2])) out.push({ name, lo: Number(m[1]), hi: Number(m[2]) });
    }
  }
  return out;
}

interface Making {
  progress: number;
  /** The clips waiting for this copy. */
  clips: Set<string>;
}

export class Reversals {
  private status = new Map<string, ReversedStatus>();
  private making = new Map<string, Making>();
  private failed = new Map<string, string>();
  private generation = 0;

  constructor(private readonly host: ReversedHost) {}

  /** Clip id → state, for the snapshot. */
  snapshot(): Record<string, ReversedStatus> {
    return Object.fromEntries(this.status);
  }

  /** The clips played in reverse, with the source seconds each plays. */
  private needs(): { clipId: string; assetId: string; info: MediaInfo; from: number; to: number }[] {
    const media = this.host.media();
    let clips;
    try {
      clips = resolveTimeline(this.host.project(), media, { skipMissing: true }).clips;
    } catch {
      return [];
    }
    const out = [];
    for (const c of clips) {
      const info = media.get(c.asset.id);
      if (c.reverse && info && info.kind === "video" && !info.hyperframes && info.width > 0)
        out.push({ clipId: c.clip.id, assetId: c.asset.id, info, from: c.srcIn, to: c.srcIn + c.duration * c.speed });
    }
    return out;
  }

  /** Brings every clip's state up to date and starts the work that is missing. */
  async sync(): Promise<void> {
    const gen = ++this.generation;
    const dir = this.host.dir();
    const folder = reversedFolder(dir);
    const next = new Map<string, ReversedStatus>();
    const waiting = new Map<string, Set<string>>();
    const cached = new Map<string, Cached[]>();
    for (const n of this.needs()) {
      const fps = fpsValue(proxyFps(n.info));
      const total = reversedFrames(n.info);
      let pieces = cached.get(n.assetId);
      if (!pieces) {
        pieces = await cachedPieces(dir, n.info);
        // A copy inside a wider one is not needed any more (the clip was widened past its margin).
        const extra = redundantPieces(pieces);
        for (const p of extra) await rm(path.join(folder, p.name), { force: true }).catch(() => {});
        pieces = pieces.filter((p) => !extra.includes(p));
        cached.set(n.assetId, pieces);
      }
      const ready = (p: Cached, more?: number): ReversedStatus => ({
        state: "ready",
        url: `/reversed/${encodeURIComponent(p.name)}`,
        mirror: (p.hi + 1) / fps,
        from: p.lo / fps,
        to: (p.hi + 1) / fps,
        ...(more === undefined ? {} : { more }),
      });
      const { full, part } = pieceFor(pieces, playedPiece(n.from, n.to, fps, total));
      if (full) {
        next.set(n.clipId, ready(full));
        continue;
      }
      const want = wantedPiece(n.from, n.to, fps, total, this.host.margin);
      const file = path.join(folder, reversedName(dir, n.info, want));
      const err = this.failed.get(file);
      if (err) {
        next.set(n.clipId, { state: "error", error: err });
        continue;
      }
      const m = this.making.get(file) ?? this.start(n.assetId, n.info, file, want);
      (waiting.get(file) ?? waiting.set(file, new Set()).get(file)!).add(n.clipId);
      // What an earlier copy covers keeps playing from it while the wider one is made.
      next.set(n.clipId, part ? ready(part, m.progress) : { state: "working", progress: m.progress });
    }
    if (gen !== this.generation) return;
    this.status = next;
    for (const [file, m] of this.making) m.clips = waiting.get(file) ?? new Set();
    // Copies no clip uses stay (a clip may come back with undo; Settings › Performance cleans the cache).
    if (!this.making.size) await pruneReverseParts(folder).catch(() => {});
  }

  /** Forgets what was said about the cache (it was cleaned): the copies are made again when needed. */
  forget(): void {
    this.failed.clear();
    void this.sync().catch(() => {});
  }

  private start(assetId: string, info: MediaInfo, file: string, piece: ReversePiece): Making {
    const dir = this.host.dir();
    const entry: Making = { progress: 0, clips: new Set() };
    let lastSent = 0;
    this.host.jobs.add(
      "reverse",
      path.basename(info.path),
      async ({ progress, signal }) => {
        try {
          const proxy = (await ensureProxy(dir, info, undefined, signal)) ?? info.path;
          const rate = proxyFps(info);
          await makeReversed(proxy, file, {
            lo: piece.lo,
            hi: piece.hi,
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
                let told = false;
                for (const id of entry.clips) {
                  const s = this.status.get(id);
                  if (s?.state === "working") this.status.set(id, { state: "working", progress: p });
                  else if (s?.state === "ready" && s.more !== undefined) this.status.set(id, { ...s, more: p });
                  else continue;
                  told = true;
                }
                if (told) this.host.changed();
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
    // A file of the folder itself, whatever letters the video's name has (spaces, accents).
    const inside = name === path.basename(name) && !/[\\/]/.test(name) && !name.startsWith(".") && name.endsWith(".mp4");
    if (!inside || !existsSync(file)) return void res.status(404).end();
    // The cache folder starts with a dot: allow it (the name was checked above).
    res.sendFile(file, { dotfiles: "allow", acceptRanges: true, headers: { "Cache-Control": "no-cache" } });
  });
}
