/**
 * The capability catalog (src/core/capabilities.ts, src/server/capabilities.ts):
 * what the assistant is told the editor can do, on this machine.
 *
 * 1. Coverage. The catalog must stay complete and true: every field of the
 *    project file and every tool of the `editor` server is named by a
 *    capability (or by the ignore lists below, each line with its reason), and
 *    everything a capability names exists. A new field or tool that nobody
 *    added to the catalog fails here, with what to do.
 * 2. The prompt. The section reaches the model (the fake agent, never a real
 *    one) and tells the state of this machine as it is at each message.
 * 3. Engines. Remotion is invisible until it is installed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  CAPABILITIES,
  CAPABILITIES_HEADING,
  REQUIREMENTS,
  capabilitiesSection,
  capabilityLine,
  capabilityStates,
  fieldsText,
  type CapabilityState,
  type Requirement,
  type RequirementState,
} from "../src/core/capabilities.js";
import { t } from "../src/i18n/index.js";
import { ProjectSchema } from "../src/schema/project.js";
import { capabilitiesExtension } from "../src/server/capabilities.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { UserSettings } from "../src/server/settings.js";
import { freshDir } from "./helpers.js";
import { toolCaller, type ToolCaller } from "./tool-caller.js";

const root = path.resolve(import.meta.dirname, "..");

/* ───────────────────────── the project file's fields ───────────────────────── */

/**
 * The objects of the project file whose fields are checked one by one. A field
 * that is an object not listed here (crop, cutout, a transition…) is one
 * feature: naming the field covers what is inside it.
 */
const WALKED = ["format", "assets[]", "tracks[]", "clips[]", "clips[].audio", "clips[].transform", "clips[].keyframes", "subtitles", "subtitles.style", "subtitles.items[]", "render", "editor"];

/** Fields no capability needs to name: not features the assistant uses. Keep a reason on each. */
const IGNORED_FIELDS: Record<string, string> = {
  $schema: "the editor's hint for text editors, not a feature",
  version: "the format version, written by the app (the manual tells the assistant never to change it)",
};

/** Tools no capability needs to name. Keep a reason on each. */
const IGNORED_TOOLS: Record<string, string> = {
  get_capabilities: "the catalog's own tool: it is told in the section's introduction",
};

/**
 * Tools and skills of capabilities whose code lives in another part of the app
 * (a ChatExtension of its own). Their names are a contract: the catalog must
 * use exactly these, whether or not that part is in this build.
 */
const EXTENSION_TOOLS: Record<string, string[]> = {
  narration: ["estimate_narration", "generate_narration"],
  beats: ["find_beats"],
  loudness: ["level_volume"],
  soundEffects: ["search_sound_effects", "use_sound_effect", "estimate_sounds", "generate_sound_effect"],
  madeMusic: ["generate_music"],
  visualLog: ["make_visual_log", "save_visual_log", "read_visual_log"],
  footageSearch: ["search_footage", "find_similar"],
  screenText: ["read_screen_text"],
  autoEdit: ["begin_auto_edit", "auto_edit_progress", "ensure_transcripts", "save_auto_edit_chip"],
  memory: ["remember", "forget", "memory_applied"],
  editMemory: ["list_edits", "read_edit"],
  freeze: ["freeze_frame"],
  shift: ["shift_timeline"],
  renderShare: ["render_status", "send_render_to_drive"],
};

type Zod = { shape?: Record<string, Zod>; def?: { innerType?: Zod; element?: Zod; in?: Zod } };

/** The object inside a schema, through optional/default/array wrappers. */
function objectOf(schema: Zod): Record<string, Zod> | null {
  let cur: Zod | undefined = schema;
  for (let i = 0; cur && i < 12; i++) {
    if (cur.shape) return cur.shape;
    cur = cur.def?.innerType ?? cur.def?.element ?? cur.def?.in;
  }
  return null;
}

const isArray = (schema: Zod): boolean => {
  let cur: Zod | undefined = schema;
  for (let i = 0; cur && i < 12; i++) {
    if (cur.def?.element) return true;
    cur = cur.def?.innerType ?? cur.def?.in;
  }
  return false;
};

