/**
 * The project's cache (src/server/cache-usage.ts): sizes by kind on a
 * fabricated `.chris-cache`, cleaning only what is named (what cost money or
 * long work stays unless named, what a job is writing is left alone, the
 * conversations are never touched), and, on a real server, the proxies coming
 * back after they were cleaned.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { folderName } from "../src/core/folder-names.js";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import type { MediaInfo } from "../src/core/probe.js";
import { voiceTagFor } from "../src/core/voice.js";
import { ProjectSchema } from "../src/schema/project.js";
import { CACHE_KINDS, CacheError, cacheUsage, cleanCache, type CacheHost } from "../src/server/cache-usage.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { CacheCleanResult, CacheUsage } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

let root: string;
beforeAll(async () => {
  root = await freshDir("cache-usage");
});

/** Writes `bytes` bytes at `<dir>/.chris-cache/<rel>`. */
async function put(dir: string, rel: string, bytes: number): Promise<string> {
  const f = path.join(dir, ".chris-cache", ...rel.split("/"));
  await mkdir(path.dirname(f), { recursive: true });
  await writeFile(f, Buffer.alloc(bytes, 1));
  return f;
}

const INFO = { path: "/somewhere/talk.mp4", size: 1234, mtimeMs: 5678, kind: "video", duration: 10, hasAudio: true } as unknown as MediaInfo;
const PAID_TAG = voiceTagFor(INFO, { engine: "elevenlabs" });
const LOCAL_TAG = voiceTagFor(INFO, { engine: "local" });

/** A project folder with a little of everything in its cache. */
async function fabricate(name: string): Promise<string> {
  const dir = path.join(root, name);
  await put(dir, "proxies/a-0123.mp4", 4000);
  await put(dir, "proxies/b-4567.mp4", 1000);
  await put(dir, "hyperframes/title-abc.webm", 700);
  // The transcripts folder is named in the app's language: one made in Portuguese is the same kind.
  await put(dir, "transcricoes/talk.json", 900);
  await put(dir, "speech/abcd.json", 50);
  await put(dir, `voice/${LOCAL_TAG}_0_4000.flac`, 300);
  await put(dir, `voice/${PAID_TAG}_0_4000.flac`, 600);
  await put(dir, "cutout/ffff_0_2000.mkv", 2000);
  await put(dir, "cutout/ffff_0_2000.webm", 500);
  await put(dir, "reframe/eeee_0_3000.json", 80);
  await put(dir, "tts/1a2b.mp3", 450);
  await put(dir, "tts/1a2b.json", 50);
  await put(dir, "waveforms/9999.json", 40);
  await put(dir, "envelope/7777.json", 25);
  await put(dir, "legendas/k1/frames/0001.png", 120);
  // What a render that broke and an old screenshot left behind…
  const old = new Date(Date.now() - 3_600_000);
  await put(dir, "render-1700000000-1-abcd/part.mp4", 800);
  await utimes(path.join(dir, ".chris-cache", "render-1700000000-1-abcd"), old, old);
  await utimes(await put(dir, "chat-frame-1700000000-abcd.png", 30), old, old);
  // …and a frame the assistant is looking at right now (rendered outside the job queue): in use.
  await put(dir, "render-1800000000-1-ffff/graph.txt", 77);
  // A folder this version does not know (another feature's, a newer app's).
  await put(dir, "future-thing/talk.json", 222);
  // The beats of a song, the visual logs, the footage index and the auto edit checkpoint.
  await put(dir, "beats/song.json", 60);
  await put(dir, `${folderName("visualLog")}/abcd/log.json`, 333);
  await put(dir, `${folderName("footageIndex")}/abcd.ccfi`, 444);
  await put(dir, `${folderName("meaningIndex")}/abcd.ccmi`, 55);
  await put(dir, `${folderName("screenText")}/abcd.json`, 66);
  await put(dir, `${folderName("autoEdit")}/p.chris/run.json`, 111);
  // The animations as they were before the assistant changed them (Ctrl+Z).
  await put(dir, "animation-versions/versions.json", 90);
  // Not cache: the conversations with the assistant.
  await put(dir, "chats/c1.json", 5000);
  await put(dir, "chat.json", 100);
  return dir;
}

