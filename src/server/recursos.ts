/**
 * The library (called "resources" / `recursos` in the code and for the
 * assistant): a folder of reusable media shared by every project, shown as it
 * is on disk, to any depth. A subfolder made in the file manager appears in
 * the app; a folder made in the app is a real folder. Adding always COPIES a
 * file into the chosen folder.
 *
 * `.recursos.json` at the root (the sidecar, version 2) keeps, per file
 * (`files[<rel>]`): credit, license, source, catalogId, fingerprint, tags,
 * description, preset, with; and per folder (`folders[<rel>]`, "" = the root):
 * note, preset. Keys are paths relative to the root, always with "/". Unknown
 * keys are kept when the file is rewritten. A preset
 * (src/core/resource-preset.ts) is what a clip made from the file gets; folders
 * pass theirs down. The four old category folders (transitions, logos,
 * bumpers, music) become ordinary folders with a preset, once (`prepare`).
 *
 * An animation is a directory with `remotion.chris.json` (Remotion) or
 * `index.html` (HyperFrames): one item, never opened by the walk.
 *
 * Default folder: <Documents>/ChrisCut/<Resources> (override with
 * CHRISCUT_RECURSOS, `serve --recursos <folder>` or the `recursosDir` setting).
 */
import { createWriteStream, existsSync, readdirSync, type Dirent } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isFolderName } from "../core/folder-names.js";
import type { MediaInfo, ProbeCache } from "../core/probe.js";
import { REMOTION_MARKER } from "../core/remotion.js";
import { compactPreset, parsePreset, presetChain, resolvePreset, ResourcePresetSchema, STARTER_PRESETS, type ResolvedPreset, type ResourcePreset } from "../core/resource-preset.js";
import { AUDIO_EXT, IMAGE_EXT, kindOfName, VIDEO_EXT, type ResourceOutline } from "../core/resources-text.js";
import { t } from "../i18n/index.js";
import { appDocumentsDir } from "./app-dirs.js";
import type { MusicCatalog } from "./catalog.js";
import { fileFingerprint } from "./file-fingerprint.js";
import { localizedPath } from "./localized-paths.js";
import type { MetaPatch, RecursoFolder, RecursoItem, RecursosState } from "./types.js";

/** The media a library item may be (the union of the three lists of src/core/resources-text.ts). */
export const MEDIA_EXT = new RegExp(`(?:${[VIDEO_EXT, IMAGE_EXT, AUDIO_EXT].map((r) => r.source).join("|")})`, "i");

/** Folders deeper than this are not opened. */
export const MAX_DEPTH = 8;
/** Files listed at most (the walk stops after that many). */
export const MAX_ITEMS = 5000;
export const MAX_TAGS = 12;
export const MAX_TAG = 40;
export const MAX_DESCRIPTION = 300;
export const MAX_NOTE = 200;
export const MAX_CREDIT = 500;
export const MAX_LICENSE = 80;
export const MAX_SOURCE = 500;

/** Documents/ChrisCut/<Resources> (an existing one in any language, else in the app's language). */
export function defaultRecursosDir(): string {
  return process.env.CHRISCUT_RECURSOS || process.env.CHRIS_EDITOR_RECURSOS || localizedPath(appDocumentsDir(), "resources");
}

interface FileEntry {
  credit?: string;
  license?: string;
  source?: string;
  catalogId?: string;
  fingerprint?: string;
  tags?: string[];
  description?: string;
  preset?: unknown;
  with?: string;
  [k: string]: unknown;
}
interface FolderEntry {
  note?: string;
  preset?: unknown;
  [k: string]: unknown;
}
interface Sidecar {
  version?: number;
  files: Record<string, FileEntry>;
  folders: Record<string, FolderEntry>;
  [k: string]: unknown;
}

