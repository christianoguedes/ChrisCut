/**
 * Edit with AI and a long recording (src/server/journey.ts): a sample of the speech is enough
 * for most requests; a summary reads everything, in the one request when it fits, else in
 * parts asked at the same time; and the model, told how much it holds, may ask for the rest.
 * Every request is scripted (the `journeyPlan: { query }` server option): never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { makeSample } from "../examples/make-sample.js";
import { folderName } from "../src/core/folder-names.js";
import type { JourneyPlan } from "../src/core/journey.js";
import { CACHE_DIR } from "../src/core/proxy.js";
import { getLocale, LOCALES, setLocale } from "../src/i18n/index.js";
import { summaryInstruction } from "../src/core/journey-draft.js";
import {
  SPEECH_KEPT_MAX,
  SPEECH_MAX,
  SPEECH_PART,
  SPEECH_PARTS_AT_ONCE,
  SPEECH_WHOLE_DIRECT,
  joinParts,
  partPrompt,
  partSystem,
  planSystem,
  reviseSystem,
  speechBlock,
  speechParts,
  wantsWholeSpeech,
} from "../src/server/journey.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { freshDir } from "./helpers.js";

const msg = (m: unknown) => m as SDKMessage;
const line = (i: number, asset = "a") => `[${asset}] ${Math.floor(i / 6)}:${String((i % 6) * 10).padStart(2, "0")}–${Math.floor(i / 6)}:${String((i % 6) * 10 + 9).padStart(2, "0")}  sentence number ${i} of the talk`;

describe("how much of the speech a request reads", () => {
  it("a summary needs everything, in any of the app's languages; another request does not", () => {
    for (const text of ["Faça um resumo de 45 s", "a 30 second summary", "un resumen corto", "做一个摘要"]) expect(wantsWholeSpeech(text), text).toBe(true);
    for (const text of ["com legendas e música", "captions in English", ""]) expect(wantsWholeSpeech(text), text).toBe(false);
    // The Request screen's own choice counts as much as the words.
    expect(wantsWholeSpeech("", { "text.level": "summary" })).toBe(true);
    expect(wantsWholeSpeech("", { "text.level": "tight" })).toBe(false);
    // The Text step's own instruction, whatever the language it is written in.
    const before = getLocale();
    try {
      for (const l of LOCALES) {
        setLocale(l.id);
        expect(wantsWholeSpeech(summaryInstruction({ plan: null, fields: {} } as never)), l.id).toBe(true);
      }
    } finally {
      setLocale(before);
    }
  });

  it("the parts hold every line once, in order, within the size", () => {
    const lines = Array.from({ length: 200 }, (_, i) => line(i));
    const parts = speechParts(lines, 1000);
    expect(parts.flat()).toEqual(lines);
    expect(parts.length).toBeGreaterThan(5);
    for (const p of parts) expect(p.join("\n").length).toBeLessThanOrEqual(1000);
    // A line longer than the size is a part of its own; nothing is ever cut.
    const long = "[a] 0:00–0:50  " + "x".repeat(300);
    expect(speechParts([lines[0]!, long, lines[1]!], 100)).toEqual([[lines[0]!], [long], [lines[1]!]]);
    expect(speechParts([], 100)).toEqual([]);
  });

  it("what follows the parts: each part's gist and the lines it kept, word for word", () => {
    const parts = [Array.from({ length: 6 }, (_, i) => line(i)), Array.from({ length: 6 }, (_, i) => line(6 + i)), Array.from({ length: 6 }, (_, i) => line(12 + i))];
    const out = joinParts(
      parts,
      [
        { gist: "The opening and why it matters.", keep: [{ line: 1, weight: 3 }, { line: 2, weight: 2 }, { line: 5, weight: 1 }, { line: 99, weight: 3 }, { line: 2, weight: 3 }] },
        { gist: "Greetings.", keep: [] },
        null,
      ],
      10_000,
    );
    expect(out.slice(0, 5)).toEqual(["— part 1 of 3 · 0:00–0:59 · The opening and why it matters.", parts[0]![0], parts[0]![1], "…", parts[0]![4]]);
    // A part with nothing kept still says what it was about; one that was not read is sampled and says so.
    expect(out).toContain("— part 2 of 3 · 1:00–1:59 · Greetings.");
    expect(out[out.indexOf("— part 2 of 3 · 1:00–1:59 · Greetings.") + 1]).toBe("…");
    expect(out).toContain("— part 3 of 3 · 2:00–2:59 · (not read: sampled)");
    expect(out).toContain(parts[2]![0]);
    // Past the budget the lightest lines go first; the essential ones stay.
    const tight = joinParts([parts[0]!], [{ gist: "g", keep: [{ line: 1, weight: 1 }, { line: 3, weight: 3 }, { line: 5, weight: 2 }] }], parts[0]![0]!.length + 5);
    expect(tight.filter((l) => l.startsWith("[a]"))).toEqual([parts[0]![2]]);
  });

  it("the block says what it holds, and only a sample offers to read the rest", () => {
    const lines = [line(0), line(1)];
    expect(speechBlock(lines)).toBe(`<speech coverage="complete">\n${lines.join("\n")}\n</speech>`);
    expect(speechBlock({ lines, coverage: "complete" })).toBe(speechBlock(lines));
    const sample = speechBlock({ lines, coverage: "sample" });
    expect(sample).toMatch(/^<speech coverage="sample">\n\(A SAMPLE/);
    expect(sample).toContain("wholeSpeech: true");
    const parts = speechBlock({ lines, coverage: "parts" });
    expect(parts).toMatch(/^<speech coverage="complete, condensed">\n\(The WHOLE recording was read, in parts/);
    expect(parts).not.toContain("wholeSpeech");
    expect(speechBlock([])).toBe("");
    // Both requests know the field; a part knows its place.
    for (const system of [planSystem(), reviseSystem()]) expect(system).toContain("wholeSpeech");
    expect(partSystem()).toContain("ONE PART");
    expect(partPrompt(lines, 1, 4, "a summary")).toBe(`<request>\na summary\n</request>\n\n<lines part="2" of="4">\n1. ${lines[0]}\n2. ${lines[1]}\n</lines>`);
  });
});

describe("a long recording on the server", () => {
  let srv: RunningServer;
  const calls: { system: string; text: string; at: number; end?: number }[] = [];
  /** What a plan or a revise answers next (a part always answers by itself). */
  const answers: unknown[] = [];
  let partDelay = 0;
  let failPart = -1;
  const query: VisionQuery = ({ prompt, options }) =>
    (async function* () {
      let content: { type: string; text?: string }[] = [];
      for await (const m of prompt) content = m.message.content as typeof content;
      const call: (typeof calls)[number] = { text: content.find((b) => b.type === "text")?.text ?? "", system: String(options.systemPrompt), at: Date.now() };
      calls.push(call);
      let a: unknown;
      if (call.system.includes("ONE PART")) {
        const part = Number(/<lines part="(\d+)"/.exec(call.text)?.[1]);
        if (partDelay) await new Promise((r) => setTimeout(r, partDelay));
        call.end = Date.now();
        if (part === failPart) throw new Error("part failed");
        a = { gist: `part ${part} gist`, keep: [{ line: 1, weight: 3 }, { line: 2, weight: 1 }] };
      } else a = answers.shift() ?? "throw";
      if (a === "throw") throw new Error("no assistant");
      yield msg({ type: "system", subtype: "init", session_id: "j1" });
      yield msg({ type: "result", subtype: "success", is_error: false, result: "", structured_output: a, session_id: "j1" });
    })();
  const send = (url: string, body: unknown) => fetch(srv.url + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const proposal = (o: Record<string, unknown> = {}) => ({
    kind: "talk",
    asked: [],
    memory: [],
    suggested: [],
    script: { title: "Talk", seconds: 8, layout: "sequence", beats: [{ id: "b1", title: "Opening", seconds: 8, shows: "the talk", how: "", uses: ["footage"], type: "camera", source: "bruto", words: { asset: "bruto", from: 0, to: 4 } }] },
    ask: null,
    ...o,
  });
  const speechOf = (text: string) => /<speech[^>]*>[\s\S]*<\/speech>/.exec(text)?.[0] ?? "";
  /** Sentences of about 60 characters, 5 s each: `n` of them. */
  const longTalk = (n: number) => ({
    assetId: "bruto",
    language: "en",
    duration: n * 5,
    model: "test",
    createdAt: "2026-01-01T00:00:00Z",
    words: Array.from({ length: n }, (_, i) => ["Sentence", `number${i}`, "says", "something", "worth", "hearing", "today."].map((text, k) => ({ id: i * 7 + k, text, start: i * 5 + k * 0.5, end: i * 5 + k * 0.5 + 0.4, type: "word" as const }))).flat(),
  });
  let cacheFile: string;
  const setTalk = async (n: number) => {
    await writeFile(cacheFile, JSON.stringify({ transcript: longTalk(n), analysis: null }));
  };
  /** At least this many characters of speech lines. */
  const chars = (n: number) => n * 70;
  const N = 1000;

  beforeAll(async () => {
    const dir = await freshDir("journey-speech");
    const file = await makeSample(dir, { long: false });
    const folder = path.join(dir, CACHE_DIR, folderName("transcripts"));
    await mkdir(folder, { recursive: true });
    cacheFile = path.join(folder, "bruto.json");
    await setTalk(N);
    srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, journeyPlan: { query } });
  }, 120_000);
  afterAll(async () => srv?.close());

  it("the talk of this test is longer than one request reads whole", () => {
    expect(chars(N)).toBeGreaterThan(SPEECH_WHOLE_DIRECT);
    expect(chars(N)).toBeGreaterThan(SPEECH_PART * SPEECH_PARTS_AT_ONCE);
  });

  it("a request that is not a summary reads a sample, in one request, and is told so", async () => {
    calls.length = 0;
    answers.push(proposal());
    const r = await send("/api/journey/plan", { request: "with captions", material: ["bruto"] });
    expect(r.status).toBe(200);
    expect(calls.length).toBe(1);
    const speech = speechOf(calls[0]!.text);
    expect(speech).toMatch(/^<speech coverage="sample">/);
    expect(speech.length).toBeLessThan(SPEECH_MAX + 1200);
    expect(speech).toContain("number0 ");
    expect(speech).toContain(`number${N - 1} `);
    expect(speech).toContain("…");
  });

  it("a summary reads everything: the parts are asked at the same time, then the plan gets what they kept", async () => {
    calls.length = 0;
    partDelay = 300;
    answers.push(proposal());
    const t0 = Date.now();
    const r = await send("/api/journey/plan", { request: "a 45 second summary", material: ["bruto"] });
    const took = Date.now() - t0;
    partDelay = 0;
    expect(r.status).toBe(200);
    const parts = calls.filter((c) => c.system.includes("ONE PART"));
    const plans = calls.filter((c) => !c.system.includes("ONE PART"));
    expect(parts.length).toBeGreaterThan(SPEECH_PARTS_AT_ONCE);
    expect(plans.length).toBe(1);
    // Every sentence went to exactly one part, with the request.
    const seen = parts.flatMap((c) => [...c.text.matchAll(/number(\d+) /g)].map((m) => Number(m[1])));
    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: N }, (_, i) => i));
    for (const c of parts) {
      expect(c.text).toContain("<request>\na 45 second summary\n</request>");
      expect(c.text.length).toBeLessThan(SPEECH_PART + 3000);
    }
    // At the same time: several were open at once, and the whole took far less than one after the other.
    const open = Math.max(...parts.map((c) => parts.filter((o) => o.at <= c.at && (o.end ?? Infinity) > c.at).length));
    expect(open).toBeGreaterThan(1);
    expect(open).toBeLessThanOrEqual(SPEECH_PARTS_AT_ONCE);
    expect(took).toBeLessThan(parts.length * 300);
    // The plan's request came after every part and holds each part's gist with its kept lines.
    expect(plans[0]!.at).toBeGreaterThanOrEqual(Math.max(...parts.map((c) => c.end!)));
    const speech = speechOf(plans[0]!.text);
    expect(speech).toMatch(/^<speech coverage="complete, condensed">/);
    for (let i = 1; i <= parts.length; i++) expect(speech).toContain(`— part ${i} of ${parts.length} · `);
    expect(speech).toContain("part 1 gist");
    expect(speech).toContain("number0 ");
    expect(speech).toContain("number1 ");
    expect(speech).not.toContain("number2 ");
    expect(speech.length).toBeLessThan(SPEECH_KEPT_MAX + 3000);
  });

  it("a part that fails is sampled and says so; the plan is still made", async () => {
    calls.length = 0;
    failPart = 2;
    answers.push(proposal());
    const r = await send("/api/journey/plan", { request: "faça um resumo", material: ["bruto"] });
    failPart = -1;
    expect(r.status).toBe(200);
    const speech = speechOf(calls.filter((c) => !c.system.includes("ONE PART"))[0]!.text);
    expect(speech).toMatch(/— part 2 of \d+ · [\d:]+–[\d:]+ · \(not read: sampled\)/);
    expect(speech).toContain("part 1 gist");
  });

  it("the model, given a sample, may ask for everything: the plan is asked again, once", async () => {
    calls.length = 0;
    answers.push(proposal({ wholeSpeech: true }), proposal({ wholeSpeech: true, script: { ...proposal().script, title: "Second" } }));
    const r = await send("/api/journey/plan", { request: "the best moments", material: ["bruto"] });
    expect(r.status).toBe(200);
    const plan = (await r.json()) as JourneyPlan;
    const plans = calls.filter((c) => !c.system.includes("ONE PART"));
    expect(plans.length).toBe(2);
    expect(speechOf(plans[0]!.text)).toMatch(/^<speech coverage="sample">/);
    expect(speechOf(plans[1]!.text)).toMatch(/^<speech coverage="complete, condensed">/);
    expect(calls.filter((c) => c.system.includes("ONE PART")).length).toBeGreaterThan(1);
    // The second answer is the plan; asking once more is not possible.
    expect(plan.script.title).toBe("Second");
    expect(answers.length).toBe(0);
  });

  it("revise: a summary asked in the Text step reads everything; another change reads the sample and may ask", async () => {
    answers.push(proposal());
    const plan = (await (await send("/api/journey/plan", { request: "with captions", material: ["bruto"] })).json()) as JourneyPlan;
    calls.length = 0;
    answers.push({ fields: [], script: null });
    expect((await send("/api/journey/revise", { plan: plan.id, text: "Make this a summary: at most 45 seconds", where: { step: "text" } })).status).toBe(200);
    expect(calls.filter((c) => c.system.includes("ONE PART")).length).toBeGreaterThan(1);
    expect(speechOf(calls.at(-1)!.text)).toMatch(/^<speech coverage="complete, condensed">/);

    calls.length = 0;
    answers.push({ fields: [{ field: "music.on", value: "yes" }], script: null });
    expect((await send("/api/journey/revise", { plan: plan.id, text: "add music", where: { step: "music" } })).status).toBe(200);
    expect(calls.length).toBe(1);
    expect(speechOf(calls[0]!.text)).toMatch(/^<speech coverage="sample">/);

    calls.length = 0;
    answers.push({ fields: [], script: null, wholeSpeech: true }, { fields: [], script: null, because: "Found it." });
    const r = await send("/api/journey/revise", { plan: plan.id, text: "keep only where they talk about number300", where: { step: "text" } });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { because?: string }).because).toBe("Found it.");
    const asks = calls.filter((c) => !c.system.includes("ONE PART"));
    expect(asks.length).toBe(2);
    expect(speechOf(asks[1]!.text)).toMatch(/^<speech coverage="complete, condensed">/);
  });

  it("a talk that fits is read whole in the one request, summary or not; a middle one only for a summary", async () => {
    // Short: complete for any request.
    await setTalk(100);
    calls.length = 0;
    answers.push(proposal());
    await send("/api/journey/plan", { request: "with captions", material: ["bruto"] });
    expect(calls.length).toBe(1);
    expect(speechOf(calls[0]!.text)).toMatch(/^<speech coverage="complete">\n\[bruto\]/);
    expect(speechOf(calls[0]!.text)).toContain("number57 ");
    // Between the sample's size and the direct limit: a sample for captions, everything (one request, no parts) for a summary.
    await setTalk(300);
    expect(chars(300)).toBeGreaterThan(SPEECH_MAX);
    calls.length = 0;
    answers.push(proposal(), proposal());
    await send("/api/journey/plan", { request: "with captions", material: ["bruto"] });
    await send("/api/journey/plan", { request: "a summary", material: ["bruto"] });
    expect(calls.length).toBe(2);
    expect(speechOf(calls[0]!.text)).toMatch(/^<speech coverage="sample">/);
    const whole = speechOf(calls[1]!.text);
    expect(whole).toMatch(/^<speech coverage="complete">\n\[bruto\]/);
    expect(whole.length).toBeLessThan(SPEECH_WHOLE_DIRECT + 200);
    for (const i of [0, 137, 251, 299]) expect(whole).toContain(`number${i} `);
  });
});
