#!/usr/bin/env node
/**
 * Checks the packaged app's content (CI, after electron-builder):
 *   node scripts/check-package.mjs <resources folder> [electron executable]
 * e.g. release/win-unpacked/resources release/win-unpacked/ChrisCut.exe
 *
 * The code and node_modules are in resources/app.asar (read here with
 * @electron/asar, electron-builder's own); what other programs open is in
 * resources/app.asar.unpacked (scripts/asar-unpack.cjs). With the executable,
 * also runs the unpacked HyperFrames CLI with the app's Electron as Node, as
 * the app does (proves every package it needs was unpacked).
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const [resources, exe] = process.argv.slice(2);
if (!resources) {
  console.error("usage: node scripts/check-package.mjs <resources folder> [electron executable]");
  process.exit(2);
}
const require = createRequire(import.meta.url);
const asar = require("@electron/asar");

const archive = path.join(resources, "app.asar");
const unpacked = path.join(resources, "app.asar.unpacked");
const errors = [];
const fail = (msg) => errors.push(msg);
if (!existsSync(archive)) {
  console.error(`::error::${archive} does not exist (is "asar" on?)`);
  process.exit(1);
}

// Paths inside the archive, with "/" and no leading separator.
const inArchive = new Set(asar.listPackage(archive, { isPack: false }).map((p) => p.replace(/\\/g, "/").replace(/^\//, "")));
const onDisk = (rel) => existsSync(path.join(unpacked, ...rel.split("/")));
const has = (rel) => inArchive.has(rel) || onDisk(rel);
const someStartsWith = (prefix) => [...inArchive].some((p) => p.startsWith(prefix));

// Never shipped: Remotion (license: the user installs it, remotion-kit.ts) and assistant CLIs (detected or downloaded: agents.ts).
if (someStartsWith("node_modules/remotion/") || someStartsWith("node_modules/@remotion/") || onDisk("node_modules/remotion") || onDisk("node_modules/@remotion"))
  fail("Remotion should not be in the app");
if (someStartsWith("node_modules/@anthropic-ai/claude-agent-sdk-")) fail("Claude Code should not be in the app");

// The prompt's project manual, the ChrisCut skills, the licenses ("About ChrisCut").
for (const f of ["docs/PROJECT-FORMAT.md", "assets/agent-skills/chriscut-remotion/SKILL.md", "assets/agent-skills/chriscut-hyperframes/SKILL.md", "dist/licenses.json", "dist/THIRD-PARTY-NOTICES.txt", "dist/electron/main.js", "electron/start.html", "release-notes/next.json"])
  if (!has(f)) fail(`${f} is not in the app`);

// Unpacked, opened by other programs.
const esbuildBin = process.platform === "win32" ? `node_modules/@esbuild/win32-${process.arch}/esbuild.exe` : `node_modules/@esbuild/${process.platform}-${process.arch}/bin/esbuild`;
for (const f of [
  esbuildBin,
  "node_modules/hyperframes/bin/hyperframes.mjs",
  "node_modules/hyperframes/dist/skills/hyperframes/SKILL.md",
  "assets/models/modnet/modnet_photographic_portrait_matting.onnx",
  "dist/remotion-page/runtime.js",
])
  if (!onDisk(f)) fail(`${f} is not unpacked (app.asar.unpacked)`);
const ortDir = `node_modules/onnxruntime-node/bin/napi-v6/${process.platform}/${process.arch}`;
if (!onDisk(`${ortDir}/onnxruntime_binding.node`)) fail(`onnxruntime's binding is not unpacked (${ortDir})`);

// The HyperFrames CLI runs from the unpacked folder with the app's Electron as Node.
if (exe && !errors.length) {
  try {
    const cli = path.join(unpacked, "node_modules", "hyperframes", "bin", "hyperframes.mjs");
    const out = execFileSync(exe, [cli, "--version"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", HYPERFRAMES_NO_TELEMETRY: "1" }, encoding: "utf8", timeout: 120_000 });
    console.log(`hyperframes ${out.trim()} (unpacked, Electron as Node)`);
  } catch (e) {
    fail(`the unpacked HyperFrames CLI does not run: ${String(e.stderr || e.message).slice(0, 500)}`);
  }
}

if (errors.length) {
  for (const e of errors) console.error(`::error::${e}`);
  process.exit(1);
}
console.log(`app.asar: ${inArchive.size} entries; app.asar.unpacked: ok`);