export class RecursosError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const SKIP = new Set(["node_modules", "thumbs.db", "desktop.ini"]);
const skipName = (n: string) => n.startsWith(".") || SKIP.has(n.toLowerCase());
const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A folder or file name the app may create: no separators, no reserved names, nothing hidden. */
export function safeSegment(name: string): string {
  const n = String(name ?? "").trim();
  const bad =
    !n ||
    n === "." ||
    n === ".." ||
    n.startsWith(".") ||
    /[\\/:*?"<>|]/.test(n) ||
    // eslint-disable-next-line no-control-regex
    /[\x00-\x1f\x7f]/.test(n) ||
    /[ .]$/.test(n) ||
    WIN_RESERVED.test(n) ||
    n.length > 120;
  if (bad) throw new RecursosError(t("recursos.badName", { name: n || String(name ?? "") }));
  return n;
}

/** "A/B" → "A/B" with every segment checked ("" stays ""). */
export function safeRel(rel: string): string {
  const parts = String(rel ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.map(safeSegment).join("/");
}

/** A relative path from a request: "/" separators, no leading or trailing slash. */
export function cleanRel(rel: unknown): string {
  return String(rel ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

const parentOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const baseOf = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);
const under = (key: string, rel: string) => key === rel || key.startsWith(`${rel}/`);
const sortNames = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** Runs `fn` over `items`, at most `n` at a time. */
async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** An animation folder's engine, or undefined when the directory is an ordinary folder. */
export function animationEngine(dir: string): "remotion" | "hyperframes" | undefined {
  if (existsSync(path.join(dir, REMOTION_MARKER))) return "remotion";
  if (existsSync(path.join(dir, "index.html"))) return "hyperframes";
  return undefined;
}

/** One file (or animation folder) found by the walk. */
interface Found {
  rel: string;
  abs: string;
  engine?: "remotion" | "hyperframes";
}

export interface RecursosOptions {
  /** Which optional animation engines are installed (an item of one that is not is `unavailable`). */
  engines?: () => { remotion: boolean };
  /** Measures a file's background colour (src/server/recurso-detect.ts); absent: nothing is measured. */
  detect?: (file: string, info: MediaInfo) => Promise<{ color: string } | null>;
}

export type NoticedChroma = { color: string; similarity: number; blend: number };

export class Recursos {
  private queue: Promise<unknown> = Promise.resolve();
  private prepared: Promise<void> | null = null;
  private brokenLogged = false;

  constructor(
    readonly dir: string,
    private readonly probes: ProbeCache,
    private readonly o: RecursosOptions = {},
  ) {}

  private get sidecarFile(): string {
    return path.join(this.dir, ".recursos.json");
  }

  /** The sidecar as stored; `broken` when it exists but cannot be read as JSON. */
  private async readSidecar(): Promise<{ s: Sidecar; broken: boolean }> {
    let raw: string;
    try {
      raw = await readFile(this.sidecarFile, "utf8");
    } catch {
      // No sidecar yet: version 0, so the starter folders get their presets once (prepare).
      return { s: { version: 0, files: {}, folders: {} }, broken: false };
    }
    try {
      const j = JSON.parse(raw) as Partial<Sidecar>;
      if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("not an object");
      const s = { ...j, files: j.files && typeof j.files === "object" ? j.files : {}, folders: j.folders && typeof j.folders === "object" ? j.folders : {} } as Sidecar;
      return { s, broken: false };
    } catch (e) {
      if (!this.brokenLogged) {
        this.brokenLogged = true;
        console.warn(`[recursos] ${this.sidecarFile} cannot be read (${(e as Error).message}); starting from empty`);
      }
      return { s: { version: 2, files: {}, folders: {} }, broken: true };
    }
  }

  private async sidecar(): Promise<Sidecar> {
    return (await this.readSidecar()).s;
  }

  /** Every change to the sidecar goes through here, one at a time: read, change, write (temporary file + rename). */
  private change<R>(fn: (s: Sidecar) => R | Promise<R>): Promise<R> {
    const run = async (): Promise<R> => {
      const { s, broken } = await this.readSidecar();
      const before = JSON.stringify(s);
      const r = await fn(s);
      for (const [k, v] of Object.entries(s.files)) if (!v || !Object.keys(v).length) delete s.files[k];
      for (const [k, v] of Object.entries(s.folders)) if (!v || !Object.keys(v).length) delete s.folders[k];
      const after = JSON.stringify(s);
      if (after !== before || broken) {
        await mkdir(this.dir, { recursive: true });
        if (broken) await copyFile(this.sidecarFile, path.join(this.dir, ".recursos.broken.json")).catch(() => {});
        const tmp = `${this.sidecarFile}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(tmp, JSON.stringify(s, null, 2), "utf8");
        await rename(tmp, this.sidecarFile);
      }
      return r;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Once per object: make the folder, seed an empty one with the four starter folders, migrate an old sidecar. */
  private prepare(): Promise<void> {
    if (!this.prepared) {
      this.prepared = (async () => {
        await mkdir(this.dir, { recursive: true });
        const names = await readdir(this.dir).catch(() => [] as string[]);
        if (!names.some((n) => !n.startsWith("."))) {
          for (const kind of ["transitions", "logos", "bumpers", "music"] as const) await mkdir(localizedPath(this.dir, kind), { recursive: true });
        }
        const { s } = await this.readSidecar();
        if (s.version !== 2) {
          await this.change(async (s) => {
            if (s.version === 2) return;
            const dirs = (await readdir(this.dir, { withFileTypes: true }).catch(() => [] as Dirent[])).filter((d) => d.isDirectory() && !skipName(d.name));
            for (const d of dirs)
              for (const kind of ["transitions", "logos", "bumpers", "music"] as const)
                if (isFolderName(kind, d.name) && !s.folders[d.name]) s.folders[d.name] = { preset: structuredClone(STARTER_PRESETS[kind]) };
            s.version = 2;
          });
        }
      })();
      this.prepared.catch(() => (this.prepared = null));
    }
    return this.prepared;
  }

  /** Absolute path of a library-relative path; refuses anything outside the folder ("" is the root itself). */
  resolve(rel: string, o: { root?: boolean } = {}): string {
    // Library paths are relative: an absolute path or a drive letter is refused, never read as relative.
    if (/^(?:[\\/]|[a-zA-Z]:)/.test(String(rel ?? ""))) throw new RecursosError(t("recursos.outside"), 403);
    const abs = path.resolve(this.dir, ...cleanRel(rel).split("/").filter(Boolean));
    const r = path.relative(this.dir, abs);
    if (!r && o.root) return abs;
    if (!r || r.startsWith("..") || path.isAbsolute(r)) throw new RecursosError(t("recursos.outside"), 403);
    return abs;
  }

  private rel(abs: string): string {
    return path.relative(this.dir, abs).split(path.sep).join("/");
  }

  /** The music folder (downloads of the music catalog), with the old music preset the first time. */
  async musicFolder(): Promise<string> {
    await this.prepare();
    const abs = localizedPath(this.dir, "music");
    await mkdir(abs, { recursive: true });
    const name = this.rel(abs);
    await this.change((s) => {
      if (!s.folders[name]) s.folders[name] = { preset: structuredClone(STARTER_PRESETS.music) };
    });
    return abs;
  }

  // ---------------------------------------------------------------- reading

  /** The walk: folders (with their files) to MAX_DEPTH, at most MAX_ITEMS files; links never followed. */
  private async walk(): Promise<{ folders: Map<string, { files: Found[]; sub: string[] }>; truncated: boolean; count: number }> {
    const folders = new Map<string, { files: Found[]; sub: string[] }>();
    let count = 0;
    let truncated = false;
    const visit = async (rel: string, depth: number) => {
      const entry = { files: [] as Found[], sub: [] as string[] };
      folders.set(rel, entry);
      const abs = rel ? path.join(this.dir, ...rel.split("/")) : this.dir;
      const dirents = (await readdir(abs, { withFileTypes: true }).catch(() => [] as Dirent[])).sort((a, b) => sortNames(a.name, b.name));
      for (const d of dirents) {
        if (skipName(d.name)) continue;
        const childRel = rel ? `${rel}/${d.name}` : d.name;
        const childAbs = path.join(abs, d.name);
        if (d.isDirectory()) {
          const engine = animationEngine(childAbs);
          if (engine) {
            if (count >= MAX_ITEMS) {
              truncated = true;
              continue;
            }
            count++;
            entry.files.push({ rel: childRel, abs: childAbs, engine });
            continue;
          }
          if (depth >= MAX_DEPTH) {
            truncated = true;
            continue;
          }
          entry.sub.push(childRel);
          await visit(childRel, depth + 1);
        } else if (d.isFile() && MEDIA_EXT.test(d.name)) {
          if (count >= MAX_ITEMS) {
            truncated = true;
            continue;
          }
          count++;
          entry.files.push({ rel: childRel, abs: childAbs });
        }
      }
    };
    await visit("", 1);
    return { folders, truncated, count };
  }

  private folderPreset(s: Sidecar): (folder: string) => ResourcePreset | undefined {
    return (folder) => parsePreset(s.folders[folder]?.preset);
  }

  /** Builds one item (stat, probe, sidecar, chain). */
  private async buildItem(f: Found, s: Sidecar, assetOf: (abs: string) => string | undefined): Promise<RecursoItem> {
    const name = baseOf(f.rel);
    const folder = parentOf(f.rel);
    const e = s.files[f.rel] ?? {};
    const own = parsePreset(e.preset);
    const resolved = compactPreset(resolvePreset(presetChain(f.rel, this.folderPreset(s), own), name));
    const item: RecursoItem = { path: f.rel, name, folder, size: 0 };
    if (f.engine) {
      item.kind = "animation";
      item.engine = f.engine;
      if (f.engine === "remotion" && !(this.o.engines?.().remotion ?? false)) item.unavailable = "remotion";
      if (f.engine === "hyperframes") {
        const info = await this.probes.get(path.join(f.abs, "index.html")).catch(() => undefined);
        if (info) {
          item.duration = info.duration || undefined;
          item.width = info.width || undefined;
          item.height = info.height || undefined;
          const vars = info.hyperframes?.variables ?? [];
          if (vars.length) item.variables = vars.map((v) => ({ name: v.id, value: v.default === undefined || v.default === null ? "" : String(v.default) }));
        }
      }
    } else {
      item.size = (await stat(f.abs).catch(() => null))?.size ?? 0;
      const info = await this.probes.get(f.abs).catch(() => undefined);
      if (info) {
        item.kind = info.kind;
        item.duration = info.duration || undefined;
        item.width = info.width || undefined;
        item.height = info.height || undefined;
        item.hasAudio = info.hasAudio;
        if (info.alpha) item.alpha = true;
      }
    }
    for (const k of ["credit", "license", "source", "catalogId", "description", "with"] as const) if (typeof e[k] === "string" && e[k]) item[k] = e[k] as string;
    if (Array.isArray(e.tags) && e.tags.length) item.tags = e.tags.map(String);
    if (own && Object.keys(own).length) item.own = own;
    if (resolved) item.preset = resolved;
    const asset = assetOf(f.engine === "hyperframes" ? path.join(f.abs, "index.html") : f.engine === "remotion" ? path.join(f.abs, REMOTION_MARKER) : f.abs);
    if (asset) item.assetId = asset;
    return item;
  }

  /** The whole tree, with media info; `assetOf` tells which files are already in the project. */
  async list(assetOf: (abs: string) => string | undefined): Promise<Omit<RecursosState, "isDefault" | "fixed">> {
    await this.prepare();
    const w = await this.walk();
    let s = await this.sidecar();
    if (await this.followRenamed(w, s)) s = await this.sidecar();
    const all = [...w.folders.values()].flatMap((f) => f.files);
    const items = new Map<string, RecursoItem>();
    await mapLimit(all, 4, async (f) => items.set(f.rel, await this.buildItem(f, s, assetOf)));
    const build = (rel: string): RecursoFolder => {
      const e = w.folders.get(rel)!;
      const note = s.folders[rel]?.note;
      const own = parsePreset(s.folders[rel]?.preset);
      return {
        path: rel,
        name: rel ? baseOf(rel) : path.basename(this.dir),
        ...(typeof note === "string" && note ? { note } : {}),
        ...(own && Object.keys(own).length ? { own } : {}),
        folders: e.sub.map(build),
        items: e.files.map((f) => items.get(f.rel)!),
      };
    };
    return { dir: this.dir, root: build(""), total: all.length, ...(w.truncated ? { truncated: true } : {}) };
  }

  /** One item, without walking the tree. */
  async item(rel0: string, assetOf: (abs: string) => string | undefined = () => undefined): Promise<RecursoItem | undefined> {
    await this.prepare();
    const rel = cleanRel(rel0);
    const abs = this.resolve(rel);
    const st = await stat(abs).catch(() => null);
    if (!st) return undefined;
    let f: Found;
    if (st.isDirectory()) {
      const engine = animationEngine(abs);
      if (!engine) return undefined;
      f = { rel, abs, engine };
    } else if (st.isFile() && MEDIA_EXT.test(abs)) f = { rel, abs };
    else return undefined;
    return this.buildItem(f, await this.sidecar(), assetOf);
  }

  /** The tree without probing: folder paths, counts per kind, notes and presets (for the `<resources>` block). */
  async outline(): Promise<ResourceOutline> {
    await this.prepare();
    const w = await this.walk();
    const s = await this.sidecar();
    const folders: ResourceOutline["folders"] = [];
    const order = (rel: string) => {
      const e = w.folders.get(rel)!;
      const counts = { video: 0, image: 0, audio: 0, animation: 0, remotion: 0 };
      for (const f of e.files) {
        if (f.engine === "remotion") counts.remotion++;
        else if (f.engine) counts.animation++;
        else {
          const k = kindOfName(f.rel);
          if (k) counts[k]++;
        }
      }
      const note = s.folders[rel]?.note;
      const own = parsePreset(s.folders[rel]?.preset);
      folders.push({ path: rel, counts, ...(typeof note === "string" && note ? { note } : {}), ...(own && Object.keys(own).length ? { own } : {}) });
      for (const sub of e.sub) order(sub);
    };
    order("");
    return { dir: this.dir, total: w.count, folders, ...(w.truncated ? { truncated: true } : {}) };
  }

  /**
   * Entries whose file is gone and files with no entry: when the fingerprints
   * match, the entry follows the file (renamed or moved in the file manager).
   * An orphan with no match stays (the file may be on a drive not connected).
   */
  private async followRenamed(w: Awaited<ReturnType<Recursos["walk"]>>, s: Sidecar): Promise<boolean> {
    const found = new Set([...w.folders.values()].flatMap((f) => f.files.filter((x) => !x.engine).map((x) => x.rel)));
    const orphans = Object.entries(s.files).filter(([rel, e]) => e.fingerprint && !found.has(rel) && !existsSync(path.join(this.dir, ...rel.split("/"))));
    if (!orphans.length) return false;
    const fresh = [...found].filter((rel) => !s.files[rel]);
    if (!fresh.length) return false;
    const byPrint = new Map<string, string>();
    for (const rel of fresh) {
      const fp = await fileFingerprint(path.join(this.dir, ...rel.split("/"))).catch(() => null);
      if (fp && !byPrint.has(fp)) byPrint.set(fp, rel);
    }
    const moves = orphans.map(([from, e]) => [from, byPrint.get(e.fingerprint!)] as const).filter((m): m is readonly [string, string] => !!m[1]);
    if (!moves.length) return false;
    await this.change((s2) => {
      for (const [from, to] of moves) {
        if (!s2.files[from] || s2.files[to]) continue;
        s2.files[to] = s2.files[from];
        delete s2.files[from];
        for (const e of Object.values(s2.files)) if (e.with === from) e.with = to;
      }
    });
    return true;
  }

  // ---------------------------------------------------------------- adding

  /** A folder relative path checked and made (`""` = the root). */
  private async target(folder0: string): Promise<{ rel: string; abs: string }> {
    const rel = safeRel(folder0);
    const abs = rel ? this.resolve(rel) : this.dir;
    if (existsSync(abs) && !(await stat(abs)).isDirectory()) throw new RecursosError(t("recursos.exists", { name: rel }), 409);
    await mkdir(abs, { recursive: true });
    return { rel, abs };
  }

  /** A library file with the same content as `file` (by size, then fingerprint), if there is one. */
  async duplicateOf(file: string): Promise<string | undefined> {
    const size = (await stat(file).catch(() => null))?.size;
    if (size === undefined) return undefined;
    const w = await this.walk();
    const same: string[] = [];
    for (const f of [...w.folders.values()].flatMap((x) => x.files)) {
      if (f.engine) continue;
      if ((await stat(f.abs).catch(() => null))?.size === size) same.push(f.rel);
    }
    if (!same.length) return undefined;
    const want = await fileFingerprint(file);
    const s = await this.sidecar();
    const store: Record<string, string> = {};
    let hit: string | undefined;
    for (const rel of same) {
      let fp = s.files[rel]?.fingerprint;
      if (!fp) {
        fp = await fileFingerprint(path.join(this.dir, ...rel.split("/"))).catch(() => undefined);
        if (fp) store[rel] = fp;
      }
      if (fp === want) {
        hit = rel;
        break;
      }
    }
    if (Object.keys(store).length)
      await this.change((s2) => {
        for (const [rel, fp] of Object.entries(store)) s2.files[rel] = { ...s2.files[rel], fingerprint: fp };
      });
    return hit;
  }

  /** After a file was added: its fingerprint, and what was noticed (a solid background colour). */
  private async afterAdd(rel: string, abs: string): Promise<NoticedChroma | undefined> {
    const fp = await fileFingerprint(abs).catch(() => undefined);
    const chroma = await this.measure(abs);
    let noticed: NoticedChroma | undefined;
    await this.change((s) => {
      const e: FileEntry = { ...s.files[rel] };
      if (fp) e.fingerprint = fp;
      if (chroma) {
        // A folder that already says "files here are keyed": the measure only corrects the colour.
        const inherited = resolvePreset(presetChain(rel, this.folderPreset(s)).slice(0, -1));
        if (inherited.chromaKey && !parsePreset(e.preset)?.chromaKey) e.preset = { ...(parsePreset(e.preset) ?? {}), chromaKey: { color: chroma.color } };
        else noticed = chroma;
      }
      s.files[rel] = e;
    });
    return noticed;
  }

  /** The background colour of a picture, measured on this computer (no AI); null when it has none. */
  async measure(abs: string): Promise<NoticedChroma | null> {
    if (!this.o.detect || !MEDIA_EXT.test(abs)) return null;
    const info = await this.probes.get(abs).catch(() => undefined);
    if (!info || (info.kind !== "video" && info.kind !== "image") || info.alpha) return null;
    const r = await this.o.detect(abs, info).catch(() => null);
    return r ? { color: r.color, similarity: 0.15, blend: 0.08 } : null;
  }

  /** `measure` for a library item. */
  async detect(rel: string): Promise<NoticedChroma | null> {
    const abs = this.resolve(cleanRel(rel));
    if (!existsSync(abs)) throw new RecursosError(t("recursos.notFound", { f: rel }), 404);
    return this.measure(abs);
  }

  /** Copies files from this computer into a folder of the library (`""` = the root). */
  async addFiles(folder: string, files: string[], o: { allowDuplicates?: boolean; name?: string } = {}): Promise<{ paths: string[]; duplicates: { name: string; existing: string }[]; noticed: { path: string; chroma: NoticedChroma }[] }> {
    await this.prepare();
    for (const f of files) {
      const st = await stat(f).catch(() => null);
      if (!st) throw new RecursosError(t("recursos.notFound", { f }), 404);
      if (st.isDirectory() || !MEDIA_EXT.test(f)) throw new RecursosError(t("recursos.badType", { name: path.basename(f) }));
    }
    const dest = await this.target(folder);
    const out = { paths: [] as string[], duplicates: [] as { name: string; existing: string }[], noticed: [] as { path: string; chroma: NoticedChroma }[] };
    for (const f of files) {
      if (!o.allowDuplicates) {
        const existing = await this.duplicateOf(f);
        if (existing) {
          out.duplicates.push({ name: path.basename(f), existing });
          continue;
        }
      }
      let name = path.basename(f);
      if (o.name) name = withExt(safeSegment(o.name), path.extname(f));
      const abs = freeName(dest.abs, name);
      await copyFile(f, abs);
      const rel = this.rel(abs);
      out.paths.push(rel);
      const chroma = await this.afterAdd(rel, abs);
      if (chroma) out.noticed.push({ path: rel, chroma });
    }
    return out;
  }

  /** Saves an uploaded stream (a drop from a browser) into a folder of the library. */
  async addStream(folder: string, name: string, body: NodeJS.ReadableStream, o: { allowDuplicates?: boolean } = {}): Promise<{ path?: string; duplicate?: { name: string; existing: string }; noticed?: NoticedChroma }> {
    await this.prepare();
    const clean = path.basename(String(name).replace(/\\/g, "/")).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
    if (!clean || !MEDIA_EXT.test(clean)) throw new RecursosError(t("recursos.badType2", { name }));
    const dest = await this.target(folder);
    const tmp = path.join(dest.abs, `.${clean}.${Date.now()}.upload`);
    try {
      await pipeline(body, createWriteStream(tmp));
      if (!o.allowDuplicates) {
        const existing = await this.duplicateOf(tmp);
        if (existing) {
          await rm(tmp, { force: true });
          return { duplicate: { name: clean, existing } };
        }
      }
      const abs = freeName(dest.abs, clean);
      await rename(tmp, abs);
      const rel = this.rel(abs);
      const noticed = await this.afterAdd(rel, abs);
      return { path: rel, ...(noticed ? { noticed } : {}) };
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  }

  /** Copies a whole folder (an animation) into the library; `copy` does the copying (src/server/animation-import.ts). */
  async addFolder(folder: string, copy: (dest: string) => Promise<string>): Promise<string> {
    await this.prepare();
    const dest = await this.target(folder);
    const abs = await copy(dest.abs);
    return this.rel(abs);
  }

  // ---------------------------------------------------------------- folders, moving, deleting

  /** A name clash in a folder, ignoring case (Windows and the Mac ignore it). */
  private async clash(parentAbs: string, name: string, except?: string): Promise<boolean> {
    const names = await readdir(parentAbs).catch(() => [] as string[]);
    return names.some((n) => n.toLowerCase() === name.toLowerCase() && n !== except);
  }

  /** Makes a folder (relative path). */
  async mkdir(rel0: string): Promise<string> {
    await this.prepare();
    const rel = safeRel(rel0);
    if (!rel) throw new RecursosError(t("recursos.badName", { name: String(rel0) }));
    const abs = this.resolve(rel);
    const parent = path.dirname(abs);
    if (existsSync(abs) || (await this.clash(parent, path.basename(abs)))) throw new RecursosError(t("recursos.exists", { name: baseOf(rel) }), 409);
    await mkdir(abs, { recursive: true });
    return rel;
  }

  /** Renames or moves a file or a folder; the sidecar follows. */
  async move(from0: string, to0: string): Promise<string> {
    await this.prepare();
    const from = cleanRel(from0);
    const to = safeRel(to0);
    if (!from || !to) throw new RecursosError(t("recursos.badName", { name: String(to0 || from0) }));
    const fromAbs = this.resolve(from);
    const toAbs = this.resolve(to);
    const st = await stat(fromAbs).catch(() => null);
    if (!st) throw new RecursosError(t("recursos.notFound", { f: from }), 404);
    if (from === to) return to;
    if (under(to, from)) throw new RecursosError(t("recursos.moveInside"), 400);
    const sameButCase = from.toLowerCase() === to.toLowerCase();
    if ((existsSync(toAbs) && !sameButCase) || (await this.clash(path.dirname(toAbs), path.basename(toAbs), sameButCase ? path.basename(fromAbs) : undefined)))
      throw new RecursosError(t("recursos.exists", { name: baseOf(to) }), 409);
    await mkdir(path.dirname(toAbs), { recursive: true });
    if (sameButCase) {
      // A change of case only: through a temporary name (case-insensitive disks).
      const tmp = `${fromAbs}.${Date.now()}.mv`;
      await rename(fromAbs, tmp);
      await rename(tmp, toAbs);
    } else await rename(fromAbs, toAbs);
    const swap = (k: string) => (under(k, from) ? to + k.slice(from.length) : k);
    await this.change((s) => {
      for (const map of [s.files, s.folders] as Record<string, unknown>[]) {
        for (const k of Object.keys(map))
          if (under(k, from)) {
            const v = map[k];
            delete map[k];
            map[swap(k)] = v;
          }
      }
      for (const e of Object.values(s.files)) if (typeof e.with === "string" && under(e.with, from)) e.with = swap(e.with);
    });
    return to;
  }

  /** Deletes a file, or a folder (`recursive` when it is not empty). Never the root. */
  async remove(rel0: string, o: { recursive?: boolean } = {}): Promise<void> {
    await this.prepare();
    const rel = cleanRel(rel0);
    if (!rel) throw new RecursosError(t("recursos.outside"), 400);
    const abs = this.resolve(rel);
    const st = await stat(abs).catch(() => null);
    if (st?.isDirectory() && !animationEngine(abs)) {
      const inside = await readdir(abs);
      if (inside.length && !o.recursive) throw new RecursosError(t("recursos.notEmpty", { name: baseOf(rel) }), 409);
    }
    await rm(abs, { force: true, recursive: !!st?.isDirectory() });
    await this.change((s) => {
      for (const map of [s.files, s.folders] as Record<string, unknown>[]) for (const k of Object.keys(map)) if (under(k, rel)) delete map[k];
      for (const e of Object.values(s.files)) if (typeof e.with === "string" && under(e.with, rel)) delete e.with;
    });
  }

  // ---------------------------------------------------------------- metadata

  /** A file's or folder's entry: tags, description, note, its own preset, credit… (`undefined` unchanged; null or empty removes). */
  async update(rel0: string, patch: MetaPatch): Promise<void> {
    await this.prepare();
    const rel = cleanRel(rel0);
    const abs = rel ? this.resolve(rel) : this.dir;
    const st = await stat(abs).catch(() => null);
    if (!st) throw new RecursosError(t("recursos.notFound", { f: rel }), 404);
    const isFolder = st.isDirectory() && !animationEngine(abs);
    const bad = (what: string) => new RecursosError(t("recursos.badMeta", { what }), 400);
    if (isFolder && (patch.tags !== undefined || patch.description !== undefined || patch.with !== undefined || patch.credit !== undefined || patch.license !== undefined || patch.source !== undefined))
      throw bad("tags, description, with, credit, license, source (folders have a note and a preset)");
    if (!isFolder && patch.note !== undefined) throw bad("note (files have a description)");
    const line = (v: string, max: number, what: string) => {
      const s = String(v).replace(/\s+/g, " ").trim();
      if (s.length > max) throw bad(`${what} (at most ${max} characters)`);
      return s;
    };
    let tags: string[] | undefined;
    if (patch.tags) {
      if (!Array.isArray(patch.tags)) throw bad("tags");
      const seen = new Set<string>();
      tags = [];
      for (const raw of patch.tags) {
        const tg = String(raw).trim();
        if (/[\r\n]/.test(tg) || tg.length > MAX_TAG) throw bad(`tag "${tg.slice(0, 50)}"`);
        if (!tg || seen.has(tg.toLowerCase())) continue;
        seen.add(tg.toLowerCase());
        tags.push(tg);
      }
      if (tags.length > MAX_TAGS) throw bad(`tags (at most ${MAX_TAGS})`);
    }
    let preset: ResourcePreset | undefined | null = patch.preset === undefined ? undefined : null;
    if (patch.preset) {
      const r = ResourcePresetSchema.safeParse(patch.preset);
      if (!r.success) {
        const i = r.error.issues[0];
        throw bad(`preset${i?.path.length ? `.${i.path.join(".")}` : ""}: ${i?.message ?? "invalid"}`);
      }
      preset = compactPreset(r.data) ?? null;
    }
    if (patch.with) {
      const w = cleanRel(patch.with);
      if (w === rel) throw bad("with (a file cannot play with itself)");
      const wAbs = this.resolve(w);
      if (!existsSync(wAbs) || !AUDIO_EXT.test(wAbs)) throw bad(`with (not a sound of the library: ${w})`);
    }
    const fp = !isFolder && !st.isDirectory() ? await fileFingerprint(abs).catch(() => undefined) : undefined;
    await this.change((s) => {
      const map = (isFolder ? s.folders : s.files) as Record<string, Record<string, unknown>>;
      const e: Record<string, unknown> = { ...map[rel] };
      const set = (k: string, v: unknown) => {
        if (v === undefined) return;
        if (v === null || v === "" || (Array.isArray(v) && !v.length)) delete e[k];
        else e[k] = v;
      };
      set("tags", patch.tags === null ? null : tags);
      set("description", patch.description == null ? patch.description : line(patch.description, MAX_DESCRIPTION, "description"));
      set("note", patch.note == null ? patch.note : line(patch.note, MAX_NOTE, "note"));
      set("credit", patch.credit == null ? patch.credit : line(patch.credit, MAX_CREDIT, "credit"));
      set("license", patch.license == null ? patch.license : line(patch.license, MAX_LICENSE, "license"));
      set("source", patch.source == null ? patch.source : line(patch.source, MAX_SOURCE, "source"));
      set("with", patch.with == null ? patch.with : cleanRel(patch.with));
      set("preset", preset);
      if (fp && !e.fingerprint && Object.keys(e).length) e.fingerprint = fp;
      map[rel] = e;
    });
  }

  /** Sets only the file's own preset key `key` (keeps the rest). */
  async setPresetKey<K extends keyof ResourcePreset>(rel: string, key: K, value: ResourcePreset[K]): Promise<void> {
    const own = parsePreset((await this.sidecar()).files[cleanRel(rel)]?.preset) ?? {};
    await this.update(rel, { preset: { ...own, [key]: value } });
  }

  async meta(rel: string): Promise<{ credit?: string; license?: string; source?: string; catalogId?: string }> {
    const e = (await this.sidecar()).files[cleanRel(rel)] ?? {};
    return { credit: e.credit, license: e.license, source: e.source, catalogId: e.catalogId };
  }

  /** The resolved preset of a path (file or folder) from the sidecar. */
  async resolvedOf(rel0: string): Promise<ResolvedPreset> {
    const rel = cleanRel(rel0);
    const s = await this.sidecar();
    const abs = rel ? this.resolve(rel) : this.dir;
    const isFolder = (await stat(abs).catch(() => null))?.isDirectory() && !animationEngine(abs);
    return resolvePreset(presetChain(rel, this.folderPreset(s), isFolder ? undefined : parsePreset(s.files[rel]?.preset), !!isFolder), baseOf(rel));
  }

  /** Where a catalog track was saved, if it was. */
  async downloaded(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const [rel, m] of Object.entries((await this.sidecar()).files)) {
      if (m.catalogId && existsSync(path.join(this.dir, ...rel.split("/")))) out.set(m.catalogId, rel);
    }
    return out;
  }

  /** Downloads a catalog track into the music folder (once). Returns its library path. */
  async download(catalog: MusicCatalog, id: string, signal?: AbortSignal): Promise<string> {
    const already = (await this.downloaded()).get(id);
    if (already) return already;
    const { track, audio } = await catalog.get(id);
    const folder = await this.musicFolder();
    const base = `${track.title}${track.artist ? ` - ${track.artist}` : ""}`.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 120).trim();
    const dest = freeName(folder, `${base}.${audio.ext}`);
    const r = await catalog.open(id);
    if (!r.body) throw new RecursosError(t("recursos.musicEmptyResp"), 502);
    const tmp = `${dest}.download`;
    try {
      await pipeline(Readable.fromWeb(r.body as never), createWriteStream(tmp), { signal });
      await rename(tmp, dest);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    const rel = this.rel(dest);
    const fp = await fileFingerprint(dest).catch(() => undefined);
    await this.change((s) => {
      s.files[rel] = { ...s.files[rel], credit: track.credit, license: track.license, source: track.source, catalogId: id, ...(fp ? { fingerprint: fp } : {}) };
    });
    return rel;
  }
}

/** The name with the extension `ext` (kept when the person removed it). */
function withExt(name: string, ext: string): string {
  return ext && path.extname(name).toLowerCase() !== ext.toLowerCase() ? `${name}${ext}` : name;
}

/** "a.mp3", or "a_2.mp3" if taken (ignoring case). */
export function freeName(folder: string, name: string): string {
  const { name: n, ext } = path.parse(name);
  let names: Set<string>;
  try {
    names = new Set(readdirSync(folder).map((x) => x.toLowerCase()));
  } catch {
    names = new Set();
  }
  let f = path.join(folder, name);
  for (let i = 2; existsSync(f) || names.has(path.basename(f).toLowerCase()); i++) f = path.join(folder, `${n}_${i}${ext}`);
  return f;
}
