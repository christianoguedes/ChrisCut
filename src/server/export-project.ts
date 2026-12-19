/**
 * Project export: writes a self-contained
 * folder with a new project file, `<project name>.chris` (relative paths), and every file the edit
 * uses — whole, or cut to the used parts plus a margin — and, optionally, the
 * rendered videos, transcripts and the project memory; or all of it as a
 * single .zip.
 *
 * The opened project's file is never touched.
 *
 *   POST /api/export/plan {options}                → ExportPlanSummary (writes nothing)
 *   POST /api/export      {dest, folderName?, options} → job "export" (result: ExportResult)
 *   With options.drive = {folderId}: exported to a temporary folder, then
 *   uploaded to Google Drive (google-drive.ts); the result gets `drive`.
 */
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { cp, mkdir, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Express, NextFunction, Request, Response } from "express";
import { isAnimationAsset } from "../schema/project.js";
import {
  ASSET_GROUPS,
  EXPORT_GROUPS,
  mergeRanges,
  normalizeExportOptions,
  rewriteProject,
  safeFileName,
  usedAssetIds,
  usedSourceRanges,
  type AssetDecision,
  type ExportFileSummary,
  type ExportGroupKey,
  type ExportOptions,
  type ExportPlanSummary,
  type ExportRenderFile,
  type ExportResult,
  type TrimPiece,
} from "../core/export-plan.js";
import { runFfmpeg, runFfprobe } from "../core/ffmpeg.js";
import { h264CodecArgs, type H264Encoder } from "../core/encoders.js";
import { withH264Encoder } from "../core/gpu.js";
import { compositionEntry, compositionFingerprint } from "../core/hyperframes.js";
import { assetPath, loadProject, projectFileName, saveProject, type LoadedProject } from "../core/project-io.js";
import type { MediaInfo, ProbeCache } from "../core/probe.js";
import { CACHE_DIR, proxyPath } from "../core/proxy.js";
import { toSrt } from "../core/srt.js";
import { assertDriveReady, driveStagingDir, exportToDrive, sendDriveError, type DriveService } from "./google-drive.js";
import type { JobQueue } from "./jobs.js";
import { folderName } from "../core/folder-names.js";
import { customCaptionFile } from "../core/caption-custom-file.js";
import { localizedPath } from "./localized-paths.js";
import type { JobSummary } from "./types.js";
import { zipDirectory } from "./zip.js";
import { t, tn } from "../i18n/index.js";

const RENDER_EXT = /\.(mp4|mov|m4v|mkv|webm|avi|mxf)$/i;
const FONT_EXT = /\.(ttf|otf|woff2?)$/i;
/** Folders of a HyperFrames project that are not part of the composition (same list as core/hyperframes.ts). */
const HF_SKIP = new Set(["node_modules", ".git", "renders", ".chris-cache", ".hyperframes", "snapshots"]);

/** One thing the export writes. */
type WorkItem =
  | { type: "copy"; group: ExportGroupKey; src: string; dest: string; bytes: number }
  | { type: "trim"; group: ExportGroupKey; src: string; dest: string; bytes: number; start: number; end: number; info: MediaInfo }
  | { type: "tree"; group: ExportGroupKey; src: string; dest: string; bytes: number; entry: string; info?: MediaInfo }
  | { type: "text"; group: ExportGroupKey; dest: string; bytes: number; text: string };

export interface BuiltExport {
  summary: ExportPlanSummary;
  /** Checked groups only. */
  items: WorkItem[];
  /** The project to write. */
  project: ReturnType<typeof rewriteProject>;
}

/** Folder size, skipping a HyperFrames project's work folders. */
async function treeSize(dir: string, depth = 0): Promise<number> {
  if (depth > 6) return 0;
  let n = 0;
  for (const it of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, it.name);
    if (it.isDirectory()) {
      if (!HF_SKIP.has(it.name)) n += await treeSize(full, depth + 1);
    } else if (it.isFile()) n += (await stat(full).catch(() => null))?.size ?? 0;
  }
  return n;
}

