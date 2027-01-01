/**
 * Remotion animations (React) as clips.
 *
 * A Remotion animation is a folder with a marker file, `remotion.chris.json`
 * (`{ "entry": "src/index.ts", "composition": "Tarja" }`), next to its code
 * (`entry` calls `registerRoot()`, or exports the root) and an optional
 * `public/` folder (`staticFile()`). The asset (`type: "remotion"`) points at
 * the marker.
 *
 * Remotion is not part of the editor: the user installs it (the "kit",
 * `remotion-kit.ts`), and the code is compiled here with esbuild:
 * - the shared modules (React, Remotion, the Player, the web renderer and the
 *   page runtime, `src/remotion-page/runtime.ts`) are built once per kit and
 *   loaded through an import map, so every page has a single copy of React;
 * - the animation is built on its own (incremental rebuilds), with the shared
 *   modules left as imports. Other packages (`@remotion/shapes`…) come from the
 *   folder's node_modules, then from the kit.
 *
 * Everything runs in a browser: the editor's live preview, or a headless
 * Chrome (puppeteer-core) that reads the metadata and sounds (probe) and
 * renders a WebM with transparency (`renderMediaOnWeb`), which then plays like
 * a HyperFrames render. The animation's code never runs in Node.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire, SourceMap } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getHyperframesRunner } from "./hyperframes.js";
import type { VariableDecl } from "./hf-variables.js";
import type { RemotionProbeCall, RemotionProbeSequence } from "./remotion-sequence.js";
import { importEsbuild, unpackedPath } from "./unpacked.js";
import { t } from "../i18n/index.js";

export const REMOTION_MARKER = "remotion.chris.json";

/** The marker: which file to compile and which composition to show. */
export interface RemotionMarker {
  entry: string;
  composition: string;
}

/** True for a Remotion animation: its marker file, or a folder that has one. */
export function isRemotionPath(p: string): boolean {
  if (path.basename(p).toLowerCase() === REMOTION_MARKER) return true;
  return !path.extname(p) && existsSync(path.join(p, REMOTION_MARKER));
}

/** The marker file of a path (folder → its remotion.chris.json). */
export function remotionMarkerFile(p: string): string {
  const abs = path.resolve(p);
  return path.basename(abs).toLowerCase() === REMOTION_MARKER ? abs : path.join(abs, REMOTION_MARKER);
}

export async function readMarker(file: string): Promise<RemotionMarker> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    throw new Error(t("remotion.badMarker", { file: path.basename(file), error: (e as Error).message }));
  }
  const m = raw as Partial<RemotionMarker>;
  if (typeof m?.entry !== "string" || !m.entry) throw new Error(t("remotion.noEntry", { file: REMOTION_MARKER }));
  return { entry: m.entry, composition: typeof m.composition === "string" ? m.composition : "" };
}

/** Absolute path of the marker's entry file (inside the folder). */
export function markerEntry(markerFile: string, m: RemotionMarker): string {
  const root = path.dirname(markerFile);
  const abs = path.resolve(root, ...m.entry.split(/[\\/]/));
  const rel = path.relative(root, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(t("remotion.entryOutside"));
  return abs;
}

// ------------------------------------------------------------------ the kit

let kitDir: string | null | undefined;
/** Folder whose node_modules has the Remotion packages (set by the server from the install; null: not installed). */
export function setRemotionKit(dir: string | null): void {
  kitDir = dir;
}
/** The kit in use: the one set by the server, else CHRISCUT_REMOTION_KIT (tests, command line). */
export function remotionKit(): string | null {
  const dir = kitDir !== undefined ? kitDir : process.env.CHRISCUT_REMOTION_KIT || null;
  return dir && existsSync(path.join(dir, "node_modules", "remotion", "package.json")) ? dir : null;
}
function requireKit(): string {
  const k = remotionKit();
  if (!k) throw new Error(t("remotion.notInstalled"));
  return k;
}

let licenseKey: string | null = null;
/** The user's Remotion license key, or "free-license" when they declared the free license. */
export function setRemotionLicense(key: string | null): void {
  licenseKey = key;
}

// ------------------------------------------------------------------ compiling

/** Modules every page shares (import map): one React and one Remotion per page. */
const SHARED: Record<string, string> = {
  react: "react.js",
  "react/jsx-runtime": "react-jsx-runtime.js",
  "react/jsx-dev-runtime": "react-jsx-dev-runtime.js",
  "react-dom": "react-dom.js",
  "react-dom/client": "react-dom-client.js",
  remotion: "remotion.js",
};
/** CommonJS packages: esbuild cannot see their named exports through `export *`. */
const CJS = new Set(["react", "react/jsx-runtime", "react/jsx-dev-runtime", "react-dom", "react-dom/client"]);

type Files = Map<string, { contents: Uint8Array; type: string }>;

const MIME: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".html": "text/html; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};
export const mimeOf = (file: string) => MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";

/**
 * The page runtime's source (compiled .js next to this file, or the .ts in development).
 * esbuild reads it from disk: in the packaged app, its unpacked copy (with its imports, dist/core).
 */
function runtimeFile(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const f of ["runtime.js", "runtime.ts"]) {
    const p = path.join(here, "..", "remotion-page", f);
    if (existsSync(p)) return unpackedPath(p);
  }
  throw new Error("remotion-page/runtime not found");
}

