/**
 * Sounds made to order (src/core/sounds.ts, src/server/sounds.ts): sound
 * effects and music from a description, each request paid once, the free
 * catalog of sound effects, and the assistant's tools. ElevenLabs and the
 * catalog are fakes (never the real services): a generated sound is a real MP3
 * made by ffmpeg, as long as what was asked.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { EFFECT_VOLUME } from "../src/core/place-recurso.js";
import {
  EFFECT_API,
  EFFECT_CHIPS,
  EFFECT_CREDITS_AUTO,
  EFFECT_CREDITS_PER_SECOND,
  effectCredits,
  effectRequest,
  MUSIC_API,
  MUSIC_CREDITS_PER_SECOND,
  musicCredits,
  musicRequest,
  musicSeconds,
  soundFileBase,
  type MadeSound,
} from "../src/core/sounds.js";
import { t } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { soundId } from "../src/server/sounds.js";
import type { CacheUsage, ProjectSnapshot, RecursosState } from "../src/server/types.js";
import { freshDir } from "./helpers.js";
import { textOf, toolCaller } from "./tool-caller.js";

const KEY = "el-sounds-2222bbbb";

let dir: string;
let rec: string;
let srv: RunningServer;
let bare: RunningServer;
let settings: UserSettings;
const tools = toolCaller();
const bareTools = toolCaller();
/** Every paid request the fake ElevenLabs got. */
const asked: { path: string; query: string; body: Record<string, unknown> }[] = [];
/** The fake account ran out of credits. */
let broke = false;
/** Every URL asked of the fake catalog. */
const fetched: string[] = [];

/** A real MP3 of `seconds` (a tone whose pitch changes with every request, so no two files are equal). */
async function tone(seconds: number): Promise<Buffer> {
  const file = path.join(dir, "fake-eleven", `${asked.length}.mp3`);
  await mkdir(path.dirname(file), { recursive: true });
  await runFfmpeg(["-y", "-f", "lavfi", "-i", `sine=f=${300 + asked.length * 40}:d=${seconds.toFixed(2)}:sample_rate=44100`, "-c:a", "libmp3lame", "-b:a", "64k", file]);
  return readFile(file);
}

/** FAKE ElevenLabs: sound generation and music answer audio bytes, as long as what was asked. */
async function fakeEleven(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if ((init.headers?.["xi-api-key"] ?? "") !== KEY) return json({ detail: { status: "invalid_api_key", message: "Invalid API key" } }, 401);
  const u = new URL(url);
  if (init.method !== "POST" || (u.pathname !== EFFECT_API.path && u.pathname !== MUSIC_API.path)) return json({}, 404);
  if (broke) return json({ detail: { status: "quota_exceeded", message: "This request exceeds your quota." } }, 401);
  const body = JSON.parse(init.body!) as Record<string, unknown>;
  const seconds = u.pathname === MUSIC_API.path ? Number(body.music_length_ms) / 1000 : Number(body.duration_seconds ?? 1.2);
  const audio = await tone(seconds);
  asked.push({ path: u.pathname, query: u.search, body });
  return new Response(new Uint8Array(audio), { headers: { "content-type": "audio/mpeg" } });
}

const OV_EFFECT = {
  id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  title: "Whoosh 01",
  url: "https://cdn.example/whoosh.mp3",
  creator: "soundmaker",
  license: "by",
  license_version: "4.0",
  license_url: "https://creativecommons.org/licenses/by/4.0/",
  attribution: '"Whoosh 01" by soundmaker is licensed under CC BY 4.0.',
  foreign_landing_url: "https://freesound.org/s/1",
  genres: null,
  tags: [{ name: "whoosh" }, { name: "swish" }],
  duration: 900,
  filetype: "mp3",
};
let catalogMp3: Buffer;
const fakeCatalog = async (url: string): Promise<Response> => {
  fetched.push(url);
  if (url.startsWith("https://api.openverse.org/")) return Response.json({ result_count: 1, page_count: 1, results: [OV_EFFECT] });
  if (url === OV_EFFECT.url) return new Response(new Uint8Array(catalogMp3), { headers: { "content-type": "audio/mpeg", "content-length": String(catalogMp3.length) } });
  return new Response("not found", { status: 404 });
};

