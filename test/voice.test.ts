/**
 * "Improve voice": a cleaned copy of a clip's sound, made in the cache and
 * played by the render and the preview instead of the file's own sound. The
 * local engine is a FAKE deep-filter (test/fake-deep-filter.mjs: halves the
 * samples, −6 dB) and the online one a FAKE ElevenLabs API: never the real
 * DeepFilterNet nor ElevenLabs.
 *
 * The source sounds for 2.5 s and is silent after; the clip plays 1 s → 4 s
 * of it, so the render has sound until 1.5 s: the cleaned sound must line up.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chmod, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { runFfmpeg, ffmpegPath } from "../src/core/ffmpeg.js";
import { loadProject } from "../src/core/project-io.js";
import { voiceRange } from "../src/core/voice.js";
import { render } from "../src/render/render.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { JobSummary, ProjectSnapshot, VoiceStatus } from "../src/server/types.js";
import { freshDir, inspTab } from "./helpers.js";
import { t } from "../src/i18n/index.js";

const FAKE_DF = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-deep-filter.mjs");
const KEY = "el-voice-key-3333dddd";

let dir: string;
let projFile: string;
let srv: RunningServer;
let settings: UserSettings;
let log: string;
const isolations: { key: string; field: string; bytes: number }[] = [];

/** FAKE ElevenLabs: the Voice Isolator answers the uploaded sound unchanged. */
async function fakeEleven(url: string, init: { method?: string; headers?: Record<string, string>; body?: Uint8Array } = {}): Promise<Response> {
  const key = init.headers?.["xi-api-key"] ?? "";
  if (key !== KEY) return new Response(JSON.stringify({ detail: { status: "invalid_api_key", message: "Invalid API key" } }), { status: 401 });
  if (url.endsWith("/v1/audio-isolation") && init.method === "POST") {
    const body = Buffer.from(init.body!);
    const head = body.indexOf("\r\n\r\n");
    const field = /name="([^"]+)"; filename=/.exec(body.subarray(0, head).toString("latin1"))?.[1] ?? "";
    const end = body.lastIndexOf(Buffer.from("\r\n--"));
    const file = body.subarray(head + 4, end);
    isolations.push({ key, field, bytes: file.length });
    return new Response(file, { status: 200, headers: { "content-type": "audio/flac" } });
  }
  return new Response("{}", { status: 404 });
}

const api = async <T,>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, json: (text ? JSON.parse(text) : undefined) as T };
};
const snap = async () => (await api<ProjectSnapshot>("GET", "/api/project")).json;

async function setVoice(voice: unknown): Promise<void> {
  const s = await snap();
  const p = structuredClone(s.project);
  p.clips[0]!.audio.voice = voice as never;
  if (!voice) delete p.clips[0]!.audio.voice;
  const r = await api("PUT", "/api/project", p);
  expect(r.status).toBe(200);
}

async function voiceState(until: (v: VoiceStatus | undefined) => boolean): Promise<VoiceStatus | undefined> {
  for (let i = 0; i < 400; i++) {
    const v = (await snap()).voice?.c1;
    if (until(v)) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`voice state did not settle: ${JSON.stringify((await snap()).voice)}`);
}

async function waitJob(id: string): Promise<JobSummary> {
  for (let i = 0; i < 1200; i++) {
    const j = (await api<JobSummary>("GET", `/api/jobs/${id}`)).json;
    if (j.status === "done" || j.status === "error" || j.status === "canceled") return j;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("job did not finish");
}

/** ffmpeg's messages for these arguments (it reports its measurements there). */
function ffReport(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath(), ["-hide_banner", "-nostdin", ...args, "-f", "null", "-"]);
    let err = "";
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("close", () => resolve(err));
  });
}

/** Mean level (dB) of the first `secs` seconds of a file's sound, and where its first silence starts. */
async function level(file: string, secs = 1.2): Promise<{ mean: number; silenceAt: number }> {
  const mean = await ffReport(["-t", String(secs), "-i", file, "-af", "volumedetect"]);
  const silence = await ffReport(["-i", file, "-af", "silencedetect=n=-50dB:d=0.3"]);
  return { mean: Number(/mean_volume: (-?[\d.]+) dB/.exec(mean)?.[1] ?? NaN), silenceAt: Number(/silence_start: (-?[\d.]+)/.exec(silence)?.[1] ?? NaN) };
}

async function renderNow(name: string): Promise<string> {
  const out = path.join(dir, "out", `${name}.mp4`);
  // (Without the standard volume: these tests measure what the cleaner did to the level.)
  const r = await api<JobSummary>("POST", "/api/render", { output: out, loudness: false });
  const job = await waitJob(r.json.id);
  expect(job.error ?? "").toBe("");
  expect(job.status).toBe("done");
  return out;
}