const esbuild = importEsbuild;

/** Bare imports of the shared build resolve from the kit only (never a second copy elsewhere). */
function kitResolver(kit: string) {
  return {
    name: "chris-kit",
    setup(b: import("esbuild").PluginBuild) {
      b.onResolve({ filter: /^[^./]/ }, async (a) => {
        if (a.namespace === "chris-shared" || a.pluginData === "kit" || path.isAbsolute(a.path)) return undefined;
        const r = await b.resolve(a.path, { kind: a.kind, resolveDir: kit, pluginData: "kit" });
        return r.errors.length ? undefined : r;
      });
    },
  };
}

const vendorBuilds = new Map<string, Promise<Files>>();
/** The shared modules for a kit, built once (in memory). */
export function vendorFiles(kit = requireKit()): Promise<Files> {
  let p = vendorBuilds.get(kit);
  if (!p) {
    p = buildVendor(kit);
    vendorBuilds.set(kit, p);
    p.catch(() => vendorBuilds.delete(kit));
  }
  return p;
}

async function buildVendor(kit: string): Promise<Files> {
  const eb = await esbuild();
  const kitRequire = createRequire(path.join(kit, "package.json"));
  const shim = (m: string) => {
    // Render pages: the classic <Audio> is not supported by the web renderer, and the render is silent anyway
    // (the editor mixes the sounds itself). @remotion/media's <Audio> keeps working.
    // Every page's "remotion": registerRoot() keeps the latest root, so the live page can load a new version
    // of the module (hot swap) although Remotion allows registerRoot() only once.
    const root = `import { registerRoot as RR } from "remotion"; export const registerRoot = (c) => { window.__chrisRoot = c; try { RR(c); } catch {} };`;
    if (m === "remotion-live") return `export * from "remotion"; ${root}`;
    if (m === "remotion-render") return `export * from "remotion"; ${root} export const Audio = () => null; export const Html5Audio = Audio;`;
    // Probe pages: interpolate() and spring() report each call (stack, arguments) so the sequence can show
    // the animation's keyframes (src/core/remotion-sequence.ts); they return the same values.
    if (m === "remotion-probe")
      return `import { interpolate as I, spring as S, measureSpring as M } from "remotion"; export * from "remotion"; ${root}
const rec = (kind, args) => { const f = window.__chrisCall; if (f) try { f(kind, new Error().stack || "", args, M); } catch {} };
export const interpolate = (input, inputRange, outputRange, options) => { rec("interpolate", { input, inputRange, outputRange, options }); return I(input, inputRange, outputRange, options); };
export const spring = (o) => { rec("spring", o); return S(o); };`;
    // Probe pages: JSX of Remotion's components (<Sequence>, <Audio>…) carries where it was written, like the
    // Studio does: the sequence registry keeps that stack (getStack), mapped to the source in Node.
    if (m === "jsx-probe")
      return `import * as R from "react/jsx-runtime"; import { Internals } from "remotion";
const wrap = (f) => (Internals.createElementSourceProxy ? Internals.createElementSourceProxy(f, null, (x) => x) : f);
export const Fragment = R.Fragment; export const jsx = wrap(R.jsx); export const jsxs = wrap(R.jsxs);`;
    // Live pages: each <Sequence> (or <Interactive.Div>…) written in the module gets the class chris-seq-<line>-<col>
    // (where its JSX is in the compiled module, as the probe reports it), so the editor finds it on the page (handles).
    if (m === "jsx-live")
      return `import * as R from "react/jsx-runtime"; import * as Rm from "remotion";
let seqs;
const isSeq = (type) => {
  seqs ??= new Set([Rm.Sequence, ...Object.values(Rm.Interactive || {}).filter((x) => x && typeof x === "object" && x.$$typeof)]);
  return seqs.has(type);
};
const tag = (f) => (type, props, key) => {
  if (props && type && typeof type === "object" && isSeq(type)) {
    const line = (new Error().stack || "").split("\\n")[2] || "";
    const m = line.match(/\\/b\\/bundle\\.js[^\\s)]*?:(\\d+):(\\d+)/);
    if (m) props = { ...props, className: [props.className, "chris-seq-" + m[1] + "-" + m[2]].filter(Boolean).join(" ") };
  }
  return f(type, props, key);
};
export const Fragment = R.Fragment; export const jsx = tag(R.jsx); export const jsxs = tag(R.jsxs);`;
    if (!CJS.has(m)) return `export * from ${JSON.stringify(m)};`;
    const keys = Object.keys(kitRequire(m) as object).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== "default");
    return `import M from ${JSON.stringify(m)}; export default M; export const { ${keys.join(", ")} } = M;`;
  };
  const entryPoints: Record<string, string> = { runtime: runtimeFile(), "remotion-render": "chris-shared:remotion-render", "remotion-probe": "chris-shared:remotion-probe", "jsx-probe": "chris-shared:jsx-probe", "jsx-live": "chris-shared:jsx-live", "remotion-live": "chris-shared:remotion-live" };
  for (const [spec, file] of Object.entries(SHARED)) entryPoints[file.replace(/\.js$/, "")] = `chris-shared:${spec}`;
  const res = await eb.build({
    entryPoints,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    outdir: "/v",
    write: false,
    minify: true,
    legalComments: "none",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
    plugins: [
      {
        name: "chris-shared",
        setup(b) {
          b.onResolve({ filter: /^chris-shared:/ }, (a) => ({ path: a.path.slice("chris-shared:".length), namespace: "chris-shared" }));
          b.onLoad({ filter: /.*/, namespace: "chris-shared" }, (a) => ({ contents: shim(a.path), resolveDir: kit, loader: "js" }));
        },
      },
      kitResolver(kit),
    ],
  });
  const files: Files = new Map();
  for (const f of res.outputFiles) files.set(path.posix.basename(f.path.replace(/\\/g, "/")), { contents: f.contents, type: mimeOf(f.path) });
  return files;
}

