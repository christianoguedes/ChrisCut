/**
 * Narration for the assistant (src/server/narration.ts): voices, the estimate,
 * and text to speech that becomes a file, an asset, a clip and a transcript.
 * ElevenLabs is a fake (as in test/tts.test.ts; never the real API): its speech
 * is a real MP3 made by ffmpeg, as long as the text takes at 0.05 s a character.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { buildScript, captionsFromScript, type ScriptSources } from "../src/core/script.js";
import type { TranscriptBundle } from "../src/core/transcript.js";
import { t } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { narrationExtension, NARRATION_MAX_CHARS } from "../src/server/narration.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ProjectSnapshot } from "../src/server/types.js";
import { freshDir } from "./helpers.js";
import { textOf, toolCaller } from "./tool-caller.js";

const KEY = "el-narration-1111aaaa";
const CHAR = 0.05;

let dir: string;
let proj: string;
let srv: RunningServer;
let settings: UserSettings;
const tools = toolCaller();
/** Every paid request the fake ElevenLabs got. */
const spoken: { voice: string; body: { text: string; model_id: string; voice_settings: { speed: number; stability: number } } }[] = [];

/** Characters with 0.05 s each (the tags included, as ElevenLabs aligns them). */
function alignment(text: string) {
  const characters = [...text];
  return { characters, character_start_times_seconds: characters.map((_, i) => i * CHAR), character_end_times_seconds: characters.map((_, i) => (i + 1) * CHAR) };
}

/** A real MP3 as long as the text (a tone whose pitch depends on the text, so two texts never give the same file). */
async function speech(text: string): Promise<Buffer> {
  const file = path.join(dir, "fake-eleven", `${spoken.length}.mp3`);
  await mkdir(path.dirname(file), { recursive: true });
  const seconds = ([...text].length * CHAR + 0.2).toFixed(2);
  await runFfmpeg(["-y", "-f", "lavfi", "-i", `sine=f=${200 + (text.length % 50) * 10}:d=${seconds}:sample_rate=44100`, "-c:a", "libmp3lame", "-b:a", "64k", file]);
  return readFile(file);
}

/** FAKE ElevenLabs: one account (Creator, 100 000 credits, 1200 used), three voices, a shared library and speech. */
async function fakeEleven(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if ((init.headers?.["xi-api-key"] ?? "") !== KEY) return json({ detail: { status: "invalid_api_key", message: "Invalid API key" } }, 401);
  const u = new URL(url);
  if (u.pathname === "/v1/user/subscription") return json({ tier: "creator", character_count: 1200, character_limit: 100000 });
  if (u.pathname === "/v1/voices")
    return json({
      voices: [
        { voice_id: "clara", name: "Clara", category: "cloned", is_owner: true, preview_url: "https://storage.example/clara.mp3", labels: { gender: "female", accent: "brazilian" } },
        { voice_id: "rachel", name: "Rachel", category: "premade", preview_url: "https://storage.example/rachel.mp3" },
      ],
    });
  if (u.pathname === "/v1/shared-voices") return json({ voices: [{ voice_id: "livia", name: "Lívia", gender: "female", language: u.searchParams.get("language"), preview_url: null }] });
  const m = /^\/v1\/text-to-speech\/([^/]+)\/with-timestamps$/.exec(u.pathname);
  if (m && init.method === "POST") {
    const body = JSON.parse(init.body!) as (typeof spoken)[number]["body"];
    if (m[1] === "broken") return json({ detail: { status: "voice_not_found", message: "A voice with that id does not exist" } }, 404);
    const audio = await speech(body.text);
    spoken.push({ voice: m[1], body });
    return json({ audio_base64: audio.toString("base64"), alignment: alignment(body.text) });
  }
  return json({}, 404);
}

