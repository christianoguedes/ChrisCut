/**
 * The versions of the animations the assistant changes, so a change it made
 * can be undone like any other edit (Ctrl+Z), and so deleting files inside an
 * animation's folder needs no permission (it can always be brought back).
 *
 *  - Before each assistant turn, `begin()` notes the files of every animation
 *    folder (the project's animations folder and the folders of its HyperFrames
 *    assets): each file's content goes once into
 *    `.chris-cache/animation-versions/blobs/<sha256>` (the same content is kept
 *    once, a file not changed since the last look is not read again).
 *  - At the end of the turn, the folders that changed become one version each:
 *    what was there before and what is there after (`versions.json`, the last
 *    `KEEP` versions). The interface gets them as one undo step
 *    (`POST /api/animation-versions/:id/restore` with `to: "before" | "after"`).
 *  - Restoring writes the folder back as it was (changed files rewritten,
 *    new ones removed, removed ones written again) only when the folder is still
 *    as the other side of the version left it: a folder changed since then is
 *    not overwritten (409), and the step leaves the history.
 *
 * Generated folders (renders, `.hyperframes`, `node_modules`, snapshots) are not
 * part of a version. A folder new in the turn (a new animation) is not a version:
 * undoing its clip is enough.
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Express, Request, Response } from "express";

/** Relative path (with `/`) → sha256 of the content. */
export type Manifest = Record<string, string>;

export interface AnimationVersion {
  id: string;
  /** The animation folder, relative to the project folder, with `/`. */
  folder: string;
  /** What the person asked for (the start of the message). */
  label: string;
  at: number;
  before: Manifest;
  after: Manifest;
}

/** What the interface gets: enough to name the step. */
export interface AnimationVersionSummary {
  id: string;
  folder: string;
  label: string;
}

export const ANIMATION_VERSIONS_DIR = "animation-versions";
/** Versions kept (the oldest go, with the contents no other version needs). */
const KEEP = 40;
/** A folder bigger than this is not versioned (a huge texture pack would fill the disk). */
const MAX_FOLDER_BYTES = 600 * 1024 * 1024;
const IGNORED = new Set(["renders", ".hyperframes", ".chris-cache", "node_modules", ".git", "snapshots"]);
const ID = /^[a-z0-9]{8,40}$/;

export interface AnimationVersionsHost {
  /** The project folder. */
  dir(): string;
  /** Every animation folder of the project (absolute). */
  folders(): string[];
  /** A version was recorded: the interface makes it an undo step. */
  recorded(v: AnimationVersionSummary): void;
}

const posix = (p: string) => p.split(path.sep).join("/");

async function sha256(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
}

const sameManifest = (a: Manifest, b: Manifest): boolean => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

export class AnimationVersions {
  /** Absolute file → what it was the last time it was read (not read again while size and time hold). */
  private known = new Map<string, { size: number; mtimeMs: number; sha: string }>();
  /** The folders as the running turn found them (absolute folder → manifest). */
  private pending: Map<string, Manifest> | null = null;
  private versions: AnimationVersion[] | null = null;
  private loadedFrom = "";

  constructor(private readonly h: AnimationVersionsHost) {}

  private get root(): string {
    return path.join(this.h.dir(), ".chris-cache", ANIMATION_VERSIONS_DIR);
  }
  private blob(sha: string): string {
    return path.join(this.root, "blobs", sha.slice(0, 2), sha);
  }

  /** Every animation folder, once, that exists. */
  private folders(): string[] {
    const out = new Set<string>();
    for (const f of this.h.folders()) if (existsSync(f)) out.add(path.resolve(f));
    return [...out];
  }