/** Import map of a page: the shared modules under `vendorBase`. */
export function importMap(vendorBase: string, mode: "live" | "probe" | "render" = "live"): string {
  const imports: Record<string, string> = {};
  for (const [spec, file] of Object.entries(SHARED)) imports[spec] = `${vendorBase}${file}`;
  if (mode === "live") {
    imports.remotion = `${vendorBase}remotion-live.js`;
    imports["react/jsx-runtime"] = `${vendorBase}jsx-live.js`;
  }
  if (mode === "render") imports.remotion = `${vendorBase}remotion-render.js`;
  if (mode === "probe") {
    imports.remotion = `${vendorBase}remotion-probe.js`;
    imports["react/jsx-runtime"] = `${vendorBase}jsx-probe.js`;
  }
  return JSON.stringify({ imports });
}

interface BundleState {
  key: string;
  ctx: import("esbuild").BuildContext;
  files: Promise<Files>;
  /** The last build that compiled (the live page keeps showing it while the code has an error). */
  good?: Files;
}

/** A compile error at a place in the animation's code. */
export interface RemotionDiagnostic {
  /** Absolute path of the file (null when esbuild gave none). */
  file: string | null;
  line: number;
  column: number;
  text: string;
}
/** A compile error: the message for the user, and each error with its place. */
export class RemotionCompileError extends Error {
  constructor(message: string, public diagnostics: RemotionDiagnostic[]) {
    super(message);
    this.name = "RemotionCompileError";
  }
}
const bundles = new Map<string, BundleState>();

const SOURCE_LOADER: Record<string, "tsx" | "ts" | "jsx" | "js"> = { ".tsx": "tsx", ".ts": "ts", ".mts": "ts", ".cts": "ts", ".jsx": "jsx", ".js": "jsx", ".mjs": "js", ".cjs": "js" };

