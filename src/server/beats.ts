/**
 * The beats of a music file, for the assistant (`find_beats`): so it can cut,
 * place b-roll and time animations on the beat.
 *
 * The file's sound is decoded by ffmpeg (mono, 16 kHz, straight into the onset
 * analysis: nothing is kept in memory) and tracked by src/core/beats.ts, whose
 * header says what the method can and cannot do. The result is cached per file
 * and range in `.chris-cache/beats/<hash>.json`, keyed by the file's content
 * key (path, size, date): the same file is never analysed twice.
 */
import { spawn } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { BEAT_MIN_CONFIDENCE, BEAT_SAMPLE_RATE, beatsOnTimeline, OnsetAnalyzer, trackBeats, type BeatClip, type BeatResult } from "../core/beats.js";
import { hashString } from "../core/content-key.js";
import { lengthOf, reversedOf, speedOf } from "../core/edit.js";
import { ffmpegPath } from "../core/ffmpeg.js";
import type { MediaInfo } from "../core/probe.js";
import { CACHE_DIR } from "../core/proxy.js";
import { fileKeyOf } from "../core/speech.js";
import { t } from "../i18n/index.js";
import type { Project } from "../schema/project.js";
import { errorResult, textResult, type ChatExtension } from "./chat-extensions.js";

/** Bump when the analysis changes: older results are made again. */
const BEATS_VERSION = 1;
/** Most beat times one answer carries (a four-minute song at 100 BPM). */
export const MAX_BEATS = 400;

export interface BeatsHost {
  dir(): string;
  project(): Project;
  /** Probes of the project's files, by asset id. */
  media(): Map<string, MediaInfo>;
}

export interface BeatRange {
  /** File seconds; undefined: from the start / to the end. */
  from?: number;
  to?: number;
}

/** Decodes the file's first audio stream and tracks its beats (times in file seconds). */
export async function analyzeBeats(file: string, range: BeatRange = {}, signal?: AbortSignal): Promise<BeatResult> {
  const from = Math.max(0, range.from ?? 0);
  const analyzer = new OnsetAnalyzer(BEAT_SAMPLE_RATE);
  await new Promise<void>((resolve, reject) => {
    const args = ["-hide_banner", "-nostdin", "-loglevel", "error", ...(from > 0 ? ["-ss", String(from)] : []), ...(range.to !== undefined ? ["-to", String(range.to)] : []), "-i", file];
    const p = spawn(ffmpegPath(), [...args, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", String(BEAT_SAMPLE_RATE), "-f", "s16le", "-"], { windowsHide: true, signal });
    let rest: Buffer = Buffer.alloc(0);
    let err = "";
    p.stdout.on("data", (d: Buffer) => {
      const buf = rest.length ? Buffer.concat([rest, d]) : d;
      const whole = buf.length - (buf.length % 2);
      // A copy: the chunk's bytes may not start on an even address.
      const samples = new Int16Array(whole / 2);
      for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(i * 2);
      analyzer.push(samples);
      rest = buf.subarray(whole);
    });
    p.stderr.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split("\n").pop() || `ffmpeg ended with code ${code}`))));
  });
  const r = trackBeats(analyzer.finish());
  return { ...r, beats: r.beats.map((b) => Math.round((b + from) * 1000) / 1000) };
}

function cacheFile(projectDir: string, info: MediaInfo, range: BeatRange): string {
  return path.join(projectDir, CACHE_DIR, "beats", `${hashString(`${BEATS_VERSION}:${fileKeyOf(info)}:${range.from ?? ""}:${range.to ?? ""}`)}.json`);
}

/** The file's beats: from the cache when this file and range were analysed before. */
export async function beatsOf(projectDir: string, info: MediaInfo, range: BeatRange = {}, signal?: AbortSignal): Promise<BeatResult & { cached: boolean }> {
  const file = cacheFile(projectDir, info, range);
  try {
    const hit = JSON.parse(await readFile(file, "utf8")) as BeatResult;
    if (Array.isArray(hit.beats) && typeof hit.bpm === "number") return { ...hit, cached: true };
  } catch {
    /* not analysed yet */
  }
  const r = await analyzeBeats(info.path, range, signal);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(r), "utf8");
  await rename(tmp, file);
  return { ...r, cached: false };
}

