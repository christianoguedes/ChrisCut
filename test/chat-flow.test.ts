/**
 * What a chat message carries besides the person's text: the specialist skills of its flow
 * as `<skill>` blocks (once per conversation), and what the person changed by hand since the
 * assistant's last turn (`<since-last-turn>`). The base skill is in the system prompt of
 * every message. Fake agent, no browser.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeSample } from "../examples/make-sample.js";
import { flowSkillNames } from "../src/server/chat.js";
import { parseAutoEditOptions } from "../src/core/auto-edit.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ChatState, ProjectSnapshot } from "../src/server/types.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

let srv: RunningServer;
let dir: string;
const agent = fakeAgent();
const post = (url: string, body: unknown, method = "POST") => fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async <T>(url: string) => (await (await fetch(srv.url + url)).json()) as T;
const idle = async () => {
  for (let i = 0; i < 300; i++) {
    if (!(await get<ChatState>("/api/chat")).busy) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("chat still busy");
};
/** One message and its answer; the prompt the model got. */
const say = async (body: Record<string, unknown>, turns: Parameters<typeof agent.script.push>[0] = [{ text: "ok" }]) => {
  agent.script.push(turns);
  expect((await post("/api/chat", body)).status).toBe(202);
  await idle();
  return agent.calls.at(-1)!.prompt;
};
const newConversation = async () => expect((await fetch(srv.url + "/api/chat", { method: "DELETE" })).status).toBe(200);
const skills = (prompt: string) => [...prompt.matchAll(/<skill name="([^"]+)" file="([^"]+)">/g)].map((m) => (m[2] === "SKILL.md" ? m[1] : `${m[1]}/${m[2]}`));
const sys = () => (agent.calls.at(-1)!.options.systemPrompt as { append: string }).append;