/**
 * The animation's own code files, read ONCE each, here, and handed to esbuild
 * (`overlay`: texts that stand in for files, nothing read for those).
 *
 * An empty code file is refused: most often it is one being written (an editor,
 * the assistant or a test truncates, then writes), and a TypeScript import from
 * it would compile to `undefined` (esbuild cannot tell a missing export from a
 * type), so the live page would be handed a <Composition> with no component and
 * throw. The clip keeps its last good build and the write that follows builds
 * again. One read, because a check here followed by esbuild's own read left a
 * moment in between for the file to be emptied: the build then passed with the
 * missing component (seen as a page error in the editor's tests, on a busy
 * machine). Every build of an animation's code goes through this.
 */
function sourceFiles(overlay?: () => ReadonlyMap<string, string>): import("esbuild").Plugin {
  return {
    name: "chris-source",
    setup(b) {
      b.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (a) => {
        if (a.namespace !== "file" || a.path.includes(`${path.sep}node_modules${path.sep}`)) return undefined;
        const loader = SOURCE_LOADER[path.extname(a.path).toLowerCase()];
        if (!loader) return undefined;
        const text = overlay?.().get(path.resolve(a.path)) ?? (await readFile(a.path, "utf8").catch(() => null));
        // A file that cannot be read: esbuild says so itself.
        if (text === null) return undefined;
        if (!text.trim()) return { errors: [{ text: t("remotion.emptyFile", { file: path.basename(a.path) }) }] };
        return { contents: text, loader, resolveDir: path.dirname(a.path) };
      });
    },
  };
}

const ASSET_LOADERS = Object.fromEntries(
  [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".mp3", ".wav", ".ogg", ".m4a", ".aac", ".mp4", ".webm", ".mov", ".woff", ".woff2", ".ttf", ".otf"].map((e) => [e, "file" as const]),
);

/**
 * The animation's module (and files it imports, like images), compiled with
 * the shared modules left out. Rebuilt incrementally when `key` (the folder's
 * fingerprint) changes. `publicPath`: URL the outputs are served under.
 */
export async function bundleFiles(entry: string, key: string, publicPath: string): Promise<Files> {
  const id = `${entry}|${publicPath}`;
  const cur = bundles.get(id);
  if (cur && cur.key === key) return cur.files;
  const kit = requireKit();
  let ctx = cur?.ctx;
  if (!ctx) {
    const eb = await esbuild();
    ctx = await eb.context({
      entryPoints: { bundle: entry },
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "chrome120",
      outdir: "/b",
      write: false,
      jsx: "automatic",
      // Only the shared specifiers themselves: esbuild's `external: ["remotion"]` would also leave out
      // "remotion/no-react" and the like, which no import map entry serves (they are bundled instead).
      plugins: [
        {
          name: "chris-shared-external",
          setup(b) {
            const exact = new RegExp(`^(${Object.keys(SHARED).map((k) => k.replace(/[/.]/g, "\\$&")).join("|")})$`);
            b.onResolve({ filter: exact }, (a) => ({ path: a.path, external: true }));
          },
        },
        sourceFiles(),
      ],
      loader: { ...ASSET_LOADERS, ".js": "jsx" },
      publicPath: publicPath.replace(/\/$/, ""),
      assetNames: "[name]-[hash]",
      nodePaths: [path.join(kit, "node_modules")],
      define: { "process.env.NODE_ENV": '"production"' },
      sourcemap: "inline",
      logLevel: "silent",
      absWorkingDir: path.dirname(entry),
    });
  }
  // One build at a time: esbuild hands a call made during a build that build's result, which may predate the files of `key`.
  const builder = ctx;
  const files = (cur?.files ?? Promise.resolve())
    .catch(() => {})
    .then(() => builder.rebuild())
    .then(
    (res) => {
      const out: Files = new Map();
      for (const f of res.outputFiles ?? []) out.set(path.posix.basename(f.path.replace(/\\/g, "/")), { contents: f.contents, type: mimeOf(f.path) });
      const st = bundles.get(id);
      if (st?.files === files) st.good = out;
      return out;
    },
    (e: { errors?: { text: string; location?: { file: string; line: number; column: number } | null }[] }) => {
      const first = e.errors?.[0];
      const where = first?.location ? `${path.basename(first.location.file)}:${first.location.line}:${first.location.column}: ` : "";
      const diagnostics = (e.errors ?? []).slice(0, 50).map((x) => ({
        file: x.location ? path.resolve(path.dirname(entry), x.location.file) : null,
        line: x.location?.line ?? 1,
        column: x.location?.column ?? 0,
        text: x.text,
      }));
      throw new RemotionCompileError(t("remotion.compileError", { error: first ? `${where}${first.text}` : String(e) }), diagnostics);
    },
  );
  bundles.set(id, { key, ctx, files, good: cur?.good });
  files.catch(() => {
    // Keep the context, forget the failed result: the next call builds again.
    const s = bundles.get(id);
    if (s?.files === files) s.key = "";
  });
  return files;
}