const fakeLog = async () =>
  (await readFile(log, "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as string[]);

beforeAll(async () => {
  dir = await freshDir("voice");
  await chmod(FAKE_DF, 0o755);
  log = path.join(dir, "fake-df.log");
  process.env.CHRIS_DEEPFILTER = FAKE_DF;
  process.env.FAKE_DF_LOG = log;
  const media = path.join(dir, "proj", "media");
  await mkdir(media, { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x336699:s=320x180:r=30:d=6",
    "-f", "lavfi", "-i", "aevalsrc='if(lt(t,2.5),0.5*sin(2*PI*440*t),0)':s=48000:d=6",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-shortest",
    path.join(media, "fala.mp4"),
  ]);
  projFile = path.join(dir, "proj", "voz.chris");
  await writeFile(
    projFile,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [{ id: "fala", type: "video", path: "media/fala.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 1, out: 4 }],
    }),
  );
  settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: projFile, port: 0, log: false, settings, renderHyperframes: false, encoderProbe: async () => false, elevenLabsFetch: fakeEleven as never });
});

afterAll(async () => {
  await srv?.close();
  delete process.env.CHRIS_DEEPFILTER;
  delete process.env.FAKE_DF_LOG;
});

let original: { mean: number; silenceAt: number };

describe("improve voice", () => {
  it("the range around a clip: whole seconds with one to spare, inside the file", () => {
    expect(voiceRange(1, 3, 6)).toEqual({ start: 0, end: 5 });
    expect(voiceRange(2.4, 1.2, 4.5)).toEqual({ start: 1, end: 4.5 });
    expect(voiceRange(0, 2, 0)).toEqual({ start: 0, end: 3 });
  });

  it("without it the render plays the original sound, and the snapshot has no voice", async () => {
    expect((await snap()).voice).toBeUndefined();
    original = await level(await renderNow("original"));
    expect(original.mean).toBeGreaterThan(-20);
    expect(original.silenceAt).toBeGreaterThan(1.4);
    expect(original.silenceAt).toBeLessThan(1.6);
  });

  it("local: cleans the part around the clip once, serves it, and the render plays it in step", async () => {
    await setVoice({ engine: "local" });
    const v = await voiceState((x) => x?.state === "ready" || x?.state === "error");
    expect(v).toMatchObject({ state: "ready", start: 0 });
    const calls = await fakeLog();
    expect(calls).toHaveLength(1);
    // Delay compensated, medium strength.
    expect(calls[0]!.slice(0, 3)).toEqual(["-D", "-a", "24"]);
    const url = (v as { url: string }).url;
    const r = await fetch(srv.url + url);
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).subarray(0, 4).toString("latin1")).toBe("fLaC");
    expect((await fetch(srv.url + "/voice/..%2Fvoz.chris")).status).toBe(404);

    const cleaned = await level(await renderNow("local"));
    // The fake engine halves the samples: −6 dB, and the silence still starts where it did.
    expect(cleaned.mean - original.mean).toBeGreaterThan(-6.8);
    expect(cleaned.mean - original.mean).toBeLessThan(-5.2);
    expect(Math.abs(cleaned.silenceAt - original.silenceAt)).toBeLessThan(0.06);
    // The render reused the cached file.
    expect(await fakeLog()).toHaveLength(1);
  });

  it("a small trim inside the cleaned part reuses it; the command-line render uses the cache too", async () => {
    const s = await snap();
    const p = structuredClone(s.project);
    p.clips[0]!.in = 1.2;
    await api("PUT", "/api/project", p);
    expect(await voiceState((x) => x?.state === "ready")).toMatchObject({ state: "ready", start: 0 });
    expect(await fakeLog()).toHaveLength(1);
    const out = path.join(dir, "out", "cli.mp4");
    await render(await loadProject(projFile), { output: out });
    expect(await fakeLog()).toHaveLength(1);
    const lv = await level(out);
    expect(lv.mean - original.mean).toBeLessThan(-5.2);
    p.clips[0]!.in = 1;
    await api("PUT", "/api/project", p);
  });

  it("a new strength makes a new file; the old one is cleaned up", async () => {
    await setVoice({ engine: "local", strength: "strong" });
    await expect.poll(async () => (await fakeLog()).length, { timeout: 20000 }).toBe(2);
    expect((await fakeLog())[1]!.slice(0, 3)).toEqual(["-D", "-a", "100"]);
    await voiceState((x) => x?.state === "ready");
    await expect.poll(async () => (await readdir(path.join(dir, "proj", ".chris-cache", "voice"))).filter((n) => n.endsWith(".flac")).length).toBe(1);
  });

  it("restore original audio: the clip plays its own sound again", async () => {
    await setVoice(undefined);
    expect((await snap()).voice).toBeUndefined();
    expect((await snap()).project.clips[0]!.audio.voice).toBeUndefined();
    const back = await level(await renderNow("restored"));
    expect(Math.abs(back.mean - original.mean)).toBeLessThan(0.5);
  });

  it("a missing local engine is a clear error on the clip, kept until a retry", async () => {
    process.env.CHRIS_DEEPFILTER = path.join(dir, "no-such-deep-filter");
    await setVoice({ engine: "local", strength: "light" });
    const v = await voiceState((x) => x?.state === "error");
    expect(v).toEqual({ state: "error", error: t("voice.noEngine"), engine: "local" });
    process.env.CHRIS_DEEPFILTER = FAKE_DF;
    // Not tried again by itself.
    await api("PUT", "/api/project", (await snap()).project);
    expect((await snap()).voice?.c1?.state).toBe("error");
    expect((await api("POST", "/api/voice/c1/retry")).status).toBe(200);
    expect(await voiceState((x) => x?.state === "ready")).toMatchObject({ state: "ready" });
    expect((await fakeLog()).at(-1)!.slice(0, 3)).toEqual(["-D", "-a", "12"]);
    expect((await api("POST", "/api/voice/nope/retry")).status).toBe(404);
  });

  it("online without an ElevenLabs key: the clip says how to add one; with a key, the Voice Isolator cleans it", async () => {
    await setVoice({ engine: "elevenlabs" });
    const v = await voiceState((x) => x?.state === "error");
    expect(v).toMatchObject({ state: "error", engine: "elevenlabs" });
    expect((v as { error: string }).error).toBe(t("eleven.noKey"));
    expect(isolations).toEqual([]);

    await settings.addElevenLabsKey(KEY);
    expect((await api("POST", "/api/voice/c1/retry")).status).toBe(200);
    expect(await voiceState((x) => x?.state === "ready")).toMatchObject({ state: "ready", start: 0 });
    expect(isolations).toHaveLength(1);
    expect(isolations[0]).toMatchObject({ key: KEY, field: "audio" });
    expect(isolations[0]!.bytes).toBeGreaterThan(1000);
    // The fake isolator answers the sound unchanged: the original level.
    const lv = await level(await renderNow("online"));
    expect(Math.abs(lv.mean - original.mean)).toBeLessThan(0.5);
    expect(Math.abs(lv.silenceAt - original.silenceAt)).toBeLessThan(0.06);
  });
});

