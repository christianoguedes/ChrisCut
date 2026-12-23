/**
 * The update pack (docs/PLAN-AUTO-UPDATE.md): every file of the installed
 * app, each compressed alone with Brotli, one after the other (identical
 * content stored once), and its index (`PackIndex`, gzipped JSON).
 *
 * Used by the release pipeline to make them (scripts/update-pack.mjs) and by
 * the updater (src/server/app-update.ts) to read the installed app, plan what
 * to download, fetch only those bytes (HTTP Range on the pack, resumable),
 * write a staged copy of the new app next to the installed one and check it.
 * Also the install helpers (sh on macOS, PowerShell on Windows), written by
 * the app when needed: nothing has to be unpacked from app.asar.
 */
import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";
import zlib from "node:zlib";
import { safeEntryPath, type PackEntry, type PackIndex } from "../core/app-update.js";
import { rawFs, rawFsp as fs } from "./raw-fs.js";

// Every file operation on the app's tree goes through `original-fs` in the desktop app (raw-fs.ts):
// `app.asar` is a plain file here.
const { createReadStream, createWriteStream, constants: fsc } = rawFs;

// ------------------------------------------------------------------ the app's tree

export interface TreeEntry {
  /** Relative path with "/". */
  path: string;
  abs: string;
  kind: "file" | "link" | "dir";
  size?: number;
  exec?: boolean;
  link?: string;
}

const toRel = (root: string, abs: string) => path.relative(root, abs).split(path.sep).join("/");

/**
 * Every file and symbolic link under `root`, and the folders with nothing in
 * them, sorted by path (a folder before what it holds). Links are never
 * followed.
 */
export async function readTree(root: string): Promise<TreeEntry[]> {
  const out: TreeEntry[] = [];
  const walk = async (dir: string): Promise<void> => {
    const items = await fs.readdir(dir, { withFileTypes: true });
    if (!items.length && dir !== root) out.push({ path: toRel(root, dir), abs: dir, kind: "dir" });
    for (const it of items) {
      const abs = path.join(dir, it.name);
      if (it.isSymbolicLink()) out.push({ path: toRel(root, abs), abs, kind: "link", link: await fs.readlink(abs) });
      else if (it.isDirectory()) await walk(abs);
      else if (it.isFile()) {
        const st = await fs.stat(abs);
        out.push({ path: toRel(root, abs), abs, kind: "file", size: st.size, exec: process.platform !== "win32" && (st.mode & 0o111) !== 0 });
      }
    }
  };
  await walk(root);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) h.update(chunk as Buffer);
  return h.digest("hex");
}

// ------------------------------------------------------------------ making the pack (release pipeline)

export const packName = (version: string, platform: string) => `ChrisCut-${version}-${platform}.pack`;
export const indexName = (version: string, platform: string) => `ChrisCut-${version}-${platform}.index.json.gz`;

export interface BuiltPack {
  index: PackIndex;
  pack: { file: string; size: number; sha256: string };
  indexFile: { file: string; size: number; sha256: string };
}

/**
 * Makes the pack and the index of the app in `root` (`release/win-unpacked`,
 * `release/mac-arm64/ChrisCut.app`) into `outDir`.
 */
export async function buildPack(root: string, outDir: string, meta: { version: string; platform: string; quality?: number }): Promise<BuiltPack> {
  await fs.mkdir(outDir, { recursive: true });
  const packFile = path.join(outDir, packName(meta.version, meta.platform));
  const out = createWriteStream(packFile);
  const packHash = createHash("sha256");
  let offset = 0;
  const write = async (chunk: Buffer) => {
    packHash.update(chunk);
    offset += chunk.length;
    if (!out.write(chunk)) await once(out, "drain");
  };
  const stored = new Map<string, { offset: number; csize: number }>();
  const entries: PackEntry[] = [];
  for (const e of await readTree(root)) {
    if (e.kind === "link") entries.push({ path: e.path, link: e.link });
    else if (e.kind === "dir") entries.push({ path: e.path, dir: true });
    else {
      const sha256 = await sha256File(e.abs);
      let at = stored.get(sha256);
      if (!at) {
        const start = offset;
        const br = zlib.createBrotliCompress({
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: meta.quality ?? 9,
            [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: e.size ?? 0,
          },
        });
        createReadStream(e.abs).pipe(br);
        for await (const chunk of br) await write(chunk as Buffer);
        at = { offset: start, csize: offset - start };
        stored.set(sha256, at);
      }
      entries.push({ path: e.path, size: e.size, sha256, ...(e.exec ? { exec: true } : {}), offset: at.offset, csize: at.csize });
    }
  }
  out.end();
  await once(out, "finish");
  const index: PackIndex = { format: 1, version: meta.version, platform: meta.platform, packSize: offset, entries };
  const gz = zlib.gzipSync(JSON.stringify(index), { level: 9 });
  const indexFile = path.join(outDir, indexName(meta.version, meta.platform));
  await fs.writeFile(indexFile, gz);
  return {
    index,
    pack: { file: packFile, size: offset, sha256: packHash.digest("hex") },
    indexFile: { file: indexFile, size: gz.length, sha256: createHash("sha256").update(gz).digest("hex") },
  };
}

