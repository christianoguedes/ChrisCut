/**
 * The Sounds tab of the library (web/src/ui/sounds.ts, sound-maker.ts): Music |
 * Effects, the free search of sound effects, "Create" for an effect and for
 * music, "Use" (an effect at the playhead on the Effects track at 70 %, music
 * under the edit), "Another", the cost on the button, no key and no credits.
 * ElevenLabs and the catalogs are fakes (never the real services).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { makeSample } from "../examples/make-sample.js";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { EFFECT_VOLUME } from "../src/core/place-recurso.js";
import { EFFECT_API, EFFECT_CHIPS, EFFECT_CREDITS_AUTO, EFFECT_CREDITS_PER_SECOND, MUSIC_API, MUSIC_CREDITS_PER_SECOND } from "../src/core/sounds.js";
import { fmtNumber, t } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { freshDir } from "./helpers.js";

const KEY = "el-sounds-ui-3333cccc";

let dir: string;
let rec: string;
let srv: RunningServer;
let settings: UserSettings;
let keyId: string;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const asked: { path: string; body: Record<string, unknown> }[] = [];
const fetched: string[] = [];
let broke = false;
let catalogMp3: Buffer;

async function tone(seconds: number, name: string): Promise<Buffer> {
  const file = path.join(dir, "fake", `${name}.mp3`);
  await mkdir(path.dirname(file), { recursive: true });
  await runFfmpeg(["-y", "-f", "lavfi", "-i", `sine=f=${300 + asked.length * 40}:d=${seconds.toFixed(2)}:sample_rate=44100`, "-c:a", "libmp3lame", "-b:a", "64k", file]);
  return readFile(file);
}

async function fakeEleven(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if ((init.headers?.["xi-api-key"] ?? "") !== KEY) return json({ detail: { status: "invalid_api_key", message: "Invalid API key" } }, 401);
  const u = new URL(url);
  if (init.method !== "POST" || (u.pathname !== EFFECT_API.path && u.pathname !== MUSIC_API.path)) return json({}, 404);
  if (broke) return json({ detail: { status: "quota_exceeded", message: "This request exceeds your quota." } }, 401);
  const body = JSON.parse(init.body!) as Record<string, unknown>;
  const audio = await tone(u.pathname === MUSIC_API.path ? Number(body.music_length_ms) / 1000 : Number(body.duration_seconds ?? 1.2), `made-${asked.length}`);
  asked.push({ path: u.pathname, body });
  return new Response(new Uint8Array(audio), { headers: { "content-type": "audio/mpeg" } });
}

const OV_EFFECT = {
  id: "aaaaaaaa-bbbb-cccc-dddd-ffffffffffff",
  title: "Whoosh 01",
  url: "https://cdn.example/whoosh.mp3",
  creator: "soundmaker",
  license: "cc0",
  license_version: "1.0",
  license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
  attribution: '"Whoosh 01" by soundmaker is marked with CC0 1.0.',
  foreign_landing_url: "https://freesound.org/s/1",
  genres: null,
  tags: [{ name: "whoosh" }],
  duration: 900,
  filetype: "mp3",
};
const PIECES = [{ title: "Sunny Walk", filename: "Sunny Walk.mp3", length: "00:02:10", instruments: "Ukulele", genre: "16", bpm: "120", description: "A happy little tune.", feel: "Bright", uploaded: "2024-01-02", filmmusicURL: null }];

const fakeCatalog = async (url: string): Promise<Response> => {
  fetched.push(url);
  if (url.endsWith("pieces.json")) return Response.json(PIECES);
  if (url.startsWith("https://api.openverse.org/")) return Response.json({ result_count: 1, page_count: 1, results: [OV_EFFECT] });
  if (url === OV_EFFECT.url) return new Response(new Uint8Array(catalogMp3), { headers: { "content-type": "audio/mpeg", "content-length": String(catalogMp3.length) } });
  return new Response("not found", { status: 404 });
};

const project = () => page.evaluate(() => structuredClone(window.chrisCut.store.project)) as Promise<Project>;
const saved = () => page.waitForFunction(() => window.chrisCut.state().saveState === "saved");
const music = (sel = "") => page.locator(`.snd-face[data-face="music"] ${sel}`);
const sfx = (sel = "") => page.locator(`.snd-face[data-face="effects"] ${sel}`);
const makeLabel = (credits: number) => t("sounds.make", { credits: fmtNumber(credits) });
const effectsTrack = (p: Project) => p.tracks.find((tt) => tt.name === t("cat.effectsTrack"));

beforeAll(async () => {
  dir = await freshDir("sounds-ui");
  rec = path.join(dir, "Recursos");
  const pdir = path.join(dir, "proj");
  await mkdir(pdir, { recursive: true });
  const file = await makeSample(pdir, { long: false });
  catalogMp3 = await tone(0.9, "catalog");
  settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  keyId = await settings.addElevenLabsKey(KEY);
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    recursosDir: rec,
    renderHyperframes: false,
    encoderProbe: async () => false,
    catalogFetch: fakeCatalog as never,
    elevenLabsFetch: fakeEleven as never,
  });
  browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  // A refused request (no credits) is logged by the browser itself: that one is expected.
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => window.chrisCut?.state().clips > 0, null, { timeout: 90_000 });
});

afterAll(async () => {
  await browser?.close();
  await srv?.close();
});

describe("the Sounds tab", () => {
  it("has two faces, Music and Effects; each ends with Create", async () => {
    const tab = page.locator('#leftTabs button[data-tab="musicas"]');
    expect(await tab.textContent()).toBe(t("sounds.tab"));
    await tab.click();
    expect(await page.locator(".snd-kind button").allTextContents()).toEqual([t("sounds.music"), t("sounds.effects")]);
    await expect.poll(() => page.locator('.snd-kind button[data-kind="music"]').getAttribute("class")).toContain("on");
    // The Music face is the catalog as before, plus Create.
    await expect.poll(() => music(".mus-row .name").allTextContents()).toEqual(["Sunny Walk"]);
    expect(await music(".mus-prov button").allTextContents()).toEqual(["Kevin MacLeod", "Openverse", t("sounds.create")]);
    expect(await sfx().isVisible()).toBe(false);
    // Nothing was asked about sound effects yet.
    expect(fetched.some((u) => u.includes("sound_effect"))).toBe(false);

    await page.click('.snd-kind button[data-kind="effects"]');
    await expect.poll(() => sfx().isVisible()).toBe(true);
    expect(await music().isVisible()).toBe(false);
    expect(await sfx(".mus-prov button").allTextContents()).toEqual(["Openverse", t("sounds.create")]);
  });

  it("Effects: the free search finds a sound; download and use puts it at the playhead on the Effects track at 70 %", async () => {
    await expect.poll(() => sfx(".mus-row .name").allTextContents()).toEqual(["Whoosh 01"]);
    expect(new URL(fetched.find((u) => u.includes("sound_effect"))!).searchParams.get("category")).toBe("sound_effect");
    expect(await sfx(".mus-status").textContent()).toBe(t("sounds.count", { count: "1" }));
    // No genre, mood or length to choose for an effect.
    expect(await sfx(".mus-filters select").evaluateAll((els) => els.filter((e) => !(e as HTMLElement).hidden).length)).toBe(0);

    await page.evaluate(() => window.chrisCut.seek(1));
    await sfx(".mus-row").locator(`text=${t("music.downloadUse")}`).click();
    await page.waitForFunction((name) => window.chrisCut.store.project.tracks.some((tt) => tt.name === name), t("cat.effectsTrack"), { timeout: 20_000 });
    expect(existsSync(path.join(rec, "Sound effects", "Whoosh 01 - soundmaker.mp3"))).toBe(true);
    const p = await project();
    const clip = p.clips.find((c) => c.track === effectsTrack(p)!.id)!;
    expect(clip).toMatchObject({ start: 1, audio: { volume: EFFECT_VOLUME } });
    expect(clip.out).toBeCloseTo(0.9, 0);
    expect(p.assets.find((a) => a.id === clip.asset)).toMatchObject({ type: "audio", credit: OV_EFFECT.attribution });
    await expect.poll(() => sfx(".mus-row .ok").count()).toBe(1);
    await saved();
  });

  it("Effects › Create: shortcuts write the description, the button says the cost, the result is listed", async () => {
    await sfx('.mus-prov button[data-prov="create"]').click();
    await expect.poll(() => sfx(".smk").isVisible()).toBe(true);
    // The catalog steps aside.
    expect(await sfx(".mus-list").isVisible()).toBe(false);
    expect(await sfx("input[type=search]").isVisible()).toBe(false);
    expect(await sfx(".smk-chip").allTextContents()).toEqual(EFFECT_CHIPS.map((c) => t(`sounds.chip.${c.id}`)));
    // Nothing described yet: nothing to create.
    expect(await sfx(".smk-make").isDisabled()).toBe(true);
    expect(await sfx(".smk-nokey").isVisible()).toBe(false);

    await sfx('.smk-chip[data-chip="pop"]').click();
    expect(await sfx(".smk-prompt").inputValue()).toBe(EFFECT_CHIPS.find((c) => c.id === "pop")!.prompt);
    // Automatic length: a fixed price; a length: by the second.
    expect(await sfx(".smk-seconds").getAttribute("placeholder")).toBe(t("sounds.auto"));
    expect(await sfx(".smk-make").textContent()).toBe(makeLabel(EFFECT_CREDITS_AUTO));
    await sfx(".smk-seconds").fill("1");
    expect(await sfx(".smk-make").textContent()).toBe(makeLabel(EFFECT_CREDITS_PER_SECOND));
    // The warning about the free plan is on the button, not on the screen.
    expect(await sfx(".smk-make").getAttribute("data-tip")).toBe(t("sounds.makeTip"));
    await sfx(".smk-prompt").fill("soft pop");

    await sfx(".smk-make").click();
    await expect.poll(() => sfx(".smk-row").count()).toBe(1);
    expect(asked).toEqual([{ path: EFFECT_API.path, body: { text: "soft pop", duration_seconds: 1, prompt_influence: EFFECT_API.influence } }]);
    expect(await sfx(".smk-row .name").textContent()).toBe("soft pop");
    expect(await sfx(".smk-row .smk-cost").textContent()).toContain(t("sounds.spent", { credits: fmtNumber(EFFECT_CREDITS_PER_SECOND) }));
    expect(existsSync(path.join(rec, "Sound effects", "soft pop.mp3"))).toBe(true);
    expect(await sfx(".smk-row").getAttribute("draggable")).toBe("true");
    expect(await sfx(".smk-make").textContent()).toBe(makeLabel(EFFECT_CREDITS_PER_SECOND));
  });

  it("Use puts the made effect at the playhead on the Effects track at 70 %, in one undo", async () => {
    await page.evaluate(() => window.chrisCut.seek(2));
    const before = (await project()).clips.length;
    await sfx('.smk-row [data-act="use"]').click();
    await expect.poll(async () => (await project()).clips.length, { timeout: 20_000 }).toBe(before + 1);
    let p = await project();
    const clip = p.clips.at(-1)!;
    expect(clip).toMatchObject({ start: 2, track: effectsTrack(p)!.id, audio: { volume: EFFECT_VOLUME } });
    expect(clip.out).toBeCloseTo(1, 0);
    expect(p.assets.find((a) => a.id === clip.asset)).toMatchObject({ type: "audio", license: "ElevenLabs" });
    // The free effect at 1 s ended before it: both on the one Effects track.
    expect(p.tracks.filter((tt) => tt.name?.startsWith(t("cat.effectsTrack")))).toHaveLength(1);
    await page.evaluate(() => window.chrisCut.store.undo());
    expect((await project()).clips).toHaveLength(before);
    await page.evaluate(() => window.chrisCut.store.redo());
    p = await project();
    expect(p.clips).toHaveLength(before + 1);
    await saved();
  });

  it("Another asks for the next take; the same request again costs nothing", async () => {
    await sfx('.smk-row [data-act="another"]').click();
    await expect.poll(() => sfx(".smk-row").count()).toBe(2);
    expect(asked).toHaveLength(2);
    expect(asked[1].body).toEqual(asked[0].body);
    expect(await sfx(".smk-row .name").allTextContents()).toEqual(["soft pop 2", "soft pop"]);
    expect(await sfx(".smk-row").first().locator(".meta").textContent()).toContain(t("sounds.take", { take: "2" }));
    expect(existsSync(path.join(rec, "Sound effects", "soft pop 2.mp3"))).toBe(true);

    // Create with the same description and length: the first take, found again.
    await sfx(".smk-make").click();
    await expect.poll(() => sfx(".smk-row").first().locator(".name").textContent()).toBe("soft pop");
    expect(await sfx(".smk-row").count()).toBe(2);
    expect(await sfx(".smk-row").first().locator(".smk-cost").count()).toBe(0);
    expect(asked).toHaveLength(2);
    // Pictures for a person to look at (only when asked for).
    if (process.env.SOUNDS_SHOTS) await page.screenshot({ path: path.join(process.env.SOUNDS_SHOTS, "sounds-effects.png") });
  });

  it("no credits: ElevenLabs' reason shows where the result would be", async () => {
    broke = true;
    try {
      await sfx(".smk-prompt").fill("glass breaking");
      await sfx(".smk-make").click();
      await expect.poll(() => sfx(".smk-status.error").textContent()).toContain(t("eleven.noCredits"));
      expect(await sfx(".smk-row").count()).toBe(2);
    } finally {
      broke = false;
    }
    await expect.poll(() => sfx(".smk-make").isDisabled()).toBe(false);
  });

  it("Music › Create: the video's length, no vocals, the cost; Use puts it under the edit", async () => {
    await page.click('.snd-kind button[data-kind="music"]');
    await music('.mus-prov button[data-prov="create"]').click();
    await expect.poll(() => music(".smk").isVisible()).toBe(true);
    expect(await music(".smk-chip").count()).toBe(0);
    // The sample video lasts 4 s.
    expect(await music(".smk-seconds").inputValue()).toBe("4");
    expect(await music(".smk-vocals input").isChecked()).toBe(true);
    await music(".smk-prompt").fill("calm piano, 70 bpm");
    expect(await music(".smk-make").textContent()).toBe(makeLabel(4 * MUSIC_CREDITS_PER_SECOND));
    await music(".smk-seconds").fill("6");
    expect(await music(".smk-make").textContent()).toBe(makeLabel(6 * MUSIC_CREDITS_PER_SECOND));

    const n = asked.length;
    await music(".smk-make").click();
    await expect.poll(() => music(".smk-row").count()).toBe(1);
    expect(asked).toHaveLength(n + 1);
    expect(asked.at(-1)).toEqual({ path: MUSIC_API.path, body: { prompt: "calm piano, 70 bpm", music_length_ms: 6000, force_instrumental: true } });
    expect(existsSync(path.join(rec, "Music", "calm piano 70 bpm.mp3"))).toBe(true);

    await music('.smk-row [data-act="use"]').click();
    await page.waitForFunction((name) => window.chrisCut.store.project.tracks.some((tt) => tt.name === name), t("cat.music"), { timeout: 20_000 });
    const p = await project();
    const clip = p.clips.find((c) => c.track === p.tracks.find((tt) => tt.name === t("cat.music"))!.id)!;
    expect(clip).toMatchObject({ start: 0, audio: { volume: 0.3, duck: {} }, transitionOut: { type: "dissolve", duration: 2 } });
    if (process.env.SOUNDS_SHOTS) await page.screenshot({ path: path.join(process.env.SOUNDS_SHOTS, "sounds-music.png") });
    await saved();
  });

  it("without a key: one line with the way to Settings, and nothing can be asked", async () => {
    await settings.removeElevenLabsKey(keyId);
    // Coming back to the face checks the key again.
    await music('.mus-prov button[data-prov="incompetech"]').click();
    await music('.mus-prov button[data-prov="create"]').click();
    await expect.poll(() => music(".smk-nokey").isVisible()).toBe(true);
    expect(await music(".smk-nokey span").last().textContent()).toBe(t("sounds.noKey"));
    expect(await music(".smk-make").isDisabled()).toBe(true);
    await music(".smk-nokey button").click();
    await page.waitForSelector("dialog.settings[open]");
    const n = asked.length;
    await page.locator("dialog.settings header button").click();
    await expect.poll(() => page.locator("dialog.settings").count()).toBe(0);
    expect(asked).toHaveLength(n);
  });

  it("the Resources tab lists the sound effects, each with Use", async () => {
    await page.click('#leftTabs button[data-tab="recursos"]');
    const cat = page.locator('.rec-cat[data-cat="efeitos"]');
    await expect.poll(() => cat.locator(".rec-item .name").allTextContents()).toEqual(["soft pop 2", "soft pop", "Whoosh 01 - soundmaker"]);
    expect(await cat.locator(".rec-toggle").textContent()).toBe(t("cat.effects"));
    expect(await cat.locator(".rec-item").first().locator("button", { hasText: t("music.use") }).getAttribute("title")).toBe(t("recursos.useEffect"));
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