function hostFor(dir: string, o: { active?: string[]; cleaned?: string[][] } = {}): CacheHost {
  const project = ProjectSchema.parse({
    assets: [{ id: "talk", type: "video", path: INFO.path }],
    tracks: [{ id: "v1" }],
    clips: [{ id: "c", asset: "talk", track: "v1", start: 0, in: 0, out: 3, audio: { voice: { engine: "elevenlabs" } } }],
  });
  return {
    dir: () => dir,
    project: () => project,
    media: () => new Map([["talk", INFO]]),
    active: () => o.active ?? [],
    cleaned: (kinds) => void o.cleaned?.push(kinds),
  };
}

const sizes = (u: CacheUsage) => Object.fromEntries(u.kinds.map((k) => [k.id, k.bytes]));

describe("project cache: sizes by kind", () => {
  it("counts every kind, the unknown as other, and never the conversations", async () => {
    const dir = await fabricate("sizes");
    const u = await cacheUsage(hostFor(dir));
    expect(u.dir).toBe(path.join(dir, ".chris-cache"));
    expect(u.kinds.map((k) => k.id)).toEqual(CACHE_KINDS.map((k) => k.id));
    expect(sizes(u)).toEqual({
      proxies: 5000,
      animations: 700,
      transcripts: 900,
      speech: 50,
      voice: 300,
      voiceIsolator: 600,
      cutout: 2500,
      reversed: 0,
      reframe: 80,
      tts: 500,
      sounds: 0,
      waveforms: 40,
      envelope: 25,
      beats: 60,
      loudness: 0,
      visualLog: 333,
      footageIndex: 444,
      meaningIndex: 55,
      screenText: 66,
      autoEdit: 111,
      animationVersions: 90,
      captions: 120,
      temp: 830,
      other: 222,
    });
    expect(u.bytes).toBe(Object.values(sizes(u)).reduce((a, b) => a + b, 0));
    expect(u.kinds.find((k) => k.id === "proxies")).toMatchObject({ files: 2 });
    // What cost money or long work is marked, and only that.
    expect(u.kinds.filter((k) => k.costly).map((k) => k.id)).toEqual(["transcripts", "voiceIsolator", "tts", "sounds", "visualLog", "footageIndex", "screenText", "autoEdit", "other"]);
    expect(u.kinds.some((k) => k.busy)).toBe(false);
  });

  it("a project without a cache folder is all zeros", async () => {
    const dir = path.join(root, "none");
    await mkdir(dir, { recursive: true });
    const u = await cacheUsage(hostFor(dir));
    expect(u.bytes).toBe(0);
    expect(u.kinds.every((k) => k.bytes === 0 && k.files === 0)).toBe(true);
  });

  it("marks what a running job or the background lane is writing", async () => {
    const dir = await fabricate("busy-marks");
    const u = await cacheUsage(hostFor(dir, { active: ["proxy", "transcribe"] }));
    expect(u.kinds.filter((k) => k.busy).map((k) => k.id)).toEqual(["proxies", "animations", "transcripts"]);
  });
});