// ------------------------------------------------------------------ reading the index

const HEX64 = /^[0-9a-f]{64}$/;
const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/**
 * The index from its gzipped bytes, checked: every path safe and once, no
 * path inside a file or a link, every link pointing inside the app, every
 * file's bytes inside the pack. Throws on anything else.
 */
export function parseIndex(gz: Buffer, expect: { version: string; platform: string }): PackIndex {
  const raw = JSON.parse(zlib.gunzipSync(gz, { maxOutputLength: 256 << 20 }).toString("utf8")) as Partial<PackIndex>;
  const bad = (why: string): never => {
    throw new Error(`update index: ${why}`);
  };
  if (raw.format !== 1) bad("unknown format");
  if (raw.version !== expect.version || raw.platform !== expect.platform) bad(`made for ${raw.version} ${raw.platform}`);
  if (!isCount(raw.packSize)) bad("pack size");
  if (!Array.isArray(raw.entries) || !raw.entries.length) bad("no entries");
  const packSize = raw.packSize as number;
  const kinds = new Map<string, "file" | "link" | "dir">();
  for (const e of raw.entries as PackEntry[]) {
    if (!e || !safeEntryPath(e.path)) bad(`path ${JSON.stringify(e?.path)}`);
    if (kinds.has(e.path)) bad(`twice: ${e.path}`);
    if (e.link !== undefined) {
      if (typeof e.link !== "string" || !e.link || e.link.startsWith("/") || e.link.includes("\\") || /^[a-zA-Z]:/.test(e.link)) bad(`link ${e.path}`);
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(e.path), e.link));
      if (target === ".." || target.startsWith("../")) bad(`link outside the app: ${e.path}`);
      kinds.set(e.path, "link");
    } else if (e.dir) kinds.set(e.path, "dir");
    else {
      if (!isCount(e.size) || typeof e.sha256 !== "string" || !HEX64.test(e.sha256) || !isCount(e.offset) || !isCount(e.csize) || e.csize < 1) bad(`file ${e.path}`);
      if ((e.offset as number) + (e.csize as number) > packSize) bad(`outside the pack: ${e.path}`);
      kinds.set(e.path, "file");
    }
  }
  for (const p of kinds.keys()) {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) {
      const k = kinds.get(parts.slice(0, i).join("/"));
      if (k && k !== "dir") bad(`inside a file: ${p}`);
      if (k === "dir") bad(`inside an empty folder: ${p}`);
    }
  }
  return raw as PackIndex;
}

// ------------------------------------------------------------------ planning

/** A file's compressed bytes in the pack (one per distinct content). */
export interface BlobRef {
  sha256: string;
  offset: number;
  csize: number;
  size: number;
}

export interface UpdatePlan {
  /** Contents to download. */
  blobs: BlobRef[];
  /** Compressed bytes to download. */
  bytes: number;
  /** Files of the new app whose content is already in the installed one, somewhere else (path → absolute source). */
  copies: Map<string, string>;
  /** Paths of the installed app that are not copied into the staged one: changed, removed, or of another kind. */
  skip: Set<string>;
  /** Files kept as they are. */
  unchanged: number;
}

/**
 * What the new version needs that the installed app does not have. Only the
 * installed files with a size some new file has are hashed. `keep`: paths
 * that are not part of the app and stay (the Windows uninstaller).
 */
