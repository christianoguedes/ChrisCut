/**
 * Recursos (reusable media folder) and the music catalogs: search, preview
 * streaming, on-demand download, placement on the timeline, credits, and the
 * chat tools. The catalogs are faked (no network).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { ffmpegPath, run } from "../src/core/ffmpeg.js";
import { EFFECT_VOLUME, placeRecurso } from "../src/core/place-recurso.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { MusicCatalog } from "../src/server/catalog.js";
import { fakeAgent } from "./fake-agent.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ProjectSnapshot } from "../src/server/types.js";
import { freshDir } from "./helpers.js";
import { t } from "../src/i18n/index.js";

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
  const base = (): { p: Project; media: ProjectSnapshot["media"] } => {
    const p = parseProject({
      assets: [
        { id: "v", type: "video", path: "v.mp4" },
        { id: "wipe", type: "video", path: "w.mp4", name: "wipe azul.mp4" },
        { id: "logo", type: "image", path: "l.png" },
        { id: "intro", type: "video", path: "i.mp4" },
        { id: "song", type: "audio", path: "s.mp3" },
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "a", asset: "v", track: "v1", start: 0, out: 4 },
        { id: "b", asset: "v", track: "v1", start: 4, in: 4, out: 10 },
      ],
      subtitles: { items: [{ start: 1, end: 2, text: "oi" }] },
    });
    const m = (kind: "video" | "image" | "audio", duration: number, width = 1920, height = 1080) => ({ kind, duration, width, height, fps: 30, hasAudio: true, hdr: false, proxyReady: true, url: "" });
    return { p, media: { v: m("video", 20), wipe: m("video", 1), logo: m("image", 0, 400, 200), intro: m("video", 3), song: m("audio", 60, 0, 0) } };
  };

  it("transition: chroma key, centered on the nearest cut, under the logos", () => {
    const { p, media } = base();
    const r = placeRecurso(p, media, { category: "transicoes", assetId: "wipe", playhead: 4.6, duration: 10 });
    const c = r.project.clips.find((x) => x.id === r.clipId)!;
    expect(c.start).toBeCloseTo(3.5, 3);
    expect(c.chromaKey?.color).toBe("blue"); // "azul" in the name
    expect(c.transform.fit).toBe("cover");
    expect(r.project.tracks.find((tt4) => tt4.id === c.track)?.name).toBe(t("cat.transitions"));
  });

  it("logo: top-right corner, ~22% of the width, whole video", () => {
    const { p, media } = base();
    const r = placeRecurso(p, media, { category: "logos", assetId: "logo", playhead: 3, duration: 10 });
    const c = r.project.clips.find((x) => x.id === r.clipId)!;
    expect(c).toMatchObject({ start: 0, duration: 10, transform: { fit: "none", opacity: 0.9 } });
    const s = c.transform.scale!;
    expect(400 * s).toBeCloseTo(1080 * 0.22, 0);
    expect(c.transform.x! + (400 * s) / 2).toBeLessThan(1080);
    expect(r.project.tracks.at(-1)!.name).toBe(t("cat.logos"));
  });

  it("vinheta at the start pushes the edit (and the subtitles) later", () => {
    const { p, media } = base();
    const r = placeRecurso(p, media, { category: "vinhetas", assetId: "intro", playhead: 5, duration: 10, where: "start" });
    expect(r.project.clips.find((x) => x.id === r.clipId)).toMatchObject({ start: 0, track: "v1" });
    expect(r.project.clips.find((x) => x.id === "a")!.start).toBe(3);
    expect(r.project.clips.find((x) => x.id === "b")!.start).toBe(7);
    expect(r.project.subtitles.items[0]).toMatchObject({ start: 4, end: 5 });
    const end = placeRecurso(p, media, { category: "vinhetas", assetId: "intro", playhead: 5, duration: 10, where: "end" });
    expect(end.project.clips.find((x) => x.id === end.clipId)!.start).toBe(10);
  });

  it("music: whole video, 30% volume, fade out", () => {
    const { p, media } = base();
    const r = placeRecurso(p, media, { category: "musicas", assetId: "song", playhead: 5, duration: 10 });
    const c = r.project.clips.find((x) => x.id === r.clipId)!;
    expect(c).toMatchObject({ start: 0, out: 10, audio: { volume: 0.3 }, transitionOut: { type: "dissolve", duration: 2 } });
    expect(r.project.tracks[0].name).toBe(t("cat.music"));
  });

  it("sound effect: at the playhead (or at `start`), whole, 70% volume, on an Effects track; a second track when two overlap", () => {
    const { p, media } = base();
    const sfx = { ...media, pop: { ...media.song, duration: 1.5 } };
    const withPop = { ...p, assets: [...p.assets, { id: "pop", type: "audio" as const, path: "pop.mp3" }] };
    const r = placeRecurso(withPop, sfx, { category: "efeitos", assetId: "pop", playhead: 5, duration: 10 });
    const c = r.project.clips.find((x) => x.id === r.clipId)!;
    expect(c).toMatchObject({ start: 5, out: 1.5, audio: { volume: EFFECT_VOLUME } });
    expect(c.audio?.duck).toBeUndefined();
    expect(c.transitionOut).toBeUndefined();
    expect(r.project.tracks[0]).toMatchObject({ id: c.track, name: t("cat.effectsTrack") });
    // Another one right after it: the same track.
    const after = placeRecurso(r.project, sfx, { category: "efeitos", assetId: "pop", playhead: 0, start: 6.5, duration: 10 });
    expect(after.project.clips.find((x) => x.id === after.clipId)).toMatchObject({ start: 6.5, track: c.track });
    // One that overlaps the first: a second Effects track, made once.
    const over = placeRecurso(after.project, sfx, { category: "efeitos", assetId: "pop", playhead: 5.5, duration: 10 });
    const second = over.project.tracks.find((tt) => tt.id === over.project.clips.find((x) => x.id === over.clipId)!.track)!;
    expect(second.name).toBe(`${t("cat.effectsTrack")} 2`);
    expect(over.project.tracks.filter((tt) => tt.name?.startsWith(t("cat.effectsTrack")))).toHaveLength(2);
    // Dropped on a track of the person's choice: that track, the same volume.
    const dropped = placeRecurso(withPop, sfx, { category: "efeitos", assetId: "pop", playhead: 0, duration: 10, trackId: "v1", start: 2 });
    expect(dropped.project.clips.find((x) => x.id === dropped.clipId)).toMatchObject({ start: 2, track: "v1", audio: { volume: EFFECT_VOLUME } });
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
  const project = () => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;

  beforeAll(async () => {
    pdir = path.join(dir, "proj");
    await mkdir(pdir, { recursive: true });
    const file = await makeSample(pdir, { long: false });
    rec = path.join(dir, "Recursos");
    srv = await startServer({ projectFile: file, port: 0, log: false, recursosDir: rec, catalogFetch: fakeFetch as never, agentQuery: agent.query });
    browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement", "--autoplay-policy=no-user-gesture-required"] });
    page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("dialog", (d) => void d.accept());
    await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
    await page.goto(srv.url);
    await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
  });

  afterAll(async () => {
    await browser?.close();
    await srv?.close();
  });

  it("creates the category folders", async () => {
    await page.click('#leftTabs button[data-tab="recursos"]');
    await page.waitForSelector(".rec-cat");
    expect(await page.locator(".rec-cat-head .rec-toggle").allTextContents()).toEqual([t("cat.transitions"), t("cat.logos"), t("cat.vinhetas"), t("cat.music"), t("cat.effects")]);
    expect(await page.locator('.rec-cat-head .rec-toggle[aria-expanded="true"]').count()).toBe(5);
    for (const f of ["Transitions", "Logos", "Bumpers", "Music", "Sound effects"]) expect(existsSync(path.join(rec, f))).toBe(true);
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

  it("a logo and a transition from the recursos folder go where they belong", async () => {
    await copyFile(path.join(pdir, "media", "logo.png"), path.join(rec, "Logos", "logo-ufcat.png"));
    await (await fetch(srv.url + "/api/recursos/add", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ category: "transicoes", paths: [path.join(pdir, "media", "transicao_verde.mp4")] }) })).json();
    await page.click('#leftTabs button[data-tab="recursos"]');
    await page.waitForSelector('.rec-item:has-text("transicao_verde")');
    await page.evaluate(() => window.chrisCut.seek(1.9));
    await page.locator(".rec-item", { hasText: "transicao_verde" }).locator(`text=${t("music.use")}`).click();
    await page.waitForFunction((name) => window.chrisCut.store.project.tracks.some((tr) => tr.name === name), t("cat.transitions"), { timeout: 20000 });
    await page.locator(".rec-item", { hasText: "logo-ufcat" }).locator(`text=${t("music.use")}`).click();
    await page.waitForFunction(() => window.chrisCut.store.project.tracks.some((tt6) => tt6.name === "Logos"), null, { timeout: 20000 });
    const p = await project();
    const trans = p.clips.find((c) => c.track === p.tracks.find((tt7) => tt7.name === t("cat.transitions"))!.id)!;
    expect(trans.start).toBeCloseTo(1.5, 2); // 1 s clip centered on the cut at 2 s
    expect(trans.chromaKey?.color).toBe("green");
    const logo = p.clips.find((c) => c.track === p.tracks.find((tt8) => tt8.name === "Logos")!.id)!;
    expect(logo).toMatchObject({ start: 0, transform: { fit: "none" } });
    expect((await page.evaluate(() => window.chrisCut.state())).time).toBeCloseTo(1.9, 3);
  });

  it("the chat can search and use music", async () => {
    // The clips of the test before are the page's edits: saved first, or the chat's edit makes that save a conflict (409).
    await page.waitForFunction(() => window.chrisCut.state().saveState === "saved");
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