const post = (s: RunningServer, route: string, body: unknown) => fetch(s.url + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const made = async (route: string, body: unknown): Promise<MadeSound> => {
  const r = await post(srv, route, body);
  expect(r.status, await r.clone().text()).toBe(200);
  return (await r.json()) as MadeSound;
};
const project = async (s = srv): Promise<Project> => ((await (await fetch(s.url + "/api/project")).json()) as ProjectSnapshot).project;
const effectsOf = async () => ((await (await fetch(srv.url + "/api/recursos")).json()) as RecursosState).categories.find((c) => c.id === "efeitos")!.items;

async function serverFor(name: string, o: { key: boolean; caller: ReturnType<typeof toolCaller> }): Promise<{ srv: RunningServer; settings: UserSettings; rec: string }> {
  const proj = path.join(dir, name);
  await mkdir(proj, { recursive: true });
  await runFfmpeg(["-y", "-f", "lavfi", "-i", "sine=f=220:d=10:sample_rate=44100", path.join(proj, "voice.wav")]);
  const file = path.join(proj, "sounds.chris");
  await writeFile(
    file,
    JSON.stringify({ assets: [{ id: "voice", type: "audio", path: "voice.wav" }], tracks: [{ id: "v1", name: "Base" }], clips: [{ id: "c1", asset: "voice", track: "v1", start: 0, in: 0, out: 10 }], editor: { playhead: 2 } }),
  );
  const st = await new UserSettings(path.join(dir, `${name}-user`, "settings.json")).load();
  if (o.key) await st.addElevenLabsKey(KEY);
  const recursosDir = path.join(dir, `${name}-recursos`);
  const s = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings: st,
    recursosDir,
    renderHyperframes: false,
    encoderProbe: async () => false,
    elevenLabsFetch: fakeEleven as never,
    catalogFetch: fakeCatalog as never,
    agentQuery: o.caller.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
  });
  await o.caller.start(s.url);
  return { srv: s, settings: st, rec: recursosDir };
}

beforeAll(async () => {
  dir = await freshDir("sounds");
  catalogMp3 = await tone(0.9);
  ({ srv, settings, rec } = await serverFor("proj", { key: true, caller: tools }));
  ({ srv: bare } = await serverFor("bare", { key: false, caller: bareTools }));
});

afterAll(async () => {
  await srv?.close();
  await bare?.close();
});