export async function planUpdate(root: string, index: PackIndex, keep: (rel: string) => boolean = () => false): Promise<UpdatePlan> {
  const local = await readTree(root);
  const byPath = new Map(local.map((e) => [e.path, e]));
  const sizes = new Set(index.entries.filter((e) => e.sha256).map((e) => e.size));
  const shaOf = new Map<string, string>();
  const bySha = new Map<string, string>();
  for (const e of local) {
    if (e.kind !== "file" || !sizes.has(e.size)) continue;
    const sha = await sha256File(e.abs);
    shaOf.set(e.path, sha);
    if (!bySha.has(sha)) bySha.set(sha, e.abs);
  }
  const wanted = new Map(index.entries.map((e) => [e.path, e]));
  const blobs = new Map<string, BlobRef>();
  const copies = new Map<string, string>();
  const skip = new Set<string>();
  let unchanged = 0;
  for (const e of index.entries) {
    if (!e.sha256) continue;
    const have = byPath.get(e.path);
    if (have?.kind === "file" && shaOf.get(e.path) === e.sha256) {
      unchanged++;
      continue;
    }
    if (have) skip.add(e.path);
    const from = bySha.get(e.sha256);
    if (from) copies.set(e.path, from);
    else if (!blobs.has(e.sha256)) blobs.set(e.sha256, { sha256: e.sha256, offset: e.offset!, csize: e.csize!, size: e.size! });
  }
  for (const e of local) {
    const w = wanted.get(e.path);
    const kind = w ? (w.link !== undefined ? "link" : w.dir ? "dir" : "file") : null;
    if (!w ? !keep(e.path) : kind !== e.kind || (e.kind === "link" && w.link !== e.link)) skip.add(e.path);
  }
  // A path the new app has as a file or a link where the installed one has a folder: that folder is not copied.
  const localDirs = new Set<string>();
  for (const l of local) {
    const parts = l.path.split("/");
    for (let i = 1; i < parts.length; i++) localDirs.add(parts.slice(0, i).join("/"));
  }
  for (const e of index.entries) if (!e.dir && localDirs.has(e.path)) skip.add(e.path);
  const list = [...blobs.values()].sort((a, b) => a.offset - b.offset);
  return { blobs: list, bytes: list.reduce((s, b) => s + b.csize, 0), copies, skip, unchanged };
}

// ------------------------------------------------------------------ downloading the pieces

export type UpdateFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export class UpdateHttpError extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`HTTP ${status} for ${url}`);
  }
}

export const blobFile = (dir: string, sha256: string) => path.join(dir, `${sha256}.br`);

async function sizeOf(file: string): Promise<number> {
  try {
    return (await fs.stat(file)).size;
  } catch {
    return -1;
  }
}

/** Decompresses a downloaded piece and checks its content's SHA-256 and size. */
export async function verifyBlob(file: string, b: { sha256: string; size: number }): Promise<boolean> {
  const h = createHash("sha256");
  let n = 0;
  try {
    const br = zlib.createBrotliDecompress();
    createReadStream(file).on("error", (e) => br.destroy(e)).pipe(br);
    for await (const chunk of br) {
      h.update(chunk as Buffer);
      n += (chunk as Buffer).length;
    }
  } catch {
    return false;
  }
  return n === b.size && h.digest("hex") === b.sha256;
}

/** Bytes already downloaded of these pieces (complete or in a `.part`). */
export async function downloadedBytes(dir: string, blobs: BlobRef[]): Promise<number> {
  let n = 0;
  for (const b of blobs) {
    const done = await sizeOf(blobFile(dir, b.sha256));
    n += done === b.csize ? b.csize : Math.max(0, Math.min(b.csize, await sizeOf(`${blobFile(dir, b.sha256)}.part`)));
  }
  return n;
}

/**
 * Downloads a whole package (Ubuntu's `.deb`) to `file`. An interrupted download keeps its `.part`
 * and the next call resumes it with a Range request; a server that ignores Range is read from the
 * start. The file is kept only when its size and SHA-256 are the manifest's.
 */
