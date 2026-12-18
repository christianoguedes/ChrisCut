#!/usr/bin/env -S npx tsx
/**
 * Cut bench (docs/PLAN-AUDIO-CUTS-2.md, W0): measures where the app's cuts of
 * speech land on a real file. A developer tool, run by hand; `npm test` never
 * runs it (it uses the real whisper.cpp model and DeepFilterNet).
 *
 *   npx tsx scripts/cut-bench.mts <media file> [--transcript <bundle.json>]
 *       [--model <ggml model>] [--lang pt] [--save <bundle.json>] [--edges] [--fps 30]
 *       [--export <out.mp4>]
 *
 * 1. The transcript: the given bundle (a `.chris-cache/<transcripts>/<id>.json`, or
 *    one saved with --save), else whisper.cpp with --model (`vendor/whisper` or
 *    CHRIS_WHISPER), trimmed to the voice detector's speech as the app does.
 * 2. The envelopes: the mix (round 1) and the voice alone (DeepFilterNet,
 *    `vendor/deep-filter` or CHRIS_DEEPFILTER), measured by the app's code.
 * 3. The test cut: sentences from the words (a word ending in ".", "!" or "?",
 *    or followed by a capitalized word with no comma between: whisper.cpp may
 *    give no full stops),
 *    every second one removed, each range placed by the app's own functions on a
 *    30 fps grid.
 * 4. Each edge is judged against the voice-only envelope: the loudest value over
 *    the 30 ms of kept sound next to the cut, in dB under the speech level.
 *    Under 6 dB: the cut is in the middle of a syllable; 20 dB or more: in quiet.
 *
 * Baseline (round 1 as merged, the owner's clip "Eu amo o Natal": an 84 s
 * vertical short, a voice over music and sound effects, tightly edited;
 * local engine; 29 removed sentences, 58 edges):
 *
 *   word times only            58 edges | mid-syllable 24 | < 12 dB 39 | quiet 11
 *   round 1 (mix envelope)     58 edges | mid-syllable 24 | < 12 dB 39 | quiet 11
 *
 * --export: the same test cut made by the app itself (`deleteTokens` with the voice
 * envelope and the tightened words, on a project of the file), rendered by the
 * app's render, and the seams of the export judged the same way against the voice
 * of the export: what the render does at each cut, with nothing of the preview.
 *
 * The numbers after round 2 are in docs/PLAN-AUDIO-CUTS-2.md, section 7.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { maxDb, speechIslands, type AudioEnvelope } from "../src/core/audio-envelope.js";
import { deepFilterVoice, measureEnvelope } from "../src/core/audio-envelope-node.js";
import { edgeLimits, placeEdge, refineEdge, type EdgeResult, type WordSpan } from "../src/core/cut-refine.js";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { detectSpeech } from "../src/core/speech.js";
import { tightenWords, trimWordsToSpeech, type TranscriptWord } from "../src/core/transcript.js";
import { whisperPath, whisperTranscribe } from "../src/server/whisper.js";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { probe } from "../src/core/probe.js";
import { buildScript, deleteTokens, type ScriptSources } from "../src/core/script.js";
import { lengthOf } from "../src/core/edit.js";
import { render } from "../src/render/render.js";
import { parseProject } from "../src/schema/project.js";

const args = process.argv.slice(2);
const flag = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!file) {
  console.error("usage: npx tsx scripts/cut-bench.mts <media file> [--transcript <bundle.json>] [--model <ggml>] [--save <bundle.json>] [--edges] [--fps 30]");
  process.exit(1);
}
const fps = Number(flag("--fps") ?? 30);
const grid = { origin: 0, step: 1 / fps };
const PAD = 0.12;
const LISTEN = 0.03;

async function transcribe(): Promise<TranscriptWord[]> {
  const given = flag("--transcript");
  if (given) {
    const b = JSON.parse(await readFile(given, "utf8"));
    return (b.transcript ?? b).words as TranscriptWord[];
  }
  const model = flag("--model");
  const bin = whisperPath();
  if (!model || !bin) throw new Error("no transcript: give --transcript, or --model with whisper-cli in vendor/whisper (npm run whisper) or CHRIS_WHISPER");
  const tmp = await mkdtemp(path.join(os.tmpdir(), "cut-bench-"));
  try {
    const wav = path.join(tmp, "a.wav");
    await runFfmpeg(["-i", file!, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
    console.error("transcribing with whisper.cpp…");
    const r = await whisperTranscribe({ bin, model, wav, outBase: path.join(tmp, "a"), language: flag("--lang") });
    const speech = await detectSpeech(wav).catch(() => null);
    const words = speech ? trimWordsToSpeech(r.words, speech) : r.words;
    const save = flag("--save");
    if (save) await writeFile(save, JSON.stringify({ transcript: { language: r.language, words } }));
    return words;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

type Place = (env: AudioEnvelope | undefined, side: "in" | "out", wanted: number, kept: WordSpan | undefined, removed: WordSpan | undefined, bounds: { lo: number; hi: number }) => EdgeResult;
const round1: Place = (env, side, wanted, kept, removed, b) => {
  const l = edgeLimits(side, wanted, kept, removed);
  return refineEdge(env, { side, wanted, lo: Math.max(b.lo, l.lo), hi: Math.min(b.hi, l.hi), grid });
};
const round2: Place = (env, side, wanted, kept, removed, bounds) => placeEdge(env, { side, wanted, kept, removed, grid, bounds });

interface Edge {
  side: "in" | "out";
  time: number;
  /** dB under the voice's speech level. */
  under: number;
  word: string;
}

