#!/usr/bin/env node
/**
 * Puts whisper.cpp's command-line tool (`whisper-cli`, the offline engine of
 * transcription) into vendor/whisper, for the installers (see "extraResources"
 * in package.json) and for development. A pinned release:
 *
 *   node scripts/get-whisper.mjs                  this computer's platform
 *   node scripts/get-whisper.mjs <platform-arch>  win32-x64, darwin-arm64, linux-x64
 *   node scripts/get-whisper.mjs --from-source    build from the pinned source with cmake
 *
 * - win32-x64: the official release zip (CPU, every x86-64 variant loaded at
 *   run time), checked by SHA-256; only whisper-cli.exe and its DLLs are kept.
 * - linux-x64: the official release tarball (development and CI only).
 * - darwin-arm64: whisper.cpp publishes no Mac command-line build, so it is
 *   built here from the pinned tag (the commit is checked) with cmake, Metal
 *   (the shader library embedded in the binary) and Accelerate, static, with
 *   no OpenMP: the binary only depends on system frameworks.
 *
 * The model is NOT downloaded here: the user downloads it on demand in
 * Settings › Transcription (src/server/whisper.ts).
 *
 * whisper.cpp: https://github.com/ggml-org/whisper.cpp (MIT).
 */
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const VERSION = "1.9.2";
/** Commit of the v1.9.2 tag (source builds check it). */
const COMMIT = "306c88f4d1286aec1bf96e544632897886af5501";
const REPO = "https://github.com/ggml-org/whisper.cpp";
const RELEASES = {
  "win32-x64": { file: "whisper-bin-x64.zip", sha256: "49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a" },
  "linux-x64": { file: "whisper-bin-ubuntu-x64.tar.gz", sha256: "46811a3ecf584307480a220b9ef5ff81b7b22dc41577cbc274ce3afc61f753b1" },
};

const args = process.argv.slice(2);
const fromSource = args.includes("--from-source");
const target = args.find((a) => !a.startsWith("--")) ?? `${process.platform}-${process.arch}`;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "vendor", "whisper");
const win = target.startsWith("win32");
const exe = path.join(out, win ? "whisper-cli.exe" : "whisper-cli");
const stamp = path.join(out, "VERSION");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const wanted = `${VERSION} ${target}${fromSource ? " source" : ""}`;

async function download(url) {
  console.log(`Downloading ${url}`);
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": "chriscut-build" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 5) throw e;
      console.warn(`  retrying (${e.message})`);
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
}

/** The entries of a .zip (stored or deflated), from its central directory. */
function unzip(buf) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad zip directory");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    entries.push({ name, data: () => (method === 0 ? raw : zlib.inflateRawSync(raw)) });
  }
  return entries;
}

/** Only what whisper-cli needs: the executable and the shared libraries (ggml's CPU variants included). */
const keep = (name) => /^whisper-cli(\.exe)?$/.test(name) || /^(ggml|whisper)[\w.-]*\.(dll|so[\d.]*|dylib)$/.test(name) || /^lib(ggml|whisper)[\w.-]*\.(so[\d.]*|dylib)$/.test(name);

function fresh() {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
}

async function fromRelease() {
  const rel = RELEASES[target];
  const data = await download(`${REPO}/releases/download/v${VERSION}/${rel.file}`);
  const got = sha(data);
  if (got !== rel.sha256) {
    console.error(`error: checksum of ${rel.file} does not match (${got}, expected ${rel.sha256})`);
    process.exit(1);
  }
  console.log(`  sha256 ok: ${got}`);
  fresh();
  if (rel.file.endsWith(".zip")) {
    for (const e of unzip(data)) {
      const base = e.name.split("/").pop();
      if (base && keep(base)) writeFileSync(path.join(out, base), e.data());
    }
  } else {
    const tmp = path.join(os.tmpdir(), `chriscut-whisper-${process.pid}`);
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const tgz = path.join(tmp, rel.file);
    writeFileSync(tgz, data);
    execFileSync("tar", ["-xzf", tgz, "-C", tmp]);
    const dir = path.join(tmp, rel.file.replace(/\.tar\.gz$/, ""));
    // Symlinked .so names (libwhisper.so.1 → …) are copied as files.
    for (const n of readdirSync(dir)) if (keep(n)) copyFileSync(realpathSync(path.join(dir, n)), path.join(out, n));
    rmSync(tmp, { recursive: true, force: true });
  }
}

