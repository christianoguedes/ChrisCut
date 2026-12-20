/**
 * The search by meaning on the server (src/server/meaning.ts,
 * src/server/meaning-index.ts, its part in src/server/footage.ts): a FAKE
 * embedder stands in for gte-multilingual-base (a text's vector counts the
 * words of a few subjects, test/helpers.ts), and the model's files are two
 * small fakes behind the override, so the real model is never downloaded or
 * run here. The transcripts are written where the transcriptions are kept; a
 * replaced one comes from a fake ElevenLabs.
 *
 * The last block runs only with CHRIS_MEANING_REAL naming a folder with the
 * two real files (never in CI).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import { REQUIREMENTS } from "../src/core/capabilities.js";
import { runFfmpeg } from "../src/core/ffmpeg.js";
import { folderName } from "../src/core/folder-names.js";
import { unit } from "../src/core/footage-search.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { XlmrTokenizer } from "../src/core/xlmr-tokenizer.js";
import { gteEmbedder, meaningFolder } from "../src/server/meaning-index.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { BackgroundState, CacheUsage, FootageSearchRequest, FootageSearchResponse, ProjectSnapshot, ServerEvent } from "../src/server/types.js";
import { fakeMeaningEmbedder, fakeMeaningModel, freshDir, type MeaningEmbedderLog } from "./helpers.js";
import { toolCaller, type ToolCaller } from "./tool-caller.js";

// ---------------------------------------------------------------------------
// The material

const FILLER = ["então", "gente", "vai", "falar", "sobre", "isso", "aqui", "com", "calma", "hoje"];
/** A sentence of 35 words: the phrase, then filler; the last word ends it. */
const sentence = (phrase: string) => {
  const words = phrase.split(" ");
  for (let i = 0; words.length < 35; i++) words.push(FILLER[i % FILLER.length]);
  words[words.length - 1] += ".";
  return words;
};
/** Three sentences of 35 words (so each is a passage of its own), 0.3 s per word: 0–10.5, 10.5–21, 21–31.5 s. */
const TALK = [...sentence("o pacote sai por quatrocentos reais"), ...sentence("eu uso uma softbox grande como luz principal"), ...sentence("as matrículas vão até domingo")];
const wordsOf = (texts: string[]) => texts.map((text, i) => ({ id: i, text, start: Math.round(i * 300) / 1000, end: Math.round(i * 300 + 250) / 1000, type: "word" }));
const PASSAGE = 35 * 0.3;

let dir: string;
let sources: string;
let model: Awaited<ReturnType<typeof fakeMeaningModel>>;

async function transcript(root: string, assetId: string, texts: string[]): Promise<void> {
  const cache = path.join(root, CACHE_DIR, folderName("transcripts"));
  await mkdir(cache, { recursive: true });
  await writeFile(
    path.join(cache, `${assetId}.json`),
    JSON.stringify({ transcript: { assetId, language: "pt", duration: 32, model: "test", createdAt: "2026-01-01T00:00:00Z", words: wordsOf(texts) }, analysis: null }),
  );
}

/**
 * talk.mp4 (32 s, with TALK as its transcript) as two assets: `talk`, on the timeline from 0 to 10
 * of the file (the first sentence only), and `twin`, the same file, only in the library.
 * With `other`: other.mp4, the same words, also on the timeline (after talk).
 */
async function makeProject(name: string, o: { other?: boolean } = {}): Promise<{ root: string; file: string }> {
  const root = path.join(dir, name);
  await mkdir(path.join(root, "media"), { recursive: true });
  await copyFile(path.join(sources, "talk.mp4"), path.join(root, "media", "talk.mp4"));
  await transcript(root, "talk", TALK);
  await transcript(root, "twin", TALK);
  if (o.other) {
    await copyFile(path.join(sources, "talk.mp4"), path.join(root, "media", "other.mp4"));
    // Other words: another index.
    await transcript(root, "other", [...TALK.slice(0, -1), "fim."]);
  }
  const file = path.join(root, `${name}.chris`);
  await writeFile(
    file,
    JSON.stringify({
      format: { aspect: "16:9", width: 320, height: 180, fps: 30 },
      assets: [
        { id: "talk", type: "video", path: "media/talk.mp4" },
        { id: "twin", type: "video", path: "media/talk.mp4" },
        ...(o.other ? [{ id: "other", type: "video", path: "media/other.mp4" }] : []),
      ],
      tracks: [{ id: "v1" }],
      clips: [
        { id: "c1", asset: "talk", track: "v1", start: 0, in: 0, out: 10 },
        ...(o.other ? [{ id: "c2", asset: "other", track: "v1", start: 10, in: 0, out: 10 }] : []),
      ],
    }),
  );
  return { root, file };
}

