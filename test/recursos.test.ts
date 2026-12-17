/**
 * Recursos (reusable media folder) and the music catalogs: search, preview
 * streaming, on-demand download, placement on the timeline, credits, and the
 * chat tools. The catalogs are faked (no network).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { ffmpegPath, run } from "../src/core/ffmpeg.js";
import { placeMusic, placeRecurso } from "../src/core/place-recurso.js";
import { applyPreset, PRESET_KEYS, presetFromClip, resolvePreset, ResourcePresetSchema, STARTER_PRESETS, type ResourcePreset } from "../src/core/resource-preset.js";
import { ClipSchema, parseProject, type Clip, type Project } from "../src/schema/project.js";
import { ProbeCache } from "../src/core/probe.js";
import { Recursos } from "../src/server/recursos.js";
import { detectChroma } from "../src/server/recurso-detect.js";
import { MusicCatalog } from "../src/server/catalog.js";
import { fakeAgent } from "./fake-agent.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ProjectSnapshot } from "../src/server/types.js";
import { freshDir } from "./helpers.js";
import { setLocale, t } from "../src/i18n/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");

const PIECES = [
  { title: "Sunny Walk", filename: "Sunny Walk.mp3", length: "00:02:10", instruments: "Ukulele, Glockenspiel", genre: "16", bpm: "120", description: "A happy little tune.", feel: "Bright, Uplifting", uploaded: "2024-01-02", filmmusicURL: null },
  { title: "Dark Hall", filename: "Dark Hall.mp3", length: "00:04:05", instruments: "Piano", genre: "10", bpm: null, description: "Creepy.", feel: "Dark, Eerie", uploaded: "2020-05-01", filmmusicURL: null },
  { title: "Tiny Sting", filename: "Tiny Sting.mp3", length: "00:00:08", instruments: "Brass", genre: "23", bpm: null, description: "Short.", feel: "Humorous", uploaded: "2022-03-01", filmmusicURL: null },
  { title: "Corporate Rise", filename: "Corporate Rise.mp3", length: "00:01:40", instruments: "Piano, Strings", genre: "5", bpm: "100", description: "Motivational corporate piano.", feel: "Uplifting, Driving", uploaded: "2025-07-07", filmmusicURL: "https://example.org/corporate-rise" },
];
const OV = {
  result_count: 1,
  page_count: 1,
  results: [
    {
      id: "11111111-2222-3333-4444-555555555555",
      title: "Calm Waves",
      url: "https://storage.example/calm.mp3",
      creator: "Someone",
      license: "by-nc",
      license_version: "4.0",
      license_url: "https://creativecommons.org/licenses/by-nc/4.0/",
      attribution: '"Calm Waves" by Someone is licensed under CC BY-NC 4.0.',
      foreign_landing_url: "https://www.jamendo.com/track/1",
      genres: ["ambient"],
      tags: [{ name: "calm" }, { name: "speed_low" }],
      duration: 95000,
      filetype: "mp32",
    },
  ],
};

let mp3: Buffer;
const fetched: string[] = [];
let ovThrottle = false;

const fakeFetch = async (url: string, init: { headers?: Record<string, string> } = {}): Promise<Response> => {
  fetched.push(url);
  if (url.endsWith("pieces.json")) return Response.json(PIECES);
  if (url.startsWith("https://api.openverse.org/")) {
    if (ovThrottle) return Response.json({ detail: "Request was throttled. Expected available in 42 seconds." }, { status: 429 });
    return Response.json(OV);
  }
  if (url.includes("mp3-royaltyfree/") || url === "https://storage.example/calm.mp3") {
    const range = init.headers?.range;
    const m = range && /bytes=(\d+)-(\d*)/.exec(range);
    if (m) {
      const a = Number(m[1]);
      const b = m[2] ? Math.min(Number(m[2]), mp3.length - 1) : mp3.length - 1;
      return new Response(new Uint8Array(mp3.subarray(a, b + 1)), {
        status: 206,
        headers: { "content-type": "application/octet-stream", "content-range": `bytes ${a}-${b}/${mp3.length}`, "content-length": String(b - a + 1), "accept-ranges": "bytes" },
      });
    }
    return new Response(new Uint8Array(mp3), { headers: { "content-type": "application/octet-stream", "content-length": String(mp3.length), "accept-ranges": "bytes" } });
  }
  return new Response("not found", { status: 404 });
};

let dir: string;

beforeAll(async () => {
  dir = await freshDir("recursos");
  const tone = path.join(dir, "tone.mp3");
  await run(ffmpegPath(), ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:a", "libmp3lame", "-b:a", "64k", tone]);
  mp3 = await readFile(tone);
});

describe("music catalog", () => {
  it("searches Kevin MacLeod's index by words, mood, genre and length", async () => {
    const c = new MusicCatalog(path.join(dir, "cache1"), fakeFetch as never);
    let r = await c.search({ provider: "incompetech", q: "piano" });
    expect(r.tracks.map((tt) => tt.title)).toEqual(["Corporate Rise", "Dark Hall"]);
    r = await c.search({ provider: "incompetech", q: "bright" }); // mood label
    expect(r.tracks.map((tt2) => tt2.title)).toEqual(["Sunny Walk"]);
    r = await c.search({ provider: "incompetech", mood: "Uplifting", length: "medium" });
    expect(r.tracks.map((tt3) => tt3.title).sort()).toEqual(["Corporate Rise", "Sunny Walk"]);
    r = await c.search({ provider: "incompetech", genre: "23" });
    expect(r.tracks[0]).toMatchObject({ title: "Tiny Sting", duration: 8, genres: [t("music.g.stingers")], license: "CC BY 4.0", commercial: true });
    expect(r.tracks[0].credit).toContain('"Tiny Sting" Kevin MacLeod (incompetech.com)');
    expect(r.moods.find((m) => m.id === "Uplifting")).toMatchObject({ label: t("music.m.uplifting"), count: 2 });
    // The index is fetched once and cached on disk.
    const n = fetched.filter((u) => u.endsWith("pieces.json")).length;
    await new MusicCatalog(path.join(dir, "cache1"), fakeFetch as never).search({ provider: "incompetech" });
    expect(fetched.filter((u) => u.endsWith("pieces.json")).length).toBe(n);
  });

  it("searches Openverse and explains its rate limit", async () => {
    const c = new MusicCatalog(path.join(dir, "cache2"), fakeFetch as never);
    const r = await c.search({ provider: "openverse", q: "calm", commercial: true });
    expect(fetched.at(-1)).toContain("license_type=commercial");
    expect(r.tracks[0]).toMatchObject({ id: "openverse:11111111-2222-3333-4444-555555555555", title: "Calm Waves", duration: 95, license: "CC BY-NC 4.0", commercial: false, moods: ["calm"] });
    ovThrottle = true;
    await expect(c.search({ provider: "openverse", q: "other" })).rejects.toThrow(/42 s/);
    ovThrottle = false;
  });
});

describe("placing recursos", () => {
  const m = (kind: "video" | "image" | "audio", duration: number, width = 1920, height = 1080) => ({ kind, duration, width, height, fps: 30, hasAudio: true, hdr: false, proxyReady: true, url: "" });
  const base = (aspect: "9:16" | "16:9" = "9:16"): { p: Project; media: ProjectSnapshot["media"] } => {
    const p = parseProject({
      format: { aspect },
      assets: [
        { id: "v", type: "video", path: "v.mp4" },
        { id: "wipe", type: "video", path: "w.mp4", name: "wipe azul.mp4" },
        { id: "logo", type: "image", path: "l.png" },
        { id: "song", type: "audio", path: "s.mp3" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "a", asset: "v", track: "v1", start: 0, out: 4 },
        { id: "b", asset: "v", track: "v1", start: 4, in: 4, out: 10 },
      ],
      subtitles: { items: [{ start: 1, end: 2, text: "oi" }] },
    });
    return { p, media: { v: m("video", 20), wipe: m("video", 1), logo: m("image", 0, 400, 200), song: m("audio", 60, 0, 0) } };
  };

  it("a file goes at the playhead on a new track, with its preset", () => {
    const { p, media } = base();
    const preset = resolvePreset([{ chromaKey: { color: "blue" }, fit: "cover" }]);
    const r = placeRecurso(p, media, { assetId: "wipe", playhead: 4.6, preset, trackName: "Stings" });
    const c = r.project.clips.find((x) => x.id === r.clipId)!;
    expect(c.start).toBeCloseTo(4.6, 3);
    expect(c.chromaKey).toMatchObject({ enabled: true, color: "blue", similarity: 0.15 });
    expect(c.transform.fit).toBe("cover");
    expect(r.project.tracks.length).toBe(2);
    expect(r.project.tracks.at(-1)).toMatchObject({ id: c.track, name: "Stings" });
  });

  it("place: a corner and a width, in any frame", () => {
    const tall = base("9:16");
    let r = placeRecurso(tall.p, tall.media, { assetId: "logo", playhead: 0, preset: resolvePreset([STARTER_PRESETS.logos]) });
    let c = r.project.clips.find((x) => x.id === r.clipId)!;
    expect(c.transform.fit).toBe("none");
    expect(c.transform.scale).toBeCloseTo(0.594, 3);
    expect(Math.abs(c.transform.x! - 918)).toBeLessThanOrEqual(1);
    expect(Math.abs(c.transform.y! - 102)).toBeLessThanOrEqual(1);
    expect(c.transform.opacity).toBe(0.9);
    const wide = base("16:9");
    r = placeRecurso(wide.p, wide.media, { assetId: "logo", playhead: 0, preset: resolvePreset([STARTER_PRESETS.logos]) });
    c = r.project.clips.find((x) => x.id === r.clipId)!;
    const right = c.transform.x! + (400 * c.transform.scale!) / 2;
    expect(Math.abs(right - (1920 - Math.round(0.04 * 1920)))).toBeLessThanOrEqual(1);
  });

  it("an explicit track and time are respected", () => {
    const { p, media } = base();
    const r = placeRecurso(p, media, { assetId: "wipe", playhead: 9, trackId: "v1", start: 12 });
    const c = r.project.clips.find((x) => x.id === r.clipId)!;
    expect(c).toMatchObject({ track: "v1", start: 12 });
    expect(r.project.tracks.length).toBe(1);
  });

  it("audio goes on a new track at the bottom; a companion sound too", () => {
    const { p, media } = base();
    const r = placeRecurso(p, media, { assetId: "song", playhead: 2 });
    expect(r.project.tracks[0].id).toBe(r.project.clips.find((x) => x.id === r.clipId)!.track);
    const w = placeRecurso(p, media, { assetId: "wipe", playhead: 3, with: { assetId: "song", preset: { audio: { volume: 0.5 } } } });
    const sound = w.project.clips.find((x) => x.id === w.also)!;
    expect(sound).toMatchObject({ start: 3, audio: { volume: 0.5 } });
    expect(w.project.tracks[0].id).toBe(sound.track);
    expect(w.project.tracks.at(-1)!.id).toBe(w.project.clips.find((x) => x.id === w.clipId)!.track);
  });

  it("nothing else moves", () => {
    const { p, media } = base();
    const r = placeRecurso(p, media, { assetId: "wipe", playhead: 3.9, preset: resolvePreset([STARTER_PRESETS.transitions]) });
    expect(r.project.clips.filter((c) => c.id !== r.clipId)).toEqual(p.clips);
    expect(r.project.subtitles).toEqual(p.subtitles);
  });

  it("placeMusic: whole video, 30% volume, ducking, fade out", () => {
    const { p, media } = base();
    const r = placeMusic(p, media, { assetId: "song", duration: 10 });
    const c = r.project.clips.find((x) => x.id === r.clipId)!;
    expect(c).toMatchObject({ start: 0, out: 10, audio: { volume: 0.3, duck: {} }, transitionOut: { type: "dissolve", duration: 2 } });
    expect(r.project.tracks[0].name).toBe(t("cat.music"));
  });
});

describe("resource presets", () => {
  it("R1 a nearer preset replaces a key; R2 null removes it; R3 the name hints an inherited colour", () => {
    const folder: ResourcePreset = { chromaKey: { color: "green", similarity: 0.2 }, fit: "cover", opacity: 0.8 };
    expect(resolvePreset([folder, { chromaKey: { color: "blue" } }])).toEqual({ chromaKey: { color: "blue" }, fit: "cover", opacity: 0.8 });
    expect(resolvePreset([folder, { opacity: null }])).toEqual({ chromaKey: { color: "green", similarity: 0.2 }, fit: "cover" });
    expect(resolvePreset([folder, undefined], "wipe azul.mp4").chromaKey?.color).toBe("blue");
    // A colour the file itself names is kept.
    expect(resolvePreset([{ chromaKey: { color: "green" } }, { chromaKey: { color: "green" } }], "wipe azul.mp4").chromaKey?.color).toBe("green");
  });

  it("applyPreset with every key gives a valid clip; the schema refuses unknown keys", () => {
    const all: ResourcePreset = {
      chromaKey: { color: "#123456" },
      fit: "contain",
      place: { anchor: "bottom-left", width: 0.3, margin: 0.05 },
      opacity: 0.5,
      rotation: 10,
      duration: 4,
      speed: 2,
      audio: { volume: 0.4, muted: false, fadeIn: 0.5, fadeOut: 0.5, duck: true },
      fadeIn: 0.3,
      fadeOut: 0.3,
      crop: { left: 0.1 },
      backdrop: true,
      cutout: true,
      role: "tarja",
      variables: { name: "Ana" },
    };
    for (const k of PRESET_KEYS) expect(all, k).toHaveProperty(k);
    const clip = ClipSchema.parse({ id: "c", asset: "x", track: "v1", start: 0 });
    for (const kind of ["video", "image", "audio", "animation"] as const) {
      const c = applyPreset(clip, resolvePreset([all]), { source: { width: 800, height: 600 }, frame: { width: 1080, height: 1920 }, kind });
      expect(() => ClipSchema.parse(c)).not.toThrow();
    }
    expect(ResourcePresetSchema.safeParse({ zoom: 2 }).success).toBe(false);
  });

  it("presetFromClip is the inverse of applyPreset for what a clip shows", () => {
    const clip: Clip = ClipSchema.parse({
      id: "c",
      asset: "x",
      track: "v1",
      start: 3,
      chromaKey: { enabled: true, color: "blue", similarity: 0.2, blend: 0.1 },
      transform: { fit: "none", scale: 0.5, x: 900, y: 130, opacity: 0.7 },
      audio: { volume: 0.6, duck: {} },
      transitionIn: { type: "dissolve", duration: 0.4 },
    });
    const p = presetFromClip(clip, { source: { width: 400, height: 200 }, frame: { width: 1080, height: 1920 }, kind: "image" });
    expect(p.chromaKey).toMatchObject({ color: "blue", similarity: 0.2 });
    expect(p.opacity).toBe(0.7);
    expect(p.audio).toMatchObject({ volume: 0.6, duck: true });
    expect(p.fadeIn).toBe(0.4);
    const back = applyPreset(ClipSchema.parse({ id: "d", asset: "x", track: "v1", start: 0 }), resolvePreset([p]), { source: { width: 400, height: 200 }, frame: { width: 1080, height: 1920 }, kind: "image" });
    expect(back.transform.scale).toBeCloseTo(0.5, 2);
    expect(Math.abs(back.transform.x! - 900)).toBeLessThanOrEqual(2);
    expect(Math.abs(back.transform.y! - 130)).toBeLessThanOrEqual(2);
    // Keyframes are never captured.
    const keyed = ClipSchema.parse({ ...clip, keyframes: { opacity: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } });
    expect(presetFromClip(keyed, { source: { width: 400, height: 200 }, frame: { width: 1080, height: 1920 }, kind: "image" })).not.toHaveProperty("keyframes");
  });
});

describe("the resources folder", () => {
  const touch = async (file: string) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "x");
  };
  const lib = (d: string) => new Recursos(d, new ProbeCache(), { detect: undefined });

  it("the tree: nested folders, an empty one, hidden and unknown files left out, sorted", async () => {
    const d = path.join(dir, "tree");
    await touch(path.join(d, "B", "x.png"));
    await touch(path.join(d, "a", "deep", "deeper", "z.mp4"));
    await touch(path.join(d, "a", "note.txt"));
    await touch(path.join(d, ".hidden", "h.png"));
    await mkdir(path.join(d, "Empty"), { recursive: true });
    const s = await lib(d).list(() => undefined);
    expect(s.root.folders.map((f) => f.name)).toEqual(["a", "B", "Empty"]);
    expect(s.root.folders[0].folders[0].folders[0].items.map((i) => i.path)).toEqual(["a/deep/deeper/z.mp4"]);
    expect(s.root.folders[0].items).toEqual([]);
    expect(s.total).toBe(2);
  });

  it("the migration of the starter folders, once", async () => {
    setLocale("en-US");
    const d = path.join(dir, "migrate");
    await touch(path.join(d, "Transitions", "a.mp4"));
    await touch(path.join(d, "Transições", "b.mp4"));
    await touch(path.join(d, "Logos", "l.png"));
    await writeFile(path.join(d, ".recursos.json"), JSON.stringify({ files: { "Transitions/a.mp4": { credit: "me" } }, folders: { Logos: { preset: {} } } }));
    const r = lib(d);
    await r.list(() => undefined);
    const side = JSON.parse(await readFile(path.join(d, ".recursos.json"), "utf8"));
    expect(side.version).toBe(2);
    expect(side.folders.Transitions.preset.chromaKey.color).toBe("green");
    expect(side.folders["Transições"].preset.chromaKey.color).toBe("green");
    expect(side.folders.Logos).toEqual({ preset: {} });
    expect(side.files["Transitions/a.mp4"].credit).toBe("me");
    const before = (await stat(path.join(d, ".recursos.json"))).mtimeMs;
    await lib(d).list(() => undefined);
    expect((await stat(path.join(d, ".recursos.json"))).mtimeMs).toBe(before);
  });

  it("seeding: an empty folder gets the four starter folders; one with a file gets none", async () => {
    const d = path.join(dir, "seed-full");
    await touch(path.join(d, "only.png"));
    const s = await lib(d).list(() => undefined);
    expect(s.root.folders).toEqual([]);
    expect(s.root.items.map((i) => i.path)).toEqual(["only.png"]);
  });

  it("add copies into a nested folder; a clash gets a free name", async () => {
    const d = path.join(dir, "add");
    const src = path.join(dir, "src-file.png");
    await writeFile(src, "picture");
    const r = lib(d);
    await r.mkdir("Brand/Logos");
    expect((await r.addFiles("Brand/Logos", [src])).paths).toEqual(["Brand/Logos/src-file.png"]);
    expect(existsSync(src)).toBe(true);
    const again = await r.addFiles("Brand/Logos", [src], { allowDuplicates: true });
    expect(again.paths).toEqual(["Brand/Logos/src-file_2.png"]);
    const dup = await r.addFiles("Brand/Logos", [src]);
    expect(dup.paths).toEqual([]);
    expect(dup.duplicates[0]).toMatchObject({ name: "src-file.png" });
  });

  it("folder, move, delete; and their refusals", async () => {
    const d = path.join(dir, "ops");
    const r = lib(d);
    await r.mkdir("One");
    await touch(path.join(d, "One", "f.png"));
    await r.update("One/f.png", { tags: ["logo"] });
    await r.update("One", { note: "mine", preset: { opacity: 0.5 } });
    expect(await r.move("One", "Two")).toBe("Two");
    const side = JSON.parse(await readFile(path.join(d, ".recursos.json"), "utf8"));
    expect(side.files["Two/f.png"].tags).toEqual(["logo"]);
    expect(side.folders.Two).toMatchObject({ note: "mine", preset: { opacity: 0.5 } });
    expect(side.files["One/f.png"]).toBeUndefined();
    await r.mkdir("Two/Inner");
    await expect(r.move("Two", "Two/Inner/Two")).rejects.toMatchObject({ status: 400 });
    await r.mkdir("Three");
    await expect(r.move("Three", "Two")).rejects.toMatchObject({ status: 409 });
    await expect(r.mkdir("../out")).rejects.toMatchObject({ status: 400 });
    await expect(r.mkdir("CON")).rejects.toMatchObject({ status: 400 });
    expect(() => r.resolve(path.resolve(dir, "elsewhere"))).toThrow();
    await expect(r.remove("Two")).rejects.toMatchObject({ status: 409 });
    await r.remove("Three");
    expect(existsSync(path.join(d, "Three"))).toBe(false);
    await r.remove("Two/f.png");
    await r.remove("Two", { recursive: true });
    expect(existsSync(path.join(d, "Two"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("a link to a folder is not followed", async () => {
    const d = path.join(dir, "links");
    await touch(path.join(dir, "outside", "secret.png"));
    await mkdir(d, { recursive: true });
    await symlink(path.join(dir, "outside"), path.join(d, "Linked"));
    await touch(path.join(d, "Real", "r.png"));
    const s = await lib(d).list(() => undefined);
    expect(s.root.folders.map((f) => f.name)).toEqual(["Real"]);
  });

  it("on adding, the background colour is measured: kept by a keyed folder, only noticed elsewhere", async () => {
    setLocale("en-US");
    const d = path.join(dir, "measured");
    const blue = path.join(dir, "blue-wipe.mp4");
    await run(ffmpegPath(), ["-y", "-f", "lavfi", "-i", "color=c=0x0000FF:s=320x240:r=30:d=1", "-vf", "drawbox=x=100:y=80:w=120:h=80:color=white:t=fill", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", blue]);
    const r = new Recursos(d, new ProbeCache(), { detect: detectChroma });
    await r.list(() => undefined); // the starter folders
    const keyed = await r.addFiles("Transitions", [blue]);
    expect(keyed.noticed).toEqual([]);
    const side = JSON.parse(await readFile(path.join(d, ".recursos.json"), "utf8"));
    expect(side.files["Transitions/blue-wipe.mp4"].preset.chromaKey.color).toBeDefined();
    expect(side.files["Transitions/blue-wipe.mp4"].fingerprint).toBeDefined();
    const elsewhere = await r.addFiles("Stings", [blue], { allowDuplicates: true });
    expect(elsewhere.noticed[0]).toMatchObject({ path: "Stings/blue-wipe.mp4" });
    expect(elsewhere.noticed[0].chroma.color).toBeDefined();
    const side2 = JSON.parse(await readFile(path.join(d, ".recursos.json"), "utf8"));
    expect(side2.files["Stings/blue-wipe.mp4"].preset).toBeUndefined();
    // The same file again: one copy, unless asked.
    const twice = await r.addFiles("Stings", [blue]);
    expect(twice.paths).toEqual([]);
    expect(twice.duplicates[0].existing).toBeDefined();
  });

  it("a file renamed on disk keeps its settings", async () => {
    const d = path.join(dir, "renamed");
    const src = path.join(dir, "renamed-src.png");
    await writeFile(src, "a picture of its own");
    const r = lib(d);
    await r.mkdir("Logos2");
    await r.addFiles("Logos2", [src]);
    await r.update("Logos2/renamed-src.png", { tags: ["kept"], preset: { opacity: 0.4 } });
    await rename(path.join(d, "Logos2", "renamed-src.png"), path.join(d, "Logos2", "brand new name.png"));
    const s = await lib(d).list(() => undefined);
    const it = s.root.folders.find((f) => f.name === "Logos2")!.items[0];
    expect(it).toMatchObject({ path: "Logos2/brand new name.png", tags: ["kept"] });
    expect(it.preset?.opacity).toBe(0.4);
  });

  it("the routes answer with the right status", async () => {
    const d = path.join(dir, "routes");
    const pd = path.join(dir, "routes-proj");
    await mkdir(pd, { recursive: true });
    const file = await makeSample(pd, { long: false });
    const s = await startServer({ projectFile: file, port: 0, log: false, recursosDir: d, recursosDetect: null });
    try {
      const call = (method: string, url: string, body?: unknown) =>
        fetch(s.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      expect((await call("POST", "/api/recursos/folder", { path: "Stings" })).status).toBe(201);
      expect((await call("POST", "/api/recursos/folder", { path: "stings" })).status).toBe(409);
      const add = await call("POST", "/api/recursos/add", { folder: "Stings", paths: [path.join(pd, "media", "logo.png")] });
      expect(add.status).toBe(201);
      expect(((await add.json()) as { paths: string[] }).paths).toEqual(["Stings/logo.png"]);
      expect((await call("PATCH", "/api/recursos/meta", { path: "Stings/logo.png", tags: ["Brand", "brand"], description: "Our logo" })).status).toBe(200);
      expect((await call("PATCH", "/api/recursos/meta", { path: "Stings/logo.png", preset: { zoom: 3 } })).status).toBe(400);
      const st = (await (await call("GET", "/api/recursos")).json()) as { root: { folders: { name: string; items: { tags?: string[]; description?: string }[] }[] } };
      const it = st.root.folders.find((f) => f.name === "Stings")!.items[0];
      expect(it).toMatchObject({ tags: ["Brand"], description: "Our logo" });
      expect((await call("GET", "/api/recursos/file?path=" + encodeURIComponent("../x"))).status).toBe(403);
      expect((await call("DELETE", "/api/recursos?path=Stings")).status).toBe(409);
      expect((await call("DELETE", "/api/recursos?path=Stings&recursive=1")).status).toBe(200);
    } finally {
      await s.close();
    }
  });
});

// ---------------------------------------------------------------- UI + server

const agent = fakeAgent();

describe("resources and music in the editor", () => {
  let srv: RunningServer;
  let browser: Browser;
  let page: Page;
  let rec: string;
  let pdir: string;
  const errors: string[] = [];
  let answer: string | undefined;
  const project = () => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;

  beforeAll(async () => {
    pdir = path.join(dir, "proj");
    await mkdir(pdir, { recursive: true });
    const file = await makeSample(pdir, { long: false });
    rec = path.join(dir, "Recursos");
    srv = await startServer({ projectFile: file, port: 0, log: false, recursosDir: rec, catalogFetch: fakeFetch as never, agentQuery: agent.query, recursosDetect: async (file) => (path.basename(file).startsWith("keyed") ? { color: "blue" } : null) });
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
    page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("dialog", (d) => void d.accept(answer));
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  });

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  it("shows the folder tree", async () => {
    await page.click('#leftTabs button[data-tab="recursos"]');
    await page.waitForSelector(".rec-folder");
    expect(await page.locator(".rec-folder .rec-toggle").allTextContents()).toEqual(["Bumpers", "Logos", "Music", "Transitions"]);
    expect(await page.locator('.rec-folder .rec-toggle[aria-expanded="true"]').count()).toBe(4);
    for (const f of ["Transitions", "Logos", "Bumpers", "Music"]) expect(existsSync(path.join(rec, f))).toBe(true);
  });

  it("searches music, previews it streaming (no download), then downloads and uses it", async () => {
    await page.click('#leftTabs button[data-tab="musicas"]');
    await page.waitForSelector(".mus-row");
    await page.fill(".mus input[type=search]", "corporate");
    await expect.poll(() => page.locator(".mus-row .name").allTextContents()).toEqual(["Corporate Rise"]);

    // Preview: plays through /api/catalog/preview, nothing saved.
    await page.locator(".mus-row .mus-play").first().click();
    await page.waitForFunction(() => !document.querySelector<HTMLElement>(".mus-player")!.hidden && /0:0[1-9]/.test(document.querySelector(".mus-player .time")!.textContent ?? ""), null, { timeout: 15000 });
    expect(existsSync(path.join(rec, "Music", "Corporate Rise - Kevin MacLeod.mp3"))).toBe(false);
    await page.click(".mus-player .mus-stop");

    await page.locator(".mus-row", { hasText: "Corporate Rise" }).locator(`text=${t("music.downloadUse")}`).click();
    await page.waitForFunction((name) => window.chrisCut.store.project.tracks.some((tt5) => tt5.name === name), t("cat.music"), { timeout: 20000 });
    expect(existsSync(path.join(rec, "Music", "Corporate Rise - Kevin MacLeod.mp3"))).toBe(true);
    const p = await project();
    const asset = p.assets.find((a) => a.name?.startsWith("Corporate Rise"))!;
    expect(asset).toMatchObject({ license: "CC BY 4.0", source: "https://example.org/corporate-rise" });
    expect(asset.credit).toContain('"Corporate Rise" Kevin MacLeod');
    const clip = p.clips.find((c) => c.asset === asset.id)!;
    expect(clip).toMatchObject({ start: 0, audio: { volume: 0.3 }, transitionOut: { duration: 2 } });
    await expect.poll(() => page.locator(".mus-row .ok").count()).toBe(1);
  });

  it("Credits lists the credit of the music in use", async () => {
    await page.click('#leftTabs button[data-tab="library"]');
    await page.click('.lib-head [data-act="credits"]');
    expect(await page.locator("dialog.credits textarea").inputValue()).toContain("Licensed under Creative Commons: By Attribution 4.0 License");
    await page.click("dialog.credits header button");
  });

  it("a file is used at the playhead with its folder's preset", async () => {
    await copyFile(path.join(pdir, "media", "transicao_verde.mp4"), path.join(rec, "Transitions", "transicao_verde.mp4"));
    await copyFile(path.join(pdir, "media", "logo.png"), path.join(rec, "Logos", "logo-ufcat.png"));
    await page.click('#leftTabs button[data-tab="recursos"]');
    await page.locator(".rec-head .rec-dir").click();
    await page.locator(".ctx-item", { hasText: t("recursos.menuReload") }).click();
    await page.waitForSelector('.rec-item:has-text("transicao_verde")');
    await page.evaluate(() => window.chrisCut.seek(1.9));
    const before = (await project()).clips.length;
    await page.locator(".rec-item", { hasText: "transicao_verde" }).locator(".rec-use").click();
    await expect.poll(async () => (await project()).clips.length).toBe(before + 1);
    let p = await project();
    const trans = p.clips.find((c) => c.asset === p.assets.find((a) => a.name === "transicao_verde.mp4")?.id)!;
    expect(Math.abs(trans.start - 1.9)).toBeLessThanOrEqual(1 / 30 + 1e-6);
    expect(trans.chromaKey?.color).toBe("green");
    expect(trans.transform.fit).toBe("cover");
    await page.locator(".rec-item", { hasText: "logo-ufcat" }).locator(".rec-use").click();
    await expect.poll(async () => (await project()).clips.length).toBe(before + 2);
    p = await project();
    const logo = p.clips.find((c) => c.asset === p.assets.find((a) => a.name === "logo-ufcat.png")?.id)!;
    expect(logo.transform).toMatchObject({ fit: "none", opacity: 0.9 });
    expect(logo.transform.x!).toBeGreaterThan(540);
    expect((await page.evaluate(() => window.chrisCut.state())).time).toBeCloseTo(1.9, 3);
  });

  it("a new folder, a file added into it, renamed, deleted", async () => {
    answer = "Stings";
    await page.locator(".rec-head .rec-add").click();
    await page.locator(".ctx-item", { hasText: t("recursos.menuNewFolder") }).click();
    await page.waitForSelector('.rec-folder[data-path="Stings"]');
    expect(existsSync(path.join(rec, "Stings"))).toBe(true);
    await fetch(srv.url + "/api/recursos/add", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder: "Stings", paths: [path.join(pdir, "media", "logo.png")], allowDuplicates: true }) });
    await page.locator('.rec-folder[data-path="Stings"] .rec-toggle').click();
    await page.waitForSelector('.rec-item[data-path="Stings/logo.png"]');
    answer = "brand.png";
    await page.locator('.rec-item[data-path="Stings/logo.png"] .rec-more').click();
    await page.locator(".ctx-item", { hasText: t("recursos.menuRename") }).click();
    await page.waitForSelector('.rec-item[data-path="Stings/brand.png"]');
    expect(existsSync(path.join(rec, "Stings", "brand.png"))).toBe(true);
    answer = undefined;
    await page.locator('.rec-folder[data-path="Stings"] .rec-more').click();
    await page.locator(".ctx-item", { hasText: t("recursos.menuDelete") }).click();
    await expect.poll(() => page.locator('.rec-folder[data-path="Stings"]').count()).toBe(0);
    expect(existsSync(path.join(rec, "Stings"))).toBe(false);
  });

  it("search filters by name and tag", async () => {
    await fetch(srv.url + "/api/recursos/meta", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "Logos/logo-ufcat.png", tags: ["marca"] }) });
    await page.fill(".rec-search", "verde");
    await expect.poll(() => page.locator(".rec-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-path")))).toEqual(["Transitions/transicao_verde.mp4"]);
    await page.fill(".rec-search", "marca");
    await expect.poll(() => page.locator(".rec-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-path")))).toEqual(["Logos/logo-ufcat.png"]);
    await page.fill(".rec-search", "");
  });

  it("the item dialog gives a file a chroma key in another colour", async () => {
    await page.locator('.rec-item[data-path="Transitions/transicao_verde.mp4"]').dblclick();
    await page.waitForSelector("dialog.rec-dialog[open]");
    await page.locator("dialog.rec-dialog select").first().selectOption("blue");
    await page.locator("dialog.rec-dialog .rec-save").click();
    await expect.poll(() => page.locator("dialog.rec-dialog[open]").count()).toBe(0);
    await expect
      .poll(async () => JSON.parse(await readFile(path.join(rec, ".recursos.json"), "utf8")).files["Transitions/transicao_verde.mp4"]?.preset?.chromaKey?.color)
      .toBe("blue");
  });

  it("a file with a sound: one Use places both, one undo removes both", async () => {
    const song = "Music/Corporate Rise - Kevin MacLeod.mp3";
    expect((await fetch(srv.url + "/api/recursos/meta", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "Logos/logo-ufcat.png", with: song }) })).status).toBe(200);
    await page.locator(".rec-head .rec-dir").click();
    await page.locator(".ctx-item", { hasText: t("recursos.menuReload") }).click();
    await page.evaluate(() => window.chrisCut.seek(3));
    const before = (await project()).clips.length;
    await page.locator('.rec-item[data-path="Logos/logo-ufcat.png"] .rec-use').click();
    await expect.poll(async () => (await project()).clips.length).toBe(before + 2);
    const p = await project();
    const added = p.clips.slice(-2);
    expect(added[0].start).toBeCloseTo(added[1].start, 3);
    await page.evaluate(() => window.chrisCut.store.undo());
    await expect.poll(async () => (await project()).clips.length).toBe(before);
  });

  it("after adding, a keyed file offers its chroma key; a plain picture asks nothing", async () => {
    const drop = (name: string, from: string, folder: string) =>
      page.evaluate(
        async ({ name, from, folder }) => {
          const buf = await (await fetch(`/api/recursos/file?path=${encodeURIComponent(from)}`)).arrayBuffer();
          const dt = new DataTransfer();
          dt.items.add(new File([buf, new Uint8Array([Math.random() * 255, 7, 7])], name));
          const row = document.querySelector(`.rec-folder[data-path="${folder}"]`)!;
          row.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
          row.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
        },
        { name, from, folder },
      );
    await drop("keyed-sting.mp4", "Transitions/transicao_verde.mp4", "Logos");
    await page.waitForSelector("dialog.rec-added[open]");
    expect(await page.locator('dialog.rec-added .rec-added-row[data-path="Logos/keyed-sting.mp4"] input').isChecked()).toBe(true);
    await page.locator("dialog.rec-added .rec-done").click();
    await expect.poll(async () => JSON.parse(await readFile(path.join(rec, ".recursos.json"), "utf8")).files["Logos/keyed-sting.mp4"]?.preset?.chromaKey?.color).toBe("blue");
    await drop("photo.png", "Logos/logo-ufcat.png", "Logos");
    await expect.poll(() => existsSync(path.join(rec, "Logos", "photo.png"))).toBe(true);
    expect(await page.locator("dialog.rec-added[open]").count()).toBe(0);
  });

  it("Save to library on a clip keeps the file and its look", async () => {
    const p = await project();
    const trans = p.clips.find((c) => c.asset === p.assets.find((a) => a.name === "transicao_verde.mp4")?.id)!;
    const r = await fetch(srv.url + "/api/recursos/from-asset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder: "Bumpers", assetId: trans.asset, clip: trans.id, allowDuplicates: true }) });
    expect(r.status).toBe(201);
    const side = JSON.parse(await readFile(path.join(rec, ".recursos.json"), "utf8"));
    expect(side.files["Bumpers/transicao_verde.mp4"].preset.chromaKey.color).toBe("green");
  });

  it("the chat can search and use music", async () => {
    agent.script.push([
      { tools: [{ name: "search_music", input: { q: "happy" } }] },
      { tools: [{ name: "use_music", input: { id: "incompetech:Sunny Walk.mp3" } }] },
      { text: "Coloquei Sunny Walk." },
    ]);
    await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "põe uma música alegre", context: { time: 1 } }) });
    const snap = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
    // An earlier test already imported this song: wait for the chat to finish, not just for the asset.
    await expect.poll(() => agent.results[0]?.length ?? 0, { timeout: 20000 }).toBe(2);
    await expect.poll(async () => ((await (await fetch(srv.url + "/api/chat")).json()) as { busy: boolean }).busy).toBe(false);
    await expect.poll(async () => (await snap()).project.assets.some((a) => a.name === "Sunny Walk - Kevin MacLeod.mp3" && a.credit?.includes("Sunny Walk")), { timeout: 20000 }).toBe(true);
    const searchResult = JSON.parse((agent.results[0][0].result as { content: { text: string }[] }).content[0].text);
    expect(searchResult.tracks.map((tt9: { title: string }) => tt9.title)).toEqual(["Sunny Walk"]);
    const s = await snap();
    expect(s.project.assets.some((a) => a.name === "Sunny Walk - Kevin MacLeod.mp3" && a.credit?.includes("Sunny Walk"))).toBe(true);
    expect(existsSync(path.join(rec, "Music", "Sunny Walk - Kevin MacLeod.mp3"))).toBe(true);
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});

describe("the folder can be changed", () => {
  it("follows the recursosDir setting, and back", async () => {
    const pd = path.join(dir, "switch-proj");
    await mkdir(pd, { recursive: true });
    const file = await makeSample(pd, { long: false });
    const other = path.join(dir, "Other library");
    await mkdir(path.join(other, "Mine"), { recursive: true });
    await writeFile(path.join(other, "Mine", "pic.png"), "x");
    const s = await startServer({ projectFile: file, port: 0, log: false, recursosDetect: null });
    const names = async () => ((await (await fetch(s.url + "/api/recursos")).json()) as { root: { folders: { name: string }[] } }).root.folders.map((f) => f.name);
    const put = (recursosDir: string) => fetch(s.url + "/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ recursosDir }) });
    try {
      const first = await names();
      expect((await put(other)).status).toBe(200);
      await expect.poll(names).toEqual(["Mine"]);
      await put("");
      await expect.poll(names).toEqual(first);
    } finally {
      await s.close();
    }
  });
});