interface PreviewState {
  ctx: import("esbuild").BuildContext;
  overlay: Map<string, string>;
  last: Promise<unknown>;
}
const previews = new Map<string, PreviewState>();

/**
 * The module as it would be with `overlay` (absolute file → text) in place of
 * those files, nothing written: the live page shows an edit while it is
 * dragged. Its own incremental build, without a sourcemap; one at a time.
 */
export async function previewBundle(entry: string, publicPath: string, overlay: Map<string, string>): Promise<string> {
  const id = `${entry}|${publicPath}`;
  let st = previews.get(id);
  if (!st) {
    const kit = requireKit();
    const eb = await esbuild();
    const state: PreviewState = { overlay: new Map(), last: Promise.resolve(), ctx: undefined as unknown as import("esbuild").BuildContext };
    state.ctx = await eb.context({
      entryPoints: { bundle: entry },
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "chrome120",
      outdir: "/b",
      write: false,
      jsx: "automatic",
      plugins: [
        {
          name: "chris-shared-external",
          setup(b) {
            const exact = new RegExp(`^(${Object.keys(SHARED).map((k) => k.replace(/[/.]/g, "\\$&")).join("|")})$`);
            b.onResolve({ filter: exact }, (a) => ({ path: a.path, external: true }));
          },
        },
        // The edit being dragged in place of its file; the other files as they are on disk, never an empty one.
        sourceFiles(() => state.overlay),
      ],
      loader: { ...ASSET_LOADERS, ".js": "jsx" },
      publicPath: publicPath.replace(/\/$/, ""),
      assetNames: "[name]-[hash]",
      nodePaths: [path.join(kit, "node_modules")],
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
      absWorkingDir: path.dirname(entry),
    });
    st = state;
    previews.set(id, st);
  }
  const s = st;
  const run = s.last
    .catch(() => {})
    .then(async () => {
      s.overlay = new Map([...overlay].map(([f, text]) => [path.resolve(f), text]));
      try {
        const res = await s.ctx.rebuild();
        const js = res.outputFiles?.find((f) => /bundle\.js$/.test(f.path));
        if (!js) throw new Error("no bundle");
        return js.text;
      } catch (e) {
        const first = (e as { errors?: { text: string }[] }).errors?.[0];
        throw new RemotionCompileError(t("remotion.compileError", { error: first?.text ?? String(e) }), []);
      } finally {
        s.overlay = new Map();
      }
    });
  s.last = run;
  return run;
}

/** Stops the incremental builds (server shutdown, tests). */
export async function disposeRemotionBuilds(): Promise<void> {
  const all = [...bundles.values(), ...previews.values()];
  bundles.clear();
  previews.clear();
  await Promise.all(all.map((b) => b.ctx.dispose().catch(() => {})));
}

/** The HTML of a page: import map, a full-size transparent root and the runtime's boot(). */
export function pageHtml(o: { vendorBase: string; bundleUrl: string; staticBase: string; composition: string; mode: "live" | "probe" | "render"; props?: Record<string, unknown> }): string {
  const boot = JSON.stringify({ mode: o.mode, bundle: o.bundleUrl, composition: o.composition, staticBase: o.staticBase, props: o.props }).replace(/</g, "\\u003c");
  return `<!doctype html><html><head><meta charset="utf-8"><script type="importmap">${importMap(o.vendorBase, o.mode)}</script><style>html,body,#root{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent}</style></head><body><div id="root"></div><script type="module">import { boot } from ${JSON.stringify(`${o.vendorBase}runtime.js`)}; boot(${boot});</script></body></html>`;
}

