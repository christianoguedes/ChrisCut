/**
 * The open project's cache (`<project>/.chris-cache`): how much disk each kind
 * of thing takes, and cleaning it (Settings › Performance).
 *
 *   GET  /api/cache                      → CacheUsage
 *   POST /api/cache/clean {kinds, all?}  → CacheCleanResult
 *
 * Rules:
 *  - Only the kinds named are cleaned. What cost money or long work
 *    (transcripts, text to speech, the ElevenLabs Voice Isolator's output, and
 *    "other", which may hold such things) is `costly`: the interface asks
 *    before removing it, and `all: true` ("everything") leaves it alone.
 *  - What a running or waiting job writes is left alone (`busy`), and so is a
 *    temporary file touched in the last minutes (a frame the assistant is
 *    looking at is rendered outside the job queue).
 *  - The conversations with the assistant live in the same folder and are not
 *    cache: never counted, never cleaned.
 *  - After a clean the app looks again at what it needs (`cleaned`): proxies
 *    are queued, animations render when idle, voice/cutout/speech come back
 *    for the clips that use them.
 *
 * A new kind is one line in `KINDS` (plus its label in
 * web/src/ui/cache-panel.ts); a folder nobody names here counts as "other".
 */
import type { Express, NextFunction, Request, Response } from "express";
import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { isFolderName, type FolderKind } from "../core/folder-names.js";
import type { MediaInfo } from "../core/probe.js";
import { CACHE_DIR } from "../core/proxy.js";
import { voiceTagFor } from "../core/voice.js";
import type { Project } from "../schema/project.js";
import type { CacheCleanResult, CacheKindUsage, CacheUsage } from "./types.js";

export interface CacheKind {
  id: string;
  /** Its entries directly inside `.chris-cache`, by name… */
  names?: string[];
  /** …or a folder named in the app's languages (src/core/folder-names.ts)… */
  folder?: FolderKind;
  /** …or by pattern (temporary files). */
  pattern?: RegExp;
  /** Cost money or long work: never part of "everything", and the interface asks first. */
  costly?: true;
  /** Job types (server/jobs.ts) and background lane kinds that write here: left alone while one runs or waits. */
  writers?: string[];
}

/** The kinds, in the order the interface lists them. "voiceIsolator" and "other" have no names: see `kindOf`. */
export const CACHE_KINDS: CacheKind[] = [
  { id: "proxies", names: ["proxies"], writers: ["proxy"] },
  { id: "animations", names: ["hyperframes"], writers: ["proxy"] },
  { id: "transcripts", folder: "transcripts", costly: true, writers: ["transcribe"] },
  { id: "speech", names: ["speech"], writers: ["speech"] },
  { id: "voice", names: ["voice"], writers: ["voice"] },
  // Files of `voice/` made by the ElevenLabs Voice Isolator for the project's clips (credits).
  { id: "voiceIsolator", costly: true, writers: ["voice"] },
  { id: "cutout", names: ["cutout"], writers: ["cutout"] },
  // Reversed copies of the proxies, for the clips played in reverse (server/reversed.ts).
  { id: "reversed", names: ["reversed"], writers: ["reverse"] },
  { id: "reframe", names: ["reframe"], writers: ["reframe"] },
  { id: "tts", names: ["tts"], costly: true, writers: ["narration"] },
  // Sound effects and music made to order (server/sounds.ts): paid with ElevenLabs credits.
  { id: "sounds", names: ["sounds"], costly: true },
  { id: "waveforms", names: ["waveforms"] },
  // The loudness of each file, to place cuts where it is quiet (core/audio-envelope-node.ts).
  { id: "envelope", names: ["envelope"], writers: ["envelope"] },
  { id: "beats", names: ["beats"] },
  // How loud each file is, for "Level volume" (server/loudness.ts): seconds per file to measure again.
  { id: "loudness", names: ["loudness"] },
  // The assistant described these (frames sent to the AI provider) or the computer worked long on them.
  { id: "visualLog", folder: "visualLog", costly: true, writers: ["visual-log"] },
  { id: "footageIndex", folder: "footageIndex", costly: true, writers: ["footage"] },
  // The search by meaning's passages of each transcript (meaning-index.ts): seconds per hour of speech to make again.
  { id: "meaningIndex", folder: "meaningIndex", writers: ["meaning"] },
  // The text read on each second of a file (screen-text-index.ts): about a quarter of an hour of work per hour of footage, like the footage index.
  { id: "screenText", folder: "screenText", costly: true, writers: ["screen-text"] },
  // The last auto edit's checkpoint: what "Undo auto edit" restores.
  { id: "autoEdit", folder: "autoEdit", costly: true, writers: ["auto-edit"] },
  // The animations as they were before each change the assistant made: what Ctrl+Z brings back.
  { id: "animationVersions", names: ["animation-versions"] },
  // Animated captions rendered for an export (render/captions.ts).
  { id: "captions", names: ["legendas"], writers: ["render", "export"] },
  // What a render or the assistant's screenshots left behind.
  { id: "temp", pattern: /^(render-|chat-frame-)/, writers: ["render", "export"] },
  { id: "other", costly: true },
];

/** A temporary file this young may be in use by work that is not a job (the assistant's frame of the timeline): not counted, not cleaned. */
const TEMP_FRESH_MS = 2 * 60_000;

/** In `.chris-cache` but not cache: the conversations with the assistant (server/chat.ts). */
const KEPT = new Set(["chats", "chat.json"]);

export interface CacheHost {
  dir(): string;
  project(): Project;
  media(): Map<string, MediaInfo>;
  /** Types of the jobs running or waiting, and the kind of the background lane's task. */
  active(): string[];
  /** After a clean (the ids that lost something): the app looks again at what it needs. */
  cleaned(kinds: string[]): Promise<void> | void;
}