export async function downloadPackage(o: {
  url: string;
  file: string;
  size: number;
  sha256: string;
  fetch: UpdateFetch;
  signal?: AbortSignal;
  onProgress?: (received: number, total: number) => void;
}): Promise<void> {
  if ((await sizeOf(o.file)) === o.size && (await sha256File(o.file)) === o.sha256) {
    o.onProgress?.(o.size, o.size);
    return;
  }
  await fs.mkdir(path.dirname(o.file), { recursive: true });
  await fs.rm(o.file, { force: true });
  const part = `${o.file}.part`;
  let have = Math.max(0, await sizeOf(part));
  if (have > o.size) {
    await fs.rm(part, { force: true });
    have = 0;
  }
  o.onProgress?.(have, o.size);
  if (have < o.size) {
    o.signal?.throwIfAborted();
    const res = await o.fetch(o.url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: o.signal });
    if (res.status !== 206 && res.status !== 200) throw new UpdateHttpError(res.status, o.url);
    if (res.status === 206) {
      const m = /bytes (\d+)-/.exec(res.headers.get("content-range") ?? "");
      if (!m || Number(m[1]) !== have) throw new Error(`update download: asked for byte ${have}, got ${m ? m[1] : "no range"}`);
    } else {
      have = 0;
    }
    if (!res.body) throw new Error("update download: empty answer");
    const handle = await fs.open(part, have ? "a" : "w");
    try {
      for await (const raw of res.body as unknown as AsyncIterable<Uint8Array>) {
        await handle.write(raw);
        have += raw.byteLength;
        if (have > o.size) break;
        o.onProgress?.(have, o.size);
      }
    } finally {
      await handle.close();
    }
  }
  if (have !== o.size || (await sha256File(part)) !== o.sha256) {
    await fs.rm(part, { force: true });
    throw new Error("update download: the package does not match its checksum");
  }
  await fs.rename(part, o.file);
}

/**
 * Downloads the pieces into `dir` (`<sha256>.br`), with Range requests on the
 * pack: neighbouring pieces in one request, everything in one request when
 * most of the pack is needed. An interrupted piece keeps its `.part` and the
 * next call resumes it. A server that ignores Range is read from the start.
 * Each piece is checked (decompressed, SHA-256) before it is kept.
 */
