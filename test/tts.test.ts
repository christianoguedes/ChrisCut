import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ChatItem, ChatState } from "../src/server/types.js";
import { wordsFrom, type TtsVoiceList } from "../src/server/tts.js";
import { fakeAgent } from "./fake-agent.js";
import { t } from "../src/i18n/index.js";
import { freshDir } from "./helpers.js";

const FREE = "el-tts-free-1111aaaa";
const PAID = "el-tts-paid-2222bbbb";
/** A key made without the User › Read permission: it speaks, but cannot say its plan. */
const NOREAD = "el-tts-noread-3333cccc";
const MP3 = Buffer.from("ID3fake-mp3-audio");

let dir: string;
let srv: RunningServer;
let settings: UserSettings;
const agent = fakeAgent();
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
  if (key !== FREE && key !== PAID && key !== NOREAD) return json({ detail: { status: "invalid_api_key", message: "Invalid API key" } }, 401);
  const u = new URL(url);
  if (u.pathname === "/v1/user/subscription" && key === NOREAD) return json({ detail: { status: "missing_permissions", message: "The API key is missing the permission user_read" } }, 401);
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
    expect(u.searchParams.get("language")).toBe("en");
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

const chatState = async () => (await (await fetch(srv.url + "/api/chat")).json()) as ChatState;
type Reply = { isError?: boolean; content: { text: string }[] };
/** One message to the (fake) assistant, which calls these tools; their replies, parsed (an error: its text). */
async function tools(...list: { name: string; input: Record<string, unknown> }[]): Promise<{ error?: string; json?: Record<string, unknown> }[]> {
  agent.script.push([{ tools: list }, { text: "ok" }]);
  const r = await fetch(srv.url + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "narration" }) });
  expect(r.status).toBe(202);
  await expect.poll(async () => (await chatState()).busy).toBe(false);
  return agent.results.at(-1)!.map((x) => {
    const reply = x.result as Reply;
    return reply.isError ? { error: reply.content[0].text } : { json: JSON.parse(reply.content[0].text) as Record<string, unknown> };
  });
}
const audios = async () => (await chatState()).items.filter((i): i is Extract<ChatItem, { kind: "audio" }> => i.kind === "audio");

beforeAll(async () => {
  dir = await freshDir("tts");
  await mkdir(path.join(dir, "proj"), { recursive: true });
  const projFile = path.join(dir, "proj", "tts.chris");
  await writeFile(projFile, JSON.stringify({ format: { aspect: "9:16" } }));
  settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
  srv = await startServer({ projectFile: projFile, port: 0, log: false, settings, renderHyperframes: false, encoderProbe: async () => false, elevenLabsFetch: fakeEleven as never, agentQuery: agent.query });
});

afterAll(async () => {
  await srv?.close();
});