describe("sounds made to order: what is asked and what it costs (pure)", () => {
  it("a sound effect: the description, a duration inside the limits or none, the model", () => {
    expect(effectRequest({ text: "  fast   whoosh " })).toEqual({
      kind: "effect",
      path: EFFECT_API.path,
      query: "output_format=mp3_44100_128",
      body: { text: "fast whoosh", prompt_influence: EFFECT_API.influence, model_id: EFFECT_API.model },
      seconds: undefined,
    });
    expect(effectRequest({ text: "pop", seconds: 2.26, influence: 3 }).body).toEqual({ text: "pop", duration_seconds: 2.3, prompt_influence: 1, model_id: EFFECT_API.model });
    expect(effectRequest({ text: "pop", seconds: 0.1 }).seconds).toBe(EFFECT_API.minSeconds);
    expect(effectRequest({ text: "pop", seconds: 500 }).seconds).toBe(EFFECT_API.maxSeconds);
    expect(effectRequest({ text: "x".repeat(2000) }).body.text).toHaveLength(EFFECT_API.maxChars);
  });

  it("music: the length in milliseconds inside the limits, instrumental unless asked otherwise", () => {
    expect(musicRequest({ prompt: "lofi", seconds: 42.4 })).toMatchObject({ kind: "music", path: MUSIC_API.path, body: { prompt: "lofi", music_length_ms: 42_000, force_instrumental: true, model_id: MUSIC_API.model }, seconds: 42 });
    expect(musicRequest({ prompt: "lofi", seconds: 30, instrumental: false }).body.force_instrumental).toBe(false);
    expect(musicSeconds(1)).toBe(MUSIC_API.minSeconds);
    expect(musicSeconds(5000)).toBe(MUSIC_API.maxSeconds);
    // No video yet: half a minute.
    expect(musicSeconds(0)).toBe(30);
    expect(musicSeconds(undefined)).toBe(30);
  });

  it("the estimate: by the second, or a fixed price when ElevenLabs chooses the length", () => {
    expect(effectCredits(undefined)).toBe(EFFECT_CREDITS_AUTO);
    expect(effectCredits(2)).toBe(2 * EFFECT_CREDITS_PER_SECOND);
    expect(effectCredits(1000)).toBe(EFFECT_API.maxSeconds * EFFECT_CREDITS_PER_SECOND);
    expect(musicCredits(60)).toBe(60 * MUSIC_CREDITS_PER_SECOND);
    expect(musicCredits(100_000)).toBe(MUSIC_API.maxSeconds * MUSIC_CREDITS_PER_SECOND);
  });

  it("the same request has the same id; another take, length or description has another", () => {
    const a = soundId(effectRequest({ text: "fast whoosh", seconds: 1 }));
    expect(soundId(effectRequest({ text: " fast  whoosh ", seconds: 1 }))).toBe(a);
    expect(soundId(effectRequest({ text: "fast whoosh", seconds: 1 }), 2)).not.toBe(a);
    expect(soundId(effectRequest({ text: "fast whoosh", seconds: 2 }))).not.toBe(a);
    expect(soundId(effectRequest({ text: "fast whoosh" }))).not.toBe(a);
    expect(soundId(musicRequest({ prompt: "fast whoosh", seconds: 3 }))).not.toBe(a);
  });

  it("every shortcut has its label in the interface's language; a file name is safe on every system", () => {
    for (const c of EFFECT_CHIPS) expect(t(`sounds.chip.${c.id}`)).toBeTruthy();
    expect(EFFECT_CHIPS.map((c) => c.id)).toEqual(["whoosh", "pop", "click", "riser", "impact", "applause"]);
    expect(soundFileBase('Fast "whoosh": air/rush?')).toBe("Fast whoosh air rush");
    expect(soundFileBase("música épica!")).toBe("música épica");
  });
});