describe("improve voice in the editor", () => {
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    await setVoice(undefined);
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  });
  afterAll(async () => {
    await browser?.close();
  });

  it("Improve voice opens the choice; Local cleans it; the preview mutes the video and plays the cleaned file; Restore goes back", async () => {
    await page.evaluate(() => window.chrisCut.store.select({ kind: "clip", id: "c1" }));
    await inspTab(page, "audio");
    const insp = page.locator("#inspector");
    await insp.locator('[data-act="voice-open"]').click();
    await insp.locator(".voice-card").first().waitFor();
    expect(await insp.locator(".voice-card").count()).toBe(2);
    expect(await insp.locator('.voice-card[data-engine="elevenlabs"]').textContent()).toContain(t("inspector.voiceOnline"));
    await insp.locator('.voice-card[data-engine="local"]').click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips[0]!.audio.voice?.engine)).toBe("local");
    await expect.poll(() => insp.locator(".voice-state").getAttribute("data-state"), { timeout: 20000 }).toBe("ready");
    expect(await insp.locator(".voice-state").getAttribute("data-tip")).toBe(t("inspector.voiceReady"));

    await page.evaluate(() => window.chrisCut.seek(0.5));
    await expect
      .poll(() => page.evaluate(() => (window.chrisCut.engine as unknown as { sounds: { keys: string[] } }).sounds.keys))
      .toEqual(["c1#voice"]);
    const media = await page.evaluate(() => ({
      videoMuted: [...document.querySelectorAll("video")].filter((v) => !v.src.includes("/voice/")).every((v) => v.muted),
      audio: [...document.querySelectorAll("audio")].map((a) => new URL(a.src).pathname),
      time: [...document.querySelectorAll("audio")][0]?.currentTime ?? -1,
    }));
    expect(media.videoMuted).toBe(true);
    expect(media.audio).toHaveLength(1);
    expect(media.audio[0]).toMatch(/^\/voice\/[0-9a-f]+_0_5000\.flac$/);
    // 0.5 s on the timeline = 1.5 s of the source = 1.5 s into the cleaned file (it starts at 0).
    await expect.poll(() => page.evaluate(() => document.querySelector("audio")!.currentTime)).toBeCloseTo(1.5, 1);

    await insp.locator('[data-act="voice-restore"]').click();
    await expect.poll(() => page.evaluate(() => window.chrisCut.store.project.clips[0]!.audio.voice)).toBeUndefined();
    await expect.poll(() => page.evaluate(() => (window.chrisCut.engine as unknown as { sounds: { keys: string[] } }).sounds.keys)).toEqual([]);
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll("video")].some((v) => !v.muted))).toBe(true);
    expect(await insp.locator('[data-act="voice-open"]').count()).toBe(1);
    expect(errors).toEqual([]);
  });
});