function build() {
  const src = path.join(root, "vendor", "src", `whisper.cpp-${VERSION}`);
  if (!existsSync(path.join(src, ".git"))) {
    rmSync(src, { recursive: true, force: true });
    execFileSync("git", ["clone", "--quiet", "--depth", "1", "--branch", `v${VERSION}`, `${REPO}.git`, src], { stdio: "inherit" });
  }
  const head = execFileSync("git", ["-C", src, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (head !== COMMIT) {
    console.error(`error: v${VERSION} is at ${head}, expected ${COMMIT}`);
    process.exit(1);
  }
  const mac = target.startsWith("darwin");
  const bdir = path.join(src, "build-chriscut");
  const flags = [
    "-DCMAKE_BUILD_TYPE=Release",
    "-DBUILD_SHARED_LIBS=OFF",
    "-DWHISPER_BUILD_TESTS=OFF",
    "-DWHISPER_BUILD_SERVER=OFF",
    "-DWHISPER_SDL2=OFF",
    "-DGGML_NATIVE=OFF",
    "-DGGML_OPENMP=OFF",
    ...(mac ? ["-DGGML_METAL=ON", "-DGGML_METAL_EMBED_LIBRARY=ON", "-DCMAKE_OSX_ARCHITECTURES=arm64", "-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0"] : []),
  ];
  execFileSync("cmake", ["-S", src, "-B", bdir, ...flags], { stdio: "inherit" });
  execFileSync("cmake", ["--build", bdir, "--config", "Release", "--target", "whisper-cli", "-j", String(os.availableParallelism?.() ?? 4)], { stdio: "inherit" });
  fresh();
  const built = [path.join(bdir, "bin", path.basename(exe)), path.join(bdir, "bin", "Release", path.basename(exe))].find((f) => existsSync(f));
  if (!built) throw new Error("whisper-cli was not built");
  copyFileSync(built, exe);
}

if (existsSync(exe) && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === wanted) {
  console.log(`whisper-cli ${VERSION} is already in ${out}`);
} else {
  if (fromSource || target.startsWith("darwin")) build();
  else if (RELEASES[target]) await fromRelease();
  else {
    console.error(`error: no whisper.cpp build for ${target} (known: ${[...Object.keys(RELEASES), "darwin-arm64"].join(", ")}; or --from-source)`);
    process.exit(1);
  }
  chmodSync(exe, 0o755);
  writeFileSync(stamp, wanted + "\n", "utf8");
}

if (process.platform === "darwin" && target.startsWith("darwin")) {
  // Apple Silicon refuses an unsigned binary: ad-hoc sign it (the linker usually already did).
  try {
    execFileSync("codesign", ["--verify", exe], { stdio: "ignore" });
  } catch {
    execFileSync("codesign", ["--force", "--sign", "-", exe], { stdio: "inherit" });
  }
}

writeFileSync(
  path.join(out, "LICENSE-whisper.txt"),
  `whisper-cli ${VERSION}: the command-line tool of whisper.cpp (speech recognition with OpenAI's Whisper models),
https://github.com/ggml-org/whisper.cpp, by Georgi Gerganov and the whisper.cpp authors.
Licensed under the MIT license. Source: ${REPO}/tree/v${VERSION} (commit ${COMMIT}).
The Whisper model the user downloads in Settings (ggml-large-v3-turbo-q5_0.bin, from
https://huggingface.co/ggerganov/whisper.cpp) is OpenAI's Whisper large-v3-turbo, MIT license.
`,
  "utf8",
);
console.log(`whisper-cli ${VERSION} (${target}${fromSource ? ", from source" : ""}) → ${exe}`);