/** Every field path of the project file, walked from the real schema: `clips[].audio.duck`, `subtitles.style.animation`… */
function schemaFields(): { leaves: string[]; walked: string[] } {
  const leaves: string[] = [];
  const walked: string[] = [];
  const walk = (shape: Record<string, Zod>, prefix: string) => {
    for (const [key, schema] of Object.entries(shape)) {
      const at = `${prefix}${key}`;
      const container = WALKED.find((w) => w === at || w === `${at}[]`);
      const inner = container ? objectOf(schema) : null;
      if (container && inner && container.endsWith("[]") === isArray(schema)) {
        walked.push(container);
        walk(inner, `${container}.`);
      } else leaves.push(at);
    }
  };
  walk(objectOf(ProjectSchema as unknown as Zod)!, "");
  return { leaves, walked };
}

const allFields = CAPABILITIES.flatMap((c) => c.how.fields ?? []);
const allTools = CAPABILITIES.flatMap((c) => c.how.tools ?? []);

describe("capability catalog: complete and true", () => {
  const { leaves, walked } = schemaFields();

  it("the walk really went through the project file", () => {
    // A renamed or reshaped object would silently stop being checked.
    expect(walked.sort()).toEqual([...WALKED].sort());
    expect(leaves).toEqual(expect.arrayContaining(["name", "clips[].cutout", "clips[].audio.duck", "clips[].keyframes.cropLeft", "subtitles.style.animation", "subtitles.items[].words", "editor.playhead"]));
    expect(leaves.length).toBeGreaterThan(90);
  });

  it("every field of the project file is named by a capability", () => {
    const named = new Set(allFields);
    const missing = leaves.filter((f) => !named.has(f) && !(f in IGNORED_FIELDS));
    expect(
      missing,
      `These fields of the project file are in no capability of src/core/capabilities.ts: ${missing.join(", ")}.\n` +
        "The assistant only knows a feature that the catalog tells. Add each field to the `how.fields` of the capability it belongs to (or give the feature an entry of its own: id, title, what, how, ways with what each needs and costs). " +
        "Only a field that is not a feature goes in IGNORED_FIELDS of this test, with its reason.",
    ).toEqual([]);
  });

  it("every field a capability names exists, and no ignore line is stale", () => {
    const real = new Set([...leaves, ...walked]);
    const unknown = allFields.filter((f) => !real.has(f));
    expect(unknown, `src/core/capabilities.ts names fields the project schema does not have: ${unknown.join(", ")}. Fix the name, or remove it if the field is gone.`).toEqual([]);
    const stale = Object.keys(IGNORED_FIELDS).filter((f) => !leaves.includes(f));
    expect(stale, `IGNORED_FIELDS of this test lists fields that no longer exist: ${stale.join(", ")}. Remove them.`).toEqual([]);
    const both = Object.keys(IGNORED_FIELDS).filter((f) => allFields.includes(f));
    expect(both, `Named by a capability and ignored at the same time: ${both.join(", ")}.`).toEqual([]);
  });

  it("ids are unique, every capability says how it is used and what it costs", () => {
    const ids = CAPABILITIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of CAPABILITIES) {
      expect(c.title && c.what, c.id).toBeTruthy();
      expect((c.how.tools?.length ?? 0) + (c.how.fields?.length ?? 0), `${c.id}: no tool and no field`).toBeGreaterThan(0);
      expect(c.ways.length, c.id).toBeGreaterThan(0);
      for (const w of c.ways) {
        expect(w.cost, c.id).toMatch(/^(instant|local|credits)/);
        for (const r of w.needs) expect(REQUIREMENTS[r], `${c.id}: ${r}`).toBeTruthy();
        // More than one way: each has a name, or the state line could not tell them apart.
        if (c.ways.length > 1) expect(w.name, c.id).toBeTruthy();
      }
      for (const e of c.extras ?? []) for (const r of e.needs) expect(REQUIREMENTS[r], `${c.id}: ${r}`).toBeTruthy();
    }
  });

  it("the manual sections a capability sends the assistant to exist", async () => {
    const manual = await readFile(path.join(root, "docs", "PROJECT-FORMAT.md"), "utf8");
    // A heading may hold two names ("### `a` and `b`: …").
    const headings = new Set([...manual.matchAll(/^### (.+)$/gm)].flatMap((m) => [...m[1].matchAll(/`([^`]+)`/g)].map((n) => n[1])));
    const missing = CAPABILITIES.flatMap((c) => (c.how.manual ?? []).filter((m) => !headings.has(m)).map((m) => `${c.id} → «${m}»`));
    expect(missing, `No "### \`name\`" heading in docs/PROJECT-FORMAT.md for: ${missing.join(", ")}. Name the section as its heading does.`).toEqual([]);
  });

  it("the skills a capability sends the assistant to exist (the auto edit one comes with auto edit)", () => {
    for (const c of CAPABILITIES) {
      if (!c.how.skill) continue;
      const there = existsSync(path.join(root, "assets", "agent-skills", c.how.skill, "SKILL.md"));
      if (c.id === "autoEdit") expect(c.how.skill).toBe("chriscut-auto-edit");
      else expect(there, `${c.id}: no assets/agent-skills/${c.how.skill}/SKILL.md`).toBe(true);
    }
  });

  it("the capabilities of the other parts of the app use the agreed tool names", () => {
    const ext = Object.fromEntries(CAPABILITIES.filter((c) => c.extension).map((c) => [c.id, c.how.tools]));
    expect(ext).toEqual(EXTENSION_TOOLS);
  });
});

/* ───────────────────────── state and wording (pure) ───────────────────────── */

const allReady: RequirementState = Object.fromEntries((Object.keys(REQUIREMENTS) as Requirement[]).map((r) => [r, true]));
const byId = (states: CapabilityState[], id: string) => states.find((c) => c.id === id);

describe("capability catalog: the state of a machine", () => {
  it("a way is ready when everything it needs is there; a capability when any way is", () => {
    const none: RequirementState = Object.fromEntries((Object.keys(REQUIREMENTS) as Requirement[]).map((r) => [r, false]));
    const off = capabilityStates(none, { engines: { remotion: true } });
    expect(byId(off, "timeline")).toMatchObject({ ready: true, ways: [{ ready: true, needs: [], cost: "instant" }] });
    expect(byId(off, "transcription")).toMatchObject({ ready: false, ways: [{ name: "ElevenLabs", ready: false }, { name: "local Whisper", ready: false }] });
    // Both parts of the local way are named when both are missing.
    expect(byId(off, "transcription")!.ways[1].needs).toEqual([REQUIREMENTS.whisperBinary.needs, REQUIREMENTS.whisperModel.needs]);
    expect(byId(off, "cutout")).toMatchObject({ ready: false });
    expect(byId(off, "remotion")).toMatchObject({ ready: false, ways: [{ needs: [REQUIREMENTS.remotion.needs] }] });
    // Footage search still works by text without its model.
    expect(byId(off, "footageSearch")).toMatchObject({ ready: true, ways: [{ ready: false }, { ready: true }, { ready: false, needs: [REQUIREMENTS.meaningModel.needs] }, { ready: false, needs: [REQUIREMENTS.screenTextModel.needs] }] });

    const local = capabilityStates({ ...none, whisperBinary: true, whisperModel: true }, { engines: { remotion: false } });
    expect(byId(local, "transcription")).toMatchObject({ ready: true, ways: [{ ready: false }, { ready: true, needs: [] }], extras: [{ ready: false, needs: [REQUIREMENTS.claude.needs] }] });
    expect(byId(local, "narration")).toMatchObject({ ready: false });

    const on = capabilityStates(allReady, { engines: { remotion: true } });
    expect(on.every((c) => c.ready && c.ways.every((w) => w.ready && !w.needs.length))).toBe(true);
    expect(on.map((c) => c.id)).toEqual(CAPABILITIES.map((c) => c.id));
  });

  it("what the server cannot tell counts as available, never as missing", () => {
    const states = capabilityStates({}, { engines: { remotion: false } });
    expect(states.every((c) => c.ready)).toBe(true);
  });

  it("an engine that is off and a capability whose tools are not in this build are not told at all", () => {
    const mine = new Set(["find_beats", "save_visual_log"]);
    const states = capabilityStates(allReady, { engines: { remotion: false }, hasTool: (n) => mine.has(n) });
    const ids = states.map((c) => c.id);
    expect(ids).not.toContain("remotion");
    expect(ids).toContain("beats");
    expect(ids).not.toContain("narration");
    expect(ids).not.toContain("autoEdit");
    expect(ids).not.toContain("footageSearch");
    // Only the tools that exist are named.
    expect(byId(states, "visualLog")!.how.tools).toEqual(["save_visual_log"]);
    // The chat's own tools are not asked about.
    expect(byId(states, "timeline")!.how.tools).toEqual(["get_project", "patch_project", "update_project"]);
    const text = capabilitiesSection(states, "mcp__editor__");
    expect(text).not.toMatch(/remotion/i);
    expect(text).not.toContain("generate_narration");
    expect(text).not.toContain("begin_auto_edit");
  });

  it("one line per capability: what, how, where to read and the state", () => {
    const states = capabilityStates({ ...allReady, elevenlabs: false, deepFilter: false, desktop: false }, { engines: { remotion: true } });
    const text = capabilitiesSection(states, "mcp__editor__");
    const lines = text.split("\n");
    expect(lines[0]).toBe(CAPABILITIES_HEADING);
    expect(lines[1]).toContain("mcp__editor__get_capabilities");
    expect(lines.slice(2)).toEqual(states.map(capabilityLine));
    expect(lines.slice(2).every((l) => /^- \*\*.+\*\* \([a-zA-Z]+\): .+ How: .+\. State: .+\.$/.test(l))).toBe(true);

    const line = (id: string) => capabilityLine(byId(states, id)!);
    expect(line("cutout")).toContain("How: `clips[].cutout`;");
    expect(line("cutout")).toContain("(read: skill `chriscut-framing`, manual «cutout»)");
    expect(line("cutout")).toMatch(/State: ready · local, slow/);
    expect(line("captionStyle")).toContain("(read: skill `chriscut-subtitles`, manual «subtitles»)");
    expect(line("narration")).toContain(`State: needs: ${REQUIREMENTS.elevenlabs.needs} · credits`);
    // Two ways: each with its name and its own state.
    expect(line("voice")).toContain(`State: local (DeepFilterNet): needs: ${REQUIREMENTS.deepFilter.needs} · local, slow`);
    expect(line("voice")).toContain(`| ElevenLabs Voice Isolator: needs: ${REQUIREMENTS.elevenlabs.needs} · credits`);
    expect(line("transcription")).toContain("| local Whisper: ready · local, slow");
    // A part that needs more is told only while it is missing.
    expect(line("look")).toContain(`| the editor's window in the picture (interface: true): needs: ${REQUIREMENTS.desktop.needs}.`);
    expect(line("transcription")).not.toContain("suggested cuts (the transcript");
  });

  it("long field lists are grouped and cut short", () => {
    expect(fieldsText(["name", "clips[].speed", "format.aspect", "format.fps"])).toBe("`name`, `clips[].speed`, `format.{aspect, fps}`");
    expect(fieldsText(["a.b.c1", "a.b.c2", "a.b.c3"], 2)).toBe("`a.b.{c1, c2, …}`");
  });
});

/* ───────────────────────── in the running editor ───────────────────────── */

const KEY = "el-capabilities-2222bbbb";

interface Started {
  srv: RunningServer;
  tools: ToolCaller;
  settings: UserSettings;
}

async function start(dir: string, name: string, extra: Partial<Parameters<typeof startServer>[0]> = {}): Promise<Started> {
  const proj = path.join(dir, name);
  await mkdir(proj, { recursive: true });
  const file = path.join(proj, `${name}.chris`);
  await writeFile(file, JSON.stringify({ format: { aspect: "9:16" }, tracks: [{ id: "v1", name: "Base" }] }));
  const settings = await new UserSettings(path.join(dir, `user-${name}`, "settings.json")).load();
  const tools = toolCaller();
  const srv = await startServer({
    projectFile: file,
    port: 0,
    log: false,
    settings,
    renderHyperframes: false,
    encoderProbe: async () => false,
    // Nothing here calls ElevenLabs: a request would be a bug of the test.
    elevenLabsFetch: (async () => new Response("{}", { status: 500 })) as never,
    agentQuery: tools.query,
    agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }),
    ...extra,
  });
  await tools.start(srv.url);
  return { srv, tools, settings };
}

