/**
 * The reflection pass (src/server/memory-reflect.ts): after a turn that showed a preference
 * and saved nothing, one small extra request looks for memories worth keeping. The request
 * is scripted here (the `memoryReflect: { query }` server option; every other test has the
 * pass off: CHRISCUT_MEMORY_REFLECT=off in test/setup-env.ts). Never a real assistant.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { makeSample } from "../examples/make-sample.js";
import { hasPreferenceMarker } from "../src/core/learning.js";
import { memoryRules, REFLECT_SYSTEM, shouldReflect, type TurnInfo } from "../src/server/memory-reflect.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ChatItem, ChatState, MemoryView, ProjectSnapshot } from "../src/server/types.js";
import type { VisionQuery } from "../src/server/visual-log-ai.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const msg = (m: unknown) => m as SDKMessage;

/** The scripted one-shot request: it answers what the test put in `answers` (an empty list when nothing is left). */
function fakeReflection() {
  const r = {
    calls: [] as { text: string; system: string; options: Options }[],
    answers: [] as unknown[],
    query: null as unknown as VisionQuery,
  };
  r.query = ({ prompt, options }) =>
    (async function* () {
      let content: { type: string; text?: string }[] = [];
      for await (const m of prompt) content = m.message.content as typeof content;
      r.calls.push({ text: content.find((b) => b.type === "text")?.text ?? "", system: String(options.systemPrompt), options });
      yield msg({ type: "system", subtype: "init", session_id: "r1" });
      const answer = r.answers.length ? r.answers.shift() : { memories: [] };
      yield msg({ type: "result", subtype: "success", is_error: false, result: "", structured_output: answer, session_id: "r1" });
    })();
  return r;
}

describe("when the pass runs (pure)", () => {
  const turn = (o: Partial<TurnInfo> = {}): TurnInfo => ({ ok: true, agent: "claude", text: "make it shorter", answer: "Done.", changes: [], refinement: false, ...o });
  it("only after a turn that ended well, saved nothing, and showed a sign of a preference", () => {
    expect(shouldReflect(turn(), false)).toBe(false);
    expect(shouldReflect(turn({ changes: ['caption style: fontFamily "Inter" → "Bebas Neue"'] }), false)).toBe(true);
    expect(shouldReflect(turn({ refinement: true }), false)).toBe(true);
    expect(shouldReflect(turn({ text: "Always end with my logo" }), false)).toBe(true);
    // The turn saved or removed a memory itself, was stopped, or failed.
    expect(shouldReflect(turn({ refinement: true }), true)).toBe(false);
    expect(shouldReflect(turn({ refinement: true, ok: false }), false)).toBe(false);
    expect(hasPreferenceMarker("de agora em diante, sem fusões")).toBe(true);
  });

  it("the rules it is given are the base skill's own", () => {
    const rules = memoryRules();
    expect(rules).toContain("### Which memory");
    expect(rules).toContain("### What a good item looks like");
    expect(REFLECT_SYSTEM).toContain('Answer ONLY with JSON: {"memories":[');
    expect(REFLECT_SYSTEM).toContain("An empty list is the usual answer.");
  });
});