  /** The folder's files and their contents (each new content kept as a blob). Null: too big to keep. */
  async manifest(folder: string, keep = true): Promise<Manifest | null> {
    const out: Manifest = {};
    let bytes = 0;
    const walk = async (dir: string): Promise<boolean> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return true;
      }
      for (const e of entries) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (dir === folder && IGNORED.has(e.name)) continue;
          if (IGNORED.has(e.name) || e.name.startsWith(".")) continue;
          if (!(await walk(abs))) return false;
        } else if (e.isFile()) {
          if (e.name === ".DS_Store" || e.name.endsWith(".part")) continue;
          const st = await stat(abs).catch(() => null);
          if (!st) continue;
          bytes += st.size;
          if (bytes > MAX_FOLDER_BYTES) return false;
          let k = this.known.get(abs);
          if (!k || k.size !== st.size || k.mtimeMs !== st.mtimeMs) {
            k = { size: st.size, mtimeMs: st.mtimeMs, sha: await sha256(abs) };
            this.known.set(abs, k);
          }
          if (keep && !existsSync(this.blob(k.sha))) {
            const dest = this.blob(k.sha);
            await mkdir(path.dirname(dest), { recursive: true });
            const tmp = `${dest}.${randomBytes(4).toString("hex")}.part`;
            await copyFile(abs, tmp);
            await rename(tmp, dest);
          }
          out[posix(path.relative(folder, abs))] = k.sha;
        }
      }
      return true;
    };
    return (await walk(folder)) ? out : null;
  }

  /** The folders noted for the running turn (their files can be brought back). */
  noted(): string[] {
    return [...(this.pending?.keys() ?? [])];
  }

  /** Before the assistant's turn: notes every animation folder as it is. */
  async begin(): Promise<void> {
    const pending = new Map<string, Manifest>();
    for (const f of this.folders()) {
      const m = await this.manifest(f).catch(() => null);
      if (m) pending.set(f, m);
    }
    this.pending = pending;
  }

  /** After the turn: one version for each folder that changed. */
  async end(label: string): Promise<AnimationVersionSummary[]> {
    const pending = this.pending;
    this.pending = null;
    if (!pending) return [];
    const made: AnimationVersion[] = [];
    for (const [folder, before] of pending) {
      const after = existsSync(folder) ? await this.manifest(folder).catch(() => null) : {};
      if (!after || sameManifest(before, after)) continue;
      made.push({ id: randomBytes(8).toString("hex"), folder: posix(path.relative(this.h.dir(), folder)), label: label.replace(/\s+/g, " ").trim().slice(0, 60), at: Date.now(), before, after });
    }
    if (!made.length) return [];
    const all = [...(await this.load()), ...made];
    const drop = all.length > KEEP ? all.splice(0, all.length - KEEP) : [];
    await this.store(all);
    if (drop.length) await this.prune(all).catch(() => {});
    const out = made.map((v) => ({ id: v.id, folder: v.folder, label: v.label }));
    for (const v of out) this.h.recorded(v);
    return out;
  }

  private async load(): Promise<AnimationVersion[]> {
    // Another project was opened: its own versions.
    if (this.versions && this.loadedFrom === this.root) return this.versions;
    this.loadedFrom = this.root;
    try {
      const raw = JSON.parse(await readFile(path.join(this.root, "versions.json"), "utf8")) as { versions?: AnimationVersion[] };
      this.versions = Array.isArray(raw.versions) ? raw.versions : [];
    } catch {
      this.versions = [];
    }
    return this.versions;
  }

  private async store(all: AnimationVersion[]): Promise<void> {
    this.versions = all;
    await mkdir(this.root, { recursive: true });
    const file = path.join(this.root, "versions.json");
    const tmp = `${file}.${randomBytes(4).toString("hex")}.part`;
    await writeFile(tmp, JSON.stringify({ version: 1, versions: all }));
    await rename(tmp, file);
  }

  /** Removes the contents no version needs any more. */
  private async prune(all: AnimationVersion[]): Promise<void> {
    const used = new Set<string>();
    for (const v of all) for (const m of [v.before, v.after]) for (const sha of Object.values(m)) used.add(sha);
    const blobs = path.join(this.root, "blobs");
    for (const d of await readdir(blobs).catch(() => [] as string[])) {
      for (const f of await readdir(path.join(blobs, d)).catch(() => [] as string[])) if (!used.has(f)) await rm(path.join(blobs, d, f), { force: true });
    }
  }

  /** Forgets everything (the cache was cleaned). */
  forget(): void {
    this.versions = null;
    this.known.clear();
  }

  /**
   * Puts the folder of version `id` back as it was before (or after) it.
   * "conflict": the folder changed since (nothing written); "gone": no such version (or its contents were cleaned).
   */
  async restore(id: string, to: "before" | "after"): Promise<"ok" | "conflict" | "gone"> {
    const v = (await this.load()).find((x) => x.id === id);
    if (!v) return "gone";
    const want = to === "before" ? v.before : v.after;
    const from = to === "before" ? v.after : v.before;
    if (Object.values(want).some((sha) => !existsSync(this.blob(sha)))) return "gone";
    const folder = path.resolve(this.h.dir(), v.folder);
    const rel = path.relative(path.resolve(this.h.dir()), folder);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return "gone";
    const now = existsSync(folder) ? await this.manifest(folder, false) : {};
    if (!now) return "conflict";
    if (sameManifest(now, want)) return "ok";
    if (!sameManifest(now, from)) return "conflict";
    // Files that are not in the wanted state go; then the wanted ones are written where they differ.
    for (const f of Object.keys(now)) {
      if (f in want) continue;
      const abs = path.join(folder, ...f.split("/"));
      await rm(abs, { force: true });
      this.known.delete(abs);
      // Folders left empty by it go too (up to the animation's folder).
      for (let d = path.dirname(abs); d !== folder && d.startsWith(folder); d = path.dirname(d)) if (!(await rmdir(d).then(() => true, () => false))) break;
    }
    for (const [f, sha] of Object.entries(want)) {
      if (now[f] === sha) continue;
      const abs = path.join(folder, ...f.split("/"));
      await mkdir(path.dirname(abs), { recursive: true });
      const tmp = `${abs}.${randomBytes(4).toString("hex")}.part`;
      await copyFile(this.blob(sha), tmp);
      await rename(tmp, abs);
      this.known.delete(abs);
    }
    return "ok";
  }
}

export function registerAnimationVersionRoutes(app: Express, versions: () => AnimationVersions): void {
  app.post("/api/animation-versions/:id/restore", async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const to = (req.body as { to?: unknown } | undefined)?.to;
    if (!ID.test(id) || (to !== "before" && to !== "after")) return void res.status(400).json({ error: "bad request" });
    try {
      const r = await versions().restore(id, to);
      if (r === "ok") return void res.json({ ok: true });
      res.status(r === "conflict" ? 409 : 404).json({ error: r });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });
}