describe("project cache: cleaning", () => {
  it("cleans only the kinds named", async () => {
    const dir = await fabricate("named");
    const cleaned: string[][] = [];
    const r = await cleanCache(hostFor(dir, { cleaned }), { kinds: ["proxies", "waveforms"] });
    expect(r.cleaned).toEqual([
      { id: "proxies", bytes: 5000 },
      { id: "waveforms", bytes: 40 },
    ]);
    expect(r.skipped).toEqual([]);
    expect(cleaned).toEqual([["proxies", "waveforms"]]);
    expect(sizes(r.usage)).toMatchObject({ proxies: 0, waveforms: 0, animations: 700, transcripts: 900, cutout: 2500, tts: 500, other: 222 });
    expect(existsSync(path.join(dir, ".chris-cache", "proxies"))).toBe(false);
    expect(existsSync(path.join(dir, ".chris-cache", "cutout", "ffff_0_2000.mkv"))).toBe(true);
  });

  it("“everything” leaves what cost money or long work, and the conversations", async () => {
    const dir = await fabricate("all");
    const r = await cleanCache(hostFor(dir), { all: true });
    expect(r.cleaned.map((c) => c.id)).toEqual(["proxies", "animations", "speech", "voice", "cutout", "reframe", "waveforms", "envelope", "beats", "meaningIndex", "animationVersions", "captions", "temp"]);
    expect(sizes(r.usage)).toEqual({ proxies: 0, animations: 0, transcripts: 900, speech: 0, voice: 0, voiceIsolator: 600, cutout: 0, reversed: 0, reframe: 0, tts: 500, sounds: 0, waveforms: 0, envelope: 0, beats: 0, loudness: 0, visualLog: 333, footageIndex: 444, meaningIndex: 0, screenText: 66, autoEdit: 111, animationVersions: 0, captions: 0, temp: 0, other: 222 });
    const cache = path.join(dir, ".chris-cache");
    // The isolator's file stays in the voice folder; the local one beside it is gone.
    expect(await readdir(path.join(cache, "voice"))).toEqual([`${PAID_TAG}_0_4000.flac`]);
    expect(existsSync(path.join(cache, "transcricoes", "talk.json"))).toBe(true);
    expect(existsSync(path.join(cache, "tts", "1a2b.mp3"))).toBe(true);
    expect(existsSync(path.join(cache, "future-thing", "talk.json"))).toBe(true);
    // What the assistant described, the search index and the auto edit's restore point stay too.
    expect(existsSync(path.join(cache, folderName("visualLog"), "abcd", "log.json"))).toBe(true);
    expect(existsSync(path.join(cache, folderName("footageIndex"), "abcd.ccfi"))).toBe(true);
    expect(existsSync(path.join(cache, folderName("autoEdit"), "p.chris", "run.json"))).toBe(true);
    expect(existsSync(path.join(cache, "chats", "c1.json"))).toBe(true);
    expect(existsSync(path.join(cache, "chat.json"))).toBe(true);
    // The old temporary files went; the one made a moment ago was neither counted nor touched.
    expect(existsSync(path.join(cache, "render-1700000000-1-abcd"))).toBe(false);
    expect(existsSync(path.join(cache, "chat-frame-1700000000-abcd.png"))).toBe(false);
    expect(existsSync(path.join(cache, "render-1800000000-1-ffff", "graph.txt"))).toBe(true);
  });

  it("a costly kind goes when it is named", async () => {
    const dir = await fabricate("costly");
    const r = await cleanCache(hostFor(dir), { kinds: ["transcripts", "voiceIsolator", "tts", "other"] });
    expect(r.cleaned).toEqual([
      { id: "transcripts", bytes: 900 },
      { id: "voiceIsolator", bytes: 600 },
      { id: "tts", bytes: 500 },
      { id: "other", bytes: 222 },
    ]);
    const cache = path.join(dir, ".chris-cache");
    expect(await readdir(path.join(cache, "voice"))).toEqual([`${LOCAL_TAG}_0_4000.flac`]);
    expect(existsSync(path.join(cache, "transcricoes"))).toBe(false);
    expect(existsSync(path.join(cache, "future-thing"))).toBe(false);
    // "other" is only what no kind names: the visual logs are their own kind, and stay.
    expect(existsSync(path.join(cache, folderName("visualLog"), "abcd", "log.json"))).toBe(true);
    // Even named "other" never reaches the conversations.
    expect(existsSync(path.join(cache, "chats", "c1.json"))).toBe(true);
    expect(existsSync(path.join(cache, "chat.json"))).toBe(true);
    expect(sizes(r.usage).proxies).toBe(5000);
  });

  it("the visual logs, the footage index and the auto edit's restore point go when named; a running auto edit keeps its own", async () => {
    const dir = await fabricate("new-kinds");
    const cleaned: string[][] = [];
    const busy = await cleanCache(hostFor(dir, { active: ["auto-edit"], cleaned }), { kinds: ["visualLog", "footageIndex", "autoEdit", "beats"] });
    expect(busy.cleaned.map((c) => c.id)).toEqual(["beats", "visualLog", "footageIndex"]);
    expect(busy.skipped).toEqual([{ id: "autoEdit", reason: "busy" }]);
    expect(cleaned).toEqual([["beats", "visualLog", "footageIndex"]]);
    const cache = path.join(dir, ".chris-cache");
    expect(existsSync(path.join(cache, folderName("autoEdit"), "p.chris", "run.json"))).toBe(true);
    const r = await cleanCache(hostFor(dir, { cleaned }), { kinds: ["autoEdit"] });
    expect(r.cleaned).toEqual([{ id: "autoEdit", bytes: 111 }]);
    expect(existsSync(path.join(cache, folderName("autoEdit")))).toBe(false);
  });

  it("leaves alone what a job is writing, and says so", async () => {
    const dir = await fabricate("busy");
    const cleaned: string[][] = [];
    const r = await cleanCache(hostFor(dir, { active: ["proxy"], cleaned }), { kinds: ["proxies", "cutout"] });
    expect(r.skipped).toEqual([{ id: "proxies", reason: "busy" }]);
    expect(r.cleaned).toEqual([{ id: "cutout", bytes: 2500 }]);
    expect(cleaned).toEqual([["cutout"]]);
    expect(sizes(r.usage)).toMatchObject({ proxies: 5000, cutout: 0 });
    expect(r.usage.kinds.find((k) => k.id === "proxies")?.busy).toBe(true);
  });

  it("refuses a kind it does not know, and tells nobody when nothing went", async () => {
    const dir = await fabricate("unknown");
    const cleaned: string[][] = [];
    await expect(cleanCache(hostFor(dir, { cleaned }), { kinds: ["proxies", "everything"] })).rejects.toBeInstanceOf(CacheError);
    expect(sizes(await cacheUsage(hostFor(dir))).proxies).toBe(5000);
    const empty = path.join(root, "nothing");
    await mkdir(empty, { recursive: true });
    expect((await cleanCache(hostFor(empty, { cleaned }), { all: true })).cleaned).toEqual([]);
    expect(cleaned).toEqual([]);
  });
});

