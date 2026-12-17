/**
 * The library (the "resources" folder) as text for the assistant: the
 * `list_recursos` answer, the `<resources>` outline of every system prompt
 * and the one-line-per-file list of an auto edit. English, plain text, paths
 * with "/". Items of an animation engine that is off are left out and the
 * engine is never named (an animation is "animation" in every text).
 *
 * Also the file-name rules shared by the server and the page (which names are
 * media) and the search rule (`matches`).
 *
 * Pure: no Node imports (the interface uses `matches`).
 */
import type { RecursoFolder, RecursoItem, RecursosState } from "../server/types.js";
import type { ResolvedPreset, ResourcePreset } from "./resource-preset.js";

export const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|mxf)$/i;
export const IMAGE_EXT = /\.(png|jpe?g|webp|bmp|gif|tiff?)$/i;
export const AUDIO_EXT = /\.(wav|mp3|m4a|aac|flac|ogg)$/i;

/** What a file name says the file is (by its extension). */
export function kindOfName(name: string): "video" | "image" | "audio" | undefined {
  if (VIDEO_EXT.test(name)) return "video";
  if (IMAGE_EXT.test(name)) return "image";
  if (AUDIO_EXT.test(name)) return "audio";
  return undefined;
}

export interface Engines {
  remotion: boolean;
}

/** Lower case, accents removed. */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Every word of `query` is in the item's path, tags or description (case and accents ignored). */
export function matches(it: Pick<RecursoItem, "path" | "tags" | "description">, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold(`${it.path} ${(it.tags ?? []).join(" ")} ${it.description ?? ""}`);
  return words.every((w) => hay.includes(w));
}

/** The item can be used here (an animation of an engine that is off cannot). */
export function visible(it: Pick<RecursoItem, "engine" | "unavailable">, engines?: Engines): boolean {
  if (it.unavailable) return false;
  if (it.engine === "remotion" && engines && !engines.remotion) return false;
  return true;
}

/** Every item of the tree, depth-first, in listing order. */
export function flatItems(root: RecursoFolder): RecursoItem[] {
  const out: RecursoItem[] = [];
  const walk = (f: RecursoFolder) => {
    for (const sub of f.folders) walk(sub);
    out.push(...f.items);
  };
  walk(root);
  return out;
}

