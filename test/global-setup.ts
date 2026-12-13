/**
 * Runs once before all test files: builds the web UI a single time (the UI
 * tests serve dist/web), instead of every file building it on its own, and
 * generates the license list of "Sobre o ChrisCut" (dist/licenses.json).
 */
import fs from "node:fs";
import path from "node:path";
import { build } from "vite";
import { generate } from "../scripts/licenses.mjs";

export default async function setup(): Promise<void> {
  // Each worker's settings and resources folders (test/setup-env.ts) start empty: what one run
  // saved there (the assistant's model, keys of fake services) must not leak into the next run.
  const tmp = path.resolve(import.meta.dirname, ".tmp");
  if (fs.existsSync(tmp)) {
    for (const name of fs.readdirSync(tmp)) {
      if (/^user-(settings|recursos)-/.test(name)) fs.rmSync(path.join(tmp, name), { recursive: true, force: true });
    }
  }
  if (process.env.CHRISCUT_SKIP_WEB_BUILD) return;
  generate();
  await build({ configFile: path.resolve(import.meta.dirname, "..", "vite.config.ts"), logLevel: "warn" });
}