/** Messages from the page runtime ("code|arg|arg") in the user's language. */
export function pageError(msg: string): string {
  const [code, ...args] = msg.split("|");
  switch (code) {
    case "noComposition":
      return t("remotion.noComposition");
    case "noRoot":
      return t("remotion.noRoot");
    case "compNotFound":
      return t("remotion.compNotFound", { id: args[0] ?? "", list: args[1] ?? "" });
    case "noMeta":
      return t("remotion.noMeta", { field: args[0] ?? "" });
    default:
      return msg;
  }
}

// ------------------------------------------------------------------ serving

/** One animation, as the pages see it. */
export interface ServedAnimation {
  marker: string;
  entry: string;
  composition: string;
  key: string;
}

/**
 * Answers a request under an animation's base URL (`<base>/…`):
 * `page.html?mode=live|probe|render`, `b/<file>` (the compiled module),
 * `public/<path>` (staticFile) and `_v/<file>` (shared modules, any base).
 * Returns null for an unknown path.
 */
export async function serveAnimationFile(a: ServedAnimation, base: string, rest: string, query: URLSearchParams, vendorBase: string, keepLastGood = false): Promise<{ type: string; body: Uint8Array | string } | { file: string; type: string } | null> {
  const root = path.dirname(a.marker);
  if (rest === "page.html") {
    const mode = (["live", "probe", "render"] as const).find((m) => m === query.get("mode")) ?? "live";
    let props: Record<string, unknown> | undefined;
    try {
      props = query.get("vars") ? (JSON.parse(query.get("vars")!) as Record<string, unknown>) : undefined;
    } catch {
      props = undefined;
    }
    return { type: MIME[".html"], body: pageHtml({ vendorBase, bundleUrl: `${base}b/bundle.js?k=${a.key}`, staticBase: `${base}public`, composition: a.composition, mode, props }) };
  }
  if (rest.startsWith("b/")) {
    let files: Files;
    try {
      files = await bundleFiles(a.entry, a.key, `${base}b`);
    } catch (e) {
      // The editor's live page: the last version that compiled (the error is shown in the code editor).
      const good = keepLastGood ? bundles.get(`${a.entry}|${base}b`)?.good : undefined;
      if (!good) throw e;
      files = good;
    }
    const f = files.get(rest.slice(2));
    return f ? { type: f.type, body: f.contents } : null;
  }
  if (rest.startsWith("public/")) {
    const pub = path.join(root, "public");
    const file = path.resolve(pub, ...decodeURIComponent(rest.slice(7)).split("/"));
    const rel = path.relative(pub, file);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || !existsSync(file) || !statSync(file).isFile()) return null;
    return { file, type: mimeOf(file) };
  }
  return null;
}

/** A shared module (`_v/<file>`). */
export async function serveVendorFile(name: string): Promise<{ type: string; body: Uint8Array } | null> {
  const f = (await vendorFiles()).get(name);
  return f ? { type: f.type, body: f.contents } : null;
}