describe("project cache: on the server", () => {
  let srv: RunningServer;
  let dir: string;
  const api = (p: string, init?: RequestInit) => fetch(srv.url + p, init);
  const post = (p: string, body: unknown) => api(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const usage = async () => (await (await api("/api/cache")).json()) as CacheUsage;
  const proxyReady = async () => ((await (await api("/api/project")).json()) as { media: Record<string, { proxyReady: boolean }> }).media.v?.proxyReady;
  const proxyJobs = async () => ((await (await api("/api/jobs")).json()) as { type: string; status: string }[]).filter((j) => j.type === "proxy");

  beforeAll(async () => {
    dir = path.join(root, "server");
    await mkdir(path.join(dir, "media"), { recursive: true });
    await runFfmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x90:r=15:d=1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(dir, "media", "v.mp4")]);
    const file = path.join(dir, "cache.chris");
    await writeFile(file, JSON.stringify({ assets: [{ id: "v", type: "video", path: "media/v.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c", asset: "v", track: "v1", start: 0, in: 0, out: 1 }] }));
    srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, encoderProbe: async () => false });
  });
  afterAll(async () => srv?.close());

  it("lists the cache, cleans the proxies and makes them again", async () => {
    await expect.poll(proxyReady, { timeout: 60_000 }).toBe(true);
    await expect.poll(async () => (await proxyJobs()).every((j) => j.status === "done")).toBe(true);
    await put(dir, "transcripts/v.json", 640);
    await put(dir, "tts/x.mp3", 320);
    const before = await usage();
    expect(before.dir).toBe(path.join(dir, ".chris-cache"));
    const proxies = sizes(before).proxies;
    expect(proxies).toBeGreaterThan(0);
    expect(sizes(before)).toMatchObject({ transcripts: 640, tts: 320 });

    // Nothing named: refused. An unknown kind: refused, nothing cleaned.
    expect((await post("/api/cache/clean", {})).status).toBe(400);
    expect((await post("/api/cache/clean", { kinds: ["nope"] })).status).toBe(400);

    const r = (await (await post("/api/cache/clean", { all: true })).json()) as CacheCleanResult;
    expect(r.cleaned.find((c) => c.id === "proxies")?.bytes).toBe(proxies);
    // The costly kinds were not named: untouched.
    expect(sizes(r.usage)).toMatchObject({ transcripts: 640, tts: 320 });
    expect(existsSync(path.join(dir, ".chris-cache", "transcripts", "v.json"))).toBe(true);

    // The file has no proxy any more: the server queued it again by itself.
    await expect.poll(async () => (await proxyJobs()).length).toBeGreaterThanOrEqual(2);
    await expect.poll(proxyReady, { timeout: 60_000 }).toBe(true);
    await expect.poll(async () => sizes(await usage()).proxies).toBeGreaterThan(0);

    // Named: the transcripts go too.
    await expect.poll(async () => (await proxyJobs()).every((j) => j.status === "done")).toBe(true);
    const named = (await (await post("/api/cache/clean", { kinds: ["transcripts"] })).json()) as CacheCleanResult;
    expect(named.cleaned).toEqual([{ id: "transcripts", bytes: 640 }]);
    expect(sizes(named.usage)).toMatchObject({ transcripts: 0, tts: 320 });
  });
});