export async function downloadBlobs(o: {
  url: string;
  packSize: number;
  blobs: BlobRef[];
  dir: string;
  fetch: UpdateFetch;
  signal?: AbortSignal;
  onProgress?: (received: number, total: number) => void;
  /** Bytes between two pieces still fetched in the same request. */
  mergeGap?: number;
  /** Share of the pack above which it is fetched in one request. */
  wholeShare?: number;
}): Promise<void> {
  await fs.mkdir(o.dir, { recursive: true });
  const total = o.blobs.reduce((s, b) => s + b.csize, 0);
  let received = 0;
  const todo: { b: BlobRef; have: number }[] = [];
  for (const b of [...o.blobs].sort((x, y) => x.offset - y.offset)) {
    const done = blobFile(o.dir, b.sha256);
    if ((await sizeOf(done)) === b.csize) {
      received += b.csize;
      continue;
    }
    let have = Math.max(0, await sizeOf(`${done}.part`));
    if (have > b.csize) {
      await fs.rm(`${done}.part`, { force: true });
      have = 0;
    }
    received += have;
    todo.push({ b, have });
  }
  o.onProgress?.(received, total);
  if (!todo.length) return;
  const remaining = todo.reduce((s, t) => s + t.b.csize - t.have, 0);
  const gap = remaining >= (o.wholeShare ?? 0.7) * o.packSize ? Infinity : (o.mergeGap ?? 1 << 20);
  const groups: (typeof todo)[] = [];
  for (const t of todo) {
    const g = groups.at(-1);
    const last = g?.at(-1);
    if (g && last && t.b.offset + t.have - (last.b.offset + last.b.csize) <= gap) g.push(t);
    else groups.push([t]);
  }
  for (let gi = 0; gi < groups.length; gi++) {
    o.signal?.throwIfAborted();
    let g = groups[gi];
    const start = g[0].b.offset + g[0].have;
    const end = g.at(-1)!.b.offset + g.at(-1)!.b.csize; // exclusive
    const res = await o.fetch(o.url, { headers: { range: `bytes=${start}-${end - 1}` }, signal: o.signal });
    if (res.status !== 206 && res.status !== 200) throw new UpdateHttpError(res.status, o.url);
    let pos = 0;
    if (res.status === 206) {
      const m = /bytes (\d+)-/.exec(res.headers.get("content-range") ?? "");
      pos = m ? Number(m[1]) : start;
      if (pos !== start) throw new Error(`update download: asked for byte ${start}, got ${pos}`);
    } else {
      // The whole pack from its first byte: every piece left is read from this one answer.
      g = groups.slice(gi).flat();
      gi = groups.length;
    }
    if (!res.body) throw new Error("update download: empty answer");
    let i = 0;
    let handle: FileHandle | null = null;
    const finish = async (t: (typeof g)[number]) => {
      await handle?.close();
      handle = null;
      const done = blobFile(o.dir, t.b.sha256);
      if (!(await verifyBlob(`${done}.part`, t.b))) {
        await fs.rm(`${done}.part`, { force: true });
        throw new Error(`update download: a piece does not match its checksum (${t.b.sha256.slice(0, 12)})`);
      }
      await fs.rename(`${done}.part`, done);
    };
    try {
      for await (const raw of res.body as unknown as AsyncIterable<Uint8Array>) {
        let chunk = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
        while (chunk.length && i < g.length) {
          const t = g[i];
          const from = t.b.offset + t.have;
          const to = t.b.offset + t.b.csize;
          if (pos < from) {
            const skip = Math.min(chunk.length, from - pos);
            pos += skip;
            chunk = chunk.subarray(skip);
            continue;
          }
          const take = Math.min(chunk.length, to - pos);
          handle ??= await fs.open(`${blobFile(o.dir, t.b.sha256)}.part`, t.have ? "a" : "w");
          await handle.write(chunk.subarray(0, take));
          t.have += take;
          pos += take;
          received += take;
          chunk = chunk.subarray(take);
          if (pos === to) {
            await finish(t);
            i++;
          }
        }
        o.onProgress?.(received, total);
        if (i >= g.length) break;
      }
    } finally {
      await (handle as FileHandle | null)?.close();
    }
    if (i < g.length) {
      o.signal?.throwIfAborted();
      throw new Error("update download: the connection ended early");
    }
  }
}

// ------------------------------------------------------------------ the staged copy

/** Writes a file of the new app from its downloaded piece, checking its content on the way. */
async function writeFromBlob(blob: string, dest: string, e: PackEntry): Promise<void> {
  const tmp = `${dest}.chriscut-tmp`;
  const h = createHash("sha256");
  const br = zlib.createBrotliDecompress();
  createReadStream(blob).on("error", (err) => br.destroy(err)).pipe(br);
  const out = createWriteStream(tmp);
  try {
    for await (const chunk of br) {
      h.update(chunk as Buffer);
      if (!out.write(chunk)) await once(out, "drain");
    }
    out.end();
    await once(out, "finish");
  } catch (err) {
    out.destroy();
    await fs.rm(tmp, { force: true });
    throw err;
  }
  if (h.digest("hex") !== e.sha256) {
    await fs.rm(tmp, { force: true });
    throw new Error(`update: ${e.path} does not match its checksum`);
  }
  await fs.rm(dest, { recursive: true, force: true });
  await fs.rename(tmp, dest);
}

const setMode = async (file: string, exec: boolean | undefined) => {
  if (process.platform === "win32") return;
  await fs.chmod(file, exec ? 0o755 : 0o644);
};

/**
 * Makes the new app in `staged`: a copy of the installed app (a clone where
 * the disk allows it) without what changes, then the new files from the
 * downloaded pieces, the files that moved, the links and empty folders; what
 * the new version no longer has is left out (except `keep`).
 */