/** A local HTTP server for one animation (probe and render in a headless browser, without the editor's server). */
async function serveOne(a: ServedAnimation): Promise<{ origin: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://x");
      const p = url.pathname;
      let out: Awaited<ReturnType<typeof serveAnimationFile>> = null;
      if (p.startsWith("/_v/")) out = await serveVendorFile(p.slice(4));
      else if (p.startsWith("/a/")) out = await serveAnimationFile(a, "/a/", decodeURIComponent(p.slice(3)), url.searchParams, "/_v/");
      if (!out) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": out.type, "cache-control": "no-store" });
      if ("file" in out) res.end(await readFile(out.file));
      else res.end(out.body);
    })().catch((e: Error) => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end(e.message);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

// ------------------------------------------------------------------ browser

let browserPath: string | null | undefined;
/** Chrome for probes and renders (the server passes the one HyperFrames uses). */
export function setRemotionBrowser(p: string | null): void {
  browserPath = p;
}
let ensured: Promise<string> | null = null;
/** The browser: set by the server, HYPERFRAMES_BROWSER_PATH, or the one the HyperFrames CLI finds or downloads. */
export function remotionBrowser(): Promise<string> {
  const known = browserPath ?? process.env.HYPERFRAMES_BROWSER_PATH;
  if (known) return Promise.resolve(known);
  return (ensured ??= new Promise<string>((resolve, reject) => {
    const r = getHyperframesRunner();
    if (!r) return reject(new Error(t("remotion.noBrowser")));
    const child = spawn(r.command, [...r.args, "browser", "ensure"], { env: r.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += String(d)));
    child.stderr.on("data", (d) => (out += String(d)));
    child.on("error", reject);
    child.on("close", () => {
      // eslint-disable-next-line no-control-regex
      const m = out.replace(/\x1b\[[0-9;]*m/g, "").match(/Path:\s*(.+)/);
      const p = m?.[1]?.trim();
      if (p && existsSync(p)) resolve(p);
      else reject(new Error(t("remotion.noBrowser")));
    });
  }).catch((e) => {
    ensured = null;
    throw e;
  }));
}

type Page = import("puppeteer-core").Page;

/** Opens a page of the animation in a headless browser and waits for its runtime. */
async function withPage<T>(a: ServedAnimation, mode: "probe" | "render", props: Record<string, unknown> | undefined, width: number, height: number, fn: (page: Page) => Promise<T>, signal?: AbortSignal): Promise<T> {
  // Compile first: a code error comes back with its file and line, without opening a browser.
  await Promise.all([vendorFiles(), bundleFiles(a.entry, a.key, "/a/b")]);
  const puppeteer = (await import("puppeteer-core")).default;
  const srv = await serveOne(a);
  const browser = await puppeteer.launch({
    executablePath: await remotionBrowser(),
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required", "--hide-scrollbars", "--mute-audio"],
  });
  const onAbort = () => void browser.close().catch(() => {});
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: Math.max(16, Math.min(width, 4096)), height: Math.max(16, Math.min(height, 4096)) });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push((e as Error).message));
    const q = new URLSearchParams({ mode, ...(props ? { vars: JSON.stringify(props) } : {}) });
    await page.goto(`${srv.origin}/a/page.html?${q}`, { waitUntil: "load" });
    const flag = mode === "probe" ? "__chrisProbe" : "__chrisRender";
    await page.waitForFunction(`!!(window.${flag} || window.__chrisError)`, { timeout: 120_000 });
    const err = (await page.evaluate("window.__chrisError")) as string | undefined;
    if (err) throw new Error(pageError(err));
    return await fn(page);
  } catch (e) {
    if (signal?.aborted) throw new Error(t("remotion.canceled"));
    throw e;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await browser.close().catch(() => {});
    await srv.close();
  }
}

/** Bumped when the probe reports more: older cached probes are ignored. */
const PROBE_VERSION = 5;

/** What the probe page reports (the runtime's ProbeResult). */
export interface RemotionProbe {
  id: string;
  ids: string[];
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  defaultProps: Record<string, unknown>;
  variables?: VariableDecl[];
  sounds: { src: string; from: number; duration: number; startMediaFrom: number; volume: number; fadeIn?: number; fadeOut?: number; playbackRate: number }[];
  /** The structure (sequences, media) and the interpolate()/spring() calls, for the sequence view. */
  sequences?: RemotionProbeSequence[];
  calls?: RemotionProbeCall[];
}

/**
 * Points each call and each sequence ("line:col" in the compiled module) at
 * its source file, line and column through the bundle's inline sourcemap, and
 * names the value a call computes from the code before it
 * (`const x = interpolate(…)` → "x"). Calls inside packages are dropped and
 * sequences there lose their place: only the animation's own code is shown.
 */