describe("narration: the assistant's voice tools", () => {
  it("without a key: no voices, and narrate says where the key goes, before any call", async () => {
    const [list, say] = await tools({ name: "list_voices", input: {} }, { name: "narrate", input: { folder: "anim/a", text: "Oi" } });
    expect(list.json).toEqual({ hasKey: false, account: null, voices: [] });
    expect(say.error).toContain("Settings › Transcription");
    expect(calls.length).toBe(0);
  });

  it("on the Free plan, only the voices it can use are offered (the Library voices are left out and counted), the best first", async () => {
    await settings.addElevenLabsKey(FREE);
    const [list] = await tools({ name: "list_voices", input: {} });
    const r = list.json as unknown as TtsVoiceList;
    expect(r.account).toEqual({ tier: "free", used: 1200, limit: 10000, plan: "free" });
    expect(r.voices.map((v) => v.id)).toEqual(["clara", "rachel"]);
    expect(r.voices.every((v) => v.usable)).toBe(true);
    const by = Object.fromEntries(r.voices.map((v) => [v.id, v]));
    expect(by.clara).toMatchObject({ category: "own", usable: true, hasSample: true, gender: "female" });
    expect(by.rachel).toMatchObject({ category: "premade", usable: true });
    expect(r.paidOnly).toBe(2);
    expect(r.recommended).toEqual(["clara", "rachel"]);
    expect(r.note).toContain("Free plan");
  });

  it("a sample plays in the chat for free: fetched once from the sample URL, without the key, then from disk", async () => {
    const before = calls.length;
    const [played, paidOnly] = await tools({ name: "voice_sample", input: { voice: "Clara" } }, { name: "voice_sample", input: { voice: "added" } });
    expect(played.json).toMatchObject({ played: "Clara" });
    // A voice the Free plan cannot use is not played as an option.
    expect(paidOnly.error).toContain("plan is Free");
    expect((await audios()).at(-1)).toEqual({ kind: "audio", src: "/api/tts/sample/clara", label: "Clara" });
    const a = await fetch(`${srv.url}/api/tts/sample/clara`);
    expect(a.status).toBe(200);
    expect(Buffer.from(await a.arrayBuffer())).toEqual(MP3);
    const fetched = calls.slice(before);
    expect(fetched.map((c) => c.url)).toEqual(["https://storage.example/clara.mp3"]);
    expect(fetched[0].key).toBe("");
    expect((await fetch(`${srv.url}/api/tts/sample/added`)).status).toBe(404);
    expect((await fetch(`${srv.url}/api/tts/sample/..%2Fsettings`)).status).toBe(404);
  });

  it("narrate saves the speech in the animation's folder, gives word timings without the tone tag, shows it in the chat and never pays twice", async () => {
    const input = { folder: "anim/cofre", text: "[excited] Oi, tudo bem?", voice: "clara", speed: 1.1 };
    const [r] = await tools({ name: "narrate", input });
    expect(r.json).toMatchObject({ file: "sounds/narration.mp3", folder: "anim/cofre", voice: "Clara", credits: input.text.length });
    const words = r.json!.words as { text: string; start: number }[];
    expect(words.map((w) => w.text)).toEqual(["Oi,", "tudo", "bem?"]);
    expect(words[0].start).toBeCloseTo(0.5, 3);
    expect(r.json!.seconds as number).toBeCloseTo(23 * 0.05, 3);
    expect(await readFile(path.join(dir, "proj", "anim", "cofre", "sounds", "narration.mp3"))).toEqual(MP3);
    const sent = calls.filter((c) => c.url.includes("/text-to-speech/")).at(-1)!;
    expect(sent.body).toMatchObject({ text: input.text, model_id: "eleven_v3", voice_settings: { stability: 0.5, speed: 1.1 } });
    expect(sent.url).toContain("/v1/text-to-speech/clara/with-timestamps");
    // In the chat, for the person to hear: the text without the tag.
    const heard = (await audios()).at(-1)!;
    expect(heard.label).toBe("Oi, tudo bem?");
    expect(Buffer.from(await (await fetch(srv.url + heard.src)).arrayBuffer())).toEqual(MP3);

    const n = calls.length;
    const [again] = await tools({ name: "narrate", input: { ...input, name: "beat-1" } });
    expect(again.json).toMatchObject({ file: "sounds/beat-1.mp3", credits: 0 });
    expect(calls.length).toBe(n);
    expect(existsSync(path.join(dir, "proj", "anim", "cofre", "sounds", "beat-1.mp3"))).toBe(true);
    expect((await fetch(`${srv.url}/tts/../tts.chris`)).status).toBe(404);
  });

  it("without a voice it takes the first the account can use; the fast model costs half and its speed is kept in range", async () => {
    const [r, far] = await tools({ name: "narrate", input: { folder: "anim/cofre", text: "Hello there", model: "fast", speed: 1.2, name: "en" } }, { name: "narrate", input: { folder: "anim/cofre", text: "x", speed: 3 } });
    expect(r.json).toMatchObject({ voice: "Clara", credits: 6 });
    expect(calls.filter((c) => c.url.includes("/text-to-speech/")).at(-1)!.body).toMatchObject({ model_id: "eleven_flash_v2_5", voice_settings: { speed: 1.2 } });
    expect(far.error).toBeTruthy();
  });

  it("a Library voice on Free is refused before any call; with a paid key in the list it is tried, and the paid key speaks", async () => {
    const n = calls.length;
    const [no, unknown, outside] = await tools(
      { name: "narrate", input: { folder: "anim/cofre", text: "Olá", voice: "livia" } },
      { name: "narrate", input: { folder: "anim/cofre", text: "Olá", voice: "ninguem" } },
      { name: "narrate", input: { folder: "../fora", text: "Olá" } },
    );
    expect(no.error).toContain("cannot use Library voices");
    expect(unknown.error).toContain('No voice "ninguem"');
    expect(outside.error).toContain("inside the project folder");
    expect(calls.length).toBe(n);
    await settings.addElevenLabsKey(PAID);
    const [ok] = await tools({ name: "narrate", input: { folder: "anim/cofre", text: "Olá", voice: "Lívia", name: "livia" } });
    expect(ok.json).toMatchObject({ voice: "Lívia", file: "sounds/livia.mp3" });
    expect(calls.filter((c) => c.url.includes("/text-to-speech/livia")).at(-1)!.key).toBe(PAID);
    const files = await readdir(path.join(dir, "proj", ".chris-cache", "tts"));
    expect(files.every((f) => /^[a-f0-9]{24}\.(mp3|json)$/.test(f))).toBe(true);
    // One key on a paid plan: the Library is offered, its narrator in the language among the best.
    const [list] = await tools({ name: "list_voices", input: {} });
    const r = list.json as unknown as TtsVoiceList;
    expect(r.account?.plan).toBe("paid");
    expect(r.voices.find((v) => v.id === "livia")).toMatchObject({ usable: true });
    expect(r.paidOnly).toBeUndefined();
    expect(r.recommended?.slice(0, 2)).toEqual(["clara", "livia"]);
  });

  it("a key that cannot read its plan: the sure voices are usable, a Library voice is listed as not sure and tried only when picked", async () => {
    for (const k of settings.elevenLabsKeys) await settings.removeElevenLabsKey(k.id);
    await settings.addElevenLabsKey(NOREAD);
    const [list] = await tools({ name: "list_voices", input: {} });
    const r = list.json as unknown as TtsVoiceList;
    expect(r.account).toEqual({ tier: null, used: null, limit: null, plan: "unknown" });
    expect(r.voices.find((v) => v.id === "livia")).toMatchObject({ usable: false });
    expect(r.recommended).not.toContain("livia");
    expect(r.note).toContain("could not be read");
    const [ok] = await tools({ name: "narrate", input: { folder: "anim/cofre", text: "Oi de novo", voice: "livia", name: "livia-2" } });
    expect(ok.json).toMatchObject({ voice: "Lívia" });
  });

  it("words from an alignment skip tags and spaces", () => {
    expect(wordsFrom(alignment("[calm] a  b")).map((w) => [w.text, w.start])).toEqual([
      ["a", 0.35],
      ["b", 0.5],
    ]);
    expect(wordsFrom(null)).toEqual([]);
  });
});