describe("the pass after a turn", () => {
  let srv: RunningServer;
  const agent = fakeAgent();
  const reflect = fakeReflection();
  const post = (url: string, body: unknown, method = "POST") => fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = async <T>(url: string) => (await (await fetch(srv.url + url)).json()) as T;
  const idle = async () => {
    for (let i = 0; i < 300; i++) {
      if (!(await get<ChatState>("/api/chat")).busy) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("chat still busy");
  };
  /** One message and its (scripted) answer. */
  const say = async (text: string, turns: Parameters<typeof agent.script.push>[0] = [{ text: "Feito." }]) => {
    agent.script.push(turns);
    expect((await post("/api/chat", { text })).status).toBe(202);
    await idle();
  };
  const memoryCards = async () => (await get<ChatState>("/api/chat")).items.filter((i): i is Extract<ChatItem, { kind: "memory" }> => i.kind === "memory");

  beforeAll(async () => {
    const dir = await freshDir("memory-reflect");
    srv = await startServer({
      projectFile: await makeSample(dir, { long: false }),
      port: 0,
      log: false,
      agentQuery: agent.query,
      memoryReflect: { query: reflect.query },
      agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    });
  });
  afterAll(async () => {
    await srv?.close();
  });

  it("an ordinary message does not run it; one that states a preference does, and what it finds is saved with a card", async () => {
    await say("deixa mais curto");
    reflect.answers.push({ memories: [{ scope: "global", text: "Always ends with the logo, bottom right, for the last 3 s.", kind: "brand", evidence: "stated" }] });
    await say("Sempre termine com o meu logo no canto inferior direito, nos últimos 3 s", [{ text: "Combinado: logo no fim." }]);
    await expect.poll(async () => (await get<MemoryView>("/api/memory")).global).toContain("- [g1] Always ends with the logo, bottom right, for the last 3 s.");
    // Only the second message asked: the first had no sign of a preference.
    expect(reflect.calls).toHaveLength(1);
    const call = reflect.calls[0];
    expect(call.system).toBe(REFLECT_SYSTEM);
    expect(call.text).toContain("Rules:\n### Which memory");
    expect(call.text).toContain("Already saved (do not repeat):\n<global-memory>");
    expect(call.text).toContain("The person changed by hand: nothing");
    expect(call.text).toContain("The person wrote: Sempre termine com o meu logo");
    expect(call.text).toContain("The assistant answered: Combinado: logo no fim.");
    // No tools, the cheapest model.
    expect(call.options.tools).toEqual([]);
    expect(String(call.options.model)).toMatch(/haiku/);
    await expect.poll(async () => (await memoryCards()).map((c) => (c.action === "applied" ? "" : `${c.action} ${c.id}`))).toEqual(["saved g1"]);
  });

  it("what the person changed by hand goes with the request", async () => {
    const snap = await get<ProjectSnapshot>("/api/project");
    const next = structuredClone(snap.project);
    next.subtitles.style.fontFamily = "Bebas Neue";
    expect((await post("/api/project", next, "PUT")).status).toBe(200);
    reflect.answers.push({ memories: [{ scope: "project", text: "Captions in Bebas Neue.", kind: "style", evidence: "corrected" }] });
    await say("agora confira as legendas");
    await expect.poll(() => reflect.calls.length).toBe(2);
    expect(agent.calls.at(-1)!.prompt).toContain("<since-last-turn>");
    expect(reflect.calls[1].text).toMatch(/The person changed by hand: \n- caption style: fontFamily "[^"]+" → "Bebas Neue"/);
    // What is saved already is shown to the pass, so it does not repeat it.
    expect(reflect.calls[1].text).toContain("- [g1] Always ends with the logo");
    await expect.poll(async () => (await get<MemoryView>("/api/memory")).project).toContain("- [p1] Captions in Bebas Neue.");
  });

  it("a turn that saved a memory itself is not looked at again", async () => {
    const n = reflect.calls.length;
    await say("Nunca use fusões entre os cortes", [{ tools: [{ name: "remember", input: { scope: "global", text: "Never dissolves between cuts.", kind: "workflow", evidence: "stated" } }] }, { text: "Anotado." }]);
    expect((await get<MemoryView>("/api/memory")).global).toContain("Never dissolves between cuts.");
    // Saying it again, when it is there already, is the assistant looking after the memory too.
    await say("Nunca use fusões entre os cortes, já disse", [{ tools: [{ name: "remember", input: { scope: "global", text: "Never dissolves between cuts.", kind: "workflow", evidence: "stated" } }] }, { text: "Já estava anotado." }]);
    // The next turn that should run it is the next call: nothing ran in between, even with the
    // message sent the moment the last turn stopped being busy (its end is still being written).
    reflect.answers.push({ memories: [] });
    await say("Prefiro cortes secos, sempre");
    await expect.poll(() => reflect.calls.length).toBeGreaterThan(n);
    expect(reflect.calls).toHaveLength(n + 1);
    expect(reflect.calls.at(-1)!.text).toContain("The person wrote: Prefiro cortes secos, sempre");
  });

  it("a turn the person did not wait for is not looked at: the pass is for the message that came after", async () => {
    const n = reflect.calls.length;
    // Two messages back to back, both with a sign of a preference: the second arrives while the first one's end is still being written.
    for (let i = 0; i < 5; i++) {
      agent.script.push([{ text: "Certo." }]);
      expect((await post("/api/chat", { text: `Sempre comece pelo plano aberto (${i})` })).status).toBe(202);
      // Not `idle()`: as soon as the chat takes another message.
      await expect.poll(async () => (await get<ChatState>("/api/chat")).busy).toBe(false);
    }
    await expect.poll(() => reflect.calls.at(-1)!.text).toContain("The person wrote: Sempre comece pelo plano aberto (4)");
    // Never two passes for one message, and the last message always gets its own.
    const mine = reflect.calls.slice(n).map((c) => /plano aberto \((\d)\)/.exec(c.text)![1]);
    expect(new Set(mine).size).toBe(mine.length);
    expect(mine.at(-1)).toBe("4");
  });

  it("an answer in the wrong shape saves nothing and shows nothing", async () => {
    const before = await get<MemoryView>("/api/memory");
    const cards = (await memoryCards()).length;
    const n = reflect.calls.length;
    reflect.answers.push({ memories: [{ scope: "everywhere", text: "x", kind: "style" }] });
    await say("Sempre deixe o título em amarelo");
    await expect.poll(() => reflect.calls.length).toBe(n + 1);
    reflect.answers.push("not even an object");
    await say("Toda vez comece pelo melhor momento");
    await expect.poll(() => reflect.calls.length).toBe(n + 2);
    // One more turn that runs it and saves: by then the two bad answers were dealt with.
    reflect.answers.push({ memories: [{ scope: "global", text: "Opens with the strongest moment.", kind: "workflow" }] });
    await say("Sempre abra com o momento mais forte");
    await expect.poll(async () => (await get<MemoryView>("/api/memory")).global).toContain("Opens with the strongest moment.");
    const after = await get<MemoryView>("/api/memory");
    expect(after.global.replace(/- \[g\d+\] Opens with the strongest moment\.\n/, "")).toBe(before.global);
    expect(after.project).toBe(before.project);
    // The memory file is written before its line is put in the chat: wait for the line.
    await expect.poll(async () => (await memoryCards()).length).toBe(cards + 1);
    expect((await get<ChatState>("/api/chat")).items.some((i) => i.kind === "error")).toBe(false);
  });

  it('with "Learn by itself" off, it never runs; the assistant\'s own remember still works', async () => {
    expect((await post("/api/settings", { memoryAuto: false }, "PUT")).status).toBe(200);
    const n = reflect.calls.length;
    await say("Sempre use a fonte Inter nos títulos");
    await say("De agora em diante, música só no fim", [{ tools: [{ name: "remember", input: { scope: "global", text: "Music only at the end.", kind: "workflow" } }] }, { text: "ok" }]);
    expect((await get<MemoryView>("/api/memory")).global).toContain("Music only at the end.");
    // On again: the next turn with a preference is the first to ask since.
    expect((await post("/api/settings", { memoryAuto: true }, "PUT")).status).toBe(200);
    await say("Prefiro legendas grandes");
    await expect.poll(() => reflect.calls.length).toBe(n + 1);
    expect(reflect.calls.at(-1)!.text).toContain("The person wrote: Prefiro legendas grandes");
  });
});
