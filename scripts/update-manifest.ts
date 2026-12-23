/**
 * `update.json` of a release (docs/PLAN-AUTO-UPDATE.md), written by release.yml:
 *
 *   npx tsx scripts/update-manifest.ts --version X.Y.Z --assets dist-release \
 *     --notes release-notes/X.Y.Z.json --changes 42 --history "0.6.0 0.5.0" \
 *     --out dist-release/update.json [--highlights-md highlights.md]
 *
 * `--assets`: the folder with the `*.update-asset.json` files of scripts/update-pack.ts
 * (one per platform: a pack and its index, or Ubuntu's whole package). `--highlights-md`: the English highlights, for the top of the
 * GitHub Release's notes (empty when the version has none).
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ReleaseNotesSchema, UpdateManifestSchema, isVersion } from "../src/core/app-update.js";
import { APP_RELEASES_URL } from "../src/schema/doc-version.js";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const fail = (msg: string): never => {
  console.error(`update-manifest: ${msg}`);
  process.exit(1);
};

const version = opt("version") ?? fail("--version is required");
if (!isVersion(version)) fail(`invalid version ${version}`);
const assetsDir = opt("assets") ?? fail("--assets is required");
const notesFile = opt("notes");
const out = opt("out") ?? fail("--out is required");

const notes = ReleaseNotesSchema.parse(notesFile ? JSON.parse(readFileSync(notesFile, "utf8")) : {});
type Asset = { name: string; size: number; sha256: string };
const platforms: Record<string, { pack: Asset; index: Asset }> = {};
const packages: Record<string, Asset> = {};
for (const f of readdirSync(assetsDir).filter((n) => n.endsWith(".update-asset.json"))) {
  const a = JSON.parse(readFileSync(path.join(assetsDir, f), "utf8")) as { platform: string; version: string; pack?: Asset; index?: Asset; package?: Asset };
  if (a.version !== version) fail(`${f} is for version ${a.version}`);
  if (a.package) packages[a.platform] = a.package;
  else if (a.pack && a.index) platforms[a.platform] = { pack: a.pack, index: a.index };
  else fail(`${f} has neither a pack nor a package`);
}
if (!Object.keys(platforms).length && !Object.keys(packages).length) fail(`no *.update-asset.json in ${assetsDir}`);

const history = (opt("history") ?? "")
  .split(/[\s,]+/)
  .map((v) => v.replace(/^v/, ""))
  .filter(isVersion);

const manifest = UpdateManifestSchema.parse({
  format: 1,
  version,
  date: new Date().toISOString().slice(0, 10),
  notes,
  changes: Number(opt("changes") ?? 0) || 0,
  history: [...new Set([version, ...history])].slice(0, 50),
  url: `${APP_RELEASES_URL}/tag/v${version}`,
  download: `${APP_RELEASES_URL}/download/v${version}/`,
  platforms,
  packages,
});
writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n");
console.log(`${out}: ${version}, ${notes.highlights.length} highlights, ${manifest.changes} changes, packs ${Object.keys(platforms).join(", ") || "none"}, packages ${Object.keys(packages).join(", ") || "none"}`);

const md = opt("highlights-md");
if (md) {
  const lines = notes.highlights.map((h) => `- **${h.title.en}** — ${h.text.en}`);
  writeFileSync(md, lines.length ? `## Highlights\n\n${lines.join("\n")}\n\n` : "");
}