const snapshot = async () => (await (await fetch(srv.url + "/api/project")).json()) as ProjectSnapshot;
const project = async (): Promise<Project> => (await snapshot()).project;
const putProject = async (p: unknown) => {
  const r = await fetch(srv.url + "/api/project", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
  expect(r.status).toBe(200);
};
const transcriptOf = async (assetId: string) => {
  const r = await fetch(`${srv.url}/api/transcripts/${assetId}`);
  return r.status === 200 ? ((await r.json()) as TranscriptBundle) : null;
};

interface Narrated {
  asset: string;
  file: string;
  clip?: string;
  track?: string;
  start?: number;
  end?: number;
  captions?: number;
  seconds: number;
  words: number;
  voice: { id: string; name?: string };
  model: string;
  credits: number;
  cached?: boolean;
  note: string;
}

beforeAll(async () => {
  dir = await freshDir("narration");
  proj = path.join(dir, "proj");
  await mkdir(proj, { recursive: true });
  const file = path.join(proj, "narrated.chris");
  await writeFile(file, JSON.stringify({ format: { aspect: "9:16" }, tracks: [{ id: "v1", name: "Base" }], editor: { playhead: 2 } }));
  settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    renderHyperframes: false,
    encoderProbe: async () => false,
    elevenLabsFetch: fakeEleven as never,
    agentQuery: tools.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
  });
  await tools.start(srv.url);
});

afterAll(async () => {
  await srv?.close();
});

describe("narration: before paying", () => {
  it("the tools are the editor's, for every assistant", async () => {
    expect(await tools.tools()).toEqual(expect.arrayContaining(["list_voices", "estimate_narration", "generate_narration", "find_beats"]));
  });

  it("without a key: the voices say so and nothing is generated, in words the assistant can pass on", async () => {
    const v = await tools.json<{ hasKey: boolean; voices: unknown[]; note: string }>("list_voices");
    expect(v).toMatchObject({ hasKey: false, voices: [], narrator: null });
    expect(v.note).toMatch(/Settings → Transcription/);
    const r = await tools.call("generate_narration", { text: "Olá, pessoal.", voiceId: "clara" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/No ElevenLabs key.*nothing was generated/);
    expect(spoken).toHaveLength(0);
  });

  it("estimates the seconds and the credits of a text without spending any", async () => {
    const text = "[excited] Hoje vamos falar de edição de vídeo."; // 36 characters said
    const e = await tools.json<{ seconds: number; characters: number; words: number; speed: number; credits: { expressive: number; fast: number; chosen?: number }; note?: string }>("estimate_narration", { text, model: "fast" });
    expect(e.characters).toBe(36);
    expect(e.words).toBe(7);
    expect(e.seconds).toBeCloseTo(36 / 14.5, 1);
    // The tone tag is paid with the expressive model, and left out with the fast one (half price).
    expect(e.credits).toEqual({ expressive: text.length, fast: 18, chosen: 18 });
    expect(e.note).toBeUndefined();
    expect((await tools.json<{ seconds: number }>("estimate_narration", { text, speed: 1.2 })).seconds).toBeCloseTo(36 / 14.5 / 1.2, 1);
    expect((await tools.json<{ note: string }>("estimate_narration", { text: "palavra ".repeat(500) })).note).toContain(String(NARRATION_MAX_CHARS));
    expect(spoken).toHaveLength(0);
  });

  it("lists the voices the plan can use, the narrator, the cast and the credits left", async () => {
    await settings.addElevenLabsKey(KEY);
    const v = await tools.json<{ hasKey: boolean; account: Record<string, unknown>; narrator: unknown; cast: unknown[]; voices: { id: string; name: string; category: string; language?: string }[] }>("list_voices", { language: "pt-BR" });
    expect(v.hasKey).toBe(true);
    expect(v.account).toEqual({ plan: "creator", creditsUsed: 1200, creditsLimit: 100000, creditsLeft: 98800 });
    expect(v.narrator).toBeNull();
    expect(v.voices.map((x) => x.id)).toEqual(["clara", "rachel", "livia"]);
    expect(v.voices[0]).toEqual({ id: "clara", name: "Clara", category: "own", gender: "female", accent: "brazilian" });
    // The shared library was asked in the language given.
    expect(v.voices[2]).toMatchObject({ category: "library", language: "pt" });
    expect(spoken).toHaveLength(0);
  });

  it("no narrator and no voice: refuses and says how to get one", async () => {
    const r = await tools.call("generate_narration", { text: "Olá, pessoal." });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/no narrator and no voiceId.*list_voices.*\/narrator/s);
    expect(spoken).toHaveLength(0);
    expect((await project()).assets).toHaveLength(0);
  });
});