interface Running {
  srv: RunningServer;
  root: string;
  settings: UserSettings;
  log: MeaningEmbedderLog;
  events: ServerEvent[];
  ws: WebSocket;
  tools: ToolCaller;
  close(): Promise<void>;
}

const KEY = "el-meaning-test-key-1234";
/** What the fake ElevenLabs transcribes: one sentence about a dog. */
let scribe: string[] = [];

async function fakeEleven(url: string, init: { method?: string } = {}): Promise<Response> {
  const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if (url.endsWith("/v1/speech-to-text") && init.method === "POST") {
    return json(200, { language_code: "por", language_probability: 0.99, text: scribe.join(" "), words: wordsOf(scribe).map(({ text, start, end }) => ({ text, start, end, type: "word" })) });
  }
  if (url.endsWith("/v1/user/subscription")) return json(200, { tier: "creator", character_count: 0, character_limit: 100000 });
  return json(404, { detail: "not found" });
}

async function start(name: string, o: { model?: boolean; auto?: boolean; other?: boolean; log?: MeaningEmbedderLog } = {}): Promise<Running> {
  const { root, file } = await makeProject(name, o);
  const settings = await new UserSettings(path.join(root, "user", "settings.json")).load();
  if (o.auto === false) await settings.update({ footageIndexAuto: false });
  const log: MeaningEmbedderLog = o.log ?? { texts: [], made: 0, released: 0 };
  model.box.dir = o.model === false ? null : path.join(dir, "model");
  const tools = toolCaller();
  const srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    renderHyperframes: false,
    encoderProbe: async () => false,
    agentQuery: tools.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    elevenLabsFetch: fakeEleven as never,
    footageModel: { override: () => null },
    meaningModel: model.options,
    meaningEmbedder: fakeMeaningEmbedder(log),
    meaningTuning: { saveEvery: 1, idleMs: 300 },
  });
  const events: ServerEvent[] = [];
  const ws = new WebSocket(srv.url.replace("http", "ws") + "/api/events");
  ws.on("message", (d) => events.push(JSON.parse(String(d)) as ServerEvent));
  await new Promise((r) => ws.once("open", r));
  return {
    srv,
    root,
    settings,
    log,
    events,
    ws,
    tools,
    async close() {
      ws.close();
      await srv.close();
    },
  };
}

const call = async <T,>(r: Running, method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
  const res = await fetch(r.srv.url + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : undefined) as T };
};
const search = async (r: Running, body: FootageSearchRequest) => {
  const res = await call<FootageSearchResponse>(r, "POST", "/api/footage/search", body);
  expect(res.status).toBe(200);
  return res.json;
};
const snap = async (r: Running) => (await call<ProjectSnapshot>(r, "GET", "/api/project")).json;
const states = async (r: Running) => Object.fromEntries(Object.entries((await snap(r)).meaning ?? {}).map(([id, s]) => [id, s.state]));
const lane = async (r: Running) => (await call<BackgroundState>(r, "GET", "/api/background")).json;
const indexFiles = async (r: Running) => (await readdir(meaningFolder(r.root)).catch(() => [] as string[])).filter((f) => f.endsWith(".ccmi")).sort();

beforeAll(async () => {
  dir = await freshDir("meaning");
  sources = path.join(dir, "sources");
  await mkdir(sources, { recursive: true });
  await runFfmpeg([
    "-f", "lavfi", "-i", "color=c=0x336699:s=320x180:r=30:d=32",
    "-f", "lavfi", "-i", "sine=f=330:d=32:sample_rate=48000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path.join(sources, "talk.mp4"),
  ]);
  model = await fakeMeaningModel(path.join(dir, "model"));
}, 120_000);

// ---------------------------------------------------------------------------

