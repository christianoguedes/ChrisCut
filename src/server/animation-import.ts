/**
 * Importing animations: a script (a HyperFrames `.html`, or a Remotion
 * `.tsx`/`.jsx`/`.ts`/`.js`) or a whole animation folder becomes a folder of
 * its own in `<project>/animacoes/<name>/`, with every file it uses inside.
 *
 * Nothing imported runs in Node. Scripts are only parsed here (esbuild, with
 * every import left out and collected) and checked before anything is
 * written:
 *
 * - names: the folder and file names are rebuilt from safe characters (no
 *   path separators, no "..", no control characters, no Windows device names);
 * - HyperFrames: the root element (`data-composition-id`, size, duration);
 *   local files it references must be inside its folder (`file:` URLs,
 *   absolute paths and `..` are refused);
 * - Remotion: it must import Remotion and either call `registerRoot()`,
 *   declare `<Composition>`s or export a component; imports are limited to
 *   Remotion, React and zod (no Node modules, no `require`, no computed
 *   `import()`), and a single file cannot import other files or use
 *   `staticFile()` (import the folder instead).
 *
 * The animation code itself only ever runs in a browser page (the preview,
 * or headless Chrome for the probe and the render).
 */
import { existsSync, statSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import path from "node:path";
import { parseComposition } from "../core/hyperframes.js";
import { REMOTION_MARKER } from "../core/remotion.js";
import { importEsbuild } from "../core/unpacked.js";
import { t } from "../i18n/index.js";

/** Scripts the import recognizes (by extension). */
export const ANIMATION_SCRIPT_EXT = /\.(html?|tsx|jsx|ts|js|mjs)$/i;
export const isAnimationScript = (name: string) => ANIMATION_SCRIPT_EXT.test(name);
const REMOTION_EXT = /\.(tsx|jsx|ts|js|mjs)$/i;
const CODE_EXT = /\.(tsx|jsx|ts|mts|cts|js|mjs|cjs)$/i;

/** Largest script accepted (a composition is code, not media). */
export const MAX_SCRIPT_BYTES = 2 * 1024 * 1024;
/** Largest folder copied, and the most files in it. */
const MAX_FOLDER_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_FOLDER_FILES = 5000;
/** Folders never copied (build output, caches, git). */
const SKIP_DIRS = new Set(["node_modules", ".git", ".chris-cache", "out", "dist", "build", ".cache"]);

export class AnimationImportError extends Error {}
const fail = (msg: string): never => {
  throw new AnimationImportError(msg);
};

// ---------------------------------------------------------------------- names

const WINDOWS_DEVICES = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/**
 * A folder or file name made of safe characters only: letters and digits of
 * any language, space, "_", "-" and "."; never "..", never hidden, never a
 * Windows device name. `fallback` when nothing usable is left.
 */
export function safeName(raw: string, fallback = "animacao", max = 60): string {
  let s = String(raw ?? "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/[^\p{L}\p{N} _.-]+/gu, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/-{2,}/g, "-")
    .replace(/^[\s.-]+|[\s.-]+$/g, "");
  s = s.slice(0, max).replace(/[\s.-]+$/g, "");
  if (!s || WINDOWS_DEVICES.test(s.split(".")[0])) s = fallback;
  return s;
}

/** An identifier-like file stem for code (`Tarja`, `Minha_Tarja`). */
const codeStem = (raw: string) => {
  const s = safeName(raw, "Animacao").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^[^A-Za-z]+/, "");
  return s && !/^index$/i.test(s) ? s.slice(0, 40) : "Animacao";
};

/** A Remotion composition id (letters, digits and "-"). */
const compositionId = (raw: string) => codeStem(raw).replace(/_+/g, "-").replace(/^-+|-+$/g, "") || "Animacao";

/** A free folder `<parent>/<name>`, `<name>-2`, … */
function freeFolder(parent: string, name: string): string {
  let dir = path.join(parent, name);
  for (let i = 2; existsSync(dir); i++) dir = path.join(parent, `${name}-${i}`);
  return dir;
}

function isInside(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// ---------------------------------------------------------------- HyperFrames

/** Local references of an HTML composition (src, href, poster, CSS url() and @import). Remote and data URLs left out. */
export function htmlReferences(html: string): string[] {
  const out = new Set<string>();
  const add = (raw: string) => {
    const v = raw.trim().replace(/^['"]|['"]$/g, "").trim();
    if (!v || v.startsWith("#") || /^(https?:|data:|blob:|about:|mailto:|tel:|javascript:)/i.test(v) || /^\/\//.test(v)) return;
    if (/\$\{|\{\{/.test(v)) return; // template placeholders, filled at run time
    out.add(v);
  };
  for (const m of html.matchAll(/\s(?:src|href|poster|data-src|xlink:href)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi)) add(m[1]);
  for (const m of html.matchAll(/\ssrcset\s*=\s*("[^"]*"|'[^']*')/gi)) for (const part of m[1].slice(1, -1).split(",")) add(part.trim().split(/\s+/)[0] ?? "");
  for (const m of html.matchAll(/url\(\s*("[^"]*"|'[^']*'|[^)]*)\s*\)/gi)) add(m[1]);
  for (const m of html.matchAll(/@import\s+("[^"]*"|'[^']*')/gi)) add(m[1]);
  return [...out];
}

/** The file a local reference points at, or null when it can only be outside the folder (absolute, file:, ..). */
function resolveLocal(folder: string, from: string, ref: string): string | null {
  if (/^file:/i.test(ref) || /^[a-z]:[\\/]/i.test(ref) || ref.startsWith("/") || ref.startsWith("\\")) return null;
  let clean = ref.split(/[?#]/)[0];
  try {
    clean = decodeURIComponent(clean);
  } catch {
    /* keep as written */
  }
  if (!clean) return from;
  const abs = path.resolve(path.dirname(from), ...clean.split(/[\\/]/));
  return isInside(folder, abs) ? abs : null;
}

/** Checks an HTML composition: its root element, and that every local file it uses is inside `folder` (and exists). */
export function checkHyperframesHtml(html: string, file: string, folder: string): void {
  try {
    parseComposition(html);
  } catch (e) {
    fail(t("animImport.notHf", { file: path.basename(file), reason: (e as Error).message }));
  }
  const outside: string[] = [];
  const missing: string[] = [];
  for (const ref of htmlReferences(html)) {
    const abs = resolveLocal(folder, file, ref);
    if (!abs) outside.push(ref);
    else if (!existsSync(abs)) missing.push(ref);
  }
  if (outside.length) fail(t("animImport.outside", { list: outside.slice(0, 5).join(", ") }));
  if (missing.length) fail(t("animImport.missing", { list: missing.slice(0, 5).join(", ") }));
}

// -------------------------------------------------------------------- Remotion

const NODE_BUILTINS = new Set(builtinModules.flatMap((m) => [m, m.replace(/^node:/, "")]));
/** Packages an animation may import (Remotion's own kit). */
const ALLOWED_PACKAGE = /^(remotion|react|react-dom|zod|@remotion\/[a-z0-9-]+)(\/[A-Za-z0-9._/-]*)?$/;
const IDENT = /^[A-Za-z_$][\w$]*$/;

export interface RemotionScriptCheck {
  /** "registerRoot": the file registers its root; "root": exports a root with <Composition>s; "component": exports a component. */
  mode: "registerRoot" | "root" | "component";
  /** The export to use (root or component), when not registerRoot. */
  exportName?: string;
  /** Relative imports (files of the folder). */
  relative: string[];
  /** staticFile() paths. */
  staticFiles: string[];
}

/**
 * Parses a Remotion script without running it: syntax, imports (only
 * Remotion, React and zod; relative ones are reported), what it declares
 * and exports. Throws AnimationImportError with the reason. `part`: one
 * module of a folder (helpers, data): the same import rules, but it need not
 * import Remotion nor export anything.
 */
export async function checkRemotionScript(code: string, fileName: string, opts: { part?: boolean } = {}): Promise<RemotionScriptCheck> {
  if (code.includes("\u0000")) fail(t("animImport.binary", { file: fileName }));
  const ext = path.extname(fileName).toLowerCase();
  const loader = ext === ".ts" ? "ts" : ext === ".tsx" ? "tsx" : "jsx";
  const eb = await importEsbuild();
  const imports: { path: string; kind: string }[] = [];
  let res: import("esbuild").BuildResult<{ metafile: true; write: false }>;
  try {
    res = await eb.build({
      stdin: { contents: code, loader, sourcefile: fileName },
      bundle: true,
      write: false,
      metafile: true,
      format: "esm",
      platform: "browser",
      target: "chrome120",
      outdir: "/check",
      jsx: "automatic",
      logLevel: "silent",
      // Keep imports a TypeScript file does not use: they are checked too.
      tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
      plugins: [
        {
          name: "collect-imports",
          setup(b: import("esbuild").PluginBuild) {
            b.onResolve({ filter: /.*/ }, (a) => {
              imports.push({ path: a.path, kind: a.kind });
              return { path: a.path, external: true };
            });
          },
        },
      ],
    });
  } catch (e) {
    const first = (e as { errors?: { text: string; location?: { line: number; column: number } | null }[] }).errors?.[0];
    fail(t("animImport.syntax", { file: fileName, error: first ? `${first.location ? `${first.location.line}:${first.location.column}: ` : ""}${first.text}` : String(e) }));
  }
  const relative: string[] = [];
  let usesRemotion = false;
  for (const i of imports) {
    const p = i.path;
    if (i.kind === "require-call" || i.kind === "require-resolve") fail(t("animImport.require", { file: fileName }));
    if (p.startsWith("node:") || NODE_BUILTINS.has(p.split("/")[0]) || NODE_BUILTINS.has(p)) fail(t("animImport.nodeModule", { name: p }));
    if (/^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith("/") || p.startsWith("\\") || /^[a-z]:[\\/]/i.test(p)) fail(t("animImport.badImport", { name: p }));
    if (p.startsWith(".")) {
      relative.push(p);
      continue;
    }
    if (!ALLOWED_PACKAGE.test(p)) fail(t("animImport.package", { name: p }));
    if (/^(remotion|@remotion\/)/.test(p)) usesRemotion = true;
  }
  const out = res!.outputFiles[0]?.text ?? "";
  if (/\b__require\b/.test(out)) fail(t("animImport.require", { file: fileName }));
  if (/\bimport\s*\(\s*(?!["'`])/.test(out)) fail(t("animImport.dynamicImport", { file: fileName }));
  const staticFiles = [...code.matchAll(/\bstaticFile\s*\(\s*(["'`])([^"'`]*)\1/g)].map((m) => m[2]);
  for (const s of staticFiles) if (s.split(/[\\/]/).includes("..") || /^([a-z]+:|\/|\\)/i.test(s)) fail(t("animImport.outside", { list: s }));
  if (opts.part) return { mode: "component", relative, staticFiles };
  if (!usesRemotion) fail(t("animImport.notRemotion", { file: fileName }));

  const exports = Object.values(res!.metafile.outputs).flatMap((o) => o.exports);
  if (/\bregisterRoot\s*\(/.test(code)) return { mode: "registerRoot", relative, staticFiles };
  const declaresCompositions = /<\s*(Composition|Still|Folder)\b/.test(code);
  if (declaresCompositions) {
    const name = ["RemotionRoot", "Root", "default"].find((n) => exports.includes(n)) ?? exports.find((n) => /Root$/.test(n) && IDENT.test(n));
    if (!name) fail(t("animImport.noRootExport", { file: fileName }));
    return { mode: "root", exportName: name, relative, staticFiles };
  }
  const name = exports.includes("default") ? "default" : exports.find((n) => /^[A-Z]/.test(n) && IDENT.test(n));
  if (!name) fail(t("animImport.noExport", { file: fileName }));
  return { mode: "component", exportName: name, relative, staticFiles };
}

/** The entry module that registers the root of a checked single file. */
function remotionIndex(stem: string, check: RemotionScriptCheck, o: { width: number; height: number; fps: number; seconds: number; id: string }): string {
  const imp = check.exportName === "default" ? `import Exported from "./${stem}";` : `import { ${check.exportName} as Exported } from "./${stem}";`;
  if (check.mode === "root") return `// Generated by ChrisCut: registers the root exported by ${stem}.\nimport { registerRoot } from "remotion";\n${imp}\n\nregisterRoot(Exported);\n`;
  return [
    `// Generated by ChrisCut: one composition with the component exported by ${stem}.`,
    `// Change the size, frame rate or duration here.`,
    `import { Composition, registerRoot } from "remotion";`,
    imp,
    ``,
    `const Root = () => (`,
    `  <Composition id=${JSON.stringify(o.id)} component={Exported as never} width={${o.width}} height={${o.height}} fps={${o.fps}} durationInFrames={${Math.max(1, Math.round(o.seconds * o.fps))}} defaultProps={{}} />`,
    `);`,
    ``,
    `registerRoot(Root);`,
    ``,
  ].join("\n");
}

// ---------------------------------------------------------------------- import

export interface ImportedAnimation {
  kind: "hyperframes" | "remotion";
  /** The animation's folder (inside the project). */
  folder: string;
  /** What the asset points at: the HTML file, or the remotion.chris.json marker. */
  entry: string;
  name: string;
}

export interface ImportOptions {
  /** `<project>/animacoes` (created when missing). */
  dest: string;
  /** Size and frame rate of a composition made for a bare component (the project's frame). */
  width: number;
  height: number;
  fps: number;
}

/** Writes a folder atomically: built in a temporary sibling, then renamed. */
async function writeFolder(dest: string, name: string, fill: (dir: string) => Promise<string>): Promise<{ folder: string; entry: string }> {
  await mkdir(dest, { recursive: true });
  const folder = freeFolder(dest, name);
  const tmp = path.join(dest, `.importando-${process.pid}-${Date.now()}`);
  try {
    await mkdir(tmp, { recursive: true });
    const rel = await fill(tmp);
    await rename(tmp, folder);
    return { folder, entry: path.join(folder, rel) };
  } catch (e) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

/** A script (bytes as uploaded): checked, then written into its own folder under `o.dest`. */
export async function importAnimationScript(fileName: string, bytes: Buffer, o: ImportOptions): Promise<ImportedAnimation> {
  const base = path.basename(String(fileName).replace(/\\/g, "/"));
  if (!isAnimationScript(base)) fail(t("animImport.badType", { file: base }));
  if (bytes.length > MAX_SCRIPT_BYTES) fail(t("animImport.tooBig", { file: base }));
  if (bytes.includes(0)) fail(t("animImport.binary", { file: base }));
  const text = bytes.toString("utf8").replace(/^﻿/, "");
  const stem = path.basename(base, path.extname(base));
  const name = safeName(stem);
  if (/\.html?$/i.test(base)) {
    // A single file: any local file it references would be outside its new folder.
    checkHyperframesHtml(text, path.join(o.dest, name, "index.html"), path.join(o.dest, name));
    const { folder, entry } = await writeFolder(o.dest, name, async (dir) => {
      await writeFile(path.join(dir, "index.html"), text, "utf8");
      return "index.html";
    });
    return { kind: "hyperframes", folder, entry, name: path.basename(folder) };
  }
  const check = await checkRemotionScript(text, base);
  if (check.relative.length) fail(t("animImport.relative", { list: check.relative.slice(0, 5).join(", ") }));
  if (check.staticFiles.length) fail(t("animImport.staticFile", { list: check.staticFiles.slice(0, 5).join(", ") }));
  const codeName = codeStem(stem);
  const ext = path.extname(base).toLowerCase() === ".mjs" ? ".js" : path.extname(base).toLowerCase();
  const { folder, entry } = await writeFolder(o.dest, name, async (dir) => {
    const src = path.join(dir, "src");
    await mkdir(src, { recursive: true });
    await mkdir(path.join(dir, "public"), { recursive: true });
    await writeFile(path.join(src, codeName + ext), text, "utf8");
    let entryRel = `src/${codeName}${ext}`;
    if (check.mode !== "registerRoot") {
      entryRel = "src/index.tsx";
      await writeFile(path.join(dir, entryRel), remotionIndex(codeName, check, { width: o.width, height: o.height, fps: o.fps, seconds: 5, id: compositionId(stem) }), "utf8");
    }
    await writeFile(path.join(dir, REMOTION_MARKER), JSON.stringify({ entry: entryRel, composition: "" }, null, 2) + "\n", "utf8");
    return REMOTION_MARKER;
  });
  return { kind: "remotion", folder, entry, name: path.basename(folder) };
}

/** Every file of a folder (relative paths), skipping build output and caches. Refuses links and very large folders. */
async function folderFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  let bytes = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 12) return;
    for (const it of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, it.name);
      if (it.isSymbolicLink()) fail(t("animImport.link", { name: path.relative(root, full) }));
      if (it.isDirectory()) {
        if (!SKIP_DIRS.has(it.name)) await walk(full, depth + 1);
      } else if (it.isFile()) {
        bytes += (await stat(full)).size;
        out.push(path.relative(root, full));
        if (out.length > MAX_FOLDER_FILES || bytes > MAX_FOLDER_BYTES) fail(t("animImport.folderTooBig"));
      }
    }
  };
  await walk(root, 0);
  return out;
}

/**
 * Checks that an animation folder is self-contained: HTML compositions
 * reference only files inside it; Remotion code imports only allowed
 * packages and files inside it, and staticFile() paths exist in public/.
 * Returns the problems found (empty: all good).
 */
export async function checkAnimationFolder(folder: string): Promise<string[]> {
  const problems: string[] = [];
  const files = await folderFiles(folder);
  const isRemotion = files.includes(REMOTION_MARKER);
  for (const rel of files) {
    const abs = path.join(folder, rel);
    try {
      if (/\.html?$/i.test(rel) && !isRemotion) {
        const html = await readFile(abs, "utf8");
        if (!/data-composition-id/i.test(html)) continue;
        checkHyperframesHtml(html, abs, folder);
      } else if (isRemotion && CODE_EXT.test(rel) && !rel.split(path.sep).includes("public")) {
        const code = await readFile(abs, "utf8");
        if (Buffer.byteLength(code) > MAX_SCRIPT_BYTES) fail(t("animImport.tooBig", { file: rel }));
        const check = await checkRemotionScript(code, path.basename(rel), { part: true });
        for (const r of check.relative) if (!resolveLocal(folder, abs, r)) fail(t("animImport.outside", { list: r }));
        for (const s of check.staticFiles) if (!existsSync(path.join(folder, "public", ...s.split(/[\\/]/).filter(Boolean)))) fail(t("animImport.missing", { list: `public/${s}` }));
      }
    } catch (e) {
      if (!(e instanceof AnimationImportError)) throw e;
      problems.push(`${rel.split(path.sep).join("/")}: ${e.message}`);
    }
  }
  return problems;
}

/**
 * An animation folder elsewhere on the computer (or a HyperFrames/Remotion
 * folder dropped in): checked to be self-contained, then copied to
 * `<o.dest>/<name>/`. A folder already under `o.dest` is used where it is.
 */
export async function importAnimationFolder(src: string, o: ImportOptions): Promise<ImportedAnimation> {
  const abs = path.resolve(src);
  const st = await stat(abs).catch(() => null);
  if (!st?.isDirectory()) fail(t("animImport.notFolder", { path: path.basename(abs) }));
  const isRemotion = existsSync(path.join(abs, REMOTION_MARKER));
  if (!isRemotion && !existsSync(path.join(abs, "index.html"))) fail(t("animImport.notAnimationFolder", { name: path.basename(abs) }));
  const problems = await checkAnimationFolder(abs);
  if (problems.length) fail(t("animImport.folderProblems", { list: problems.slice(0, 5).join("; ") }));
  const entryName = isRemotion ? REMOTION_MARKER : "index.html";
  if (isInside(path.resolve(o.dest), abs)) return { kind: isRemotion ? "remotion" : "hyperframes", folder: abs, entry: path.join(abs, entryName), name: path.basename(abs) };
  const { folder, entry } = await writeFolder(o.dest, safeName(path.basename(abs)), async (dir) => {
    await cp(abs, dir, {
      recursive: true,
      filter: (s) => s === abs || !(SKIP_DIRS.has(path.basename(s)) && statSync(s).isDirectory()),
    });
    return entryName;
  });
  return { kind: isRemotion ? "remotion" : "hyperframes", folder, entry, name: path.basename(folder) };
}

// ------------------------------------------------------- a file from the disk

/** Extensions tried for a relative import written without one (`./Title`). */
const RESOLVE_EXT = ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];
/** Folders above a Remotion script looked at for its project root (package.json, public/). */
const ROOT_LEVELS = 4;

/** The nearest folder at or above `dir` that looks like a Remotion project's root (package.json or public/), else `dir`. */
function remotionRoot(dir: string): string {
  let d = dir;
  for (let i = 0; i <= ROOT_LEVELS; i++) {
    if (existsSync(path.join(d, "package.json")) || existsSync(path.join(d, "public"))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return dir;
}

/** Copies `files` (absolute, inside `root`) into `dir`, keeping their paths relative to `root`. Refuses very large sets. */
async function copyInto(root: string, files: Iterable<string>, dir: string): Promise<void> {
  let bytes = 0;
  let n = 0;
  for (const f of files) {
    const st = await stat(f);
    bytes += st.size;
    if (++n > MAX_FOLDER_FILES || bytes > MAX_FOLDER_BYTES) fail(t("animImport.folderTooBig"));
    const to = path.join(dir, path.relative(root, f));
    await mkdir(path.dirname(to), { recursive: true });
    await cp(f, to);
  }
}

/**
 * An animation file picked on this computer, brought in with everything it
 * uses, so one import is enough:
 *  - HyperFrames `.html`: the files it references (images, video, sound,
 *    fonts, CSS and what the CSS references), which must be in its folder or
 *    below; it becomes `index.html` of the new folder, the rest keeps its
 *    relative paths;
 *  - Remotion script: the files it imports (and what those import) and the
 *    `staticFile()` files of the project's `public/` (the project root is the
 *    nearest folder above with a `package.json` or `public/`); a script that
 *    does not register a root gets a generated entry next to it;
 *  - `remotion.chris.json`: its whole folder.
 * Without local files it is the same as `importAnimationScript`.
 */
export async function importAnimationFile(file: string, o: ImportOptions): Promise<ImportedAnimation> {
  const abs = path.resolve(file);
  const base = path.basename(abs);
  if (base === REMOTION_MARKER) return importAnimationFolder(path.dirname(abs), o);
  if (!isAnimationScript(base)) fail(t("animImport.badType", { file: base }));
  const st = await stat(abs);
  if (st.size > MAX_SCRIPT_BYTES) fail(t("animImport.tooBig", { file: base }));
  const bytes = await readFile(abs);
  if (bytes.includes(0)) fail(t("animImport.binary", { file: base }));
  const text = bytes.toString("utf8").replace(/^﻿/, "");
  const stem = path.basename(base, path.extname(base));

  if (/\.html?$/i.test(base)) {
    const root = path.dirname(abs);
    try {
      parseComposition(text);
    } catch (e) {
      fail(t("animImport.notHf", { file: base, reason: (e as Error).message }));
    }
    // Every local file, following CSS files (url(), @import).
    const files = new Set<string>();
    const outside: string[] = [];
    const missing: string[] = [];
    const queue: { from: string; refs: string[] }[] = [{ from: abs, refs: htmlReferences(text) }];
    while (queue.length) {
      const { from, refs } = queue.shift()!;
      for (const ref of refs) {
        const f = resolveLocal(root, from, ref);
        if (!f) outside.push(ref);
        else if (f === abs || files.has(f)) continue;
        else if (!existsSync(f) || !statSync(f).isFile()) missing.push(ref);
        else {
          files.add(f);
          if (/\.css$/i.test(f) && statSync(f).size <= MAX_SCRIPT_BYTES) queue.push({ from: f, refs: htmlReferences(await readFile(f, "utf8")) });
        }
      }
    }
    if (outside.length) fail(t("animImport.outside", { list: outside.slice(0, 5).join(", ") }));
    if (missing.length) fail(t("animImport.missing", { list: missing.slice(0, 5).join(", ") }));
    if (!files.size) return importAnimationScript(base, bytes, o);
    const { folder, entry } = await writeFolder(o.dest, safeName(stem), async (dir) => {
      await copyInto(root, files, dir);
      await writeFile(path.join(dir, "index.html"), text, "utf8");
      return "index.html";
    });
    return { kind: "hyperframes", folder, entry, name: path.basename(folder) };
  }

  const check = await checkRemotionScript(text, base);
  if (!check.relative.length && !check.staticFiles.length) return importAnimationScript(base, bytes, o);
  const root = remotionRoot(path.dirname(abs));
  const files = new Set<string>([abs]);
  const queue: { file: string; check: RemotionScriptCheck }[] = [{ file: abs, check }];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const r of cur.check.relative) {
      const near = resolveLocal(root, cur.file, r);
      if (!near) fail(t("animImport.outside", { list: r }));
      const f = RESOLVE_EXT.map((x) => near + x).find((x) => existsSync(x) && statSync(x).isFile());
      if (!f) fail(t("animImport.missing", { list: r }));
      if (files.has(f!)) continue;
      files.add(f!);
      if (CODE_EXT.test(f!)) {
        const code = await readFile(f!, "utf8");
        if (Buffer.byteLength(code) > MAX_SCRIPT_BYTES) fail(t("animImport.tooBig", { file: path.basename(f!) }));
        queue.push({ file: f!, check: await checkRemotionScript(code, path.basename(f!), { part: true }) });
      }
    }
    for (const s of cur.check.staticFiles) {
      const f = path.join(root, "public", ...s.split(/[\\/]/).filter(Boolean));
      if (!existsSync(f) || !statSync(f).isFile()) fail(t("animImport.missing", { list: `public/${s}` }));
      files.add(f);
    }
  }
  const { folder, entry } = await writeFolder(o.dest, safeName(stem), async (dir) => {
    await copyInto(root, files, dir);
    await mkdir(path.join(dir, "public"), { recursive: true });
    const rel = path.relative(root, abs);
    let entryRel = rel;
    if (check.mode !== "registerRoot") {
      const here = path.dirname(rel);
      const name = ["index.tsx", "chriscut-index.tsx"].find((n) => !files.has(path.join(root, here, n)))!;
      entryRel = path.join(here, name);
      const codeName = path.basename(rel, path.extname(rel));
      await writeFile(path.join(dir, entryRel), remotionIndex(codeName, check, { width: o.width, height: o.height, fps: o.fps, seconds: 5, id: compositionId(stem) }), "utf8");
    }
    await writeFile(path.join(dir, REMOTION_MARKER), JSON.stringify({ entry: entryRel.split(path.sep).join("/"), composition: "" }, null, 2) + "\n", "utf8");
    const problems = await checkAnimationFolder(dir);
    if (problems.length) fail(t("animImport.folderProblems", { list: problems.slice(0, 5).join("; ") }));
    return REMOTION_MARKER;
  });
  return { kind: "remotion", folder, entry, name: path.basename(folder) };
}