export async function stageUpdate(o: { root: string; staged: string; index: PackIndex; plan: UpdatePlan; blobs: string; keep?: (rel: string) => boolean }): Promise<void> {
  await fs.rm(o.staged, { recursive: true, force: true });
  await fs.mkdir(path.dirname(o.staged), { recursive: true });
  await fs.cp(o.root, o.staged, {
    recursive: true,
    verbatimSymlinks: true,
    mode: fsc.COPYFILE_FICLONE,
    filter: (src) => {
      const rel = toRel(o.root, src);
      return !rel || !o.plan.skip.has(rel);
    },
  });
  for (const e of o.index.entries) {
    const dest = path.join(o.staged, ...e.path.split("/"));
    if (e.dir) {
      await fs.mkdir(dest, { recursive: true });
      continue;
    }
    await fs.mkdir(path.dirname(dest), { recursive: true });
    if (e.link !== undefined) {
      const cur = await fs.readlink(dest).catch(() => null);
      if (cur === e.link) continue;
      await fs.rm(dest, { recursive: true, force: true });
      await fs.symlink(e.link, dest);
      continue;
    }
    const from = o.plan.copies.get(e.path);
    if (from) {
      await fs.rm(dest, { recursive: true, force: true });
      await fs.copyFile(from, dest, fsc.COPYFILE_FICLONE);
      await setMode(dest, e.exec);
    } else if ((await sizeOf(dest)) === -1) {
      await writeFromBlob(blobFile(o.blobs, e.sha256!), dest, e);
      await setMode(dest, e.exec);
    } else if (process.platform !== "win32") {
      const st = await fs.stat(dest);
      if (((st.mode & 0o111) !== 0) !== !!e.exec) await setMode(dest, e.exec);
    }
  }
  await pruneExtras(o.staged, o.index, o.keep);
}

/** Removes from `dir` what the index does not hold (and folders left empty by it). */
async function pruneExtras(dir: string, index: PackIndex, keep: (rel: string) => boolean = () => false): Promise<void> {
  const wanted = new Set(index.entries.map((e) => e.path));
  for (let round = 0; round < 20; round++) {
    let removed = 0;
    for (const e of await readTree(dir)) {
      if (wanted.has(e.path) || keep(e.path)) continue;
      await fs.rm(e.abs, { recursive: true, force: true });
      removed++;
    }
    if (!removed) return;
  }
}

/**
 * Checks a staged app against the index: every path of the right kind, every
 * file's size, content and executable mark, every link's target, and nothing
 * else (except `keep`). Throws with the first difference.
 */
export async function verifyTree(dir: string, index: PackIndex, keep: (rel: string) => boolean = () => false): Promise<void> {
  const have = new Map((await readTree(dir)).map((e) => [e.path, e]));
  for (const e of index.entries) {
    const h = have.get(e.path);
    have.delete(e.path);
    const fail = (why: string): never => {
      throw new Error(`update: ${e.path} ${why}`);
    };
    if (e.dir) {
      if (!h || h.kind !== "dir") fail("is missing");
    } else if (e.link !== undefined) {
      if (!h || h.kind !== "link" || h.link !== e.link) fail("is not the right link");
    } else {
      if (!h || h.kind !== "file") fail("is missing");
      if (h!.size !== e.size) fail("has the wrong size");
      if (process.platform !== "win32" && !!h!.exec !== !!e.exec) fail("has the wrong mode");
      if ((await sha256File(h!.abs)) !== e.sha256) fail("has the wrong content");
    }
  }
  // Folders that only hold the index's entries come back as their entries; an extra left is an error.
  for (const p of have.keys()) if (!keep(p)) throw new Error(`update: ${p} should not be there`);
}

// ------------------------------------------------------------------ the install helpers

/**
 * macOS (and the Linux tests): waits for the app's process to end, puts the
 * installed app aside, the staged one in its place (the old one back if that
 * fails), writes the result, removes the old one, opens the app again when
 * asked. Arguments: pid, app, staged, old, result file, what to open ("" = nothing).
 */
export const HELPER_SH = `#!/bin/sh
# ChrisCut's update helper, written by the app (docs/PLAN-AUTO-UPDATE.md).
PID="$1"; APP="$2"; NEW="$3"; OLD="$4"; RESULT="$5"; RUN="$6"
i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i+1))
  if [ "$i" -gt 600 ]; then echo timeout > "$RESULT"; exit 1; fi
  sleep 0.2
done
rm -rf "$OLD"
ok=0
i=0
while [ "$i" -lt 30 ]; do
  if mv "$APP" "$OLD" 2>/dev/null; then ok=1; break; fi
  i=$((i+1)); sleep 1
done
if [ "$ok" != 1 ]; then echo move-old > "$RESULT"; exit 1; fi
if ! mv "$NEW" "$APP"; then
  mv "$OLD" "$APP"
  echo move-new > "$RESULT"; exit 1
fi
echo ok > "$RESULT"
rm -rf "$OLD"
if [ -n "$RUN" ]; then
  if [ "$(uname)" = "Darwin" ]; then open "$RUN" >/dev/null 2>&1 || true
  else nohup "$RUN" >/dev/null 2>&1 &
  fi
fi
exit 0
`;

