/**
 * Automatic ducking: the curve (pure), where speech is on the timeline, the
 * voice detector (the real WebRTC VAD over speech synthesized by ffmpeg's
 * flite), the transcript taking precedence, the render's mix, and the editor
 * (preview volume, gain line, inspector: lock as keyframes, restore).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { valueAt } from "../src/core/animation.js";
import { duckExpr, duckGainAt, duckKeyframes, duckPlan, duckSettings, mergeSpans, speechOnTimeline, wordsToSpeech, type Span } from "../src/core/ducking.js";
import { lockDuck, moveClip, setClipDuck, unlockDuck } from "../src/core/edit.js";
import { ffmpegPath, runFfmpeg } from "../src/core/ffmpeg.js";
import { placeRecurso } from "../src/core/place-recurso.js";
import { folderName } from "../src/core/folder-names.js";
import { detectSpeech, fileKeyOf, framesToSpeech, speechOf } from "../src/core/speech.js";
import { resolveTimeline, type SourceInfo } from "../src/core/timeline.js";
import { buildRenderPlan } from "../src/render/plan.js";
import { parseProject } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { JobSummary, ProjectSnapshot } from "../src/server/types.js";
import { freshDir } from "./helpers.js";
import { t, tn } from "../src/i18n/index.js";

const S = duckSettings({});
const floor = Math.pow(10, -12 / 20);

describe("the ducking curve", () => {
  it("defaults: −12 dB, 0.3 s before, 0.8 s back up, pauses under 1 s joined", () => {
    expect(S).toEqual({ amount: 12, lead: 0.3, release: 0.8, gap: 1 });
    expect(duckSettings({ amount: 6, locked: true })).toEqual({ amount: 6, lead: 0.3, release: 0.8, gap: 1 });
    expect(mergeSpans([[3, 4], [1, 2], [4.5, 5]], 1)).toEqual([[1, 2], [3, 5]]);
    expect(mergeSpans([[1, 2], [3.2, 4]], 1)).toEqual([[1, 2], [3.2, 4]]);
  });

  it("goes down from a − lead to a, stays down, comes back over the release; overlaps take the lower gain", () => {
    const spans: Span[] = [[2, 4]];
    expect(duckGainAt(spans, 1.6, S)).toBe(1);
    expect(duckGainAt(spans, 1.85, S)).toBeCloseTo(1 - (1 - floor) * 0.5, 6);
    expect(duckGainAt(spans, 2, S)).toBeCloseTo(floor, 6);
    expect(duckGainAt(spans, 3, S)).toBeCloseTo(floor, 6);
    expect(duckGainAt(spans, 4.4, S)).toBeCloseTo(1 - (1 - floor) * 0.5, 6);
    expect(duckGainAt(spans, 4.8, S)).toBeCloseTo(1, 6);
    // Release of one and attack of the next overlap (gap 1 s < 0.3 + 0.8).
    const two: Span[] = [[1, 2], [3.05, 4]];
    const x = 2.75;
    expect(duckGainAt(two, x, S)).toBeCloseTo(Math.min(duckGainAt([[1, 2]], x, S), duckGainAt([[3.05, 4]], x, S)), 6);
  });

  it("the render's expression gives the same numbers", () => {
    const spans: Span[] = [[1, 2], [3.05, 4]];
    const expr = duckExpr(spans, "T", S, 0, 10);
    for (const tt of [0, 0.8, 0.9, 1, 1.5, 2.3, 2.75, 2.9, 3.05, 4.5, 4.9, 6]) {
      const js = expr
        .replace(/T/g, String(tt))
        .replace(/clip\(/g, "cl(")
        .replace(/gte\(/g, "ge(")
        .replace(/lte\(/g, "le(");
      const v = new Function("cl", "min", "max", "ge", "le", `return ${js}`)(
        (v: number, a: number, b: number) => Math.max(a, Math.min(b, v)),
        Math.min,
        Math.max,
        (a: number, b: number) => (a >= b ? 1 : 0),
        (a: number, b: number) => (a <= b ? 1 : 0),
      ) as number;
      expect(v).toBeCloseTo(duckGainAt(spans, tt, S), 3);
    }
    expect(duckExpr(spans, "T", S, 6, 9)).toBe("");
  });

  it("speech on the timeline: each speaking clip's part, moved; ducked, muted and animation clips do not speak", () => {
    const src = (kind: "video" | "audio", sounds?: boolean): SourceInfo => ({ kind, duration: 20, width: 100, height: 100, hasAudio: true, ...(sounds ? { sounds: [] } : {}) });
    const sources = new Map<string, SourceInfo>([
      ["fala", src("video")],
      ["musica", src("audio")],
    ]);
    const p = parseProject({
      assets: [
        { id: "fala", type: "video", path: "fala.mp4" },
        { id: "musica", type: "audio", path: "m.mp3" },
      ],
      tracks: [{ id: "a1" }, { id: "v1" }],
      clips: [
        { id: "m", asset: "musica", track: "a1", start: 0, in: 0, out: 20, audio: { duck: {} } },
        { id: "A", asset: "fala", track: "v1", start: 2, in: 1, out: 4 },
        { id: "B", asset: "fala", track: "v1", start: 10, in: 8, out: 9, audio: { muted: true } },
      ],
    });
    const tl = resolveTimeline(p, sources);
    const speech = { fala: [[0.5, 1.5], [2.8, 3.5], [8, 9]] as Span[], musica: [[0, 20]] as Span[] };
    expect(speechOnTimeline(tl.clips, (id) => speech[id as keyof typeof speech])).toEqual([
      [2, 2.5],
      [3.8, 4.5],
    ]);
    const plan = duckPlan(tl.clips, speech);
    expect([...plan.keys()]).toEqual(["m"]);
    // 2.5 → 3.8 is a 1.3 s pause: kept apart.
    expect(plan.get("m")!.spans).toEqual([
      [2, 2.5],
      [3.8, 4.5],
    ]);
    // Locked: the rule waits.
    expect(duckPlan(resolveTimeline(lockDuck(p, "m", [{ t: 0, v: 1, ease: "linear" }]), sources).clips, speech).size).toBe(0);
  });

  it("looking up the curve by bisection gives exactly the numbers of the scan from the start", () => {
    // The curve and the speech of a clip as they were worked out before (every span looked at, from the first).
    const depthByScan = (spans: Span[], t: number, s: typeof S): number => {
      let e = 0;
      for (const [a, b] of spans) {
        if (t < a - s.lead) break;
        const rise = s.lead > 0 ? (t - (a - s.lead)) / s.lead : t >= a ? 1 : 0;
        const fall = s.release > 0 ? (b + s.release - t) / s.release : t <= b ? 1 : 0;
        e = Math.max(e, Math.max(0, Math.min(1, rise, fall)));
        if (e >= 1) return 1;
      }
      return e;
    };
    const speechByScan = (clips: ReturnType<typeof resolveTimeline>["clips"], speech: (id: string) => Span[] | undefined): Span[] => {
      const out: Span[] = [];
      for (const c of clips) {
        if (!c.audible || c.clip.audio.muted || c.clip.audio.duck || !c.source.hasAudio || c.source.sounds || (c.source.kind !== "video" && c.source.kind !== "audio")) continue;
        const sp = speech(c.asset.id);
        if (!sp?.length) continue;
        const from = c.srcIn;
        const to = c.srcIn + c.duration * c.speed;
        for (const [a, b] of sp) {
          const x = Math.max(a, from);
          const y = Math.min(b, to);
          if (y > x) out.push([c.start + (x - from) / c.speed, c.start + (y - from) / c.speed]);
        }
      }
      return mergeSpans(out);
    };
    let seed = 12345;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      return (seed >>> 0) / 4294967296;
    };
    for (let round = 0; round < 300; round++) {
      // Speech as it comes (merged, in order) and, now and then, a list in no order at all: the scan is kept for those.
      const raw: Span[] = [];
      let at = rnd() * 3;
      const n = Math.floor(rnd() * 40);
      for (let i = 0; i < n; i++) {
        const len = rnd() < 0.1 ? 0.001 : rnd() * 4;
        raw.push([at, at + len]);
        at += len + (rnd() < 0.3 ? rnd() * 0.2 : rnd() * 5);
      }
      const messy = round % 7 === 6;
      const spans = messy ? raw.map((x) => x).sort(() => rnd() - 0.5) : mergeSpans(raw, rnd() < 0.5 ? 0 : rnd() * 2);
      const s = { amount: 1 + rnd() * 30, lead: rnd() < 0.2 ? 0 : rnd() * 3, release: rnd() < 0.2 ? 0 : rnd() * 5, gap: 1 };
      const times = [-1, 0, at + 10, NaN, ...spans.flatMap(([a, b]) => [a, b, a - s.lead, b + s.release, (a + b) / 2]), ...Array.from({ length: 200 }, () => rnd() * (at + 6) - 3)];
      for (const t of times) {
        const want = depthByScan(spans, t, s);
        expect(Object.is(duckGainAt(spans, t, s), 1 - (1 - Math.pow(10, -s.amount / 20)) * want), `round ${round} t ${t}`).toBe(true);
      }
      // The same list asked again (its order is remembered): still the same.
      for (const t of times.slice(0, 20)) expect(Object.is(duckGainAt(spans, t, s), 1 - (1 - Math.pow(10, -s.amount / 20)) * depthByScan(spans, t, s))).toBe(true);

      // Speech of the files → speech on the timeline, for clips playing parts of them at any speed.
      const clips = Array.from({ length: 1 + Math.floor(rnd() * 12) }, (_, i) => {
        const inn = rnd() * at;
        const speed = rnd() < 0.6 ? 1 : 0.5 + rnd() * 2;
        return { id: `c${i}`, asset: rnd() < 0.8 ? "fala" : "outra", track: "v1", start: Math.round(rnd() * 200) / 10, in: inn, out: inn + 0.2 + rnd() * 20, ...(speed === 1 ? {} : { speed }), ...(rnd() < 0.1 ? { audio: { muted: true } } : {}) };
      });
      const p = parseProject({
        assets: [
          { id: "fala", type: "video", path: "fala.mp4" },
          { id: "outra", type: "audio", path: "o.mp3" },
          { id: "musica", type: "audio", path: "m.mp3" },
        ],
        tracks: [{ id: "a1" }, { id: "v1" }],
        clips: [{ id: "m", asset: "musica", track: "a1", start: 0, in: 0, out: 20, audio: { duck: { gap: 0.5 } } }, ...clips],
      });
      const info: SourceInfo = { kind: "video", duration: at + 40, width: 100, height: 100, hasAudio: true };
      const tl = resolveTimeline(p, new Map([["fala", info], ["outra", { ...info, kind: "audio" }], ["musica", { ...info, kind: "audio" }]]));
      const speech: Record<string, Span[]> = { fala: spans, outra: mergeSpans(raw.map(([a, b]) => [a / 2, b / 2] as Span)) };
      const want = speechByScan(tl.clips, (id) => speech[id]);
      expect(speechOnTimeline(tl.clips, (id) => speech[id]), `round ${round}`).toEqual(want);
      expect(duckPlan(tl.clips, speech).get("m")!.spans, `round ${round}`).toEqual(mergeSpans(want, 0.5));
    }
  });

  it("one plan while nothing it depends on changes: a new timeline with the speaking clips where they were gives the same plan", () => {
    const info: SourceInfo = { kind: "video", duration: 20, width: 100, height: 100, hasAudio: true };
    const sources = new Map<string, SourceInfo>([["fala", info], ["musica", { ...info, kind: "audio" }], ["logo", { ...info, kind: "image", hasAudio: false }]]);
    const p = parseProject({
      assets: [
        { id: "fala", type: "video", path: "fala.mp4" },
        { id: "musica", type: "audio", path: "m.mp3" },
        { id: "logo", type: "image", path: "logo.png" },
      ],
      tracks: [{ id: "a1" }, { id: "v1" }, { id: "v2" }],
      clips: [
        { id: "m", asset: "musica", track: "a1", start: 0, in: 0, out: 20, audio: { duck: {} } },
        { id: "A", asset: "fala", track: "v1", start: 2, in: 1, out: 4 },
        { id: "L", asset: "logo", track: "v2", start: 0, duration: 5 },
      ],
    });
    const speech = { fala: [[0.5, 1.5], [2.8, 3.5]] as Span[] };
    const plan = duckPlan(resolveTimeline(p, sources).clips, speech);
    expect(plan.get("m")!.spans).toEqual([[2, 2.5], [3.8, 4.5]]);
    // The logo dragged, the music moved (it does not speak): the very same plan, not worked out again.
    expect(duckPlan(resolveTimeline(moveClip(p, "L", 3), sources).clips, speech)).toBe(plan);
    expect(duckPlan(resolveTimeline(moveClip(p, "m", 1), sources).clips, speech)).toBe(plan);
    // The speaking clip moved, the rule changed, other speech: a new plan with the new curve.
    const moved = duckPlan(resolveTimeline(moveClip(p, "A", 5), sources).clips, speech);
    expect(moved).not.toBe(plan);
    expect(moved.get("m")!.spans).toEqual([[5, 5.5], [6.8, 7.5]]);
    const ruled = duckPlan(resolveTimeline(setClipDuck(p, "m", { gap: 2 }), sources).clips, speech);
    expect(ruled.get("m")!.spans).toEqual([[2, 4.5]]);
    expect(duckPlan(resolveTimeline(p, sources).clips, { fala: [[0.5, 1.5]] as Span[] }).get("m")!.spans).toEqual([[2, 2.5]]);
    // And back: the first curve again.
    expect(duckPlan(resolveTimeline(p, sources).clips, speech).get("m")!.spans).toEqual(plan.get("m")!.spans);
  });

  it("lock as keyframes draws the same curve (times the clip's volume); restore brings the rule back without them", () => {
    let p = parseProject({
      assets: [{ id: "m", type: "audio", path: "m.mp3" }],
      tracks: [{ id: "a1" }],
      clips: [{ id: "c", asset: "m", track: "a1", start: 1, in: 0, out: 9, audio: { volume: 0.5, duck: { amount: 10 } } }],
    });
    const c = p.clips[0]!;
    const s = duckSettings(c.audio.duck);
    const spans: Span[] = [[2, 3], [4.05, 5], [9.8, 12]];
    const keys = duckKeyframes(c, 1, 9, spans, s);
    expect(keys[0]!.t).toBe(0);
    expect(keys.at(-1)!.t).toBe(9);
    for (let tt = 0; tt <= 9; tt += 0.05) expect(valueAt(keys, tt)).toBeCloseTo(0.5 * duckGainAt(spans, 1 + tt, s), 3);
    p = lockDuck(p, "c", keys);
    expect(p.clips[0]!.audio.duck).toEqual({ amount: 10, locked: true });
    expect(p.clips[0]!.keyframes?.volume).toHaveLength(keys.length);
    p = unlockDuck(p, "c");
    expect(p.clips[0]!.audio.duck).toEqual({ amount: 10 });
    expect(p.clips[0]!.keyframes).toBeUndefined();
    expect(setClipDuck(p, "c", undefined).clips[0]!.audio.duck).toBeUndefined();
  });

  it("music placed from the resources (and the Music tab) ducks by default", () => {
    const p = parseProject({ assets: [{ id: "song", type: "audio", path: "s.mp3" }], tracks: [{ id: "v1" }], clips: [] });
    const r = placeRecurso(p, { song: { kind: "audio", duration: 30, width: 0, height: 0, hasAudio: true } } as never, { category: "musicas", assetId: "song", playhead: 0, duration: 10 });
    expect(r.project.clips.find((c) => c.id === r.clipId)!.audio.duck).toEqual({});
  });
});

describe("finding the speech", () => {
  let dir: string;
  let fala: string;

  beforeAll(async () => {
    dir = await freshDir("ducking-speech");
    fala = path.join(dir, "fala.wav");
    // 1.5 s of silence, speech, then silence.
    await runFfmpeg([
      "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=1.5",
      "-f", "lavfi", "-i", "flite=text='hello everybody, this is a short test of the voice detector':voice=slt",
      "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=2",
      "-filter_complex", "[1]aresample=16000[s];[0][s][2]concat=n=3:v=0:a=1", "-ar", "16000", fala,
    ]);
  });

  it("frames → spans: short pauses joined, blips dropped", () => {
    const f = (s: string) => [...s].map((x) => x === "#");
    expect(framesToSpeech(f("....##########...........####"), 0.1)).toEqual([[0.4, 1.4], [2.5, 2.9]]);
    expect(framesToSpeech(f("..#......"), 0.1)).toEqual([]);
    expect(framesToSpeech(f("#####..#####"), 0.1)).toEqual([[0, 1.2]]);
  });

  it("the WebRTC voice detector finds the synthesized speech, not the silence around it", async () => {
    const s = await detectSpeech(fala);
    expect(s.length).toBeGreaterThan(0);
    expect(s[0]![0]).toBeGreaterThan(1.3);
    expect(s[0]![0]).toBeLessThan(1.8);
    const total = await new Promise<number>((resolve) => {
      const p = spawn(ffmpegPath(), ["-i", fala, "-f", "null", "-"]);
      let err = "";
      p.stderr.on("data", (d: Buffer) => (err += d.toString()));
      p.on("close", () => {
        const m = /time=(\d+):(\d+):([\d.]+)/g;
        let last = 0;
        for (const x of err.matchAll(m)) last = Number(x[1]) * 3600 + Number(x[2]) * 60 + Number(x[3]);
        resolve(last);
      });
    });
    expect(s.at(-1)![1]).toBeLessThan(total - 1.5);
  });

  it("the transcript comes first; otherwise the detection is kept per file", async () => {
    const st = await stat(fala);
    const info = { path: fala, size: st.size, mtimeMs: st.mtimeMs };
    expect(await speechOf(dir, "fala", info)).toBeNull();
    const detected = await speechOf(dir, "fala", info, { detect: true });
    expect(detected!.length).toBeGreaterThan(0);
    expect(await speechOf(dir, "fala", info)).toEqual(detected);
    const folder = path.join(dir, ".chris-cache", folderName("transcripts"));
    await mkdir(folder, { recursive: true });
    await writeFile(
      path.join(folder, "fala.json"),
      JSON.stringify({ transcript: { contentKey: fileKeyOf(info), words: [{ start: 1.6, end: 1.9, type: "word" }, { start: 2, end: 2.4, type: "word" }, { start: 2.5, end: 2.6, type: "event" }] } }),
    );
    expect(await speechOf(dir, "fala", info)).toEqual(wordsToSpeech([{ start: 1.6, end: 1.9, type: "word" }, { start: 2, end: 2.4, type: "word" }]));
    expect(await speechOf(dir, "fala", info)).toEqual([[1.6, 2.4]]);
  });
});

describe("ducking in the render and the editor", () => {
  let dir: string;
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  const api = async <T,>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
    const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, json: (text ? JSON.parse(text) : undefined) as T };
  };
  const snap = async () => (await api<ProjectSnapshot>("GET", "/api/project")).json;

  /** Mean level (dB) of a part of a file's sound. */
  function meanDb(file: string, from: number, len: number): Promise<number> {
    return new Promise((resolve) => {
      const p = spawn(ffmpegPath(), ["-hide_banner", "-nostdin", "-ss", String(from), "-t", String(len), "-i", file, "-af", "volumedetect", "-f", "null", "-"]);
      let err = "";
      p.stderr.on("data", (d: Buffer) => (err += d.toString()));
      p.on("close", () => resolve(Number(/mean_volume: (-?[\d.]+) dB/.exec(err)?.[1] ?? NaN)));
    });
  }

  beforeAll(async () => {
    dir = await freshDir("ducking");
    const media = path.join(dir, "proj", "media");
    await mkdir(media, { recursive: true });
    // Speech from 2 s to about 5 s, in a 9 s video; and 9 s of "music".
    await runFfmpeg([
      "-f", "lavfi", "-i", "color=c=0x224466:s=320x180:r=30:d=9",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=2",
      "-f", "lavfi", "-i", "flite=text='hello everybody, this is a short test of the music ducking':voice=slt",
      "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=9",
      "-filter_complex", "[2]aresample=48000[s];[1][s][3]concat=n=3:v=0:a=1,atrim=duration=9[a]",
      "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-t", "9",
      path.join(media, "fala.mp4"),
    ]);
    await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=9", "-c:a", "aac", path.join(media, "musica.m4a")]);
    const file = path.join(dir, "proj", "duck.chris");
    await writeFile(
      file,
      JSON.stringify({
        format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
        assets: [
          { id: "fala", type: "video", path: "media/fala.mp4" },
          { id: "musica", type: "audio", path: "media/musica.m4a" },
        ],
        tracks: [{ id: "a1" }, { id: "v1" }],
        clips: [
          { id: "m", asset: "musica", track: "a1", start: 0, in: 0, out: 9, audio: { duck: {} } },
          // The speech itself almost silent: the render's sound is the music.
          { id: "f", asset: "fala", track: "v1", start: 0, in: 0, out: 9, audio: { volume: 0.001 } },
        ],
      }),
    );
    srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false });
  });

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  it("the server finds the speech in the background and puts it in the snapshot", async () => {
    await expect.poll(async () => (await snap()).speech?.fala?.length ?? 0, { timeout: 20000 }).toBeGreaterThan(0);
    const s = (await snap()).speech!.fala!;
    expect(s[0]![0]).toBeGreaterThan(1.8);
    expect(s[0]![0]).toBeLessThan(2.3);
    expect((await snap()).speechPending).toBeUndefined();
  });

  it("the render lowers the music under the speech and not in the pauses", async () => {
    const out = path.join(dir, "out", "duck.mp4");
    const r = await api<JobSummary>("POST", "/api/render", { output: out });
    let job = r.json;
    for (let i = 0; i < 600 && job.status !== "done" && job.status !== "error"; i++) {
      await new Promise((res) => setTimeout(res, 100));
      job = (await api<JobSummary>("GET", `/api/jobs/${r.json.id}`)).json;
    }
    expect(job.error ?? "").toBe("");
    const s = (await snap()).speech!.fala!;
    const before = await meanDb(out, 0.2, 1);
    const during = await meanDb(out, s[0]![0] + 0.3, 0.8);
    expect(before - during).toBeGreaterThan(10.5);
    expect(before - during).toBeLessThan(13.5);
    const end = s.at(-1)![1];
    if (end + 1.2 < 8.5) expect(Math.abs((await meanDb(out, end + 1.2, 0.5)) - before)).toBeLessThan(1);
  });

  it("the plan of a render with no speech data keeps the music untouched", () => {
    const sources = new Map<string, SourceInfo>([
      ["fala", { kind: "video", duration: 9, width: 320, height: 180, hasAudio: true }],
      ["musica", { kind: "audio", duration: 9, width: 0, height: 0, hasAudio: true }],
    ]);
    const p = parseProject({
      assets: [
        { id: "fala", type: "video", path: "f.mp4" },
        { id: "musica", type: "audio", path: "m.m4a" },
      ],
      tracks: [{ id: "a1" }, { id: "v1" }],
      clips: [
        { id: "m", asset: "musica", track: "a1", start: 0, in: 0, out: 9, audio: { duck: {} } },
        { id: "f", asset: "fala", track: "v1", start: 0, in: 0, out: 9 },
      ],
    });
    const tl = resolveTimeline(p, sources);
    expect(buildRenderPlan(p, tl, { inputFor: () => "x", output: "o.mp4" }).filterGraph).not.toContain("max(");
    const g = buildRenderPlan(p, tl, { inputFor: () => "x", output: "o.mp4", speech: (id) => (id === "fala" ? [[2, 3]] : undefined) }).filterGraph;
    expect(g).toContain("clip(min(");
  });

  it("the editor: preview volume and gain line follow the curve; lock as keyframes and restore automatic", async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0);
    const s = (await snap()).speech!.fala!;
    const mid = s[0]![0] + 0.5;

    const volumeAtTime = async (tt: number) => {
      await page.evaluate((x) => window.chrisCut.seek(x), tt);
      return page.evaluate(() => {
        const el = [...document.querySelectorAll("video")].find((v) => decodeURIComponent(v.src).includes("musica"));
        return el ? el.volume : -1;
      });
    };
    await expect.poll(() => volumeAtTime(0.5)).toBeCloseTo(1, 3);
    await expect.poll(() => volumeAtTime(mid)).toBeCloseTo(floor, 3);
    expect(await page.locator(".tl-gain.duck").count()).toBe(1);

    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "m" }));
    const insp = page.locator("#inspector");
    expect(await insp.locator('[data-act="duck-toggle"]').isChecked()).toBe(true);
    const n = s.length;
    expect(await insp.locator(".duck-state").getAttribute("data-tip")).toBe(tn("ducking.found", n));
    // The timeline shades each stretch where the music goes down.
    expect(await page.locator(".tl-duck-zone").count()).toBe(n);

    await insp.locator('[data-act="duck-lock"]').click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "m")!.audio.duck)).toEqual({ locked: true });
    const keys = await page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "m")!.keyframes?.volume ?? []);
    expect(keys.length).toBeGreaterThan(3);
    expect(valueAt(keys, mid)).toBeCloseTo(floor, 3);
    // Locked: the keyframes play, not the rule (same level).
    await expect.poll(() => volumeAtTime(mid)).toBeCloseTo(floor, 3);
    expect(await page.locator(".tl-gain.duck").count()).toBe(0);
    expect(await page.locator(".tl-duck-zone").count()).toBe(0);

    await insp.locator('[data-act="duck-restore"]').click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "m")!.audio.duck)).toEqual({});
    expect(await page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "m")!.keyframes)).toBeUndefined();

    // Moving the speech moves the curve.
    await page.evaluate(() => {
      const st = window.chrisCut.store;
      const p = structuredClone(st.project);
      p.clips.find((c) => c.id === "f")!.start = 2;
      p.clips.find((c) => c.id === "f")!.out = 7;
      st.apply(p);
    });
    await expect.poll(() => volumeAtTime(mid)).toBeCloseTo(1, 2);
    await expect.poll(() => volumeAtTime(mid + 2)).toBeCloseTo(floor, 3);

    // Off.
    await insp.locator('[data-act="duck-toggle"]').uncheck();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips.find((c) => c.id === "m")!.audio.duck)).toBeUndefined();
    await expect.poll(() => volumeAtTime(mid + 2)).toBeCloseTo(1, 3);
    expect(await insp.locator(".duck-state").count()).toBe(0);
    expect(t("ducking.title")).toBeTruthy();
    expect(errors).toEqual([]);
  });
});
