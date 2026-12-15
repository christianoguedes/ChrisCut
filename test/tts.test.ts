import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { wordsFrom, type TtsResult, type TtsVoiceList } from "../src/server/tts.js";
import { t } from "../src/i18n/index.js";
import { freshDir } from "./helpers.js";

const FREE = "el-tts-free-1111aaaa";
const PAID = "el-tts-paid-2222bbbb";
const MP3 = Buffer.from("ID3fake-mp3-audio");

let dir: string;
let srv: RunningServer;
let settings: UserSettings;
const calls: { url: string; key: string; body?: Record<string, unknown> }[] = [];

/** "[excited] Oi, tudo?" → characters with 0.05 s each (the tag included, as ElevenLabs aligns it). */
function alignment(text: string) {
  const characters = [...text];
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => i * 0.05),
    character_end_times_seconds: characters.map((_, i) => (i + 1) * 0.05),
  };
}

/** FAKE ElevenLabs: two accounts (Free and Creator), voices, the shared library, samples and speech. */
async function fakeEleven(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
  const key = init.headers?.["xi-api-key"] ?? "";
  calls.push({ url, key, body: init.body ? JSON.parse(init.body) : undefined });
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if (url.startsWith("https://storage.example/")) return new Response(MP3, { status: 200, headers: { "content-type": "audio/mpeg" } });
  if (key !== FREE && key !== PAID) return json({ detail: { status: "invalid_api_key", message: "Invalid API key" } }, 401);
  const u = new URL(url);
  if (u.pathname === "/v1/user/subscription") return json({ tier: key === FREE ? "free" : "creator", character_count: 1200, character_limit: key === FREE ? 10000 : 100000 });
  if (u.pathname === "/v1/voices")
    return json({
      voices: [
        { voice_id: "clara", name: "Clara", category: "cloned", is_owner: true, preview_url: "https://storage.example/clara.mp3", labels: { gender: "female", accent: "brazilian" } },
        { voice_id: "rachel", name: "Rachel", category: "premade", preview_url: "https://storage.example/rachel.mp3" },
        { voice_id: "added", name: "Added", category: "professional", is_owner: false, preview_url: null },
      ],
    });
  if (u.pathname === "/v1/shared-voices") {
    expect(u.searchParams.get("language")).toBe("pt");
    return json({ voices: [{ voice_id: "livia", name: "Lívia", gender: "female", language: "pt", preview_url: "https://storage.example/livia.mp3" }] });
  }
  const m = /^\/v1\/text-to-speech\/([^/]+)\/with-timestamps$/.exec(u.pathname);
  if (m && init.method === "POST") {
    const body = JSON.parse(init.body!) as { text: string };
    if (m[1] === "livia" && key === FREE) return json({ detail: { status: "payment_required", message: "Library voices need a paid plan" } }, 402);
    return json({ audio_base64: MP3.toString("base64"), alignment: alignment(body.text) });
  }
  return json({}, 404);
}

const api = async <T,>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, json: (text ? JSON.parse(text) : undefined) as T };
};

beforeAll(async () => {
  dir = await freshDir("tts");
  await mkdir(path.join(dir, "proj"), { recursive: true });
  const projFile = path.join(dir, "proj", "tts.chris");
  await writeFile(projFile, JSON.stringify({ format: { aspect: "9:16" } }));
  settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: projFile, port: 0, log: false, settings, renderHyperframes: false, encoderProbe: async () => false, elevenLabsFetch: fakeEleven as never });
});

afterAll(async () => {
  await srv?.close();
});