/** Every folder of the tree (the root included, path ""), depth-first. */
export function flatFolders(root: RecursoFolder): RecursoFolder[] {
  const out: RecursoFolder[] = [];
  const walk = (f: RecursoFolder) => {
    out.push(f);
    for (const sub of f.folders) walk(sub);
  };
  walk(root);
  return out;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const num = (n: number) => String(Number(n.toFixed(2)));

/** A preset in a few words for the model: "keyed #0200F3 · cover · 30% · ducked". "" when empty. */
export function presetText(p: ResolvedPreset | ResourcePreset | undefined): string {
  if (!p) return "";
  const parts: string[] = [];
  if (p.chromaKey) parts.push(`keyed ${p.chromaKey.color ?? "green"}`);
  if (p.fit) parts.push(p.fit === "none" ? "original size" : p.fit);
  if (p.place) parts.push(p.place.width !== undefined ? `${p.place.anchor ?? "center"}, ${Math.round(p.place.width * 100)}% wide` : (p.place.anchor ?? "center"));
  if (p.opacity !== undefined && p.opacity !== null) parts.push(`opacity ${pct(p.opacity)}`);
  if (p.rotation) parts.push(`rotated ${num(p.rotation)}°`);
  if (p.duration) parts.push(`${num(p.duration)}s`);
  if (p.speed) parts.push(`speed ${num(p.speed)}×`);
  if (p.audio) {
    if (p.audio.volume !== undefined) parts.push(pct(p.audio.volume));
    if (p.audio.duck) parts.push("ducked");
    if (p.audio.muted) parts.push("muted");
    if (p.audio.fadeIn) parts.push(`sound fade in ${num(p.audio.fadeIn)}s`);
    if (p.audio.fadeOut) parts.push(`sound fade out ${num(p.audio.fadeOut)}s`);
  }
  if (p.fadeIn) parts.push(`fade in ${num(p.fadeIn)}s`);
  if (p.fadeOut) parts.push(`fade out ${num(p.fadeOut)}s`);
  if (p.crop) parts.push("cropped");
  if (p.backdrop) parts.push("blurred backdrop");
  if (p.cutout) parts.push("background removed");
  if (p.role === "tarja") parts.push("lower third");
  if (p.variables && Object.keys(p.variables).length) parts.push(`variables: ${Object.keys(p.variables).join(", ")}`);
  return parts.join(" · ");
}

/** "4.2s", or "1:40" from a minute up. */
export function lengthText(s: number): string {
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s - m * 60)).padStart(2, "0")}`;
}

export interface ResourceListOptions {
  folder?: string;
  query?: string;
  limit?: number;
  /** Hide items the assistant cannot use (animations of an engine that is off). */
  engines?: Engines;
}
export interface ResourceListResult {
  dir: string;
  folders: { path: string; files: number; note?: string; preset?: string }[];
  files: {
    path: string;
    kind?: string;
    duration?: number;
    width?: number;
    height?: number;
    tags?: string[];
    description?: string;
    comes_with?: string;
    with?: string;
    license?: string;
    credit?: string;
    in_project?: string;
  }[];
  /** Files that matched but were left out by `limit`. */
  more?: number;
}

const trimSlash = (s: string | undefined) => (s ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
const under = (p: string, folder: string) => !folder || p === folder || p.startsWith(`${folder}/`);

/** The `list_recursos` answer. */
export function resourcesList(state: Pick<RecursosState, "dir" | "root">, o: ResourceListOptions = {}): ResourceListResult {
  const folder = trimSlash(o.folder);
  const limit = o.limit ?? 200;
  const items = flatItems(state.root).filter((it) => visible(it, o.engines) && under(it.folder, folder) && (!o.query || matches(it, o.query)));
  const folders = flatFolders(state.root)
    .filter((f) => under(f.path, folder))
    .map((f) => {
      const files = f.items.filter((it) => visible(it, o.engines)).length;
      const preset = presetText(f.own);
      return { path: f.path || "(root)", files, ...(f.note ? { note: f.note } : {}), ...(preset ? { preset } : {}) };
    });
  const files = items.slice(0, limit).map((it) => {
    const comes = presetText(it.preset);
    return {
      path: it.path,
      ...(it.kind ? { kind: it.kind } : {}),
      ...(it.duration ? { duration: Number(it.duration.toFixed(2)) } : {}),
      ...(it.width && it.kind !== "audio" ? { width: it.width, height: it.height } : {}),
      ...(it.tags?.length ? { tags: it.tags } : {}),
      ...(it.description ? { description: it.description } : {}),
      ...(comes ? { comes_with: comes } : {}),
      ...(it.with ? { with: it.with } : {}),
      ...(it.license ? { license: it.license } : {}),
      ...(it.credit ? { credit: it.credit } : {}),
      ...(it.assetId ? { in_project: it.assetId } : {}),
    };
  });
  return { dir: state.dir, folders, files, ...(items.length > limit ? { more: items.length - limit } : {}) };
}

// ---------------------------------------------------------------- the <resources> outline

export interface ResourceOutline {
  dir: string;
  total: number;
  /** Every folder (the root first, path ""), with the count of files directly in it. `remotion` animations are counted apart (left out when that engine is off). */
  folders: { path: string; counts: { video: number; image: number; audio: number; animation: number; remotion?: number }; note?: string; own?: ResourcePreset }[];
  truncated?: boolean;
}

const KINDS = ["video", "image", "audio", "animation"] as const;

function countsOf(c: ResourceOutline["folders"][number]["counts"], engines: Engines): { n: number; text: string } {
  const all = { ...c, animation: c.animation + (engines.remotion ? (c.remotion ?? 0) : 0) };
  const parts = KINDS.filter((k) => all[k] > 0).map((k) => `${all[k]} ${k}`);
  return { n: KINDS.reduce((s, k) => s + all[k], 0), text: parts.join(", ") };
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The text inside the `<resources>` block of every system prompt. */
export function resourcesSummary(o: ResourceOutline, opt: { engines: Engines }): string {
  const head = "The person's own reusable media, shared between projects (the interface calls it the Library tab).";
  const rows = o.folders
    .map((f) => ({ f, c: countsOf(f.counts, opt.engines) }))
    .filter(({ f, c }) => c.n > 0 || !!f.note);
  const total = rows.reduce((s, r) => s + r.c.n, 0);
  if (!total && !rows.length) return `${head}\nEmpty: nothing has been added yet.`;
  const lines = [
    `${head} ${total} file${total === 1 ? "" : "s"} in ${rows.length} folder${rows.length === 1 ? "" : "s"}. A folder's files come with what its line says, unless a file has its own settings. List a folder with list_recursos before choosing; place with use_recurso; keep new things with add_recurso.`,
  ];
  let shown = rows;
  if (rows.length > 40) {
    const keep = new Set([...rows].sort((a, b) => b.c.n - a.c.n).slice(0, 40));
    shown = rows.filter((r) => keep.has(r));
  }
  const folderLines = shown.map(({ f, c }) => {
    const parts = [f.path ? `${f.path}/` : "(root)"];
    if (c.text) parts.push(c.text);
    const preset = presetText(f.own);
    if (preset) parts.push(preset);
    if (f.note) parts.push(`"${cut(f.note, 120)}"`);
    return `- ${parts.join(" · ")}`;
  });
  if (rows.length > shown.length) folderLines.push(`… and ${rows.length - shown.length} more folders`);
  if (o.truncated) folderLines.push("(very large folder: only part of it was read)");
  // At most 4,000 characters: drop folder lines from the end, saying how many.
  let text = [...lines, ...folderLines].join("\n");
  let dropped = 0;
  while (text.length > 4000 && folderLines.length > 1) {
    folderLines.pop();
    dropped++;
    text = [...lines, ...folderLines, `… and ${dropped + (rows.length - shown.length)} more folders`].join("\n");
  }
  return text;
}

/** One line per file, for the `<auto-edit>` block. */
export function resourcesLines(state: Pick<RecursosState, "root">, o: { engines: Engines; maxFiles?: number; maxChars?: number }): string[] {
  const maxFiles = o.maxFiles ?? 150;
  const maxChars = o.maxChars ?? 12_000;
  const items = flatItems(state.root).filter((it) => it.kind && visible(it, o.engines));
  const out: string[] = [];
  let chars = 0;
  for (const it of items) {
    const what = [it.kind as string];
    if (it.duration) what.push(lengthText(it.duration));
    if (it.width && it.kind !== "audio") what.push(`${it.width}×${it.height}`);
    const parts = [it.path, what.join(" ")];
    const preset = presetText(it.preset);
    if (preset) parts.push(preset);
    if (it.with) parts.push(`with ${it.with}`);
    if (it.tags?.length) parts.push(`tags: ${it.tags.join(", ")}`);
    if (it.description) parts.push(`"${it.description}"`);
    if (it.license) parts.push(it.license);
    const line = `- ${parts.join(" · ")}`;
    if (out.length >= maxFiles || chars + line.length + 1 > maxChars) {
      out.push(`… and ${items.length - out.length} more files: list_recursos`);
      return out;
    }
    out.push(line);
    chars += line.length + 1;
  }
  return out;
}