describe("sounds made to order: the server", () => {
  it("says whether a key is set up", async () => {
    expect(await (await fetch(srv.url + "/api/sounds")).json()).toEqual({ hasKey: true });
    expect(await (await fetch(bare.url + "/api/sounds")).json()).toEqual({ hasKey: false });
  });

  it("makes a sound effect: one request to ElevenLabs, a file of the resources' sound effects folder", async () => {
    const s = await made("/api/sounds/effect", { text: "fast whoosh", seconds: 1 });
    expect(s).toMatchObject({ kind: "effect", path: "Sound effects/fast whoosh.mp3", text: "fast whoosh", take: 1, seconds: 1, credits: EFFECT_CREDITS_PER_SECOND, cached: false });
    expect(asked).toEqual([{ path: EFFECT_API.path, query: "?output_format=mp3_44100_128", body: { text: "fast whoosh", duration_seconds: 1, prompt_influence: EFFECT_API.influence, model_id: EFFECT_API.model } }]);
    expect(existsSync(path.join(rec, "Sound effects", "fast whoosh.mp3"))).toBe(true);
    // The resources list shows it, with where it came from.
    await expect.poll(async () => (await effectsOf()).map((i) => ({ name: i.name, kind: i.kind, license: i.license, catalogId: i.catalogId }))).toEqual([{ name: "fast whoosh", kind: "audio", license: "ElevenLabs", catalogId: `eleven:${s.id}` }]);
    expect((await effectsOf())[0].duration).toBeCloseTo(1, 0);
    // The project's cache keeps it too, as a costly kind.
    expect(await readdir(path.join(dir, "proj", ".chris-cache", "sounds"))).toEqual([`${s.id}.mp3`]);
    const usage = (await (await fetch(srv.url + "/api/cache")).json()) as CacheUsage;
    expect(usage.kinds.find((k) => k.id === "sounds")).toMatchObject({ costly: true });
    expect(usage.kinds.find((k) => k.id === "sounds")!.bytes).toBeGreaterThan(1000);
  });

  it("the same request is paid once: from the resources, then from the cache, never from ElevenLabs again", async () => {
    const again = await made("/api/sounds/effect", { text: "fast whoosh", seconds: 1 });
    expect(again).toMatchObject({ path: "Sound effects/fast whoosh.mp3", credits: 0, cached: true });
    // Two clicks at once on a new request: one request.
    const [a, b] = await Promise.all([made("/api/sounds/effect", { text: "double click" }), made("/api/sounds/effect", { text: "double click" })]);
    expect(a.path).toBe(b.path);
    expect(asked).toHaveLength(2);
    // The person deleted the file from the resources: the cache brings it back.
    expect((await fetch(`${srv.url}/api/recursos?path=${encodeURIComponent(again.path)}`, { method: "DELETE" })).status).toBe(200);
    expect(existsSync(path.join(rec, "Sound effects", "fast whoosh.mp3"))).toBe(false);
    const back = await made("/api/sounds/effect", { text: "fast whoosh", seconds: 1 });
    expect(back).toMatchObject({ path: "Sound effects/fast whoosh.mp3", credits: 0, cached: true });
    expect(existsSync(path.join(rec, "Sound effects", "fast whoosh.mp3"))).toBe(true);
    expect(asked).toHaveLength(2);
  });

  it("\"Another\" is the next take: a new request and a new file", async () => {
    const s = await made("/api/sounds/effect", { text: "fast whoosh", seconds: 1, take: 2 });
    expect(s).toMatchObject({ path: "Sound effects/fast whoosh 2.mp3", take: 2, credits: EFFECT_CREDITS_PER_SECOND, cached: false });
    expect(asked).toHaveLength(3);
    expect(await readFile(path.join(rec, "Sound effects", "fast whoosh 2.mp3"))).not.toEqual(await readFile(path.join(rec, "Sound effects", "fast whoosh.mp3")));
  });

  it("makes music: the length asked for, no vocals, a file of the resources' music folder", async () => {
    const s = await made("/api/sounds/music", { prompt: "warm lo-fi, mellow keys", seconds: 4 });
    expect(s).toMatchObject({ kind: "music", path: "Music/warm lo-fi mellow keys.mp3", seconds: 4, credits: 4 * MUSIC_CREDITS_PER_SECOND, cached: false });
    expect(asked.at(-1)).toEqual({ path: MUSIC_API.path, query: "?output_format=mp3_44100_128", body: { prompt: "warm lo-fi, mellow keys", music_length_ms: 4000, force_instrumental: true, model_id: MUSIC_API.model } });
    expect(existsSync(path.join(rec, "Music", "warm lo-fi mellow keys.mp3"))).toBe(true);
    // With vocals it is another request.
    const sung = await made("/api/sounds/music", { prompt: "warm lo-fi, mellow keys", seconds: 4, instrumental: false });
    expect(sung.cached).toBe(false);
    expect(asked.at(-1)!.body.force_instrumental).toBe(false);
    expect(asked).toHaveLength(5);
  });

  it("nothing to describe: refused before anything is asked", async () => {
    const r = await post(srv, "/api/sounds/effect", { text: "   " });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toBe(t("sounds.empty"));
    expect(asked).toHaveLength(5);
  });

  it("no credits: ElevenLabs' reason is the answer, and nothing is kept", async () => {
    broke = true;
    try {
      const r = await post(srv, "/api/sounds/effect", { text: "glass breaking" });
      expect(r.ok).toBe(false);
      const { error } = (await r.json()) as { error: string };
      expect(error).toContain(t("eleven.noCredits"));
      expect(existsSync(path.join(rec, "Sound effects", "glass breaking.mp3"))).toBe(false);
      // What was already made still answers.
      expect(await made("/api/sounds/effect", { text: "fast whoosh", seconds: 1 })).toMatchObject({ cached: true, credits: 0 });
    } finally {
      broke = false;
    }
    expect(asked).toHaveLength(5);
  });

  it("no key: says so with the way to Settings, and asks nothing", async () => {
    const r = await post(bare, "/api/sounds/music", { prompt: "anything", seconds: 5 });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: t("eleven.noKey"), code: "no-key" });
    expect(asked).toHaveLength(5);
  });

  it("the key never leaves the server", async () => {
    for (const route of ["/api/sounds", "/api/recursos", "/api/settings"]) expect(await (await fetch(srv.url + route)).text()).not.toContain(KEY);
    expect(settings.elevenLabsKeys).toHaveLength(1);
  });
});