/**
 * Windows: the same steps in PowerShell (a folder in use is retried for a
 * minute: a child process or an antivirus may still hold a file), then the
 * version shown in "Installed apps".
 */
export const HELPER_PS1 = `# ChrisCut's update helper, written by the app (docs/PLAN-AUTO-UPDATE.md).
param([int]$ProcId, [string]$App, [string]$New, [string]$Old, [string]$Result, [string]$Run = "", [string]$Version = "")
function Done([string]$word) { Set-Content -LiteralPath $Result -Value $word -Encoding ascii }
$deadline = (Get-Date).AddMinutes(2)
while (Get-Process -Id $ProcId -ErrorAction SilentlyContinue) {
  if ((Get-Date) -gt $deadline) { Done 'timeout'; exit 1 }
  Start-Sleep -Milliseconds 200
}
if (Test-Path -LiteralPath $Old) { Remove-Item -LiteralPath $Old -Recurse -Force -ErrorAction SilentlyContinue }
$moved = $false
for ($i = 0; $i -lt 120; $i++) {
  try { [System.IO.Directory]::Move($App, $Old); $moved = $true; break } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $moved) { Done 'move-old'; exit 1 }
try { [System.IO.Directory]::Move($New, $App) } catch {
  try { [System.IO.Directory]::Move($Old, $App) } catch {}
  Done 'move-new'; exit 1
}
if ($Version) {
  try {
    $want = $App.TrimEnd('\\')
    Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object {
      $p = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
      if ($p -and $p.InstallLocation -and ($p.InstallLocation.Trim('"').TrimEnd('\\') -ieq $want)) {
        Set-ItemProperty -LiteralPath $_.PSPath -Name DisplayVersion -Value $Version
        if ($p.DisplayName -match '\\d+\\.\\d+\\.\\d+') { Set-ItemProperty -LiteralPath $_.PSPath -Name DisplayName -Value ($p.DisplayName -replace '\\d+\\.\\d+\\.\\d+', $Version) }
      }
    }
  } catch {}
}
Done 'ok'
Remove-Item -LiteralPath $Old -Recurse -Force -ErrorAction SilentlyContinue
if ($Run) { Start-Process -FilePath $Run }
exit 0
`;

/** What the helper wrote: "ok", "timeout" (the app did not end), "move-old", "move-new" (a folder could not be moved). */
export type HelperResult = "ok" | "timeout" | "move-old" | "move-new" | "cancelled" | "package";

/**
 * Ubuntu: the update is the `.deb`, and the folder is apt's. The helper waits for the app to quit and
 * has apt install the package as administrator: `pkexec` asks for the password in a window of the
 * system (126 and 127: the person closed it, or was not allowed). The app opens again either way,
 * the new one or the one that was there. apt's own words stay in `<result>.log`.
 */
export const HELPER_PKG_SH = `#!/bin/sh
# ChrisCut's update helper for the .deb, written by the app (docs/PLAN-AUTO-UPDATE.md).
PID="$1"; DEB="$2"; RESULT="$3"; RUN="$4"
i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i+1))
  if [ "$i" -gt 600 ]; then echo timeout > "$RESULT"; exit 1; fi
  sleep 0.2
done
if command -v pkexec >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
  pkexec apt-get install -y -o DPkg::Lock::Timeout=120 "$DEB" >"$RESULT.log" 2>&1 </dev/null
  code=$?
else
  echo "pkexec or apt-get is missing" >"$RESULT.log"
  code=1
fi
case "$code" in
  0) echo ok > "$RESULT" ;;
  126|127) echo cancelled > "$RESULT" ;;
  *) echo package > "$RESULT" ;;
esac
if [ -n "$RUN" ]; then nohup "$RUN" >/dev/null 2>&1 & fi
[ "$code" = 0 ]
`;
