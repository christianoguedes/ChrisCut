#!/usr/bin/env node
/**
 * A FAKE `whisper-cli` (whisper.cpp's command line) for the tests: reads the
 * same arguments (`-m <model> -f <wav> -l <lang> -of <base> --output-json-full
 * --max-len 1 --split-on-word --print-progress …`), checks that the model and
 * the WAV exist, prints progress lines on stderr like the real one and writes
 * <base>.json in whisper.cpp's format with one segment per word ("olá,
 * pessoal [Música] tudo bem" spread over the WAV's length). Logs its arguments
 * (JSON lines) to FAKE_WHISPER_LOG. FAKE_WHISPER_FAIL=1 fails; FAKE_WHISPER_DELAY
 * (ms) waits between progress steps (to cancel a job).
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
if (process.env.FAKE_WHISPER_LOG) appendFileSync(process.env.FAKE_WHISPER_LOG, JSON.stringify(args) + "\n");
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
if (args.includes("-h") || args.includes("--help")) {
  console.error("usage: whisper-cli [options] file0 file1 ... (fake)");
  process.exit(0);
}
const model = arg("-m");
const wav = arg("-f");
const base = arg("-of");
if (!model || !existsSync(model)) {
  console.error(`error: failed to open model '${model}'`);
  process.exit(1);
}
if (!wav || !existsSync(wav) || !base) {
  console.error("error: no input file");
  process.exit(2);
}
if (process.env.FAKE_WHISPER_FAIL) {
  console.error("whisper_full_with_state: failed to encode (fake)");
  process.exit(3);
}

// Duration from the WAV header (16-bit PCM).
const buf = readFileSync(wav);
let seconds = 4;
if (buf.toString("ascii", 0, 4) === "RIFF") {
  const rate = buf.readUInt32LE(24);
  const channels = buf.readUInt16LE(22);
  seconds = Math.max(1, (buf.length - 44) / (rate * channels * 2));
}

const delay = Number(process.env.FAKE_WHISPER_DELAY || 0);
for (const p of [0, 25, 50, 75, 100]) {
  console.error(`whisper_print_progress_callback: progress = ${String(p).padStart(3)}%`);
  if (delay) await new Promise((r) => setTimeout(r, delay));
}

const words = [" olá", ",", " pessoal", " [Música]", " tudo", " bem"];
const step = (seconds * 1000) / (words.length + 1);
const ts = (ms) => {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(Math.round(ms) % 1000).padStart(3, "0")}`;
};
const transcription = [{ timestamps: { from: ts(0), to: ts(0) }, offsets: { from: 0, to: 0 }, text: "", tokens: [] }];
words.forEach((text, i) => {
  const from = Math.round(step * (i + 0.5));
  const to = Math.round(step * (i + 1.3));
  transcription.push({
    timestamps: { from: ts(from), to: ts(to) },
    offsets: { from, to },
    text,
    tokens: [{ text, timestamps: { from: ts(from), to: ts(to) }, offsets: { from, to }, id: 1000 + i, p: 0.9, t_dtw: -1 }],
  });
});
const lang = arg("-l");
const json = {
  systeminfo: "fake",
  model: { type: "large v3 turbo (fake)", multilingual: true },
  params: { model, language: lang ?? "auto", translate: false },
  result: { language: !lang || lang === "auto" ? "pt" : lang },
  transcription,
};
writeFileSync(`${base}.json`, JSON.stringify(json, null, "\t"));
console.error(`output_json: saving output to '${base}.json'`);