describe("with the model", () => {
  let r: Running;
  beforeAll(async () => {
    r = await start("ready");
    await r.tools.start(r.srv.url);
  }, 60_000);
  afterAll(async () => {
    await r?.close();
  });

  it("reads each transcript once in the background: one index for the two assets of one file, one text per passage", async () => {
    await expect.poll(() => states(r)).toEqual({ talk: "ready", twin: "ready" });
    expect(await indexFiles(r)).toHaveLength(1);
    expect(r.log.texts).toHaveLength(3);
    expect(r.log.texts[0]).toMatch(/^o pacote sai por quatrocentos reais .* calma\.$/);
  });

  it("finds a passage by its meaning, with none of its words: one row for the two assets, the passage's range and its place in the edit", async () => {
    const res = await search(r, { q: "quanto custa" });
    expect(res.meaning).toEqual({ model: "ready", files: 2, indexed: 2 });
    expect(res.hits).toHaveLength(1);
    const [hit] = res.hits;
    expect(hit).toMatchObject({ asset: "talk", source: "speech", match: "meaning", start: 0, peak: 0, timeline: [{ clip: "c1", time: 0 }] });
    expect(hit.end).toBeCloseTo(PASSAGE - 0.05, 2);
    expect(hit.text).toMatch(/^o pacote sai por quatrocentos reais/);
    expect(hit.weak).toBeUndefined();
    // The query is embedded once: the second time it comes from memory.
    const before = r.log.texts.length;
    await search(r, { q: "quanto custa" });
    expect(r.log.texts.length).toBe(before);
  });

  it("a moment found by its words and by its meaning is one row, the word one", async () => {
    const res = await search(r, { q: "quatrocentos reais", assets: ["talk"] });
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0]).toMatchObject({ asset: "talk", source: "speech" });
    expect(res.hits[0].match).toBeUndefined();
    expect(res.hits[0].text).toContain("quatrocentos reais");
  });

  it("the timeline's scope leaves out a passage that is not in the edit", async () => {
    expect((await search(r, { q: "iluminação", scope: "timeline" })).hits).toEqual([]);
    const lib = await search(r, { q: "iluminação", scope: "library" });
    expect(lib.hits).toHaveLength(1);
    expect(lib.hits[0]).toMatchObject({ match: "meaning", start: 10.5 });
    expect(lib.hits[0].timeline).toBeUndefined();
    // Too short a query is not embedded.
    const n = r.log.texts.length;
    await search(r, { q: "lu" });
    expect(r.log.texts.length).toBe(n);
  });

  it("the assistant's search tells it a hit was found by meaning, and its capabilities have the way", async () => {
    const out = await r.tools.json<{ hits: { by: string; match?: string; range: number[] }[]; note?: string }>("search_footage", { query: "quanto custa" });
    expect(out.hits[0]).toMatchObject({ by: "speech", match: "meaning" });
    expect(out.note ?? "").not.toContain("by meaning is not downloaded");
    expect(r.tools.prompt()).toContain("by its meaning: ask in plain words");
    const caps = await r.tools.json<{ capabilities: { id: string; ways: { name?: string; ready: boolean }[] }[] }>("get_capabilities", { ids: ["footageSearch"] });
    expect(caps.capabilities[0].ways).toContainEqual(expect.objectContaining({ name: "by the meaning of what is said", ready: true }));
  });

  it("cleaning the cache makes the indexes again; the cache lists them", async () => {
    const usage = (await call<CacheUsage>(r, "GET", "/api/cache")).json;
    const kind = usage.kinds.find((k) => k.id === "meaningIndex");
    expect(kind).toMatchObject({ files: 1 });
    expect(kind!.bytes).toBeGreaterThan(0);
    expect(kind!.costly).toBeUndefined();
    const made = r.log.texts.length;
    expect((await call(r, "POST", "/api/cache/clean", { kinds: ["meaningIndex"] })).status).toBe(200);
    await expect.poll(() => indexFiles(r)).toHaveLength(1);
    await expect.poll(() => states(r)).toEqual({ talk: "ready", twin: "ready" });
    expect(r.log.texts.length).toBe(made + 3);
    expect((await search(r, { q: "quanto custa" })).hits).toHaveLength(1);
  });

  it("a transcript made again is read again: the old passages are gone for that asset, the new ones are found", async () => {
    await r.settings.addElevenLabsKey(KEY);
    scribe = ["meu", "cachorro", "corre", "na", "praia", "todo", "dia."];
    const job = await call<{ id: string }>(r, "POST", "/api/transcripts/talk", { force: true, engine: "elevenlabs" });
    expect(job.status).toBe(202);
    await expect.poll(async () => (await search(r, { q: "perro", assets: ["talk"] })).hits.map((h) => h.match)).toEqual(["meaning"]);
    expect((await search(r, { q: "quanto custa", assets: ["talk"] })).hits).toEqual([]);
    // The twin keeps its own transcript, and its index.
    expect((await search(r, { q: "quanto custa", assets: ["twin"] })).hits).toHaveLength(1);
    expect(await indexFiles(r)).toHaveLength(2);
  });
});