async function listRenders(lp: LoadedProject): Promise<{ path: string; abs: string; bytes: number; mtimeMs: number }[]> {
  const outDir = path.join(lp.dir, "out");
  const found: { path: string; abs: string; bytes: number; mtimeMs: number }[] = [];
  const walk = async (dir: string, rel: string, depth: number) => {
    for (const it of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const r = rel ? `${rel}/${it.name}` : it.name;
      const full = path.join(dir, it.name);
      if (it.isDirectory() && depth < 2 && !it.name.startsWith(".")) await walk(full, r, depth + 1);
      else if (it.isFile() && RENDER_EXT.test(it.name)) {
        const st = await stat(full);
        found.push({ path: r, abs: full, bytes: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  await walk(outDir, "", 0);
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** Picks unique names inside the exported folder (case-insensitive, for Windows and macOS). */
class Names {
  private taken = new Set<string>();
  constructor(reserved: string[] = []) {
    for (const r of reserved) this.taken.add(r.toLowerCase());
  }
  take(dir: string, base: string, ext: string): string {
    const clean = safeFileName(base, "arquivo");
    for (let i = 1; ; i++) {
      const name = `${dir}/${clean}${i > 1 ? `_${i}` : ""}${ext}`;
      if (!this.taken.has(name.toLowerCase())) {
        this.taken.add(name.toLowerCase());
        return name;
      }
    }
  }
}

const isInside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** Works out everything the export would write, without writing anything. */
export async function buildExport(lp: LoadedProject, probes: ProbeCache, rawOptions: unknown): Promise<BuiltExport> {
  const options = normalizeExportOptions(rawOptions);
  const project = lp.project;
  const warnings: string[] = [];
  const names = new Names([projectFileName(project.name ?? path.basename(lp.dir)), folderName("memory")]);
  const candidates: WorkItem[] = [];
  const used = usedAssetIds(project);
  const usedByGroup = new Map<ExportGroupKey, number>();

  // Media info of every asset (missing files stay out).
  const media = new Map<string, MediaInfo>();
  await Promise.all(
    project.assets.map(async (a) => {
      try {
        media.set(a.id, await probes.get(assetPath(lp.dir, a.path)));
      } catch {
        /* missing: reported below */
      }
    }),
  );
  const ranges = usedSourceRanges(project, media);

  const decisions = new Map<string, AssetDecision>();
  const takenIds = new Set(project.assets.map((a) => a.id));
  for (const a of project.assets) {
    const isUsed = used.has(a.id);
    const group = ASSET_GROUPS[a.type];
    if (isUsed) usedByGroup.set(group, (usedByGroup.get(group) ?? 0) + 1);
    if (!isUsed && !options.includeUnused) {
      decisions.set(a.id, { kind: "drop" });
      continue;
    }
    const src = assetPath(lp.dir, a.path);
    const info = media.get(a.id);
    const label = a.name ?? path.basename(src);
    if (!info || (!existsSync(src) && !isAnimationAsset(a))) {
      warnings.push(t("exportSrv.missing", { label: label, src: src }));
      decisions.set(a.id, { kind: "keep", path: src });
      continue;
    }
    const selected = options.groups[group];
    const items: WorkItem[] = [];
    let decision: AssetDecision;

    if (isAnimationAsset(a) || info.hyperframes) {
      const entry = info.hyperframes?.entry ?? compositionEntry(src);
      const folder = path.dirname(entry);
      if (isInside(lp.dir, folder) && a.type !== "remotion") {
        // The composition sits in (or above) the project folder: take only its file (a Remotion animation always needs its folder).
        const dest = names.take(folderName("animations"), path.basename(entry, path.extname(entry)), path.extname(entry));
        items.push({ type: "copy", group, src: entry, dest, bytes: (await stat(entry)).size });
        decision = { kind: "copy", path: dest };
      } else {
        const dir = names.take(folderName("animations"), path.basename(folder), "");
        items.push({ type: "tree", group, src: folder, dest: dir, bytes: await treeSize(folder), entry, info });
        decision = { kind: "copy", path: `${dir}/${path.basename(entry)}` };
      }
    } else if (options.mode === "trim" && (info.kind === "video" || info.kind === "audio") && info.duration > 0 && ranges.get(a.id)?.length) {
      const merged = mergeRanges(ranges.get(a.id)!, { margin: options.margin, duration: info.duration, fps: info.kind === "video" ? info.fps : 0 });
      const base = path.basename(src, path.extname(src));
      const ext = info.kind === "video" ? ".mp4" : ".m4a";
      const pieces: TrimPiece[] = merged.map((r, i) => {
        let id = a.id;
        if (merged.length > 1) {
          const stem = a.id.slice(0, 56);
          id = `${stem}_${i + 1}`;
          for (let k = 2; takenIds.has(id); k++) id = `${stem}_${i + 1}_${k}`;
          takenIds.add(id);
        }
        const dest = names.take("media", merged.length > 1 ? `${base}_trecho${i + 1}` : `${base}_trecho`, ext);
        items.push({
          type: "trim",
          group,
          src,
          dest,
          start: r.start,
          end: r.end,
          info,
          // Estimate: the share of the original's size.
          bytes: Math.round(info.size * Math.min(1, (r.end - r.start) / info.duration)),
        });
        return { id, path: dest, start: r.start, end: r.end, name: merged.length > 1 ? t("exportSrv.part", { label: label, n: i + 1 }) : a.name };
      });
      decision = { kind: "trim", pieces };
    } else {
      const dest = names.take("media", path.basename(src, path.extname(src)), path.extname(src));
      items.push({ type: "copy", group, src, dest, bytes: info.size });
      decision = { kind: "copy", path: dest };
    }
    candidates.push(...items);
    if (selected) decisions.set(a.id, decision);
    else if (isUsed) {
      decisions.set(a.id, { kind: "keep", path: src });
    } else decisions.set(a.id, { kind: "drop" });
  }
  for (const g of EXPORT_GROUPS) {
    const n = usedByGroup.get(g.key) ?? 0;
    if (n > 0 && !options.groups[g.key]) {
      warnings.push(t("exportSrv.notTaken", { label: g.label, files: tn("common.files", n) }));
    }
  }

  // Subtitles: an .srt made from the project's subtitles.
  let subtitlesSource: string | undefined;
  if (project.subtitles.items.length) {
    const dest = names.take(folderName("subtitles"), project.name ?? path.basename(lp.dir), ".srt");
    const text = toSrt(project.subtitles.items);
    candidates.push({ type: "text", group: "subtitles", dest, bytes: Buffer.byteLength(text), text });
    if (options.groups.subtitles) subtitlesSource = dest;
  }
  // The custom caption animation's file (subtitles.style.custom), at the same relative path.
  const customCaption = project.subtitles.style.custom;
  const customSrc = customCaption ? customCaptionFile(lp.dir, customCaption.path) : null;
  if (customCaption && customSrc && existsSync(customSrc)) {
    candidates.push({ type: "copy", group: "subtitles", src: customSrc, dest: customCaption.path, bytes: (await stat(customSrc)).size });
  }
  // Otherwise a relative `source` would point inside the exported folder: make it absolute.
  if (subtitlesSource === undefined && project.subtitles.source) subtitlesSource = path.resolve(lp.dir, project.subtitles.source);

  // Fonts of the project's fonts/ folder (subtitles use them).
  for (const it of await readdir(path.join(lp.dir, "fonts"), { withFileTypes: true }).catch(() => [])) {
    if (!it.isFile() || !FONT_EXT.test(it.name)) continue;
    const src = path.join(lp.dir, "fonts", it.name);
    candidates.push({ type: "copy", group: "fonts", src, dest: `fonts/${it.name}`, bytes: (await stat(src)).size });
  }

  // Rendered videos (out/): the most recent one by default.
  const renderList = await listRenders(lp);
  const wanted = new Set(options.renders ?? renderList.slice(0, 1).map((r) => r.path));
  options.renders = renderList.filter((r) => wanted.has(r.path)).map((r) => r.path);
  const renders: ExportRenderFile[] = renderList.map((r) => ({ path: r.path, bytes: r.bytes, mtimeMs: r.mtimeMs, selected: wanted.has(r.path) }));
  for (const r of renderList) {
    if (!wanted.has(r.path)) continue;
    const ext = path.extname(r.path);
    const dest = names.take("renders", r.path.slice(0, -ext.length).split("/").join("_"), ext);
    candidates.push({ type: "copy", group: "renders", src: r.abs, dest, bytes: r.bytes });
  }

  // Transcripts (.chris-cache/<transcripts>): same place in the exported folder, where the editor reads them.
  const transcripts = localizedPath(path.join(lp.dir, CACHE_DIR), "transcripts");
  for (const it of await readdir(transcripts, { withFileTypes: true }).catch(() => [])) {
    if (!it.isFile() || !it.name.endsWith(".json")) continue;
    const src = path.join(transcripts, it.name);
    candidates.push({ type: "copy", group: "transcripts", src, dest: `${CACHE_DIR}/${folderName("transcripts")}/${it.name}`, bytes: (await stat(src)).size });
  }
  if (options.mode === "trim" && options.groups.transcripts && candidates.some((c) => c.group === "transcripts")) {
    warnings.push(t("exportSrv.transcripts"));
  }

  // The project memory.
  const memory = localizedPath(lp.dir, "memory");
  const memSt = await stat(memory).catch(() => null);
  if (memSt?.isFile()) candidates.push({ type: "copy", group: "memory", src: memory, dest: folderName("memory"), bytes: memSt.size });

  const items = candidates.filter((c) => options.groups[c.group]);
  const groups = EXPORT_GROUPS.map((g) => {
    const list = candidates.filter((c) => c.group === g.key);
    const count = g.key === "renders" ? renderList.length : list.length;
    return {
      key: g.key,
      label: g.label,
      count,
      bytes: list.reduce((n, c) => n + c.bytes, 0),
      estimated: list.some((c) => c.type === "trim"),
      selected: options.groups[g.key],
      empty: count === 0,
      usedAssets: usedByGroup.get(g.key) ?? 0,
    };
  });
  const files: ExportFileSummary[] = items.map((c) => ({
    group: c.group,
    dest: c.dest,
    bytes: c.bytes,
    ...(c.type === "trim" ? { estimated: true, range: { start: c.start, end: c.end } } : {}),
  }));
  const rewritten = rewriteProject(project, decisions, { sources: media, subtitlesSource });
  // The edit digest travels only with the project memory: it holds reworded requests.
  const next = options.groups.memory ? rewritten : { ...rewritten, digest: undefined };
  const projectName = project.name ?? path.basename(lp.dir);
  return {
    summary: {
      projectName,
      defaultDest: path.dirname(lp.dir),
      defaultFolderName: safeFileName(t("exportSrv.name", { name: projectName })),
      options,
      groups,
      renders,
      files,
      totalBytes: items.reduce((n, c) => n + c.bytes, 0),
      estimated: items.some((c) => c.type === "trim"),
      warnings,
    },
    items,
    project: next,
  };
}

/** Color tags of a video's first stream, to keep them on the trimmed file. */
async function colorTags(file: string): Promise<{ primaries?: string; trc?: string; space?: string; range?: string }> {
  try {
    const out = await runFfprobe(["-select_streams", "v:0", "-show_entries", "stream=color_primaries,color_transfer,color_space,color_range", "-of", "json", file]);
    const s = (JSON.parse(out) as { streams?: Record<string, string>[] }).streams?.[0] ?? {};
    const ok = (v?: string) => (v && v !== "unknown" && v !== "unspecified" ? v : undefined);
    return { primaries: ok(s.color_primaries), trc: ok(s.color_transfer), space: ok(s.color_space), range: ok(s.color_range) };
  } catch {
    return {};
  }
}

/**
 * ffmpeg arguments that cut [start, end] of a video/audio file, re-encoded at
 * high quality. A graphics card's encoder (`encoder`) is only used for 8-bit
 * SDR video: H.264 hardware encoders have no 10-bit, and HDR keeps libx264.
 */
export async function trimArgs(src: string, dest: string, start: number, end: number, info: MediaInfo, encoder: H264Encoder = "libx264"): Promise<string[]> {
  const enc = info.hdr ? "libx264" : encoder;
  const tt = (n: number) => n.toFixed(6);
  const args = ["-ss", tt(start), "-i", src, "-t", tt(end - start)];
  if (info.kind === "video") {
    // Color tags go in the graph (ffmpeg 8/9) and as output options (older versions); untagged stays untagged.
    const c = await colorTags(src);
    const params = [
      c.primaries && `color_primaries=${c.primaries}`,
      c.trc && `color_trc=${c.trc}`,
      c.space && `colorspace=${c.space}`,
      c.range && `range=${c.range === "pc" ? "pc" : "tv"}`,
    ].filter(Boolean);
    args.push("-map", "0:v:0", ...(info.hasAudio ? ["-map", "0:a:0"] : []));
    if (params.length) args.push("-vf", `setparams=${params.join(":")}`);
    args.push(
      ...h264CodecArgs(enc, { crf: 16, preset: "medium" }),
      ...(enc === "libx264" ? [] : ["-pix_fmt", "yuv420p"]),
      // Same timestamps (and so frame rate, VFR included) as the source.
      "-fps_mode", "passthrough",
      ...(c.primaries ? ["-color_primaries", c.primaries] : []),
      ...(c.trc ? ["-color_trc", c.trc] : []),
      ...(c.space ? ["-colorspace", c.space] : []),
      ...(c.range ? ["-color_range", c.range] : []),
    );
    if (info.hasAudio) args.push("-c:a", "aac", "-b:a", "256k");
    args.push("-movflags", "+faststart");
  } else {
    args.push("-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart");
  }
  args.push("-map_metadata", "-1", dest);
  return args;
}

/** Copies a file with progress (bytes) and cancellation. */
async function copyFile(src: string, dest: string, onBytes: (n: number) => void, signal?: AbortSignal): Promise<void> {
  const st = await stat(src);
  await pipeline(
    createReadStream(src, { highWaterMark: 1 << 20 }),
    new Transform({
      transform(chunk: Buffer, _enc, cb) {
        onBytes(chunk.length);
        cb(null, chunk);
      },
    }),
    createWriteStream(dest),
    { signal },
  );
  await utimes(dest, st.atime, st.mtime).catch(() => {});
}

/** A path that does not exist yet: "name<ext>", "name (2)<ext>", "name (3)<ext>"… */
function uniquePath(parent: string, name: string, ext = ""): string {
  for (let i = 1; ; i++) {
    const p = path.join(parent, `${i > 1 ? `${name} (${i})` : name}${ext}`);
    if (!existsSync(p)) return p;
  }
}

export interface ExportRequest {
  dest: string;
  folderName?: string;
  options?: unknown;
}

/**
 * Writes the exported folder, or, with `options.zip`, only `<dest>/<name>.zip`:
 * the files are staged in a hidden folder next to it (same disk, so nothing
 * crosses drives twice), zipped, and the staging folder is deleted, also when
 * the export fails or is canceled.
 */
export async function runExport(
  lp: LoadedProject,
  probes: ProbeCache,
  req: ExportRequest,
  ctx: { progress?: (f: number, stage?: string) => void; signal?: AbortSignal } = {},
): Promise<ExportResult> {
  if (!req.dest || !path.isAbsolute(req.dest)) throw new Error(t("exportSrv.chooseDest"));
  const built = await buildExport(lp, probes, req.options);
  const { items, summary } = built;
  const options: ExportOptions = summary.options;
  const dest = path.resolve(req.dest);
  await mkdir(dest, { recursive: true });
  const name = safeFileName(req.folderName || summary.defaultFolderName);
  const zipFile = options.zip ? uniquePath(dest, name, ".zip") : undefined;
  // With a .zip, the folder inside it is named like the .zip ("name (2).zip" → "name (2)/").
  const dir = zipFile
    ? path.join(dest, `.${path.basename(zipFile, ".zip")}.tmp-${randomBytes(4).toString("hex")}`)
    : uniquePath(dest, name);
  const total = Math.max(1, items.reduce((n, c) => n + c.bytes, 0)) * (options.zip ? 1.25 : 1);
  let done = 0;
  let finished = false;
  const gpuWarnings: string[] = [];
  const report = (stage: string) => ctx.progress?.(Math.min(0.99, done / total), stage);
  await mkdir(dir, { recursive: true });
  try {
    for (const it of items) {
      if (ctx.signal?.aborted) throw new Error("cancelado");
      const out = path.join(dir, ...it.dest.split("/"));
      await mkdir(path.dirname(out), { recursive: true });
      const stage = it.dest;
      report(stage);
      if (it.type === "copy") {
        await copyFile(it.src, out, (n) => {
          done += n;
          report(stage);
        }, ctx.signal);
      } else if (it.type === "text") {
        await writeFile(out, it.text, "utf8");
        done += it.bytes;
      } else if (it.type === "tree") {
        await cp(it.src, out, {
          recursive: true,
          preserveTimestamps: true,
          filter: (s) => !HF_SKIP.has(path.basename(s)) || s === it.src,
        });
        // The animation's render keeps working without HyperFrames: its cache key
        // (paths, sizes and dates of the folder) is the same in the copy.
        if (it.info?.hyperframes) {
          const cached = proxyPath(lp.dir, it.info);
          const entry = path.join(out, path.basename(it.entry));
          const fp = await compositionFingerprint(entry).catch(() => null);
          if (fp && existsSync(cached)) {
            const target = proxyPath(dir, { path: entry, size: 0, mtimeMs: 0, hyperframes: { entry, key: fp.key } });
            await mkdir(path.dirname(target), { recursive: true });
            await copyFile(cached, target, () => {}, ctx.signal);
          }
        }
        done += it.bytes;
      } else {
        const before = done;
        const r = await withH264Encoder({ signal: ctx.signal }, async (enc) =>
          runFfmpeg(await trimArgs(it.src, out, it.start, it.end, it.info, enc), {
            totalSeconds: it.end - it.start,
            signal: ctx.signal,
            onProgress: (f) => {
              done = before + f * it.bytes;
              report(stage);
            },
          }),
        );
        if (r.warning) gpuWarnings.push(`${path.basename(it.src)}: ${r.warning}`);
        done = before + it.bytes;
      }
    }
    const projectFile = path.join(dir, projectFileName(summary.projectName));
    await saveProject(projectFile, built.project);
    // The export must open in the editor.
    await loadProject(projectFile);
    if (zipFile) {
      const base = done;
      const zipTotal = total - base;
      await zipDirectory(dir, zipFile, {
        root: path.basename(zipFile, ".zip"),
        signal: ctx.signal,
        onProgress: (b, tt) => {
          done = base + (tt ? (b / tt) * zipTotal : 0);
          report("zip");
        },
      });
    }
    finished = true;
    ctx.progress?.(1, "pronto");
    const counts = { files: items.length + 1, bytes: items.reduce((n, c) => n + c.bytes, 0), warnings: [...summary.warnings, ...gpuWarnings] };
    return zipFile ? { zip: zipFile, ...counts } : { dir, project: projectFile, ...counts };
  } finally {
    // Nothing half-written stays behind, and a .zip export leaves only the .zip.
    if (zipFile || !finished) await rm(dir, { recursive: true, force: true }).catch(() => {});
    if (zipFile && !finished) await rm(zipFile, { force: true }).catch(() => {});
  }
}

/** Registers the export routes on the server. */
export function registerExportRoutes(
  app: Express,
  ctx: { project: () => LoadedProject; probes: ProbeCache; jobs: JobQueue; drive?: DriveService },
): void {
  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
      fn(req, res).catch(next);
  app.post(
    "/api/export/plan",
    wrap(async (req, res) => {
      res.json((await buildExport(ctx.project(), ctx.probes, req.body?.options)).summary);
    }),
  );
  app.post(
    "/api/export",
    wrap(async (req, res) => {
      const toDrive = req.body?.options?.drive;
      if (toDrive && ctx.drive) {
        let folder: string;
        try {
          folder = assertDriveReady(ctx.drive, toDrive.folderId);
        } catch (e) {
          sendDriveError(res, e);
          return;
        }
        const drive = ctx.drive;
        const lp = ctx.project();
        const staging = driveStagingDir();
        const body: ExportRequest = { dest: staging, folderName: req.body?.folderName ? String(req.body.folderName) : undefined, options: req.body?.options };
        const job: JobSummary = ctx.jobs.add("export", lp.project.name ?? path.basename(lp.dir), async ({ progress, signal }) => {
          try {
            const r = await runExport(lp, ctx.probes, body, { progress: (f, s) => progress(f * 0.5, t("exportSrv.preparing", { detail: s && s !== "pronto" ? `: ${s}` : "" })), signal });
            const uploaded = await exportToDrive(drive.drive, r, folder, staging, { progress: (f, s) => progress(0.5 + f * 0.5, s), signal });
            progress(1, "pronto");
            return { ...r, drive: uploaded };
          } finally {
            await rm(staging, { recursive: true, force: true }).catch(() => {});
          }
        });
        res.status(202).json(job);
        return;
      }
      const dest = String(req.body?.dest ?? "");
      if (!dest || !path.isAbsolute(dest)) {
        res.status(400).json({ error: t("exportSrv.chooseDest") });
        return;
      }
      const lp = ctx.project();
      const body: ExportRequest = { dest, folderName: req.body?.folderName ? String(req.body.folderName) : undefined, options: req.body?.options };
      const job: JobSummary = ctx.jobs.add("export", lp.project.name ?? path.basename(lp.dir), ({ progress, signal }) =>
        runExport(lp, ctx.probes, body, { progress, signal }),
      );
      res.status(202).json(job);
    }),
  );
}
