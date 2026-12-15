/**
 * Runs in each test worker: test files run in parallel, so every worker gets
 * its own settings file and recursos folder (never the developer's own).
 */
import { rmSync } from "node:fs";
import path from "node:path";

const worker = process.env.VITEST_POOL_ID ?? "0";
const tmp = path.resolve(import.meta.dirname, ".tmp");
const settingsDir = path.join(tmp, `user-settings-${worker}`);
// Every test file starts with fresh settings: what an earlier file (or an
// earlier run) saved there, such as the Claude models the fake agent reported
// or a project's chat choices, must not leak into the next one.
rmSync(settingsDir, { recursive: true, force: true });
process.env.CHRISCUT_SETTINGS = path.join(settingsDir, "settings.json");
process.env.CHRISCUT_RECURSOS = path.join(tmp, `user-recursos-${worker}`);
// Never find (or run) a real assistant CLI installed on this machine.
process.env.CHRISCUT_AGENTS_SYSTEM = "0";
// Never download a real model (e.g. finishing the first-run setup starts the auto reframe model's download).
process.env.CHRISCUT_MODEL_DOWNLOADS = "off";
// The interface (server, editor and app) in American English: tests compare
// texts through the same messages (t()) the app shows.
process.env.CHRISCUT_LOCALE = "en-US";