describe("without the model", () => {
  let r: Running;
  beforeAll(async () => {
    r = await start("no-model", { model: false });
    await r.tools.start(r.srv.url);
  }, 60_000);
  afterAll(async () => {
    await r?.close();
  });

  it("searches by the words as before, says the model is missing and reads nothing", async () => {
    const res = await search(r, { q: "quatrocentos reais" });
    // A word hit in each asset of the file, as before.
    expect(res.hits.map((h) => h.asset).sort()).toEqual(["talk", "twin"]);
    expect(res.hits[0].match).toBeUndefined();
    expect(res.meaning).toEqual({ model: "missing", files: 2, indexed: 0 });
    expect((await search(r, { q: "quanto custa" })).hits).toEqual([]);
    expect(r.log.made).toBe(0);
    expect(r.log.texts).toEqual([]);
    expect((await snap(r)).meaning).toBeUndefined();
    expect(existsSync(meaningFolder(r.root))).toBe(false);
  });

  it("the assistant is told what was searched and what the way needs", async () => {
    const out = await r.tools.json<{ note?: string }>("search_footage", { query: "quatrocentos reais" });
    expect(out.note).toContain("What is said was searched by its words only");
    const caps = await r.tools.json<{ capabilities: { ways: { name?: string; ready: boolean; needs: string[] }[] }[] }>("get_capabilities", { ids: ["footageSearch"] });
    expect(caps.capabilities[0].ways).toContainEqual(expect.objectContaining({ name: "by the meaning of what is said", ready: false, needs: [REQUIREMENTS.meaningModel.needs] }));
  });
});

describe("with footageIndexAuto off", () => {
  let r: Running;
  beforeAll(async () => {
    r = await start("auto-off", { auto: false });
  }, 60_000);
  afterAll(async () => {
    await r?.close();
  });

  it("reads nothing by itself; a search answers at once and reads its files first, and the list is told when they are done", async () => {
    await new Promise((res) => setTimeout(res, 300));
    expect(r.log.texts).toEqual([]);
    const first = await search(r, { q: "quanto custa", assets: ["talk"] });
    expect(first.hits).toEqual([]);
    expect(first.meaning).toEqual({ model: "ready", files: 1, indexed: 0 });
    await expect.poll(async () => (await search(r, { q: "quanto custa", assets: ["talk"] })).hits.map((h) => h.match)).toEqual(["meaning"]);
    expect(r.events.some((e) => e.type === "project" && e.reason === "meaning" && e.snapshot.meaning?.talk?.state === "ready")).toBe(true);
  });
});