describe("text to speech", () => {
  it("without a key: no voices, and the window can say so", async () => {
    const r = await api<TtsVoiceList>("GET", "/api/tts/voices?lang=pt");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ hasKey: false, account: null, voices: [] });
  });

  it("on the Free plan, the Library voices are listed but not usable", async () => {
    await settings.addElevenLabsKey(FREE);
    const r = await api<TtsVoiceList>("GET", "/api/tts/voices?lang=pt");
    expect(r.json.account).toEqual({ tier: "free", used: 1200, limit: 10000 });
    const by = Object.fromEntries(r.json.voices.map((v) => [v.id, v]));
    expect(by.clara).toMatchObject({ category: "own", usable: true, hasSample: true, gender: "female" });
    expect(by.rachel).toMatchObject({ category: "premade", usable: true });
    expect(by.added).toMatchObject({ category: "library", usable: false, hasSample: false });
    expect(by.livia).toMatchObject({ category: "library", usable: false, language: "pt" });
  });

  it("samples are free: fetched once from the sample URL, without the key, then from disk", async () => {
    const before = calls.length;
    const a = await fetch(`${srv.url}/api/tts/sample/clara`);
    expect(a.status).toBe(200);
    expect(Buffer.from(await a.arrayBuffer())).toEqual(MP3);
    const b = await fetch(`${srv.url}/api/tts/sample/clara`);
    expect(b.status).toBe(200);
    const fetched = calls.slice(before);
    expect(fetched.map((c) => c.url)).toEqual(["https://storage.example/clara.mp3"]);
    expect(fetched[0].key).toBe("");
    expect((await fetch(`${srv.url}/api/tts/sample/added`)).status).toBe(404);
    expect((await fetch(`${srv.url}/api/tts/sample/..%2Fsettings`)).status).toBe(404);
  });

  it("speaks with the tone tag, gives word timings without the tag, and never pays twice", async () => {
    const req = { voiceId: "clara", text: "[excited] Oi, tudo bem?", model: "expressive", speed: 1.1, variation: "creative" };
    const r = await api<TtsResult>("POST", "/api/tts/speak", req);
    expect(r.status).toBe(200);
    expect(r.json.words.map((w) => w.text)).toEqual(["Oi,", "tudo", "bem?"]);
    expect(r.json.words[0].start).toBeCloseTo(0.5, 3);
    expect(r.json.seconds).toBeCloseTo(23 * 0.05, 3);
    expect(r.json.credits).toBe(req.text.length);
    const sent = calls.filter((c) => c.url.includes("/text-to-speech/")).at(-1)!;
    expect(sent.body).toMatchObject({ text: req.text, model_id: "eleven_v3", voice_settings: { stability: 0, speed: 1.1 } });
    expect(sent.url).toContain("/v1/text-to-speech/clara/with-timestamps");

    const n = calls.length;
    const again = await api<TtsResult>("POST", "/api/tts/speak", req);
    expect(again.json.id).toBe(r.json.id);
    expect(again.json.credits).toBe(0);
    expect(calls.length).toBe(n);
    const audio = await fetch(`${srv.url}/tts/${r.json.id}.mp3`);
    expect(Buffer.from(await audio.arrayBuffer())).toEqual(MP3);
    expect(existsSync(path.join(dir, "proj", ".chris-cache", "tts", `${r.json.id}.json`))).toBe(true);
    expect((await fetch(`${srv.url}/tts/../tts.chris`)).status).toBe(404);
  });

  it("the fast model costs half and its speed is kept in range", async () => {
    const r = await api<TtsResult>("POST", "/api/tts/speak", { voiceId: "rachel", text: "Hello there", model: "fast", speed: 3, variation: "robust" });
    expect(r.json.credits).toBe(6);
    const sent = calls.filter((c) => c.url.includes("/text-to-speech/")).at(-1)!;
    expect(sent.body).toMatchObject({ model_id: "eleven_flash_v2_5", voice_settings: { stability: 1, speed: 1.2 } });
  });

  it("a Library voice on Free is refused with a clear reason; a paid key in the list is used next", async () => {
    const r = await api<{ error: string }>("POST", "/api/tts/speak", { voiceId: "livia", text: "Olá", model: "expressive", speed: 1, variation: "natural" });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.json.error).toContain(t("eleven.noCredits").split(" ")[0]);
    await settings.addElevenLabsKey(PAID);
    const ok = await api<TtsResult>("POST", "/api/tts/speak", { voiceId: "livia", text: "Olá", model: "expressive", speed: 1, variation: "natural" });
    expect(ok.status).toBe(200);
    expect(calls.filter((c) => c.url.includes("/text-to-speech/livia")).at(-1)!.key).toBe(PAID);
  });

  it("a bad request is refused before any call", async () => {
    const n = calls.length;
    const r = await api<{ error: string }>("POST", "/api/tts/speak", { voiceId: "", text: "x" });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe(t("tts.badRequest"));
    expect(calls.length).toBe(n);
    const files = await readdir(path.join(dir, "proj", ".chris-cache", "tts"));
    expect(files.every((f) => /^[a-f0-9]{24}\.(mp3|json)$/.test(f))).toBe(true);
  });

  it("words from an alignment skip tags and spaces", () => {
    expect(wordsFrom(alignment("[calm] a  b")).map((w) => [w.text, w.start])).toEqual([
      ["a", 0.35],
      ["b", 0.5],
    ]);
    expect(wordsFrom(null)).toEqual([]);
  });
});
