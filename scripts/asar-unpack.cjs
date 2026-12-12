/**
 * What the installers keep outside `app.asar` (electron-builder `asarUnpack`).
 * The "build" config in package.json extends this file.
 *
 * The app's code and node_modules go in one archive, `resources/app.asar`, so
 * the installer copies a few files instead of tens of thousands. Electron reads
 * inside it; other programs cannot. Everything another program must open is
 * unpacked to `resources/app.asar.unpacked` (src/core/unpacked.ts maps the
 * paths):
 *
 * - native code: `.node` addons, onnxruntime's libraries, esbuild's binary;
 * - the MODNet model ("Remove background"): onnxruntime reads the file itself;
 * - the page runtime of Remotion animations and its imports (dist/core):
 *   esbuild (a separate program) reads them;
 * - the HyperFrames CLI with every package it needs (puppeteer, its own
 *   esbuild, sharp…): it runs as a separate process (Electron as Node) from
 *   the unpacked folder, also as the `hyperframes` command of the assistants.
 *   The list follows the installed packages (dependencies and optional ones).
 *
 * ffmpeg, ffprobe and deep-filter are not in the archive at all
 * (`extraResources`: resources/ffmpeg, resources/deep-filter).
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

/** The folder `name` resolves to from `fromDir` (Node's lookup), or null. */
function resolvePackage(name, fromDir) {
  for (let d = fromDir; ; d = path.dirname(d)) {
    const p = path.join(d, "node_modules", name);
    if (fs.existsSync(path.join(p, "package.json"))) return p;
    if (path.dirname(d) === d || d === ROOT) return null;
  }
}

/** The package folders (relative, with "/") of `names` and everything they depend on. */
function packageClosure(names) {
  const seen = new Set();
  const visit = (dir) => {
    if (!dir || seen.has(dir)) return;
    seen.add(dir);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) visit(resolvePackage(dep, dir));
  };
  for (const n of names) visit(resolvePackage(n, ROOT));
  return [...seen].map((d) => path.relative(ROOT, d).split(path.sep).join("/")).sort();
}

const asarUnpack = [
  "**/*.node",
  "**/node_modules/onnxruntime-node/bin/**",
  "**/node_modules/@esbuild/**",
  "assets/models/**",
  "dist/remotion-page/**",
  "dist/core/**",
  ...packageClosure(["hyperframes"]).map((d) => `${d}/**`),
];

module.exports = { asarUnpack };