describe("the free catalog of sound effects", () => {
  it("searches Openverse's sound effects and downloads one into its own resources folder", async () => {
    const r = (await (await fetch(srv.url + "/api/catalog/search?kind=effects&q=whoosh&commercial=1")).json()) as { provider: string; tracks: { id: string; title: string; duration: number; license: string; downloaded?: string }[]; genres: unknown[] };
    const url = new URL(fetched.at(-1)!);
    expect(url.origin + url.pathname).toBe("https://api.openverse.org/v1/audio/");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ category: "sound_effect", q: "whoosh", license_type: "commercial" });
    expect(r).toMatchObject({ provider: "openverse", genres: [], tracks: [{ id: `openverse:${OV_EFFECT.id}`, title: "Whoosh 01", duration: 0.9, license: "CC BY 4.0" }] });
    // Music searches still ask for music.
    await fetch(srv.url + "/api/catalog/search?provider=openverse&q=calm");
    expect(new URL(fetched.at(-1)!).searchParams.get("category")).toBe("music");

    const d = await post(srv, "/api/catalog/download", { id: `openverse:${OV_EFFECT.id}`, category: "efeitos" });
    expect(d.status).toBe(201);
    expect(await d.json()).toMatchObject({ path: "Sound effects/Whoosh 01 - soundmaker.mp3" });
    expect(existsSync(path.join(rec, "Sound effects", "Whoosh 01 - soundmaker.mp3"))).toBe(true);
    expect(existsSync(path.join(rec, "Music", "Whoosh 01 - soundmaker.mp3"))).toBe(false);
  });
});

interface Placed {
  file: string;
  asset?: string;
  clip?: string;
  track?: string;
  start?: number;
  end?: number;
  seconds?: number;
  take: number;
  credits: number;
  cached?: boolean;
  note: string;
}

