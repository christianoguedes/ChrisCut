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
// The edit digest (edit-digest.ts) and the journey's plan request (journey.ts): off unless a test gives their option.
process.env.CHRISCUT_EDIT_DIGEST = "off";
process.env.CHRISCUT_JOURNEY_AI = "off";
// The background lane does not wait for a quiet moment in tests (test/background-lane.test.ts covers the holds).
process.env.CHRISCUT_BACKGROUND_IDLE_MS = "0";
// Cuts follow the word times only: a test that wants cuts placed by the sound gives scripted envelopes (the `envelopeOf`
// server option) or calls the pure code with one; measuring real fixture files would move every other test's cuts.
process.env.CHRISCUT_ENVELOPE = "off";
// The fonts of the live animations (core/hf-fonts.ts): only those that ship with HyperFrames, never Google Fonts.
process.env.CHRISCUT_HF_FONTS = "offline";
// Envelopes are of the mix: DeepFilterNet in vendor/ (npm run deepfilter) must not change what a test measures.
// test/audio-envelope.test.ts turns it on with the fake deep-filter.
process.env.CHRISCUT_ENVELOPE_VOICE = "off";
// A sound file is never listened to, to tell music from speech (music-check.ts): test/music-check.test.ts
// calls the check itself and the `musicCheck` server option scripts the answer.
process.env.CHRISCUT_MUSIC_CHECK = "off";
// A real footage search model on this machine (CHRIS_SIGLIP) is for the real-model test blocks only, which read
// CHRIS_SIGLIP_REAL: no test server may find it and start indexing its media with it in the background.
if (process.env.CHRIS_SIGLIP) {
  process.env.CHRIS_SIGLIP_REAL = process.env.CHRIS_SIGLIP;
  delete process.env.CHRIS_SIGLIP;
}
// The same for the speech meaning model (CHRIS_MEANING): the real-model blocks read CHRIS_MEANING_REAL.
if (process.env.CHRIS_MEANING) {
  process.env.CHRIS_MEANING_REAL = process.env.CHRIS_MEANING;
  delete process.env.CHRIS_MEANING;
}
// The same for the screen text model (CHRIS_OCR): the real-model blocks read CHRIS_OCR_REAL.
if (process.env.CHRIS_OCR) {
  process.env.CHRIS_OCR_REAL = process.env.CHRIS_OCR;
  delete process.env.CHRIS_OCR;
}
// The packaged app's updater never asks GitHub for a new version (test/app-update*.test.ts use a fake feed).
process.env.CHRISCUT_UPDATE = "off";
// The interface (server, editor and app) in American English: tests compare
// texts through the same messages (t()) the app shows.
process.env.CHRISCUT_LOCALE = "en-US";