beforeAll(async () => {
  dir = await freshDir("chat-flow");
  srv = await startServer({ projectFile: await makeSample(dir, { long: false }), port: 0, log: false, agentQuery: agent.query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
});
afterAll(async () => {
  await srv?.close();
});

describe("the base skill and the trimmed prompt", () => {
  it("the base skill is in every system prompt, and the rest of the prompt got shorter", async () => {
    await say({ text: "oi" });
    const prompt = sys();
    const at = prompt.indexOf("## The base skill (chriscut)");
    const end = prompt.indexOf("## Animation engines and which tool to use");
    expect(at).toBeGreaterThan(prompt.indexOf("## The project"));
    expect(end).toBeGreaterThan(at);
    const base = prompt.slice(at, end);
    // Its own title is replaced, its routing table and memory rules are there, its front matter is not.
    expect(prompt).not.toContain("# ChrisCut: the base skill");
    expect(base).not.toMatch(/^---$/m);
    for (const s of ["chriscut-auto-edit", "chriscut-subtitles", "chriscut-framing", "chriscut-audio", "chriscut-footage", "## Memories"]) expect(base, s).toContain(s);
    expect(prompt).toContain('A skill that arrives inside your message as a <skill name="…"> block is already read: do not read it again.');
    expect(prompt).toContain('The rules for saving and applying memories are in the base skill above ("Memories").');
    // Before the base skill existed, this same prompt (this project, no memories, the folder replaced by "<dir>")
    // had 78,454 characters. What the skills say was taken out of it: without the base skill it is at least
    // 3,000 characters shorter. (With the base skill it is longer: the skill has about 14,800.)
    const BEFORE = 78_454;
    // Features documented since then add their manual lines and catalog entry to every prompt, named here so the
    // guard still catches the skills' text coming back: flip and freeze frame, about 1,100 characters; reverse, about 600;
    // the memory of finished edits (its catalog entry, list_edits and read_edit), about 300;
    // search by meaning (the footage search's third way and its catalog requirement), about 350;
    // the text on screen (its catalog entry, requirement and search way, and the footage search's lines that name it), about 1,250;
    // moving everything from a point on (its catalog entry, shift_timeline), about 300;
    // the marked range in the <editor> block and what "this part" means, about 440;
    // who speaks (the manual's `speakers`, its line in get_script and in the script's catalog entry), about 1,000;
    // level volume and the render's standard volume (catalog entry, level_volume, the manual's `level`, render_video), about 1,100;
    // a clip's colour (the manual's `color` section, its catalog entry and the clip block's line), about 1,750.
    const GROWN = 8_200;
    const rest = prompt.split(dir).join("<dir>").length - base.length;
    // Sound effects and sounds made to order (their two catalog entries with the ElevenLabs requirement, and the
    // resources' entry naming the new category), about 1,800.
    const SOUNDS = 1_850;
    // Colour that changes over time (the manual's paragraph with its example, the keyframes' line, the catalog's
    // four field names and its note), about 1,400.
    const COLOR_KEYS = 1_400;
    // A render's state and its link in the person's Drive (its catalog entry with two tools and the Google account
    // requirement), about 450.
    const RENDER_SHARE = 450;
    // Multicam (the manual's `multicam` section with its example, its catalog entry with the two models as an
    // extra, and the clip's `multicam` line), about 3,400.
    const MULTICAM = 3_600;
    expect(rest).toBeLessThan(BEFORE - 3000 + GROWN + SOUNDS + COLOR_KEYS + RENDER_SHARE + MULTICAM);
    // Animations: a simple piece is editable without the question, and its texts are variables (the skills say the same).
    expect(prompt).toContain("- A simple animation (a banner or strip with text, a lower third, a title, a label, a dialog box or speech bubble, a callout, a simple end card) is always made editable in the editor, every piece a layer: do not ask.");
    expect(prompt).toContain("- Texts of an animation are variables whenever possible (every text a person reads:");
    expect(prompt).not.toContain("Before making a new animation, ask whether");
    // An ordinary message brings no skill.
    expect(agent.calls.at(-1)!.prompt).not.toContain("<skill");
  });
});

describe("skills by flow", () => {
  it("which skills a flow needs (pure)", async () => {
    const project = (await get<ProjectSnapshot>("/api/project")).project;
    const names = (o: Record<string, unknown>) => flowSkillNames({ autoEdit: parseAutoEditOptions(o), project }).map((s) => (s.file ? `${s.name}/${s.file}` : s.name));
    expect(names({})).toEqual(["chriscut-auto-edit", "chriscut-footage", "chriscut-subtitles", "chriscut/references/styles.md"]);
    expect(names({ captions: false, cutPauses: false, reframe: true, music: true })).toEqual(["chriscut-auto-edit", "chriscut-footage", "chriscut-framing", "chriscut-audio", "chriscut/references/styles.md"]);
    expect(names({ captions: false, cutPauses: false, beatCuts: true })).toContain("chriscut-audio");
    expect(names({ captions: false, cutPauses: false, narrator: true })).toContain("chriscut-audio");
    // A timeline without video has no footage to search, unless b-roll is asked.
    const noVideo = { ...project, clips: [] };
    expect(flowSkillNames({ autoEdit: parseAutoEditOptions({}), project: noVideo }).map((s) => s.name)).not.toContain("chriscut-footage");
    expect(flowSkillNames({ autoEdit: parseAutoEditOptions({ broll: true }), project: noVideo }).map((s) => s.name)).toContain("chriscut-footage");
    expect(flowSkillNames({ guide: true, project })).toEqual([{ name: "chriscut-hyperframes" }]);
    expect(flowSkillNames({ screen: "text", project })).toEqual([{ name: "chriscut-subtitles" }]);
    expect(flowSkillNames({ project })).toEqual([]);
  });

  it("an auto edit brings its skill once per conversation; a new conversation brings it again", async () => {
    await newConversation();
    const first = await say({ text: "edite", autoEdit: { captions: false, cutPauses: false } });
    expect(skills(first)).toEqual(["chriscut-auto-edit", "chriscut-footage", "chriscut/references/styles.md"]);
    expect(first.split('<skill name="chriscut-auto-edit"').length - 1).toBe(1);
    // In the shape read_skill answers with: the skill's text, whole, between the tags; after the block, before the person's text.
    expect(first).toMatch(/<skill name="chriscut-auto-edit" file="SKILL\.md">\n---\nname: chriscut-auto-edit\n/);
    expect(first.indexOf("<skill name=")).toBeGreaterThan(first.indexOf("</auto-edit>"));
    expect(first.endsWith("</skill>\n\nedite")).toBe(true);

    // The second auto edit of the conversation: only what it has not got yet.
    const second = await say({ text: "de novo, na vertical", autoEdit: { captions: false, cutPauses: false, reframe: true } });
    expect(skills(second)).toEqual(["chriscut-framing"]);
    const third = await say({ text: "mais uma vez", autoEdit: { captions: false, cutPauses: false, reframe: true } });
    expect(skills(third)).toEqual([]);

    await newConversation();
    const again = await say({ text: "edite", autoEdit: { captions: false, cutPauses: false } });
    expect(skills(again)).toContain("chriscut-auto-edit");
  });

  it("what does not fit the budget is named, never dropped in silence", async () => {
    await newConversation();
    // The auto edit skill, the footage one and the subtitles one are over the budget together.
    const p = await say({ text: "edite", autoEdit: {} });
    expect(skills(p)).toEqual(["chriscut-auto-edit", "chriscut-footage", "chriscut/references/styles.md"]);
    expect(p).toContain("Read these too with read_skill: chriscut-subtitles.\n\nedite");
    // It was not sent: the next message that needs it brings it.
    const next = await say({ text: "arruma as legendas", context: { screen: "text", textScreen: "editor" } });
    expect(skills(next)).toEqual(["chriscut-subtitles"]);
  });

  it("the Text screen brings the subtitles skill; the animation guide brings the engine's", async () => {
    await newConversation();
    const text = await say({ text: "corta as pausas", context: { screen: "text", textScreen: "editor" } });
    expect(skills(text)).toEqual(["chriscut-subtitles"]);
    expect(skills(await say({ text: "e agora?", context: { screen: "text", textScreen: "editor" } }))).toEqual([]);
    const guide = await say({ text: "um título animado", context: { guide: { what: ["title"], style: ["minimal"] } } });
    expect(skills(guide)).toEqual(["chriscut-hyperframes"]);
  });
});

describe("what the person changed by hand", () => {
  const change = async (fn: (p: ProjectSnapshot["project"]) => void) => {
    const p = structuredClone((await get<ProjectSnapshot>("/api/project")).project);
    fn(p);
    expect((await post("/api/project", p, "PUT")).status).toBe(200);
  };

  it("a first message never has the block; a change between two turns is told before the person's text", async () => {
    await newConversation();
    await change((p) => void (p.subtitles.style.fontSize = 48));
    const first = await say({ text: "oi" });
    expect(first).not.toContain("<since-last-turn>");

    await change((p) => {
      p.subtitles.style.fontFamily = "Bebas Neue";
      p.editor = { ...p.editor, playhead: 1.5 };
    });
    const second = await say({ text: "e agora?" });
    expect(second).toContain("<since-last-turn>\nThe person changed these by hand since your last turn (in the interface, not through you):\n");
    expect(second).toMatch(/- caption style: fontFamily "[^"]+" → "Bebas Neue"\n/);
    expect(second).toContain("Save what is lasting with remember (base skill, \"Memories\"), then answer the message.\n</since-last-turn>\n\ne agora?");
    // Where the playhead is, is no change.
    expect(second).not.toContain("playhead");

    // Nothing changed since: no block.
    expect(await say({ text: "certo" })).not.toContain("<since-last-turn>");
  });

  it("what the assistant changed itself is not the person's change", async () => {
    await say({ text: "renomeie" }, [{ tools: [{ name: "patch_project", input: { ops: [{ op: "replace", path: "/name", value: "Pelo assistente" }] } }] }, { text: "Feito." }]);
    expect(await say({ text: "obrigado" })).not.toContain("<since-last-turn>");
  });

  it("a new conversation starts clean", async () => {
    await say({ text: "antes" });
    await change((p) => void (p.subtitles.style.fontFamily = "Inter"));
    await newConversation();
    expect(await say({ text: "outra conversa" })).not.toContain("<since-last-turn>");
  });

  it('"Undo auto edit" between two turns is one line, not the whole difference', async () => {
    await newConversation();
    await say({ text: "edite", autoEdit: { captions: false, cutPauses: false } }, [
      { tools: [{ name: "patch_project", input: { ops: [{ op: "replace", path: "/name", value: "Editado" }, { op: "replace", path: "/subtitles/style/fontSize", value: 90 }] } }, { name: "auto_edit_progress", input: { steps: [{ id: "a", label: "Cuts", state: "done" }], report: "Pronto." } }] },
      { text: "Pronto." },
    ]);
    expect((await post("/api/auto-edit/undo", {})).status).toBe(200);
    const p = await say({ text: "prefiro como estava" });
    expect(p).toContain('<since-last-turn>\nThe person changed these by hand since your last turn (in the interface, not through you):\n- pressed "Undo auto edit": the whole automatic edit was discarded\n');
    expect(p).not.toContain("caption style:");
  });
});

describe("the marked range, with every message", () => {
  const user = async () => (await get<ChatState>("/api/chat")).items.filter((i) => i.kind === "user").at(-1) as { range?: unknown };

  it("F1, F7: both marks: where the range is and what is inside it, before the person's text", async () => {
    await newConversation();
    const p = await say({ text: "corte isto", context: { time: 2.5, marks: { in: 1, out: 3 } } });
    expect(p).toContain("time: 00:02.500");
    expect(p).toContain("marked range: 00:01.000 → 00:03.000 (1.000 s to 3.000 s, 2.000 s long");
    expect(p).toContain("the time above is inside the marked range");
    const inside = p.slice(p.indexOf("in the marked range (top to bottom):"));
    for (const id of ["c1", "c3"]) expect(inside).toContain(`- clip "${id}"`);
    expect(p.indexOf("<editor>")).toBeLessThan(p.indexOf("corte isto"));
    expect((await user()).range).toEqual({ in: 1, out: 3 });
  });

  it("F2, F3, F7: none, and one mark alone", async () => {
    const none = await say({ text: "oi", context: { time: 0.5, marks: {} } });
    expect(none).toContain("marked range: none");
    expect(none).toContain("time: 00:00.500");
    expect(await user()).not.toHaveProperty("range");
    expect(await say({ text: "oi", context: { time: 1, marks: { in: 3 } } })).toContain("only the In is marked");
  });

  it("F4, F5: with no context, the project's own; a context without marks has none", async () => {
    const { project } = await get<ProjectSnapshot>("/api/project");
    expect((await post("/api/project", { ...project, editor: { ...project.editor, playhead: 1.5, in: 0.5, out: 3.5 } }, "PUT")).status).toBe(200);
    const saved = await say({ text: "oi" });
    expect(saved).toContain("time: 00:01.500");
    expect(saved).toContain("marked range: 00:00.500 → 00:03.500");
    expect(await say({ text: "oi", context: { time: 1 } })).toContain("marked range: none");
  });

  it("F6: marks that make no sense never break a message", async () => {
    expect(await say({ text: "oi", context: { time: 1, marks: { in: "x", out: null } } })).toContain("marked range: none");
    expect(await say({ text: "oi", context: { time: 1, marks: { in: 3, out: 2 } } })).toContain("only the In is marked");
    expect(await say({ text: "oi", context: { time: 1, marks: "boom" } })).toContain("marked range: none");
  });

  it("F8: the prompt and the base skill say what it is for", async () => {
    await say({ text: "oi" });
    expect(sys()).toContain('"marked range: none"');
    expect(sys()).toContain("are about the marked range");
    expect(sys()).toContain("## The marked range");
  });
});