/** The clips that play the asset, as file ranges on the timeline. */
function clipsOf(p: Project, sources: Map<string, MediaInfo>, assetId: string): (BeatClip & { id: string })[] {
  const out: (BeatClip & { id: string })[] = [];
  for (const c of p.clips) {
    if (c.asset !== assetId) continue;
    const speed = speedOf(c, p.assets);
    let length: number;
    try {
      length = lengthOf(c, sources, p.assets);
    } catch {
      continue;
    }
    out.push({ id: c.id, start: c.start, from: c.in, to: c.in + length * speed, speed, ...(reversedOf(c, p.assets) ? { reverse: true } : {}) });
  }
  return out;
}

const cap = <T,>(list: T[]): T[] => (list.length > MAX_BEATS ? list.slice(0, MAX_BEATS) : list);

export function beatsExtension(h: BeatsHost): ChatExtension {
  const nameOf = (assetId: unknown): string => {
    const a = h.project().assets.find((x) => x.id === assetId);
    return a ? (a.name ?? path.basename(a.path)) : String(assetId ?? "");
  };
  return {
    tools: {
      find_beats: {
        description:
          "Finds the beats of a music file (an audio or video asset): tempo in BPM, a confidence from 0 to 1 and the time of every beat in FILE seconds; when the file is on the timeline, also the beats in TIMELINE seconds (`timeline`, through the clips that play it), which is what you cut on. Use it to cut or place b-roll on the beat, to time animations and captions to the music, or to pick a music that fits a pace. from/to (file seconds) limit the analysis: use them for one part of a long file, or for a song that changes tempo (one tempo is assumed for the range). Local and free; a few seconds per song the first time, then cached. Read the answer honestly: half/double time is ambiguous (a result of 140 may be felt as 70), `downbeat` (the beats that start a bar) is only a guess that assumes 4/4, and below confidence " +
          BEAT_MIN_CONFIDENCE +
          " there is no steady beat (speech, pads, noise): the answer then has no beats and you must not invent them.",
        shape: { asset: z.string().min(1), from: z.number().min(0).optional(), to: z.number().positive().optional() },
        run: async (i) => {
          const { asset, from, to } = i as { asset: string; from?: number; to?: number };
          const p = h.project();
          const a = p.assets.find((x) => x.id === asset);
          if (!a) return errorResult(`There is no asset "${asset}" in the project. Assets: ${p.assets.map((x) => x.id).join(", ") || "(none)"}.`);
          const info = h.media().get(asset);
          if (!info) return errorResult(`The file of "${asset}" was not found on disk.`);
          if ((a.type !== "audio" && a.type !== "video") || !info.hasAudio) return errorResult(`"${asset}" has no sound to analyse: find_beats takes an audio or video asset.`);
          if (from !== undefined && to !== undefined && to <= from) return errorResult("`to` must be greater than `from`.");
          const r = await beatsOf(h.dir(), info, { from, to });
          const base = { asset, ...(from !== undefined || to !== undefined ? { range: { from: from ?? 0, to: to ?? info.duration } } : {}), confidence: r.confidence };
          if (r.confidence < BEAT_MIN_CONFIDENCE || r.beats.length < 4)
            return textResult({ ...base, bpm: null, beats: [], note: "No steady beat was found in this sound (speech, ambience, or music without percussion). Do not cut on a beat here; choose the cut points another way (the speech, the picture)." });
          const clips = clipsOf(p, h.media(), asset);
          const timeline = beatsOnTimeline(r.beats, clips);
          const period = Math.round((60 / r.bpm) * 1000) / 1000;
          const notes: string[] = [];
          if (r.beats.length > MAX_BEATS) notes.push(`Only the first ${MAX_BEATS} of ${r.beats.length} beats are listed (one about every ${period} s); call again with from/to for the rest.`);
          if (timeline.length > MAX_BEATS) notes.push(`Only the first ${MAX_BEATS} of ${timeline.length} timeline beats are listed.`);
          if (r.confidence < 0.5) notes.push("Middling confidence: check a few beats by ear or against the waveform before trusting all of them.");
          return textResult({
            ...base,
            bpm: r.bpm,
            period,
            count: r.beats.length,
            beats: cap(r.beats),
            ...(r.downbeat !== undefined ? { downbeat: { first: r.downbeat, every: 4, note: "a guess (4/4 assumed): beats[first], beats[first + 4]… start a bar" } } : {}),
            ...(clips.length ? { clips: clips.map((c) => c.id), timeline: cap(timeline) } : {}),
            ...(notes.length ? { note: notes.join(" ") } : {}),
          });
        },
      },
    },
    label: (_name, i) => t("beats.toolFind", { name: nameOf(i.asset) }),
  };
}