describe("the background lane", () => {
  let r: Running;
  const log: MeaningEmbedderLog = { texts: [], made: 0, released: 0, slowMs: 60 };
  beforeAll(async () => {
    r = await start("lane", { auto: false, other: true, log });
  }, 60_000);
  afterAll(async () => {
    await r?.close();
  });

  it("runs as kind meaning, the timeline's files first, holds while paused, and a file a search asks for passes the one that waits", async () => {
    expect((await call<BackgroundState>(r, "POST", "/api/background", { paused: true })).json.paused).toBe(true);
    await r.settings.update({ footageIndexAuto: true });
    await expect.poll(async () => (await lane(r)).running).toMatchObject({ kind: "meaning", label: "talk.mp4" });
    expect(await lane(r)).toMatchObject({ hold: "user", paused: true });
    await new Promise((res) => setTimeout(res, 300));
    expect(log.texts).toEqual([]);
    expect(await states(r)).toEqual({ talk: "queued", twin: "queued", other: "queued" });
    // A search in the other file: it goes first.
    await search(r, { q: "quanto custa", assets: ["other"] });
    await expect.poll(async () => (await lane(r)).running?.label).toBe("other.mp4");
    await call(r, "POST", "/api/background", { paused: false });
    await expect.poll(() => states(r)).toMatchObject({ other: "ready" });
    await expect.poll(() => states(r)).toEqual({ talk: "ready", twin: "ready", other: "ready" });
    // The other file's passages were read first.
    expect(log.texts[0]).toMatch(/^o pacote/);
    expect(log.texts.at(-1)).toMatch(/hoje\.$/);
    expect(log.texts).toHaveLength(6);
    // Nothing left to do: the model is let go after a while.
    await expect.poll(() => log.released).toBeGreaterThan(0);
  });
});

describe("when reading fails", () => {
  let r: Running;
  const log: MeaningEmbedderLog = { texts: [], made: 0, released: 0, fail: true };
  beforeAll(async () => {
    r = await start("fail", { log });
  }, 60_000);
  afterAll(async () => {
    await r?.close();
  });

  it("the file says why, the search still answers by the words, and it is not tried again until the model changes", async () => {
    await expect.poll(async () => (await snap(r)).meaning?.talk).toEqual({ state: "error", error: "the fake meaning embedder broke" });
    expect((await search(r, { q: "quatrocentos reais", assets: ["talk"] })).hits).toHaveLength(1);
    const tries = log.texts.length;
    await search(r, { q: "quanto custa" });
    await new Promise((res) => setTimeout(res, 300));
    // The query itself is not embedded either (no index to compare with) and the file is not read again.
    expect(log.texts.length).toBe(tries);
    // Another model: tried again.
    log.fail = false;
    const other = path.join(dir, "model-2");
    await mkdir(other, { recursive: true });
    for (const f of await readdir(path.join(dir, "model"))) await writeFile(path.join(other, f), await readFile(path.join(dir, "model", f)));
    model.box.dir = other;
    await expect.poll(async () => (await search(r, { q: "quanto custa" })).hits.map((h) => h.match)).toEqual(["meaning"]);
    model.box.dir = path.join(dir, "model");
  });
});

// ---------------------------------------------------------------------------

describe.skipIf(!process.env.CHRIS_MEANING_REAL)("the real model (CHRIS_MEANING_REAL)", () => {
  interface Fixture {
    texts: { text: string; ids: number[] }[];
    cosines: number[][];
  }
  it("gives the reference ids and cosines, and puts a question about price next to the price passage", async () => {
    const fx = JSON.parse(await readFile(path.join(import.meta.dirname, "fixtures", "meaning-model-vectors.json"), "utf8")) as Fixture;
    const real = process.env.CHRIS_MEANING_REAL!;
    const files = { tokenizer: path.join(real, "sentencepiece.bpe.model"), model: path.join(real, "model_quantized.onnx") };
    const tok = new XlmrTokenizer(await readFile(files.tokenizer));
    for (const f of fx.texts) expect(tok.input(f.text)).toEqual(f.ids);
    const embedder = gteEmbedder(files);
    const t0 = Date.now();
    const vectors = [];
    for (const f of fx.texts) vectors.push(unit(await embedder.embed(f.text)));
    console.log(`[meaning] ${fx.texts.length} texts in ${Date.now() - t0} ms (first loads the model)`);
    const cos = (a: Float32Array, b: Float32Array) => a.reduce((s, x, i) => s + x * b[i], 0);
    for (let i = 0; i < vectors.length; i++) for (let j = 0; j < vectors.length; j++) expect(Math.abs(cos(vectors[i], vectors[j]) - fx.cosines[i][j])).toBeLessThan(0.02);
    // 0: "onde eu falo de preço", 1: the price passage, 2: the deadline passage.
    expect(cos(vectors[0], vectors[1])).toBeGreaterThan(cos(vectors[0], vectors[2]));
    await embedder.release!();
  }, 120_000);
});
