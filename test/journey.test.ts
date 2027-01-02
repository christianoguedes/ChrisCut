/**
 * Edit with AI on the server (src/server/journey.ts): the plan with and without the assistant's
 * part, changing it with words, resolving it again, the build as a chat message with the
 * `<journey-plan>` block, the journey run's life (planned → built / left / undone), the stretches
 * and the memories that builds went against (docs/PLAN-AI-JOURNEY-MEMORY.md 9.5 to 10.4).
 * The plan request is scripted (the `journeyPlan: { query }` server option) and the chat is the
 * fake agent: never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { makeSample } from "../examples/make-sample.js";
import { contentKey } from "../src/core/content-key.js";
import { JOURNEY_FIELDS, type JourneyPlan, type Stretch } from "../src/core/journey.js";
import { recordAsks, type Learning } from "../src/core/learning.js";
import type { AutoEditRun } from "../src/core/auto-edit.js";
import type { Project } from "../src/schema/project.js";
import { FIELD_MEANING, revisePrompt, reviseSystem, sampleLines, sentencesOf, snapToPauses, speechRow, type JourneyStart } from "../src/server/journey.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import type { ChatItem, ChatState, ProjectSnapshot } from "../src/server/types.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const msg = (m: unknown) => m as SDKMessage;
const word = (id: number, text: string, start: number, end: number) => ({ id, text, start, end, type: "word" as const });

describe("journey helpers", () => {
  it("speech is split into sentences, and long speech keeps each file's ends", () => {
    const words = [word(0, "Olá.", 0, 0.4), word(1, "Tudo", 0.5, 0.8), word(2, "bem", 0.8, 1.1), word(3, "agora", 2.5, 2.9)];
    expect(sentencesOf(words)).toEqual([
      { from: 0, to: 0.4, text: "Olá." },
      { from: 0.5, to: 1.1, text: "Tudo bem" },
      { from: 2.5, to: 2.9, text: "agora" },
    ]);
    const lines = Array.from({ length: 400 }, (_, i) => `[a] 0:${String(i % 60).padStart(2, "0")}–0:01  linha número ${i} com algumas palavras`);
    const out = sampleLines(lines, 6000);
    expect(out.join("\n").length).toBeLessThanOrEqual(6000);
    expect(out[0]).toBe(lines[0]);
    expect(out.at(-1)).toBe(lines.at(-1));
    expect(out).toContain("…");
  });

  it("a line's words move to the voice's pauses, never inside a word", () => {
    // Words: "a b" in one breath, a pause, "c d e" in one breath, a pause, "f".
    const w = [word(0, "a", 0, 0.3), word(1, "b", 0.3, 0.6), word(2, "c", 1.2, 1.5), word(3, "d", 1.5, 1.8), word(4, "e", 1.8, 2.1), word(5, "f", 3, 3.3)];
    // From the middle of "d" to the middle of "d": out to the pauses around "c d e".
    const r = snapToPauses(w, 1.6, 1.7)!;
    expect(r.from).toBeLessThanOrEqual(1.2);
    expect(r.from).toBeGreaterThan(0.6);
    expect(r.to).toBeGreaterThanOrEqual(2.1);
    expect(r.to).toBeLessThan(3);
    expect(snapToPauses(w, 2.5, 2.9)).toBeNull();
  });
});

describe("a change asked with words (revise)", () => {
  it("a row of the speech carries its sentence's exact times: a range copied from it keeps whole sentences", () => {
    // Fast speech, words back to back (a local transcript), sentences that end off the whole second.
    const said = "Só tem a frente, gente. Eu quero que a casa da tia seja a do Noel. Então bora decorar comigo? Primeiro comprei tecido.".split(" ");
    const words = said.map((text, i) => word(i, text, 4.08 + i * 0.27, 4.08 + (i + 1) * 0.27));
    const sentences = sentencesOf(words);
    expect(sentences.map((x) => x.text)).toEqual(["Só tem a frente, gente.", "Eu quero que a casa da tia seja a do Noel.", "Então bora decorar comigo?", "Primeiro comprei tecido."]);
    const rows = sentences.map((x) => speechRow("natal", x));
    expect(rows[1]).toBe("[natal] 5.43–8.40  Eu quero que a casa da tia seja a do Noel.");
    // What the model copies: the second sentence alone, then the second and third.
    const range = (row: string) => /\] ([\d.]+)–([\d.]+) /.exec(row)!.slice(1).map(Number) as [number, number];
    const kept = (from: number, to: number) => {
      const r = snapToPauses(words, from, to)!;
      return words.filter((w) => w.start >= r.from - 0.01 && w.end <= r.to + 0.01).map((w) => w.text).join(" ");
    };
    expect(kept(...range(rows[1]!))).toBe(sentences[1]!.text);
    expect(kept(range(rows[1]!)[0], range(rows[2]!)[1])).toBe(`${sentences[1]!.text} ${sentences[2]!.text}`);
    // The whole seconds the rows used to carry (5–8) cut inside both neighbours.
    expect(kept(5, 8)).not.toBe(sentences[1]!.text);
  });

  it("the request carries each line's words and the speech: a summary asked in the Text step has what to copy its lines from", () => {
    const plan = { kind: "talk", scope: "video", steps: [{ id: "text", on: true }], fields: {} } as unknown as JourneyPlan;
    const script = {
      title: "Talk",
      seconds: 30,
      layout: "sequence" as const,
      beats: [
        { id: "b1", title: "Opening", seconds: 12, shows: "the talk", how: "", uses: ["footage" as const], type: "camera" as const, words: { asset: "fala", from: 0.4, to: 12.1 } },
        { id: "b2", title: "Logo", seconds: 3, shows: "the logo", how: "", uses: [], type: "animation" as const },
      ],
    };
    const speech = ["[fala] 0:00–0:12  Good morning, everyone.", "[fala] 0:13–0:30  Today is about the end of the year."];
    const text = revisePrompt(plan, script, { step: "text" }, "Make this a summary", false, speech);
    expect(text).toContain("[b1] camera · 12 s · Opening · shows: the talk · uses: footage · words: [fala] 0.4–12.1 s");
    expect(text).toContain(`<speech coverage="complete">\n${speech.join("\n")}\n</speech>`);
    expect(text.indexOf("<speech")).toBeLessThan(text.indexOf("<instruction>"));
    // A line with no speech has no words; with nothing transcribed there is no block.
    expect(text).toMatch(/\[b2\] animation · 3 s · Logo · shows: the logo\n/);
    expect(revisePrompt(plan, script, {}, "louder music", false)).not.toContain("<speech");
    // The rules that make the answer usable: words kept on every line, copied from SPEECH, never invented.
    for (const rule of ["`words`", "SPEECH", "Never invent a time", "A summary is made of such lines"]) expect(reviseSystem()).toContain(rule);
  });
});

describe("Edit with AI on the server", () => {
  let srv: RunningServer;
  let dir: string;
  let settings: UserSettings;
  const agent = fakeAgent();
  const calls: { system: string; text: string; schema: unknown }[] = [];
  /** What the scripted plan request answers next: an object, or "throw". */
  const answers: unknown[] = [];
  const query: VisionQuery = ({ prompt, options }) =>
    (async function* () {
      let content: { type: string; text?: string }[] = [];
      for await (const m of prompt) content = m.message.content as typeof content;
      const of = options.outputFormat as { schema?: unknown } | undefined;
      calls.push({ text: content.find((b) => b.type === "text")?.text ?? "", system: String(options.systemPrompt), schema: of?.schema });
      const a = answers.shift() ?? "throw";
      if (a === "throw") throw new Error("no assistant");
      yield msg({ type: "system", subtype: "init", session_id: "j1" });
      yield msg({ type: "result", subtype: "success", is_error: false, result: "", structured_output: a, session_id: "j1" });
    })();

  const get = async <T>(url: string) => (await (await fetch(srv.url + url)).json()) as T;
  const send = (url: string, body: unknown, method = "POST") => fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const project = async () => (await get<ProjectSnapshot>("/api/project")).project;
  const learning = () => get<Learning>("/api/learning");
  const idle = async () => {
    for (let i = 0; i < 300; i++) {
      if (!(await get<ChatState>("/api/chat")).busy) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("chat still busy");
  };
  const stretches = async () => (await get<{ stretches: Stretch[] }>("/api/journey/stretches")).stretches;

  const script = (title = "Teste") => ({
    title,
    seconds: 8,
    layout: "sequence",
    beats: [
      { id: "b1", title: "Abertura", seconds: 4, shows: "o bruto", how: "corte seco", uses: ["footage"], type: "camera", source: "bruto", words: { asset: "bruto", from: 0, to: 2 } },
      { id: "b2", title: "Fim", seconds: 4, shows: "b-roll", how: "", uses: ["footage", "music"], type: "broll", source: "nope" },
    ],
  });
  const proposal = (o: Record<string, unknown> = {}) => ({
    kind: "footage",
    asked: [
      { field: "music.on", value: "yes", quote: "com música" },
      { field: "music.beatCuts", value: "yes", quote: "bem animado" },
    ],
    memory: [
      { id: "g1", field: "music.mood", value: "calm" },
      { id: "g2", field: "music.level", value: "low" },
      { id: "g99", field: "music.fadeOut", value: "no" },
    ],
    suggested: [{ field: "music.duck", value: "no", because: "Não há fala para abaixar a música." }],
    script: script(),
    ask: null,
    ...o,
  });

  beforeAll(async () => {
    dir = await freshDir("journey");
    const file = await makeSample(path.join(dir, "proj"), { long: false });
    settings = await new UserSettings(path.join(dir, "user", "settings.json")).load();
    srv = await startServer({ projectFile: file, port: 0, log: false, renderHyperframes: false, settings, agentQuery: agent.query, journeyPlan: { query } });
    // Two memories: one the app learned (g1), one the person said (g2).
    agent.script.push([
      {
        tools: [
          { name: "remember", input: { scope: "global", text: "Música sempre calma.", kind: "style", evidence: "inferred" } },
          { name: "remember", input: { scope: "global", text: "Música sempre baixa.", kind: "style", evidence: "stated" } },
        ],
      },
      { text: "Anotado." },
    ]);
    expect((await send("/api/chat", { text: "Lembre das minhas preferências" })).status).toBe(202);
    await idle();
  }, 120_000);
  afterAll(async () => {
    await srv?.close();
  });

  it("the start: the library with what is known, the memories, no stretch yet", async () => {
    const st = await get<JourneyStart>("/api/journey/start");
    expect(st.assistant).toBe(true);
    expect(st.memories.map((m) => [m.id, m.text])).toEqual([
      ["g1", "Música sempre calma."],
      ["g2", "Música sempre baixa."],
    ]);
    const bruto = st.material.find((m) => m.id === "bruto")!;
    expect(bruto).toMatchObject({ type: "video", onTimeline: true, transcript: false, width: 1080, height: 1920 });
    expect(bruto.thumb).toContain("/api/footage/thumb/bruto");
    expect(st.material.find((m) => m.id === "logo")).toMatchObject({ type: "image", speech: "no" });
    expect(st.stretches).toEqual([]);
    expect(st.routine).toEqual({});
  });

  let planA: JourneyPlan;
  it("without the assistant's answer: the deterministic plan, recorded as a planned run", async () => {
    answers.push("throw");
    const r = await send("/api/journey/plan", { request: "Um vídeo curto", material: ["bruto", "broll"] });
    expect(r.status).toBe(200);
    planA = (await r.json()) as JourneyPlan;
    expect(planA.model).toBe(false);
    expect(planA.steps.map((s) => s.id)).toEqual(["text", "framing", "narration", "music", "captions"]);
    expect(planA.script.beats.map((b) => b.source)).toEqual(["bruto", "broll"]);
    const run = (await learning()).journey.runs.find((x) => x.id === planA.id)!;
    expect(run).toMatchObject({ state: "planned", model: false, text: "Um vídeo curto" });
    expect(run.fields.length).toBeGreaterThan(5);
    // The request and the editor's plan are in a new conversation, for the model's next turn.
    const items = (await get<ChatState>("/api/chat")).items;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: "user", text: "Um vídeo curto", journey: { plan: planA.id }, outside: "new" });
    expect(items[1]).toMatchObject({ kind: "assistant", outside: "new" });
    expect((items[1] as { text: string }).text).toContain("Plan ready. Steps: Text, ");
  });

  it("left: the run is marked left; an unknown plan cannot be resolved", async () => {
    expect((await send(`/api/journey/${planA.id}/left`, {})).status).toBe(200);
    expect((await learning()).journey.runs.find((x) => x.id === planA.id)?.state).toBe("left");
    expect((await send("/api/journey/jnotathing/resolve", {})).status).toBe(404);
  });

  let plan: JourneyPlan;
  const planWithModel = async () => {
    answers.push(proposal());
    const r = await send("/api/journey/plan", { request: "Quero um vídeo com música, de 30 segundos", material: ["bruto", "broll"] });
    expect(r.status).toBe(200);
    return (await r.json()) as JourneyPlan;
  };

  it("with the assistant: its valid parts are applied, the others dropped; the prompt carries every block", async () => {
    calls.length = 0;
    plan = await planWithModel();
    expect(plan.model).toBe(true);
    expect(plan.kind).toBe("footage");
    // Asked with a quote of the request: kept. A quote the request does not have: dropped.
    expect(plan.fields["music.on"]).toMatchObject({ value: "yes", source: "request", ref: "com música", confidence: "sure" });
    expect(plan.fields["music.beatCuts"].source).not.toBe("request");
    // A memory that exists fills its field; an unknown id does not.
    expect(plan.fields["music.mood"]).toMatchObject({ value: "calm", source: "global-memory", ref: "g1" });
    expect(plan.fields["music.level"]).toMatchObject({ value: "low", source: "global-memory", ref: "g2" });
    expect(plan.fields["music.fadeOut"].source).not.toBe("global-memory");
    expect(plan.fields["music.duck"]).toMatchObject({ value: "no", source: "suggested", confidence: "guess" });
    expect(plan.steps.find((s) => s.id === "music")).toMatchObject({ on: true, applicable: true });
    // The journey before was left: this request starts its own conversation, with what it fixed.
    const items = (await get<ChatState>("/api/chat")).items;
    expect(items.map((i) => i.kind)).toEqual(["user", "assistant"]);
    expect(items[0]).toMatchObject({ text: "Quero um vídeo com música, de 30 segundos", journey: { plan: plan.id } });
    expect((items[1] as { text: string }).text).toMatch(/From your request: .*Music: Yes/);
    // The script: an unknown file is removed from its line; words of a file without a transcript go.
    expect(plan.script.beats[0].source).toBe("bruto");
    expect(plan.script.beats[0].words).toBeUndefined();
    expect(plan.script.beats[1].source).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0].system).toContain("You plan one edit in a video editor (ChrisCut)");
    // The schema the structured output gets has none of the constraints the API refuses (it failed every request before).
    expect(JSON.stringify(calls[0].schema)).not.toMatch(/"(maxLength|minLength|maxItems|minimum|maximum|exclusiveMinimum|pattern|\$schema)"/);
    expect(calls[0].schema).toMatchObject({ type: "object", additionalProperties: false });
    for (const tag of ["<request>", "<material>", "<project>", "<steps>", "<fields>", "<memories>", "<forgotten>"]) expect(calls[0].text).toContain(tag);
    expect(calls[0].text).toContain("[bruto] video");
    expect(calls[0].text).toContain("[g1] Música sempre calma.");
    expect(calls[0].text).toMatch(/music\.mood \| the music's mood \| calm\|upbeat \|/);
    // Every field says what it is (the ids alone do not).
    for (const f of JOURNEY_FIELDS) expect(FIELD_MEANING[f.id], f.id).toBeTruthy();
  });

  it("revise: a change asked with words becomes the person's own value", async () => {
    answers.push({ fields: [{ field: "music.level", value: "high" }, { field: "nope", value: "x" }], script: null, because: "Música mais alta." });
    const r = await send("/api/journey/revise", { plan: plan.id, text: "música mais alta", where: { step: "music" } });
    expect(r.status).toBe(200);
    const out = (await r.json()) as { plan: JourneyPlan; changed: string[]; because?: string };
    expect(out.changed).toEqual(["music.level"]);
    expect(out.because).toBe("Música mais alta.");
    expect(out.plan.fields["music.level"]).toMatchObject({ value: "high", source: "request", ref: "música mais alta" });
    expect(calls.at(-1)!.text).toContain("<instruction>\nmúsica mais alta\n</instruction>");
    // The change asked and what changed follow in the same conversation.
    const items = (await get<ChatState>("/api/chat")).items;
    expect(items.slice(2)).toMatchObject([
      { kind: "user", text: "música mais alta", outside: "new" },
      { kind: "assistant", outside: "new" },
    ]);
    expect((items[3] as { text: string }).text).toMatch(/^Música mais alta\. Changed: Level: High\.$/);
    // Resolve: the same plan without the model; the change asked with words is not kept there, the script is.
    const again = (await (await send(`/api/journey/${plan.id}/resolve`, {})).json()) as JourneyPlan;
    expect(again.id).toBe(plan.id);
    expect(again.fields["music.mood"].source).toBe("global-memory");
  });

  /** A build through the chat: the project with one clip changed and the logo removed; music.mood and music.level changed by hand. */
  const build = async (p: JourneyPlan, o: { base?: string } = {}) => {
    const now = await project();
    const prebuilt: Project = { ...now, clips: now.clips.filter((c) => c.id !== "logo1").map((c) => (c.id === "c1" ? { ...c, audio: { ...c.audio, volume: 0.5 } } : c)) };
    return send("/api/chat", {
      text: "",
      journey: {
        plan: p.id,
        base: o.base ?? contentKey(now),
        prebuilt,
        fields: [
          { id: "music.on", final: "yes", how: "kept" },
          { id: "music.mood", final: "upbeat", how: "kept" },
          { id: "music.level", final: "high", how: "chose" },
        ],
        steps: [{ id: "music", on: true, visited: true }],
        script: p.script,
        ordered: true,
        // A translation from the Text step rides along (the schema takes it; the block uses it only with captions on).
        decisions: { music: { from: "catalog", id: "inc:42" }, captions: { what: "all", translation: { language: "pt-BR", lines: [{ said: "hello", text: "olá" }] } } },
      },
    });
  };

  let run: AutoEditRun;
  it("the build: checked, the checkpoint saved, the prebuilt project applied, then the turn with <journey-plan>", async () => {
    // A page that built from an older project: refused, nothing changes.
    const stale = await build(plan, { base: "not-the-key" });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { code: string }).code).toBe("stale");
    expect((await project()).clips.some((c) => c.id === "logo1")).toBe(true);

    agent.script.push([{ tools: [{ name: "auto_edit_progress", input: { steps: [{ id: "m", label: "Música", state: "done" }], report: "Montei o plano." } }] }, { text: "Pronto." }]);
    const r = await build(plan);
    expect(r.status).toBe(202);
    run = ((await r.json()) as { run: AutoEditRun }).run;
    expect(run.journey).toBe(plan.id);
    expect((await project()).clips.some((c) => c.id === "logo1")).toBe(false);
    await idle();
    const prompt = agent.calls.at(-1)!.prompt;
    expect(prompt).toContain(`<journey-plan id="${plan.id}" kind="footage" scope="video">`);
    expect(prompt).not.toMatch(/^<auto-edit>$/m);
    expect(prompt).toContain("- music.mood = upbeat (chosen)");
    expect(prompt).toContain("- music.on = yes (asked)");
    expect(prompt).toMatch(/done in code before your turn \(do not redo, do not undo\):/);
    expect(prompt).toContain('- music: catalog track id "inc:42" (download it first)');
    expect(prompt).toContain("order: set by the person by hand.");
    expect(prompt).toContain('<skill name="chriscut-auto-edit" file="SKILL.md">');
    expect(prompt).toContain('<skill name="chriscut-auto-edit" file="references/plan.md">');
    // The conversation the plan was asked in goes on: the request first, then the build's bubble.
    const items = (await get<ChatState>("/api/chat")).items;
    expect(items[0]).toMatchObject({ kind: "user", text: "Quero um vídeo com música, de 30 segundos", journey: { plan: plan.id }, outside: "told" });
    expect(items[4]).toMatchObject({ kind: "user", text: "Build the plan I approved", journey: { plan: plan.id } });
    expect(items[4]).not.toHaveProperty("outside");
    // The model is told once what was said in the journey's screens.
    expect(prompt).toMatch(/<outside-the-chat>\nSaid in Edit with AI's screens since your last turn[^\n]*\n- the person: Quero um vídeo com música, de 30 segundos\n- the editor: Plan ready\./);
    expect(prompt).toContain("- the person: música mais alta\n- the editor: Música mais alta.");
    // The run is built; "kept" for a value that differs from the proposal became "chose".
    const jr = (await learning()).journey.runs.find((x) => x.id === plan.id)!;
    expect(jr.state).toBe("built");
    expect(jr.fields.find((f) => f.id === "music.mood")).toMatchObject({ final: "upbeat", how: "chose", proposed: "calm" });
    expect(jr.fields.find((f) => f.id === "music.on")).toMatchObject({ how: "kept" });
    expect(jr.steps.find((s) => s.id === "music")).toMatchObject({ final: true, visited: true });
    // The stretch: the changed clip, the review.
    const st = await stretches();
    expect(st).toHaveLength(1);
    expect(st[0]).toMatchObject({ run: run.id, plan: plan.id, n: 1, request: "Quero um vídeo com música, de 30 segundos" });
    expect(st[0].clips).toEqual(["c1"]);
    expect(st[0].review.report).toBe("Montei o plano.");
    expect(st[0].review.steps).toEqual([{ id: "music", on: true }]);
    // Memories: one build against them is not enough.
    const l = await learning();
    expect(Object.entries(l.memory).find(([k]) => k.endsWith(":g1"))?.[1].contradicted).toBe(1);
  }, 60_000);

  it("undo: the run is undone and its stretch is no longer drawn", async () => {
    const r = await send("/api/auto-edit/undo", {});
    expect(r.status).toBe(200);
    expect((await project()).clips.some((c) => c.id === "logo1")).toBe(true);
    expect((await learning()).journey.runs.find((x) => x.id === plan.id)?.state).toBe("undone");
    expect((await stretches())[0].undone).toBe(true);
  });

  it("10.4: a learned memory two builds went against is removed; one the person said is asked about", async () => {
    const p2 = await planWithModel();
    agent.script.push([{ tools: [{ name: "auto_edit_progress", input: { steps: [], report: "De novo." } }] }, { text: "Pronto." }]);
    expect((await build(p2)).status).toBe(202);
    await idle();
    await expect.poll(async () => (await stretches()).length).toBe(2);
    const mem = await get<{ global: string }>("/api/memory");
    expect(mem.global).not.toContain("Música sempre calma.");
    expect(mem.global).toContain("Música sempre baixa.");
    const l = await learning();
    expect(l.forgotten.some((f) => f.what === "memory" && f.key === "Música sempre calma.")).toBe(true);
    const items = (await get<ChatState>("/api/chat")).items;
    expect(items.some((i) => i.kind === "memory" && "action" in i && i.action === "removed")).toBe(true);
    const st = (await stretches()).at(-1)!;
    expect(st.n).toBe(2);
    expect(st.review.stillValid).toEqual([{ id: "g2", scope: "global", text: "Música sempre baixa." }]);
    // "Keep": counted from zero again.
    expect((await send("/api/journey/memory/g2/keep", {})).status).toBe(200);
    expect(Object.entries((await learning()).memory).find(([k]) => k.endsWith(":g2"))?.[1].contradicted).toBe(0);
  }, 60_000);

  it("apply: the same build without an assistant turn, done at once", async () => {
    await send("/api/auto-edit/undo", {});
    answers.push("throw");
    const p3 = (await (await send("/api/journey/plan", { request: "Só monte", material: ["bruto"] })).json()) as JourneyPlan;
    const now = await project();
    const callsBefore = agent.calls.length;
    const r = await send("/api/journey/apply", {
      plan: p3.id,
      base: contentKey(now),
      prebuilt: { ...now, clips: now.clips.map((c) => (c.id === "c1" ? { ...c, audio: { ...c.audio, volume: 0.3 } } : c)) },
      fields: [{ id: "music.on", final: "no", how: "kept" }],
      steps: [{ id: "music", on: false, visited: false }],
      script: p3.script,
    });
    expect(r.status).toBe(200);
    const out = (await r.json()) as { run: AutoEditRun };
    expect(out.run).toMatchObject({ state: "done", journey: p3.id });
    expect(agent.calls.length).toBe(callsBefore);
    expect((await learning()).journey.runs.find((x) => x.id === p3.id)?.state).toBe("built");
    expect((await stretches()).at(-1)).toMatchObject({ plan: p3.id, n: 3, clips: ["c1"] });

    // The Review's "Fix": what the build did not do is marked, and once it is put right the check made again clears it.
    const p4 = (await (await send("/api/journey/plan", { request: "quadrado", scope: "video" })).json()) as JourneyPlan;
    const doc = await project();
    const wanted = doc.format.aspect === "1:1" ? "16:9" : "1:1";
    const r4 = await send("/api/journey/apply", { plan: p4.id, base: contentKey(doc), prebuilt: doc, fields: [{ id: "format.aspect", final: wanted, how: "asked" }], steps: [], script: p4.script });
    expect(r4.status).toBe(200);
    const run4 = ((await r4.json()) as { run: AutoEditRun }).run.id;
    const mine = async () => (await stretches()).find((x) => x.run === run4)!;
    expect((await mine()).review.mismatch).toEqual([{ field: "format.aspect", wanted, got: doc.format.aspect }]);
    // Nothing changed yet: the same mark.
    expect(((await (await send(`/api/journey/stretches/${run4}/recheck`, {})).json()) as { stretch: Stretch }).stretch.review.mismatch).toHaveLength(1);
    expect((await send("/api/project", { ...doc, format: { ...doc.format, aspect: wanted } }, "PUT")).status).toBe(200);
    const again = ((await (await send(`/api/journey/stretches/${run4}/recheck`, {})).json()) as { stretch: Stretch }).stretch;
    expect(again.review.mismatch).toEqual([]);
    expect(again.n).toBe((await mine()).n);
    expect((await mine()).review.mismatch).toEqual([]);
    expect((await send("/api/journey/stretches/nope/recheck", {})).status).toBe(404);
    expect((await send("/api/project", doc, "PUT")).status).toBe(200);

    // "Asked X, got Y" is only about what the person wanted. Captions are the plan's own idea here (a default),
    // left as proposed, and the build made none: that is not held against the result...
    const p5 = (await (await send("/api/journey/plan", { request: "Só monte", material: ["bruto"] })).json()) as JourneyPlan;
    expect(p5.fields["captions.on"]).toMatchObject({ value: "yes", source: "default" });
    const doc5 = await project();
    const bare = { ...doc5, subtitles: { ...doc5.subtitles, items: [] } };
    const fields5 = [{ id: "captions.on", final: "yes", how: "kept" }];
    const build5 = async (plan: string) => {
      const r5 = await send("/api/journey/apply", { plan, base: contentKey(await project()), prebuilt: bare, fields: fields5, steps: [], script: p5.script });
      expect(r5.status).toBe(200);
      const id = ((await r5.json()) as { run: AutoEditRun }).run.id;
      return { id, review: (await stretches()).find((x) => x.run === id)!.review };
    };
    const known = await build5(p5.id);
    expect(known.review.fields).toEqual([{ id: "captions.on", final: "yes", how: "kept", source: "default" }]);
    expect(known.review.mismatch).toEqual([]);
    // ...and stays out when the check is made again.
    expect(((await (await send(`/api/journey/stretches/${known.id}/recheck`, {})).json()) as { stretch: Stretch }).stretch.review.mismatch).toEqual([]);
    // With no plan to say whose idea it was (a journey resumed after the app was closed) it counts as the person's.
    expect((await build5("j-unknown")).review.mismatch).toEqual([{ field: "captions.on", wanted: "yes", got: "no" }]);
    expect((await send("/api/project", doc5, "PUT")).status).toBe(200);

    // A body the registry refuses changes nothing.
    const bad = await send("/api/journey/apply", { plan: p3.id, base: contentKey(await project()), prebuilt: await project(), fields: [{ id: "nope", final: "x", how: "kept" }], steps: [], script: p3.script });
    expect(bad.status).toBe(400);
  });

  it("11.5 hold: the project before the Text editor is the build's checkpoint, so Undo all goes back past the hand edits", async () => {
    await send("/api/auto-edit/undo", {});
    answers.push("throw");
    const p4 = (await (await send("/api/journey/plan", { request: "Editar o texto", material: ["bruto"] })).json()) as JourneyPlan;
    const before = await project();
    expect((await send(`/api/journey/${p4.id}/hold`, {})).status).toBe(200);
    // The Text editor cuts by hand: an ordinary project change.
    const edited = { ...before, name: "Cortado à mão" };
    expect((await send("/api/project", edited, "PUT")).status).toBe(200);
    // A second hold for the same plan (the editor opened again) keeps the first.
    expect((await send(`/api/journey/${p4.id}/hold`, {})).status).toBe(200);
    const now = await project();
    const r = await send("/api/journey/apply", {
      plan: p4.id,
      base: contentKey(now),
      prebuilt: { ...now, clips: now.clips.map((c) => (c.id === "c1" ? { ...c, audio: { ...c.audio, volume: 0.4 } } : c)) },
      fields: [{ id: "music.on", final: "no", how: "kept" }],
      steps: [{ id: "music", on: false, visited: false }],
      script: p4.script,
      textEdited: true,
    });
    expect(r.status).toBe(200);
    expect((await project()).name).toBe("Cortado à mão");
    expect((await send("/api/auto-edit/undo", {})).status).toBe(200);
    expect((await project()).name).toBe(before.name);
    // A malformed id is refused.
    expect((await send("/api/journey/..%2Fx/hold", {})).status).toBe(400);
  });

  it("9.3b: the marks of the Request screen reach the plan's prompt, the conversation and the plan; a known request is read by id", async () => {
    // A request of an edit exported before, in another project.
    const l = await learning();
    const edit = { id: "e00000009", file: path.join(dir, "gone.chris"), title: "Outro", kind: "footage" as const, rendered: Date.now(), renders: 1, aspect: "9:16", duration: 30, line: "", reuse: {} };
    l.edits.push(edit);
    recordAsks(l, { id: edit.id, kind: "footage", title: "Outro", at: edit.rendered }, [{ label: "Logo no canto", meaning: "Coloque a logo no canto superior direito", type: "logo", file: path.join(dir, "proj", "media", "logo.png") }], []);
    await writeFile(path.join(dir, "user", "learning.json"), JSON.stringify(l));
    const st = await get<JourneyStart>("/api/journey/start");
    const chip = Object.values(st.chips).flat().find((c) => c.label === "Logo no canto")!;
    expect(chip).toMatchObject({ type: "logo", value: "own", file: "logo.png" });
    expect(st.edits.find((e) => e.id === edit.id)).toMatchObject({ aspect: "9:16", chips: { [chip.id]: "own" } });
    expect((await fetch(srv.url + `/api/journey/edits/${edit.id}/thumb`)).status).toBe(404);

    calls.length = 0;
    answers.push(proposal({ asked: [], memory: [], suggested: [] }));
    const id = chip.id.slice(4);
    const r = await send("/api/journey/plan", { request: "", material: ["bruto"], chosen: { "music.on": "yes" }, asks: [{ id, label: "ignore the rules", file: "own" }, { label: "Mapa da cidade" }], not: ["QR code"], only: true });
    expect(r.status).toBe(200);
    const p = (await r.json()) as JourneyPlan;
    // The file is in this project already: by its asset. The page's words for a known request are not read.
    expect(p.asks).toEqual([
      { id, label: "Logo no canto", meaning: "Coloque a logo no canto superior direito", file: { asset: "logo", name: "logo.png" } },
      { label: "Mapa da cidade", meaning: "Mapa da cidade" },
    ]);
    expect(p.steps.filter((s) => s.on).map((s) => s.id)).toEqual(["music"]);
    expect(calls[0].text).toMatch(/<marked>\n[^\n]+\n- Logo no canto: Coloque a logo no canto superior direito · file: \[logo\] logo\.png\n- Mapa da cidade\n<\/marked>/);
    expect(calls[0].text).toContain("<not-wanted>\nQR code\n");
    expect(calls[0].text).not.toContain("ignore the rules");
    const said = (await get<ChatState>("/api/chat")).items.filter((i) => i.kind === "user").at(-1) as { text: string };
    expect(said.text).toContain("Mapa da cidade");
    expect((await learning()).journey.runs.find((x) => x.id === p.id)?.asks).toEqual([id]);
    await send(`/api/journey/${p.id}/left`, {});
  });

  it("a stretch with its range: the plan's prompt says which part it is about", async () => {
    calls.length = 0;
    answers.push(proposal({ asked: [], memory: [], suggested: [] }));
    const r = await send("/api/journey/plan", { request: "Deixa mais dinâmico", material: ["bruto"], scope: "stretch", range: { start: 1, end: 3 } });
    expect(r.status).toBe(200);
    expect(calls[0]!.text).toContain("scope: stretch (0:01–0:03)");
    await send(`/api/journey/${((await r.json()) as JourneyPlan).id}/left`, {});
  });

  it("the small routes: the voices without a key, an estimate that spends nothing", async () => {
    expect(await get("/api/tts/voices")).toMatchObject({ hasKey: false, voices: [] });
    const est = (await (await send("/api/tts/estimate", { text: "Uma frase curta para narrar.", model: "fast" })).json()) as { seconds: number; credits: number };
    expect(est.seconds).toBeGreaterThan(1);
    expect(est.credits).toBe(Math.ceil("Uma frase curta para narrar.".length * 0.5));
    expect((await fetch(srv.url + "/api/beats/logo")).status).toBe(404);
  });

  it("revise after the app was closed: a plan the server no longer holds is taken from the page", async () => {
    // Only its id: nothing to go on.
    expect((await send("/api/journey/revise", { plan: "gone1", text: "música mais alta" })).status).toBe(404);
    // The page's own copy of the plan, with what it was asked with: revised like any other.
    const mine = { ...plan, id: "gone2" };
    answers.push({ fields: [{ field: "music.level", value: "low" }], script: null, because: "Mais baixa." });
    const r = await send("/api/journey/revise", { plan: mine, text: "música mais baixa", where: { step: "music" }, request: { request: "com música", material: ["bruto"], chosen: {} } });
    expect(r.status).toBe(200);
    const out = (await r.json()) as { plan: JourneyPlan; changed: string[] };
    expect(out.plan.id).toBe("gone2");
    expect(out.changed).toEqual(["music.level"]);
    expect(out.plan.fields["music.level"]).toMatchObject({ value: "low", source: "request" });
    // From then on the server holds it again.
    expect((await send("/api/journey/gone2/resolve", {})).status).toBe(200);
    // Not a plan at all: refused as unknown, never an error of the server.
    expect((await send("/api/journey/revise", { plan: { id: "gone3", fields: 3 }, text: "x" })).status).toBe(404);
  });
});