export function mapProbeSources(bundle: string, probe: Pick<RemotionProbe, "calls" | "sequences">, root: string): Pick<RemotionProbe, "calls" | "sequences"> {
  const m = bundle.match(/\/\/# sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)\s*$/);
  if (!m) return probe;
  let map: SourceMap;
  let payload: { sources?: string[]; sourcesContent?: (string | null)[] };
  try {
    payload = JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
    map = new SourceMap(payload as ConstructorParameters<typeof SourceMap>[0]);
  } catch {
    return probe;
  }
  const outDir = path.resolve("/b");
  const lines = new Map<number, string[]>();
  /** null: no mapping; "package": inside node_modules or outside the folder. */
  const where = (loc: string): { file: string; line: number; column: number; before: string } | "package" | null => {
    const [line, col] = loc.split(":").map(Number);
    const e = map.findEntry(line - 1, col - 1) as { originalSource?: string; originalLine?: number; originalColumn?: number };
    if (!e?.originalSource) return null;
    const src = e.originalSource.replace(/^file:\/\//, "");
    if (/(^|[\\/])node_modules[\\/]/.test(src)) return "package";
    const abs = path.resolve(outDir, src);
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return "package";
    const i = (payload.sources ?? []).indexOf(e.originalSource);
    if (!lines.has(i)) lines.set(i, (payload.sourcesContent?.[i] ?? "").split(/\r?\n/));
    const column = e.originalColumn ?? 0;
    const before = (lines.get(i)![e.originalLine ?? 0] ?? "").slice(0, column);
    return { file: rel.split(path.sep).join("/"), line: (e.originalLine ?? 0) + 1, column, before };
  };
  const calls: RemotionProbeCall[] = [];
  for (const c of probe.calls ?? []) {
    const w = where(c.loc);
    if (w === "package") continue;
    if (!w) calls.push(c);
    else calls.push({ ...c, source: { file: w.file, line: w.line, column: w.column, prop: w.before.match(/([A-Za-z_$][\w$]*)\s*[:=]\s*$/)?.[1] ?? "" } });
  }
  const sequences = (probe.sequences ?? []).map((sq) => {
    const w = sq.loc ? where(sq.loc) : null;
    return w && w !== "package" ? { ...sq, source: { file: w.file, line: w.line, column: w.column } } : sq;
  });
  return { calls, sequences };
}

/**
 * Size, fps, duration, default props and sounds of the composition, read by
 * running it in a headless browser. Cached on disk by the folder's fingerprint.
 */
export function probeRemotion(a: ServedAnimation, cacheDir?: string): Promise<RemotionProbe> {
  // One probe at a time per version: the sequence view polls while the first one still runs.
  const id = `${a.marker}|${a.key}|${a.composition}|${cacheDir ?? ""}`;
  const running = probing.get(id);
  if (running) return running;
  const p = probeOnce(a, cacheDir).finally(() => probing.delete(id));
  probing.set(id, p);
  return p;
}
const probing = new Map<string, Promise<RemotionProbe>>();

async function probeOnce(a: ServedAnimation, cacheDir?: string): Promise<RemotionProbe> {
  const cache = cacheDir ? path.join(cacheDir, `${a.key}-p${PROBE_VERSION}-${a.composition.replace(/[^\w-]/g, "_").slice(0, 40)}.json`) : null;
  if (cache && existsSync(cache)) {
    try {
      return JSON.parse(readFileSync(cache, "utf8")) as RemotionProbe;
    } catch {
      /* bad cache: probe again */
    }
  }
  const out = await withPage(a, "probe", undefined, 640, 640, async (page) => (await page.evaluate("window.__chrisProbe")) as RemotionProbe);
  if (out.calls?.length || out.sequences?.length) {
    const js = (await bundleFiles(a.entry, a.key, "/a/b")).get("bundle.js");
    if (js) Object.assign(out, mapProbeSources(Buffer.from(js.contents).toString("utf8"), out, path.dirname(a.marker)));
  }
  if (cache) {
    await mkdir(path.dirname(cache), { recursive: true });
    const tmp = `${cache}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(out), "utf8");
    await rename(tmp, cache);
  }
  return out;
}

export interface RemotionRenderOptions {
  /** Input props over the defaults (a clip's values). */
  props?: Record<string, unknown>;
  width: number;
  height: number;
  signal?: AbortSignal;
}

/** Renders the composition to a WebM (VP9 with transparency, no sound) at `out`. */
export async function renderRemotion(a: ServedAnimation, out: string, o: RemotionRenderOptions): Promise<void> {
  const tmp = `${out}.${process.pid}.${Date.now()}.part`;
  await mkdir(path.dirname(out), { recursive: true });
  try {
    await withPage(
      a,
      "render",
      o.props,
      o.width,
      o.height,
      async (page) => {
        const info = (await page.evaluate(`window.__chrisRender(${JSON.stringify({ licenseKey })})`)) as { chunks: number; size: number };
        const parts: Buffer[] = [];
        for (let i = 0; i < info.chunks; i++) parts.push(Buffer.from((await page.evaluate(`window.__chrisChunk(${i})`)) as string, "base64"));
        const buf = Buffer.concat(parts);
        if (buf.length !== info.size) throw new Error(t("remotion.renderFailed"));
        await writeFile(tmp, buf);
      },
      o.signal,
    );
    await rename(tmp, out);
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