describe("the assistant's sound tools", () => {
  it("are part of the editor's tools, and told as capabilities with what they cost", async () => {
    expect(await tools.tools()).toEqual(expect.arrayContaining(["estimate_sounds", "generate_sound_effect", "generate_music", "search_sound_effects", "use_sound_effect"]));
    const caps = textOf(await tools.call("get_capabilities", {}));
    expect(caps).toContain("generate_sound_effect");
    expect(caps).toContain("generate_music");
  });

  it("estimate_sounds: the cost of a list, nothing spent, what was already made is free", async () => {
    const n = asked.length;
    const e = await tools.json<{ effects: { seconds: number | string; credits: number; alreadyMade?: boolean }[]; music: { seconds: number; credits: number }[]; total: number; hasKey: boolean; note: string }>("estimate_sounds", {
      effects: [{ text: "fast whoosh", seconds: 1 }, { text: "soft bubbly pop" }, { text: "riser", seconds: 2 }],
      music: [{}, { prompt: "epic", seconds: 20 }],
    });
    expect(e.effects).toMatchObject([
      { seconds: 1, credits: 0, alreadyMade: true },
      { seconds: "automatic", credits: EFFECT_CREDITS_AUTO },
      { seconds: 2, credits: 2 * EFFECT_CREDITS_PER_SECOND },
    ]);
    // Music with no length: the edit's (10 s).
    expect(e.music).toMatchObject([
      { seconds: 10, credits: 10 * MUSIC_CREDITS_PER_SECOND },
      { seconds: 20, credits: 20 * MUSIC_CREDITS_PER_SECOND },
    ]);
    expect(e.total).toBe(EFFECT_CREDITS_AUTO + 2 * EFFECT_CREDITS_PER_SECOND + 30 * MUSIC_CREDITS_PER_SECOND);
    expect(e.hasKey).toBe(true);
    expect(e.note).toMatch(/free ElevenLabs plan/);
    expect(asked).toHaveLength(n);
  });

  it("generate_sound_effect: a clip on the Effects track at the time asked, at 70 %; overlapping ones get a second track", async () => {
    const n = asked.length;
    const a = await tools.json<Placed>("generate_sound_effect", { text: "soft bubbly pop", place: { start: 1.5 }, name: "Pop" });
    expect(asked).toHaveLength(n + 1);
    expect(asked.at(-1)!.body).toEqual({ text: "soft bubbly pop", prompt_influence: EFFECT_API.influence, model_id: EFFECT_API.model });
    expect(a).toMatchObject({ file: "Sound effects/Pop.mp3", start: 1.5, take: 1, credits: EFFECT_CREDITS_AUTO });
    expect(a.end! - a.start!).toBeCloseTo(1.2, 0);
    let p = await project();
    const clip = p.clips.find((c) => c.id === a.clip)!;
    expect(clip).toMatchObject({ asset: a.asset, track: a.track, start: 1.5, name: "Pop", audio: { volume: EFFECT_VOLUME } });
    expect(p.tracks.find((tt) => tt.id === a.track)!.name).toBe(t("cat.effectsTrack"));
    expect(p.assets.find((x) => x.id === a.asset)).toMatchObject({ type: "audio", license: "ElevenLabs" });

    // Default place: the playhead (2 s). It overlaps the pop: a second Effects track.
    const b = await tools.json<Placed>("generate_sound_effect", { text: "fast whoosh", seconds: 1, volume: 0.5 });
    expect(b).toMatchObject({ file: "Sound effects/fast whoosh.mp3", start: 2, credits: 0, cached: true });
    expect(b.end).toBeCloseTo(3, 0);
    expect(asked).toHaveLength(n + 1);
    p = await project();
    expect(p.clips.find((c) => c.id === b.clip)!.audio).toMatchObject({ volume: 0.5 });
    expect(p.tracks.find((tt) => tt.id === b.track)!.name).toBe(`${t("cat.effectsTrack")} 2`);

    // Only the file: nothing on the timeline.
    const clips = p.clips.length;
    const c = await tools.json<Placed>("generate_sound_effect", { text: "soft bubbly pop", place: false });
    expect(c).toMatchObject({ file: "Sound effects/Pop.mp3", cached: true });
    expect(c.clip).toBeUndefined();
    expect((await project()).clips).toHaveLength(clips);
    expect(asked).toHaveLength(n + 1);
  });

  it("generate_sound_effect: a wrong track is refused before paying; a failure says why", async () => {
    const n = asked.length;
    const r = await tools.call("generate_sound_effect", { text: "thunder", place: { track: "nope" } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/no track "nope"/);
    broke = true;
    try {
      const f = await tools.call("generate_sound_effect", { text: "thunder" });
      expect(f.isError).toBe(true);
      expect(textOf(f)).toContain(t("eleven.noCredits"));
    } finally {
      broke = false;
    }
    expect(asked).toHaveLength(n);
  });

  it("generate_music: the edit's length by default, under the edit like catalog music", async () => {
    const n = asked.length;
    const m = await tools.json<Placed & { instrumental: boolean }>("generate_music", { prompt: "calm piano, 70 bpm", name: "Calm piano" });
    expect(asked).toHaveLength(n + 1);
    expect(asked.at(-1)!.body).toEqual({ prompt: "calm piano, 70 bpm", music_length_ms: 10_000, force_instrumental: true, model_id: MUSIC_API.model });
    expect(m).toMatchObject({ file: "Music/Calm piano.mp3", seconds: 10, instrumental: true, start: 0, credits: 10 * MUSIC_CREDITS_PER_SECOND });
    const p = await project();
    const clip = p.clips.find((c) => c.id === m.clip)!;
    expect(clip).toMatchObject({ start: 0, name: "Calm piano", audio: { volume: 0.3, duck: {} }, transitionOut: { type: "dissolve", duration: 2 } });
    expect(p.tracks.find((tt) => tt.id === clip.track)!.name).toBe(t("cat.music"));
    // Asked again: nothing paid.
    const again = await tools.json<Placed>("generate_music", { prompt: "calm piano, 70 bpm", place: false });
    expect(again).toMatchObject({ credits: 0, cached: true });
    expect(asked).toHaveLength(n + 1);
  });

  it("search_sound_effects and use_sound_effect: a free effect at a time, with its credit", async () => {
    const n = asked.length;
    const s = await tools.json<{ total: number; effects: { id: string; title: string; seconds: number; license: string; commercial: boolean; downloaded: boolean }[] }>("search_sound_effects", { q: "whoosh" });
    expect(new URL(fetched.at(-1)!).searchParams.get("category")).toBe("sound_effect");
    expect(s.effects).toMatchObject([{ id: `openverse:${OV_EFFECT.id}`, title: "Whoosh 01", seconds: 0.9, license: "CC BY 4.0", commercial: true, downloaded: true }]);
    const u = await tools.json<Placed>("use_sound_effect", { id: s.effects[0].id, start: 6 });
    expect(u).toMatchObject({ file: "Sound effects/Whoosh 01 - soundmaker.mp3", start: 6 });
    const p = await project();
    expect(p.clips.find((c) => c.id === u.clip)).toMatchObject({ start: 6, audio: { volume: EFFECT_VOLUME } });
    expect(p.assets.find((a) => a.id === u.asset)).toMatchObject({ license: "CC BY 4.0", credit: OV_EFFECT.attribution, source: OV_EFFECT.foreign_landing_url });
    // The person's own effects are placed with use_recurso too.
    const r = await tools.json<{ ok: boolean; clip: string }>("use_recurso", { path: "Sound effects/fast whoosh 2.mp3", category: "efeitos" });
    expect((await project()).clips.find((c) => c.id === r.clip)).toMatchObject({ start: 2, audio: { volume: EFFECT_VOLUME } });
    expect(asked).toHaveLength(n);
  });

  it("without a key: the paid tools say what to do and spend nothing; the free search still works", async () => {
    const n = asked.length;
    for (const [name, input] of [
      ["generate_sound_effect", { text: "pop" }],
      ["generate_music", { prompt: "lofi" }],
    ] as const) {
      const r = await bareTools.call(name, input);
      expect(r.isError, name).toBe(true);
      expect(textOf(r), name).toMatch(/Settings → Transcription/);
    }
    expect((await bareTools.json<{ hasKey: boolean; total: number }>("estimate_sounds", { effects: [{ text: "pop" }] })).hasKey).toBe(false);
    expect((await bareTools.json<{ total: number }>("search_sound_effects", { q: "pop" })).total).toBe(1);
    expect((await project(bare)).clips).toHaveLength(1);
    expect(asked).toHaveLength(n);
  });
});
