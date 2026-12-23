/**
 * The update pack of an app built by electron-builder (docs/PLAN-AUTO-UPDATE.md):
 *
 *   npx tsx scripts/update-pack.ts release/win-unpacked --platform win32-x64 [--out release/update] [--version X.Y.Z]
 *   npx tsx scripts/update-pack.ts release/mac-arm64/ChrisCut.app --platform darwin-arm64
 *
 * Writes `ChrisCut-<v>-<platform>.pack`, `….index.json.gz` and `….update-asset.json`
 * (the names, sizes and SHA-256 that scripts/update-manifest.ts puts in update.json).
 * The version defaults to package.json's.
 *
 * Ubuntu's update is the `.deb` itself (apt installs it), so there is nothing to pack:
 *
 *   npx tsx scripts/update-pack.ts --package release/ChrisCut-X.Y.Z-linux-x64.deb --platform linux-x64
 *
 * only writes the `….update-asset.json` with the package's name, size and SHA-256.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildPack, sha256File } from "../src/server/app-update-pack.js";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const root = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
const platform = opt("platform");
const pkg = opt("package");
if ((!root && !pkg) || !platform) {
  console.error("usage: update-pack.ts <app folder> --platform <win32-x64|darwin-arm64> [--out dir] [--version X.Y.Z]\n       update-pack.ts --package <file.deb> --platform linux-x64 [--out dir] [--version X.Y.Z]");
  process.exit(2);
}
const version = opt("version") ?? (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;
const out = opt("out") ?? path.join("release", "update");

if (pkg) {
  const name = path.basename(pkg);
  if (!name.includes(version)) {
    console.error(`update-pack: ${name} is not version ${version}`);
    process.exit(1);
  }
  const asset = { platform, version, package: { name, size: statSync(pkg).size, sha256: await sha256File(pkg) } };
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, `ChrisCut-${version}-${platform}.update-asset.json`), JSON.stringify(asset, null, 2) + "\n");
  console.log(`${platform} ${version}: package ${name}, ${(asset.package.size / 1e6).toFixed(1)} MB`);
  process.exit(0);
}
if (!root) process.exit(2);

const t0 = Date.now();
const built = await buildPack(path.resolve(root), out, { version, platform });
const files = built.index.entries.filter((e) => e.sha256);
const raw = files.reduce((s, e) => s + (e.size ?? 0), 0);
const asset = {
  platform,
  version,
  pack: { name: path.basename(built.pack.file), size: built.pack.size, sha256: built.pack.sha256 },
  index: { name: path.basename(built.indexFile.file), size: built.indexFile.size, sha256: built.indexFile.sha256 },
};
writeFileSync(path.join(out, `ChrisCut-${version}-${platform}.update-asset.json`), JSON.stringify(asset, null, 2) + "\n");
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
console.log(`${platform} ${version}: ${files.length} files, ${mb(raw)} → pack ${mb(built.pack.size)}, index ${mb(built.indexFile.size)} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
const top = [...files].sort((a, b) => (b.csize ?? 0) - (a.csize ?? 0)).slice(0, 5);
for (const e of top) console.log(`  ${mb(e.csize ?? 0).padStart(9)}  ${e.path}`);
