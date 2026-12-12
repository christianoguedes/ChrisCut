/**
 * Files that other programs open, in the packaged app.
 *
 * The installers keep the app's code and node_modules in one archive,
 * `resources/app.asar` (a few files to copy instead of tens of thousands):
 * Electron's own `fs` and `require` read inside it, other programs cannot.
 * What another program must open (native binaries, the HyperFrames CLI and
 * its packages, run as a separate process, the MODNet model read by
 * onnxruntime, the files esbuild compiles) is unpacked by electron-builder
 * next to it, in `resources/app.asar.unpacked` (`asarUnpack`: the list is in
 * `scripts/asar-unpack.cjs`). Node only.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const IN_ASAR = /([\\/])app\.asar(?=[\\/]|$)/;

/**
 * The unpacked copy of a path inside `app.asar`, when there is one; any other
 * path (development, or a file that was not unpacked) is returned as it is.
 */
export function unpackedPath(p: string): string {
  if (!IN_ASAR.test(p)) return p;
  const out = p.replace(IN_ASAR, "$1app.asar.unpacked");
  return existsSync(out) ? out : p;
}

type Esbuild = typeof import("esbuild");
let esbuildMod: Promise<Esbuild> | null = null;

/**
 * The esbuild module. Its JavaScript finds the platform binary with
 * `require.resolve`, which answers a path inside `app.asar` that cannot be
 * started: in the packaged app it is pointed at the unpacked binary
 * (ESBUILD_BINARY_PATH, read once when the module loads; then removed, so
 * processes started later, like the HyperFrames CLI, find their own).
 */
export function importEsbuild(): Promise<Esbuild> {
  esbuildMod ??= (async () => {
    const bin = process.env.ESBUILD_BINARY_PATH ? null : esbuildBinary();
    if (bin) process.env.ESBUILD_BINARY_PATH = bin;
    try {
      return await import("esbuild");
    } finally {
      if (bin) delete process.env.ESBUILD_BINARY_PATH;
    }
  })();
  return esbuildMod;
}

/** The unpacked esbuild binary of the packaged app; null elsewhere (esbuild finds its own). */
function esbuildBinary(): string | null {
  try {
    const main = createRequire(import.meta.url).resolve("esbuild");
    if (!IN_ASAR.test(main)) return null;
    const pkg = `@esbuild/${process.platform}-${process.arch}`;
    const bin = createRequire(main).resolve(`${pkg}/${process.platform === "win32" ? "esbuild.exe" : "bin/esbuild"}`);
    const out = unpackedPath(bin);
    return out !== bin ? out : null;
  } catch {
    return null;
  }
}