describe("narration: text to speech on the timeline", () => {
  const TEXT = "Hoje vamos falar de edição. É muito fácil!";
  let first: Narrated;

  it("creates the file, the asset, the clip at the playhead on a new narration track, and the transcript", async () => {
    first = await tools.json<Narrated>("generate_narration", { text: TEXT, voiceId: "clara" });
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatchObject({ voice: "clara", body: { text: TEXT, model_id: "eleven_v3", voice_settings: { speed: 1, stability: 0.5 } } });
    expect(first).toMatchObject({ words: 8, voice: { id: "clara" }, model: "expressive", credits: TEXT.length, start: 2 });
    expect(first.cached).toBeUndefined();

    // The file: in the project's narration folder (named in the app's language), named after the first words.
    expect(first.file).toBe(`${folderName("narration")}/Hoje vamos falar de edição É.mp3`);
    expect(existsSync(path.join(proj, first.file))).toBe(true);

    const snap = await snapshot();
    const p = snap.project;
    const asset = p.assets.find((a) => a.id === first.asset)!;
    expect(asset).toMatchObject({ type: "audio", path: first.file });
    const seconds = snap.media[first.asset].duration;
    expect(seconds).toBeGreaterThan([...TEXT].length * CHAR);
    expect(first.seconds).toBeCloseTo(seconds, 2);

    // The clip: the whole file, at the playhead, on a track made for narration under the picture.
    const clip = p.clips.find((c) => c.id === first.clip)!;
    expect(clip).toMatchObject({ asset: first.asset, track: first.track, start: 2, in: 0 });
    expect(clip.out).toBeCloseTo(seconds, 2);
    expect(first.end).toBeCloseTo(2 + seconds, 2);
    expect(p.tracks[0]).toMatchObject({ id: first.track, name: t("narration.track") });
    expect(p.tracks.map((x) => x.id)).toEqual([first.track, "v1"]);

    // The transcript: the words with ElevenLabs' times, where transcription keeps its own.
    const b = (await transcriptOf(first.asset))!;
    expect(b.analysis).toBeNull();
    expect(b.transcript).toMatchObject({ assetId: first.asset, model: "eleven_v3", engine: "elevenlabs", language: "en" });
    expect(b.transcript.duration).toBeCloseTo(seconds, 2);
    expect(b.transcript.words.map((w) => w.text)).toEqual(["Hoje", "vamos", "falar", "de", "edição.", "É", "muito", "fácil!"]);
    expect(b.transcript.words[1]).toEqual({ id: 1, text: "vamos", start: 0.25, end: 0.5, type: "word" });
    expect(existsSync(path.join(proj, ".chris-cache", folderName("transcripts"), `${first.asset}.json`))).toBe(true);
    expect((await (await fetch(srv.url + "/api/transcripts")).json()) as unknown[]).toEqual([expect.objectContaining({ assetId: first.asset, hasAnalysis: false })]);
  });

  it("the transcript drives the script and the captions, like a transcribed recording", async () => {
    // The assistant reads the narration's words in the script, at timeline times.
    const script = textOf(await tools.call("get_script"));
    expect(script).toMatch(/0@2\.00 Hoje/);
    expect(script).toMatch(/1@2\.25 vamos/);
    expect(script).toContain("fácil!");

    // The same helpers the Text screen uses make captions from it.
    const snap = await snapshot();
    const b = (await transcriptOf(first.asset))!;
    const scripts: ScriptSources = new Map([[first.asset, { transcript: b.transcript, analysis: b.analysis }]]);
    const doc = buildScript(snap.project, snap.media, scripts);
    expect(doc.tokens.filter((k) => k.kind === "word").map((k) => k.text)).toEqual(b.transcript.words.map((w) => w.text));
    const withCaptions = captionsFromScript(snap.project, snap.media, doc);
    expect(withCaptions.subtitles.items.length).toBeGreaterThan(0);
    expect(withCaptions.subtitles.items.every((s) => s.clip === first.clip)).toBe(true);
    expect(withCaptions.subtitles.items[0].words![0]).toMatchObject({ text: "Hoje", start: 2 });
    expect(withCaptions.subtitles.items.flatMap((s) => s.words!.map((w) => w.text)).join(" ")).toBe(TEXT);
  });

  it("the same text with the same voice is not paid twice", async () => {
    const again = await tools.json<Narrated>("generate_narration", { text: TEXT, voiceId: "clara", place: { start: 20 } });
    expect(spoken).toHaveLength(1);
    expect(again).toMatchObject({ asset: first.asset, file: first.file, credits: 0, cached: true, start: 20 });
    // The same file and asset; a second clip of it, on the same narration track (free at 20 s).
    const p = await project();
    expect(p.assets).toHaveLength(1);
    expect(await readdir(path.join(proj, folderName("narration")))).toHaveLength(1);
    expect(p.clips.map((c) => [c.id, c.track, c.start])).toEqual([[first.clip, first.track, 2], [again.clip, first.track, 20]]);
  });

  it("the narrator is the default voice: its speed, variation and tone are used; captions on request", async () => {
    const p = await project();
    await putProject({ ...p, narrator: { voiceId: "rachel", name: "Rachel", speed: 1.1, variation: "robust", tone: "calm" }, editor: { ...p.editor, playhead: 2.5 } });
    expect((await tools.json<{ narrator: unknown }>("list_voices")).narrator).toEqual({ voiceId: "rachel", name: "Rachel", speed: 1.1, variation: "robust", tone: "calm" });

    const r = await tools.json<Narrated>("generate_narration", { text: "Welcome to the channel.", captions: true, name: "Opening", language: "en-US" });
    expect(spoken).toHaveLength(2);
    // The voice's own tone goes as a tag (the expressive model reads it); the words do not include it.
    expect(spoken[1]).toMatchObject({ voice: "rachel", body: { text: "[calm] Welcome to the channel.", voice_settings: { speed: 1.1, stability: 1 } } });
    expect(r).toMatchObject({ voice: { id: "rachel", name: "Rachel" }, words: 4, file: `${folderName("narration")}/Opening.mp3`, start: 2.5 });

    const after = await project();
    expect(after.assets.find((a) => a.id === r.asset)).toMatchObject({ name: "Opening" });
    // The playhead (2.5 s) is inside the first narration: this one gets a second narration track.
    expect(r.track).not.toBe(first.track);
    expect(after.tracks.slice(0, 2).map((x) => x.name)).toEqual([`${t("narration.track")} 2`, t("narration.track")]);
    expect(after.clips.find((c) => c.id === r.clip)).toMatchObject({ name: "Opening", track: r.track });
    // Captions of this clip only, with each word's time on the timeline.
    const mine = after.subtitles.items.filter((s) => s.clip === r.clip);
    expect(r.captions).toBe(mine.length);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.flatMap((s) => s.words!.map((w) => w.text))).toEqual(["Welcome", "to", "the", "channel."]);
    expect(mine[0].start).toBeCloseTo(2.5 + 7 * CHAR, 2);
    expect(after.subtitles.items).toHaveLength(mine.length);
    expect((await transcriptOf(r.asset))!.transcript.language).toBe("en");
  });

  it("place: false only adds the file; the fast model drops the tags and costs half; a given track is used", async () => {
    const off = await tools.json<Narrated>("generate_narration", { text: "[whispers] Only in the library.", model: "fast", place: false });
    expect(spoken[2]).toMatchObject({ voice: "rachel", body: { text: "Only in the library.", model_id: "eleven_flash_v2_5" } });
    expect(off.credits).toBe(10);
    expect(off.clip).toBeUndefined();
    expect(off.note).toMatch(/Not on the timeline/);
    const p = await project();
    expect(p.assets.some((a) => a.id === off.asset)).toBe(true);
    expect(p.clips.some((c) => c.asset === off.asset)).toBe(false);
    expect(await transcriptOf(off.asset)).not.toBeNull();

    const on = await tools.json<Narrated>("generate_narration", { text: "On the base track.", place: { start: 40, track: "v1" } });
    expect(on).toMatchObject({ track: "v1", start: 40 });
    expect((await tools.call("generate_narration", { text: "Nowhere.", place: { track: "nope" } })).isError).toBe(true);
    expect(spoken).toHaveLength(4);
  });

  it("what ElevenLabs refuses, and a text too long, come back as readable refusals", async () => {
    const n = spoken.length;
    const before = await project();
    const bad = await tools.call("generate_narration", { text: "Hello.", voiceId: "broken" });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toMatch(/^The narration was not generated: /);
    const long = await tools.call("generate_narration", { text: "palavra ".repeat(500) });
    expect(long.isError).toBe(true);
    expect(textOf(long)).toMatch(/paragraph by paragraph/);
    expect(textOf(await tools.call("generate_narration", { text: "[laughs]" }))).toMatch(/nothing to say/);
    expect(spoken).toHaveLength(n);
    expect(await project()).toEqual(before);
  });

  it("one project change per narration (one Ctrl+Z): the asset, the clip and the captions arrive together", async () => {
    const ws = new WebSocket(srv.url.replace("http", "ws") + "/api/events");
    const changes: { reason: string; assets: number; clips: number; captions: number }[] = [];
    const transcripts: string[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("no events socket"));
    });
    ws.onmessage = (m) => {
      const ev = JSON.parse(String(m.data)) as { type: string; reason?: string; assetId?: string; snapshot?: ProjectSnapshot };
      if (ev.type === "project" && ev.reason !== "hello" && ev.reason !== "speech") changes.push({ reason: ev.reason!, assets: ev.snapshot!.project.assets.length, clips: ev.snapshot!.project.clips.length, captions: ev.snapshot!.project.subtitles.items.length });
      if (ev.type === "transcript" && ev.assetId) transcripts.push(ev.assetId);
    };
    try {
      const before = await project();
      const r = await tools.json<Narrated>("generate_narration", { text: "One step back.", place: { start: 60 }, captions: true });
      // The page is told the transcript is there (it loads it for the Text screen).
      await expect.poll(() => transcripts).toEqual([r.asset]);
      expect(changes).toEqual([{ reason: "chat", assets: before.assets.length + 1, clips: before.clips.length + 1, captions: before.subtitles.items.length + r.captions! }]);
    } finally {
      ws.close();
    }
  });

  it("the chat names what each tool did", () => {
    const ext = narrationExtension({} as never);
    expect(ext.label!("list_voices", {})).toBe(t("narration.toolVoices"));
    expect(ext.label!("estimate_narration", { text: "x".repeat(145) })).toBe(t("narration.toolEstimate", { seconds: "10" }));
    expect(ext.label!("generate_narration", { text: "[calm] Welcome to the channel." })).toBe(t("narration.toolGenerate", { short: "Welcome to the channel." }));
  });
});
