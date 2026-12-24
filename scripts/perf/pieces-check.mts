/**
 * Checks a render made in pieces against the same render made in one ffmpeg run: the number of
 * frames, their times, every picture (PSNR of each frame), the sound sample by sample and the
 * stream's tags. Run by hand, never by `npm test`.
 *   npx tsx scripts/perf/pieces-check.mts <scenario> [--from s] [--to s] [--seconds 2] [--at-once 2] [--draft] [--format mp4|hevc|prores|webm]
 * --seconds: the longest piece (short ones, so that many joins are checked).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadProject } from "../../src/core/project-io.js";
import { ProbeCache } from "../../src/core/probe.js";
import { render } from "../../src/render/render.js";
import type { RenderFormat } from "../../src/core/render-format.js";
import { PROJ, WORK } from "./lib.mts";

const argv = process.argv.slice(2);
const val = (n: string, d?: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1]! : d);
const name = argv[0]!;
const lp = await loadProject(path.join(PROJ, `${name}.chris`));
lp.project.render.preset = "veryfast";
const format = (val("--format", "mp4") as RenderFormat);
const ext = { mp4: "mp4", hevc: "mp4", prores: "mov", webm: "webm", audio: "m4a" }[format];
const range = val("--from") || val("--to") ? { start: Number(val("--from", "0")), end: Number(val("--to", "1e9")) } : undefined;
const out = path.join(WORK, "check");
mkdirSync(out, { recursive: true });
const probeCache = new ProbeCache();
const common = { acceleration: "cpu" as const, probeCache, range, draft: argv.includes("--draft"), advanced: argv.includes("--draft") ? undefined : { format } };

const whole = path.join(out, `${name}-whole.${ext}`);
const pieced = path.join(out, `${name}-pieces.${ext}`);
let t = performance.now();
await render(lp, { ...common, output: whole, pieces: false });
const tWhole = (performance.now() - t) / 1000;
t = performance.now();
let how = { pieces: 0, peak: 0 };
await render(lp, { ...common, output: pieced, pieces: { maxSeconds: Number(val("--seconds", "2")), minSeconds: 0.5, atOnce: Number(val("--at-once", "2")), onDone: (r) => (how = r) } });
const tPieces = (performance.now() - t) / 1000;

const probe = (file: string, args: string[]) => execFileSync("ffprobe", ["-v", "error", ...args, file], { encoding: "utf8", maxBuffer: 1 << 28 });
const streams = (file: string) =>
  probe(file, ["-show_entries", "stream=codec_name,codec_tag_string,profile,pix_fmt,width,height,r_frame_rate,nb_frames,start_time,duration,color_space,color_transfer,color_primaries,color_range,sample_rate,channels", "-of", "json"]);
const times = (file: string) => probe(file, ["-select_streams", "v", "-show_entries", "frame=pts_time", "-of", "csv=p=0"]).trim().split("\n").map((l) => parseFloat(l));

const problems: string[] = [];
const a = JSON.parse(streams(whole)).streams;
const b = JSON.parse(streams(pieced)).streams;
if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`streams differ:\n  whole  ${JSON.stringify(a)}\n  pieces ${JSON.stringify(b)}`);
const ta = times(whole);
const tb = times(pieced);
if (ta.length !== tb.length) problems.push(`frames: whole ${ta.length}, pieces ${tb.length}`);
const off = ta.findIndex((v, i) => !(Math.abs(v - (tb[i] ?? NaN)) <= 1e-4));
if (off >= 0) problems.push(`frame ${off} at ${tb[off]} s, whole has it at ${ta[off]} s`);

// Every picture: the two encodes differ a little (each piece starts a new group of pictures); a wrong frame differs a lot.
const log = path.join(out, `${name}-psnr.log`);
execFileSync("ffmpeg", ["-v", "error", "-y", "-i", whole, "-i", pieced, "-lavfi", `[0:v][1:v]psnr=stats_file=${path.basename(log)}`, "-f", "null", "-"], { cwd: out });
const psnr = readFileSync(log, "utf8").trim().split("\n").map((l) => { const v = /psnr_avg:(\S+)/.exec(l)![1]!; return v === "inf" ? 99 : Number(v); });
const worst = Math.min(...psnr);
const low = psnr.map((v, i) => [i, v] as const).filter(([, v]) => v < 38);
if (low.length) problems.push(`${low.length} frames under 38 dB: ${low.slice(0, 12).map(([i, v]) => `${i} (${v.toFixed(1)})`).join(", ")}`);

// The sound: the same samples.
const pcm = (file: string) => execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a", "-f", "s16le", "-ac", "2", "-"], { maxBuffer: 1 << 30 });
const pa = pcm(whole);
const pb = pcm(pieced);
let loud = 0;
const n = Math.min(pa.length, pb.length) >> 1;
for (let i = 0; i < n; i++) loud = Math.max(loud, Math.abs(pa.readInt16LE(i * 2) - pb.readInt16LE(i * 2)));
if (pa.length !== pb.length) problems.push(`sound: whole ${pa.length} bytes, pieces ${pb.length}`);
if (loud > 8) problems.push(`sound differs by up to ${loud} (of 32768)`);

console.log(JSON.stringify({ name, format, pieces: how.pieces, atOnce: how.peak, frames: tb.length, worstPsnr: +worst.toFixed(1), soundDiff: loud, wholeSeconds: +tWhole.toFixed(1), piecesSeconds: +tPieces.toFixed(1), ok: !problems.length }));
for (const p of problems) console.log("  PROBLEM " + p);
process.exit(problems.length ? 1 : 0);