/** The section of the prompt, and one of its lines by capability id. */
function section(prompt: string) {
  const at = prompt.indexOf(CAPABILITIES_HEADING);
  const rest = at < 0 ? "" : prompt.slice(at);
  // Up to the next section of the prompt, whatever comes after it.
  const end = rest.indexOf("\n## ", CAPABILITIES_HEADING.length);
  const text = end < 0 ? rest : rest.slice(0, end);
  const lines = text.split("\n").filter((l) => l.startsWith("- **"));
  return { text, lines, ids: lines.map((l) => /\*\* \(([a-zA-Z]+)\):/.exec(l)?.[1] ?? "?"), line: (id: string) => lines.find((l) => l.includes(`** (${id}):`)) ?? "" };
}

describe("capability catalog: what the assistant is told", () => {
  let dir: string;
  let a: Started;

  beforeAll(async () => {
    dir = await freshDir("capabilities");
    a = await start(dir, "plain");
  });
  afterAll(async () => {
    await a?.srv.close();
  });

  it("every tool of the editor is named by a capability, and every tool a capability names exists", async () => {
    const registered = await a.tools.tools();
    expect(registered).toEqual(expect.arrayContaining(["get_project", "patch_project", "screenshot", "get_capabilities", "generate_narration", "find_beats"]));

    const named = new Set(allTools);
    const missing = registered.filter((n) => !named.has(n) && !(n in IGNORED_TOOLS));
    expect(
      missing,
      `These tools of the editor are in no capability of src/core/capabilities.ts: ${missing.join(", ")}.\n` +
        "The assistant is told what the editor can do from that catalog. Add each tool to the `how.tools` of the capability it serves (or give the feature an entry of its own, with `extension: true` when the tool comes from a ChatExtension). " +
        "Only a tool that is not a feature goes in IGNORED_TOOLS of this test, with its reason.",
    ).toEqual([]);

    // The chat's own tools must exist; those of another part of the app may not be in this build (then they are not told: next test).
    const gone = CAPABILITIES.filter((c) => !c.extension).flatMap((c) => (c.how.tools ?? []).filter((n) => !registered.includes(n)).map((n) => `${c.id} → ${n}`));
    expect(gone, `src/core/capabilities.ts names tools the editor does not have: ${gone.join(", ")}. Fix the name, or remove it if the tool is gone.`).toEqual([]);
    const stale = Object.keys(IGNORED_TOOLS).filter((n) => !registered.includes(n));
    expect(stale, `IGNORED_TOOLS of this test lists tools that no longer exist: ${stale.join(", ")}.`).toEqual([]);
  });

  it("the section is in the prompt, one line per capability of this build, never a tool that does not exist", async () => {
    const registered = await a.tools.tools();
    const s = section(a.tools.prompt());
    expect(s.text.startsWith(CAPABILITIES_HEADING)).toBe(true);
    expect(s.text).toContain("mcp__editor__get_capabilities");

    const expected = CAPABILITIES.filter((c) => !c.engine && (!c.extension || c.how.tools!.some((n) => registered.includes(n)))).map((c) => c.id);
    expect(s.ids).toEqual(expected);
    expect(s.ids).toEqual(expect.arrayContaining(["timeline", "cutout", "subtitles", "transcription", "narration", "beats"]));
    for (const c of CAPABILITIES) for (const n of c.how.tools ?? []) if (!registered.includes(n)) expect(s.text, n).not.toContain(n);
    // The manual it sends the model to is in the same prompt.
    expect(a.tools.prompt()).toContain("### `cutout`");
  });

  it("it tells the state of this machine: no ElevenLabs key, no local model", async () => {
    const s = section(a.tools.prompt());
    expect(s.line("narration")).toContain(`State: needs: ${REQUIREMENTS.elevenlabs.needs}`);
    expect(s.line("narration")).toContain("credits");
    expect(s.line("transcription")).toContain(`ElevenLabs: needs: ${REQUIREMENTS.elevenlabs.needs}`);
    // Model downloads are off in tests: the local way says which model is missing.
    expect(s.line("transcription")).toContain(REQUIREMENTS.whisperModel.needs);
    expect(s.line("reframe")).toContain(`State: needs: ${REQUIREMENTS.reframeModel.needs}`);
    expect(s.line("timeline")).toContain("State: ready · instant.");
    // The server runs without the desktop app here.
    expect(s.line("look")).toContain(REQUIREMENTS.desktop.needs);
    // The MODNet model is in the repository.
    expect(s.line("cutout")).toContain("State: ready · local, slow");
  });

  it("the state follows the machine: a key added shows in the next message and in get_capabilities at once", async () => {
    type Answer = { capabilities: CapabilityState[]; unknown?: string[]; known?: string[] };
    const before = await a.tools.json<Answer>("get_capabilities", { ids: ["narration", "voice"] });
    expect(before.capabilities.map((c) => c.id)).toEqual(["voice", "narration"]);
    expect(byId(before.capabilities, "narration")).toMatchObject({ ready: false, ways: [{ ready: false, needs: [REQUIREMENTS.elevenlabs.needs] }], how: { tools: ["estimate_narration", "generate_narration"] } });

    const keyId = await a.settings.addElevenLabsKey(KEY);
    try {
      const after = await a.tools.json<Answer>("get_capabilities", { ids: ["narration"] });
      expect(after.capabilities).toMatchObject([{ id: "narration", ready: true, ways: [{ ready: true, needs: [] }] }]);
      // The secret itself is nowhere in what the model gets.
      expect(JSON.stringify(after)).not.toContain(KEY);

      await a.tools.start(a.srv.url);
      const s = section(a.tools.prompt());
      expect(s.line("narration")).toContain("State: ready · credits");
      expect(s.line("transcription")).toContain("ElevenLabs: ready · credits");
      expect(a.tools.prompt()).not.toContain(KEY);
    } finally {
      await a.settings.removeElevenLabsKey(keyId);
    }
  });

  it("get_capabilities: the whole list as JSON, the same as the prompt; unknown ids are answered with the known ones", async () => {
    type Answer = { capabilities: CapabilityState[]; unknown?: string[]; known?: string[] };
    const all = await a.tools.json<Answer>("get_capabilities");
    await a.tools.start(a.srv.url);
    expect(all.capabilities.map((c) => c.id)).toEqual(section(a.tools.prompt()).ids);
    expect(all.capabilities.map(capabilityLine)).toEqual(section(a.tools.prompt()).lines);
    expect(all.unknown).toBeUndefined();

    const some = await a.tools.json<Answer>("get_capabilities", { ids: ["beats", "teleport"] });
    expect(some.capabilities.map((c) => c.id)).toEqual(["beats"]);
    expect(some.unknown).toEqual(["teleport"]);
    expect(some.known).toEqual(all.capabilities.map((c) => c.id));
  });

  it("the chat shows the tool with a label in the interface's language; a machine with everything says so", async () => {
    // The extension by itself, with a host that has everything (and the lookups the server does not wire yet).
    const ext = capabilitiesExtension({
      elevenLabs: () => true,
      whisperModel: () => true,
      reframeModel: () => true,
      remotion: () => true,
      desktop: () => true,
      footageModel: () => false,
      claude: () => false,
      extensionTools: () => Object.values(EXTENSION_TOOLS).flat(),
    });
    expect(Object.keys(ext.tools)).toEqual(["get_capabilities"]);
    expect(ext.label!("get_capabilities", {})).toBe(t("cap.toolGet"));
    const s = section(ext.prompt!());
    expect(s.ids).toEqual(CAPABILITIES.map((c) => c.id));
    expect(s.line("narration")).toContain("State: ready · credits");
    expect(s.line("look")).toContain("State: ready · local (one draft frame is rendered).");
    // What a lookup answers "no" to is told as missing: the footage model, the signed-in assistant.
    expect(s.line("footageSearch")).toContain(`by picture: needs: ${REQUIREMENTS.footageModel.needs}`);
    expect(s.line("footageSearch")).toContain("| by text (transcripts and visual logs only): ready · instant");
    expect(s.line("transcription")).toContain(`suggested cuts (the transcript comes without them): needs: ${REQUIREMENTS.claude.needs}`);
  });

  it("Remotion: invisible until installed, then told with its skill", async () => {
    // Not installed (the plain server): not a word of it, in the prompt or in the tool.
    expect(a.tools.prompt()).not.toMatch(/remotion/i);
    expect(JSON.stringify(await a.tools.json("get_capabilities"))).not.toMatch(/remotion/i);
    expect(section(a.tools.prompt()).ids).not.toContain("remotion");

    const b = await start(dir, "engine", { remotionSkillsDir: path.resolve(import.meta.dirname, "fixtures", "remotion-skills") });
    try {
      const s = section(b.tools.prompt());
      expect(s.ids).toContain("remotion");
      expect(s.line("remotion")).toContain("skill `chriscut-remotion`");
      expect(s.line("remotion")).toContain("State: ready · local, slow");
      const got = await b.tools.json<{ capabilities: CapabilityState[] }>("get_capabilities", { ids: ["remotion"] });
      expect(got.capabilities).toMatchObject([{ id: "remotion", ready: true }]);
    } finally {
      await b.srv.close();
    }
  });
});
