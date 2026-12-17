/**
 * Runs in each test worker, before each test file: test files run in
 * parallel, so every worker gets its own settings file and recursos folder
 * (never the developer's own). The settings folder is emptied for every file:
 * what a file (or an earlier run) saved there, such as the models Claude Code
 * reported (`claudeModels`), the chat defaults or the chat index, must not
 * reach the next file.
 */
import { rmSync } from "node:fs";
import path from "node:path";

const worker = process.env.VITEST_POOL_ID ?? "0";
const tmp = path.resolve(import.meta.dirname, ".tmp");
process.env.CHRISCUT_SETTINGS = path.join(tmp, `user-settings-${worker}`, "settings.json");
process.env.CHRISCUT_RECURSOS = path.join(tmp, `user-recursos-${worker}`);
rmSync(path.dirname(process.env.CHRISCUT_SETTINGS), { recursive: true, force: true });
// Never find (or run) a real assistant CLI installed on this machine.
process.env.CHRISCUT_AGENTS_SYSTEM = "0";
// Never download a real model (e.g. finishing the first-run setup starts the auto reframe model's download).
process.env.CHRISCUT_MODEL_DOWNLOADS = "off";
// Never make a visual log on its own with a real assistant (a test gives its own scripted one: the `visualLog` server option).
process.env.CHRISCUT_VISUAL_LOG_AUTO = "off";
// The reflection pass after a turn (src/server/memory-reflect.ts) asks the assistant once more: only its own test runs it.
process.env.CHRISCUT_MEMORY_REFLECT = "off";
// The background lane does not wait for a quiet moment in tests (test/background-lane.test.ts covers the holds).
process.env.CHRISCUT_BACKGROUND_IDLE_MS = "0";
// A real footage search model on this machine (CHRIS_SIGLIP) is for the real-model test blocks only, which read
// CHRIS_SIGLIP_REAL: no test server may find it and start indexing its media with it in the background.
if (process.env.CHRIS_SIGLIP) {
  process.env.CHRIS_SIGLIP_REAL = process.env.CHRIS_SIGLIP;
  delete process.env.CHRIS_SIGLIP;
}
// The interface (server, editor and app) in American English: tests compare
// texts through the same messages (t()) the app shows.
process.env.CHRISCUT_LOCALE = "en-US";