/** The kind of an entry directly inside `.chris-cache` ("other" when nobody names it). */
function kindOf(name: string): string {
  for (const k of CACHE_KINDS) {
    if (k.names?.includes(name) || (k.folder && isFolderName(k.folder, name)) || k.pattern?.test(name)) return k.id;
  }
  return "other";
}

/** Tags (core/voice.ts) of the cleaned sound the project's clips get from the ElevenLabs Voice Isolator. */
function paidVoiceTags(host: CacheHost): Set<string> {
  const media = host.media();
  const tags = new Set<string>();
  for (const c of host.project().clips) {
    const voice = c.audio?.voice;
    const info = media.get(c.asset);
    if (voice?.engine === "elevenlabs" && info) tags.add(voiceTagFor(info, voice));
  }
  return tags;
}

/** Bytes and files of a file or a folder (links are not followed). */
async function measure(p: string): Promise<{ bytes: number; files: number }> {
  const st = await lstat(p).catch(() => null);
  if (!st) return { bytes: 0, files: 0 };
  if (!st.isDirectory()) return { bytes: st.size, files: 1 };
  let bytes = 0;
  let files = 0;
  for (const n of await readdir(p).catch(() => [] as string[])) {
    const m = await measure(path.join(p, n));
    bytes += m.bytes;
    files += m.files;
  }
  return { bytes, files };
}

interface Found {
  bytes: number;
  files: number;
  /** What a clean of this kind removes. */
  paths: string[];
}

async function scan(host: CacheHost): Promise<Map<string, Found>> {
  const root = path.join(host.dir(), CACHE_DIR);
  const found = new Map<string, Found>(CACHE_KINDS.map((k) => [k.id, { bytes: 0, files: 0, paths: [] }]));
  const add = async (kind: string, p: string) => {
    const f = found.get(kind)!;
    const m = await measure(p);
    f.bytes += m.bytes;
    f.files += m.files;
    f.paths.push(p);
  };
  const paid = paidVoiceTags(host);
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (KEPT.has(name)) continue;
    const full = path.join(root, name);
    const kind = kindOf(name);
    if (kind === "temp" && Date.now() - ((await lstat(full).catch(() => null))?.mtimeMs ?? 0) < TEMP_FRESH_MS) continue;
    if (kind !== "voice" || !paid.size) {
      await add(kind, full);
      continue;
    }
    // Cleaned sound is named `<tag>_<start>_<end>.flac`: the tag says which engine made it.
    for (const n of await readdir(full).catch(() => [] as string[])) await add(paid.has(n.split("_")[0]) ? "voiceIsolator" : "voice", path.join(full, n));
  }
  return found;
}

function usageOf(host: CacheHost, found: Map<string, Found>): CacheUsage {
  const active = new Set(host.active());
  const kinds: CacheKindUsage[] = CACHE_KINDS.map((k) => {
    const f = found.get(k.id)!;
    return { id: k.id, bytes: f.bytes, files: f.files, ...(k.costly ? { costly: true as const } : {}), ...(k.writers?.some((w) => active.has(w)) ? { busy: true as const } : {}) };
  });
  return { dir: path.join(host.dir(), CACHE_DIR), bytes: kinds.reduce((n, k) => n + k.bytes, 0), kinds };
}

export async function cacheUsage(host: CacheHost): Promise<CacheUsage> {
  return usageOf(host, await scan(host));
}

export class CacheError extends Error {}

/**
 * Removes what the named kinds hold. `all`: every kind that is not costly, plus
 * the ones named. A kind a job is writing is skipped. Throws CacheError for an
 * unknown kind.
 */
export async function cleanCache(host: CacheHost, o: { kinds?: string[]; all?: boolean }): Promise<CacheCleanResult> {
  const named = o.kinds ?? [];
  const unknown = named.find((id) => !CACHE_KINDS.some((k) => k.id === id));
  if (unknown !== undefined) throw new CacheError(`unknown cache kind: ${unknown}`);
  const wanted = CACHE_KINDS.filter((k) => named.includes(k.id) || (o.all && !k.costly));
  const before = await scan(host);
  const active = new Set(host.active());
  const skipped: CacheCleanResult["skipped"] = [];
  const tried: string[] = [];
  for (const k of wanted) {
    const f = before.get(k.id)!;
    if (!f.paths.length) continue;
    if (k.writers?.some((w) => active.has(w))) {
      skipped.push({ id: k.id, reason: "busy" });
      continue;
    }
    tried.push(k.id);
    // A file held open (Windows) stays: the sizes after it say what really went.
    for (const p of f.paths) await rm(p, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
  const after = await scan(host);
  const cleaned = tried.map((id) => ({ id, bytes: before.get(id)!.bytes - after.get(id)!.bytes })).filter((c) => c.bytes > 0 || !after.get(c.id)!.paths.length);
  if (cleaned.length) await host.cleaned(cleaned.map((c) => c.id));
  return { cleaned, skipped, usage: usageOf(host, after) };
}

export function registerCacheRoutes(app: Express, host: CacheHost): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
  app.get(
    "/api/cache",
    wrap(async (_req, res) => {
      res.json(await cacheUsage(host));
    }),
  );
  app.post(
    "/api/cache/clean",
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { kinds?: unknown; all?: unknown };
      const kinds = Array.isArray(b.kinds) ? b.kinds.map(String) : [];
      if (!kinds.length && b.all !== true) return res.status(400).json({ error: "missing `kinds`" });
      try {
        res.json(await cleanCache(host, { kinds, all: b.all === true }));
      } catch (e) {
        if (e instanceof CacheError) return res.status(400).json({ error: e.message });
        throw e;
      }
    }),
  );
}