/** Sentences of the words (indices into the words of type "word"), from the punctuation or, failing it, the capitals. */
function sentencesOf(w: TranscriptWord[]): [number, number][] {
  const sentences: [number, number][] = [];
  let s = 0;
  w.forEach((x, i) => {
    // whisper.cpp may give no full stops at all: a capital after a word with no comma starts a sentence too.
    const next = w[i + 1];
    const capital = !!next && /^\p{Lu}/u.test(next.text.trim()) && !/,$/.test(x.text.trim());
    if (/[.!?]["”']?$/.test(x.text.trim()) || capital || i === w.length - 1) {
      sentences.push([s, i]);
      s = i + 1;
    }
  });
  return sentences;
}

/** Every second sentence removed; the edges of each removed range, placed by `place`. */
function testCut(words: TranscriptWord[], env: AudioEnvelope | undefined, place: Place, ref: AudioEnvelope): Edge[] {
  const w = words.filter((x) => x.type === "word");
  const sentences = sentencesOf(w);
  const edges: Edge[] = [];
  for (let n = 1; n < sentences.length; n += 2) {
    const [i, j] = sentences[n]!;
    const prev = w[i - 1];
    const next = w[j + 1];
    const first = w[i]!;
    const last = w[j]!;
    // cutStart / cutEnd of src/core/script.ts (words only).
    const from = prev ? Math.max(prev.end, Math.min((prev.end + first.start) / 2, prev.end + PAD)) : first.start;
    const to = next ? Math.min(next.start, Math.max((last.end + next.start) / 2, next.start - PAD)) : last.end;
    const out = prev ? place(env, "out", from, prev, first, { lo: 0, hi: to }) : undefined;
    const inn = next ? place(env, "in", to, next, last, { lo: from, hi: Infinity }) : undefined;
    let a = out?.time ?? from;
    let b = inn?.time ?? to;
    if (b - a <= 1e-9) ((a = from), (b = to));
    const judge = (side: "in" | "out", t: number, word: string): Edge => {
      const db = side === "out" ? maxDb(ref, t - LISTEN, t) : maxDb(ref, t, t + LISTEN);
      return { side, time: t, under: ref.speech - db, word };
    };
    if (prev) edges.push(judge("out", a, prev.text));
    if (next) edges.push(judge("in", b, next.text));
  }
  return edges;
}

function row(name: string, edges: Edge[]): string {
  const n = (f: (e: Edge) => boolean) => edges.filter(f).length;
  return `${name.padEnd(34)} ${String(edges.length).padStart(3)} edges | mid-syllable ${String(n((e) => e.under < 6)).padStart(2)} | < 12 dB ${String(n((e) => e.under < 12)).padStart(2)} | quiet ${String(n((e) => e.under >= 20)).padStart(2)}`;
}

const words = await transcribe();
console.error("measuring the mix…");
const mix = await measureEnvelope(file);
console.error("measuring the voice (DeepFilterNet)…");
const t0 = Date.now();
const voice = await measureEnvelope(file, undefined, { voice: deepFilterVoice, workDir: os.tmpdir() });
const took = (Date.now() - t0) / 1000;
if (!voice.voice) console.error("warning: deep-filter did not run (npm run deepfilter): the reference is the mix");
const islands = speechIslands(voice);
const tight = tightenWords(words, islands);
const joins = words.filter((w) => w.type === "word").length - 1;

console.log(`file: ${path.basename(file)}  words: ${words.length}  islands: ${islands.length}  voice envelope: ${took.toFixed(1)} s`);
console.log(`mix:   floor ${mix.floor.toFixed(1)} dB, speech ${mix.speech.toFixed(1)} dB (range ${(mix.speech - mix.floor).toFixed(1)})`);
console.log(`voice: floor ${voice.floor.toFixed(1)} dB, speech ${voice.speech.toFixed(1)} dB (range ${(voice.speech - voice.floor).toFixed(1)})`);
console.log(`loose words after tightening: ${tight.filter((w) => w.loose).length}; joins: ${joins}`);
const variants: [string, Edge[]][] = [
  ["word times only", testCut(words, undefined, round1, voice)],
  ["round 1 (mix envelope)", testCut(words, mix, round1, voice)],
  ["round 2, mix envelope", testCut(words, mix, round2, voice)],
  ["round 2, voice envelope", testCut(words, voice, round2, voice)],
  ["round 2, voice + tightened words", testCut(tight, voice, round2, voice)],
];
for (const [name, edges] of variants) console.log(row(name, edges));
if (args.includes("--edges")) {
  // The last two variants side by side (the change the last step made).
  const [na, ea] = variants[variants.length - 2]!;
  const [nb, eb] = variants[variants.length - 1]!;
  console.log(`\nevery edge: time, side, dB under speech, kept word — "${na}" then "${nb}"`);
  ea.forEach((e, i) => {
    const f = eb[i];
    console.log(`${e.time.toFixed(3).padStart(8)} ${e.side.padEnd(3)} ${e.under.toFixed(1).padStart(5)}   ${f ? `${f.time.toFixed(3).padStart(8)} ${f.under.toFixed(1).padStart(5)}` : ""}  ${e.word}`);
  });
}

const exportTo = flag("--export");
if (exportTo) {
  const info = await probe(file);
  const sources = new Map([["v", { kind: "video" as const, duration: info.duration, width: info.width || 1080, height: info.height || 1920, hasAudio: true }]]);
  const p0 = parseProject({
    format: { width: info.width || 1080, height: info.height || 1920, fps },
    assets: [{ id: "v", type: "video", path: path.resolve(file) }],
    tracks: [{ id: "v1" }],
    clips: [{ id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: info.duration }],
  });
  const scripts: ScriptSources = new Map([["v", { transcript: { assetId: "v", language: "pt", duration: info.duration, words: tight, model: "bench", createdAt: "" }, analysis: null, envelope: voice }]]);
  const doc = buildScript(p0, sources, scripts);
  const w = tight.filter((x) => x.type === "word");
  const removed = new Set<number>();
  sentencesOf(w).forEach(([i, j], n) => {
    if (n % 2 === 1) for (let k = i; k <= j; k++) removed.add(w[k]!.id);
  });
  const keys = doc.tokens.filter((k) => !k.cut && k.wordId !== undefined && removed.has(k.wordId)).map((k) => k.key);
  const p = deleteTokens(p0, sources, doc, keys, scripts);
  const dir = await mkdtemp(path.join(os.tmpdir(), "cut-bench-export-"));
  const pf = path.join(dir, "bench.chris");
  await saveProject(pf, p);
  console.error("rendering the export…");
  const out = await render(await loadProject(pf), { output: path.resolve(exportTo) });
  const ev = await measureEnvelope(out.output, undefined, { voice: deepFilterVoice, workDir: os.tmpdir() });
  const seams = p.clips
    .filter((c) => c.asset === "v")
    .sort((a, b) => a.start - b.start)
    .slice(1)
    .map((c) => c.start);
  const judged: Edge[] = [];
  for (const t of seams) {
    judged.push({ side: "out", time: t, under: ev.speech - maxDb(ev, t - LISTEN, t), word: "" });
    judged.push({ side: "in", time: t, under: ev.speech - maxDb(ev, t, t + LISTEN), word: "" });
  }
  const len = p.clips.reduce((m, c) => Math.max(m, c.start + lengthOf(c, sources, p.assets)), 0);
  console.log(`\nexport: ${path.resolve(exportTo)} (${len.toFixed(1)} s, ${seams.length} seams)`);
  console.log(row("export, judged on its own voice", judged));
  await rm(dir, { recursive: true, force: true });
}
