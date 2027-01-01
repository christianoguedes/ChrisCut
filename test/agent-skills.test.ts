/**
 * Agent Skills: the ChrisCut skill shipped with the app, the official Remotion
 * skills pinned file by file (sha256) and downloaded with the Remotion kit
 * (a fake server here: never GitHub), and reading them safely.
 */
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { REMOTION_SKILLS, type SkillsLock } from "../src/core/remotion-skills-lock.js";
import { REMOTION_VERSION } from "../src/core/remotion-kit-lock.js";
import { AgentSkills, BUILTIN_SKILLS, frontMatter, hyperframesSkillsDir, installSkills, RAW_GITHUB, SkillError } from "../src/server/agent-skills.js";
import { RemotionKit } from "../src/server/remotion-kit.js";
import { engineBlocks } from "../src/server/chat.js";
import { AUTO_EDIT_CHIPS, AUTO_EDIT_STYLES } from "../src/core/auto-edit.js";

import { JUMP_ZOOM, PAUSE_CUT_DEFAULT } from "../src/core/text-journey.js";
import { t } from "../src/i18n/index.js";
import { freshDir } from "./helpers.js";

const FIXTURE = path.resolve(import.meta.dirname, "fixtures", "remotion-skills");

/** A lock of the fixture's files and a fake raw.githubusercontent.com that serves them (`urls`: what was asked). */
async function fakeSkills() {
  const files: SkillsLock["files"] = [];
  const bodies = new Map<string, Buffer>();
  const walk = async (dir: string) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        const buf = await readFile(p);
        const rel = path.relative(FIXTURE, p).split(path.sep).join("/");
        files.push([rel, createHash("sha256").update(buf).digest("hex"), buf.length]);
        bodies.set(rel, buf);
      }
    }
  };
  await walk(FIXTURE);
  const lock: SkillsLock = { repo: "remotion-dev/skills", commit: "c0ffee", version: "0.0.0", files };
  const urls: string[] = [];
  const prefix = `http://fake-raw/${lock.repo}/${lock.commit}/skills/`;
  const fetchFn = async (u: string) => {
    urls.push(u);
    const rel = decodeURIComponent(u.startsWith(prefix) ? u.slice(prefix.length) : "");
    return bodies.has(rel) ? new Response(new Uint8Array(bodies.get(rel)!)) : new Response("no", { status: 404 });
  };
  return { lock, fetchFn, urls, bodies };
}

describe("Agent Skills", () => {
  it("the pinned official skills: one commit, every file of skills/ with its sha256 and size, the router included", () => {
    expect(REMOTION_SKILLS.repo).toBe("remotion-dev/skills");
    expect(REMOTION_SKILLS.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(REMOTION_SKILLS.version).toBe(REMOTION_VERSION);
    expect(REMOTION_SKILLS.files.length).toBeGreaterThan(100);
    for (const [p, sha, size] of REMOTION_SKILLS.files) {
      expect(p.split("/").every((s) => s && s !== "." && s !== "..")).toBe(true);
      expect(sha).toMatch(/^[0-9a-f]{64}$/);
      expect(size).toBeGreaterThan(0);
    }
    const names = REMOTION_SKILLS.files.map((f) => f[0]);
    for (const p of ["remotion-best-practices/SKILL.md", "remotion-best-practices/remotion-markup/REFERENCE.md", "remotion-best-practices/remotion-interactivity/REFERENCE.md", "remotion-interactivity/SKILL.md"])
      expect(names).toContain(p);
    expect(RAW_GITHUB).toBe("https://raw.githubusercontent.com");
  });

  it("the ChrisCut skill ships with the app: Agent Skills front matter, and the particulars of Remotion here", async () => {
    const md = await readFile(path.join(BUILTIN_SKILLS, "chriscut-remotion", "SKILL.md"), "utf8");
    const fm = frontMatter(md);
    expect(fm.name).toBe("chriscut-remotion");
    expect(fm.description.length).toBeGreaterThan(40);
    expect(fm.description.length).toBeLessThanOrEqual(1024);
    for (const s of ["remotion.chris.json", "animacoes/", "add_hyperframes", "hyperframes_status", "screenshot", "@remotion/media", "npx remotion studio", "Interactive.Div", "zColor", "staticFile"]) expect(md).toContain(s);
  });

  it("the subtitles skill ships with the app: text fixes versus cuts, the script tools and the caption model", async () => {
    const md = await readFile(path.join(BUILTIN_SKILLS, "chriscut-subtitles", "SKILL.md"), "utf8");
    const fm = frontMatter(md);
    expect(fm.name).toBe("chriscut-subtitles");
    expect(fm.description.length).toBeLessThanOrEqual(1024);
    for (const s of ["get_script", "cut_script_ranges", "restore_script_ranges", "correct_script_words", "revision", "ripple", "Ctrl+Z", "wordsPerGroup", "letterSpacing", "lines", "palavra", "my default", "references/style.md", "set_caption_animation", "references/custom-animation.md"]) expect(md).toContain(s);
    // Always visible (not an animation engine), and its reference reads through read_skill.
    const sk = new AgentSkills({ official: () => [], engines: () => ({ hyperframes: false, remotion: false }) });
    expect((await sk.list()).map((s) => s.name)).toContain("chriscut-subtitles");
    expect((await sk.read("chriscut-subtitles", "references/style.md")).text).toContain("highlightColor");
  });

  it("the auto edit skill ships with the app, always visible: the steps with the real tools, what wins, the defaults and the requests it covers", async () => {
    const md = await readFile(path.join(BUILTIN_SKILLS, "chriscut-auto-edit", "SKILL.md"), "utf8");
    const fm = frontMatter(md);
    expect(fm.name).toBe("chriscut-auto-edit");
    expect(fm.description.length).toBeGreaterThan(40);
    expect(fm.description.length).toBeLessThanOrEqual(1024);
    // Its own tools, the editor's, and the ones of features that may be missing (checked with get_capabilities).
    for (const s of ["<auto-edit>", "begin_auto_edit", "auto_edit_progress", "ensure_transcripts", "get_script", "cut_script_ranges", "read_transcript", "screenshot", "search_music", "use_music", "add_hyperframes", "chriscut-subtitles"]) expect(md).toContain(s);
    for (const s of ["get_capabilities", "make_visual_log", "save_visual_log", "read_visual_log", "search_footage", "find_similar", "list_voices", "estimate_narration", "generate_narration", "find_beats", "reframe_people", "auto_reframe"]) expect(md).toContain(s);
    // Every auto reframe is validated: the rule is in the check step and has its own section.
    expect(md).toContain("## Auto reframe");
    // "Who speaks": the tool cuts the clip itself; the unclear pieces are checked with spread frames and an instant target.
    const reframe = md.slice(md.indexOf("## Auto reframe"));
    for (const s of ['follow: "speaker"', "spread: 4", "sure: false", "<speaker-check>"]) expect(reframe).toContain(s);
    expect(md.slice(md.indexOf("### 7. Check"), md.indexOf("### 8. Report"))).toContain("Every auto reframe is validated");
    // Every option of the card is explained by the key the <auto-edit> block uses.
    for (const chip of AUTO_EDIT_CHIPS) expect(md, chip.key).toContain("`" + chip.key);
    // The steps in order, then the defaults and the requests it covers.
    const order = ["### 1. Checkpoint", "### 2. Say where you are", "### 3. Prepare the media", "### 4. Understand", "### 5. Plan", "### 6. Build", "### 7. Check", "### 8. Report", "## Refinements and undo", "## Defaults", "## Requests this covers", "## Tools that may be missing"].map((s) => md.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const s of ["Cover a sentence with b-roll", "Pick the best take", "Cut on the beat", "Chapters, description, alt text", "A cover frame", "reference video", "Music by mood"]) expect(md).toContain(s);
    // An engine that is off stays invisible: the skill names no engine that may be missing.
    expect(md).not.toMatch(/remotion/i);
    // Listed and readable with every animation engine off.
    const sk = new AgentSkills({ official: () => [], engines: () => ({ hyperframes: false, remotion: false }) });
    expect((await sk.list()).map((s) => s.name)).toEqual(["chriscut", "chriscut-3d", "chriscut-audio", "chriscut-auto-edit", "chriscut-footage", "chriscut-framing", "chriscut-subtitles"]);
    expect((await sk.read("chriscut-auto-edit")).text).toContain("# Auto edit in ChrisCut");
    // The subtitles skill's "ask before you cut" gives way to an automatic edit.
    expect(await readFile(path.join(BUILTIN_SKILLS, "chriscut-subtitles", "SKILL.md"), "utf8")).toContain("chriscut-auto-edit");
  });

  it("the animation skills make simple pieces editable without asking and bind the texts to variables", async () => {
    for (const name of ["chriscut-hyperframes", "chriscut-remotion"]) {
      const text = await readFile(path.join(BUILTIN_SKILLS, name, "SKILL.md"), "utf8");
      for (const s of ["Simple animations are always editable in the editor. Do not ask.", "dialog box", "banner", "for the text on screen whenever it is possible"]) expect(text, `${name}: ${s}`).toContain(s);
    }
  });

  it("the base skill and the framing, audio and footage skills ship with the app, always visible, and name real tools", async () => {
    const read = (name: string, file = "SKILL.md") => readFile(path.join(BUILTIN_SKILLS, name, file), "utf8");
    for (const name of ["chriscut", "chriscut-framing", "chriscut-audio", "chriscut-footage"]) {
      const fm = frontMatter(await read(name));
      expect(fm.name).toBe(name);
      expect(fm.description).toContain("ChrisCut");
      expect(fm.description.length).toBeLessThanOrEqual(1024);
      // No skill names an engine that may be off.
      expect(await read(name), name).not.toMatch(/remotion/i);
    }
    // The base skill: the routing table names every specialist, the memory rules and the styles.
    const base = await read("chriscut");
    for (const s of ["chriscut-auto-edit", "chriscut-subtitles", "chriscut-framing", "chriscut-audio", "chriscut-footage", "chriscut-3d", "## Memories", "`remember(", "memory_applied", "<since-last-turn>", "<memory-candidates>", "references/styles.md", "## How creative to be"]) expect(base, s).toContain(s);
    const styles = await read("chriscut", path.join("references", "styles.md"));
    for (const id of AUTO_EDIT_STYLES) expect(styles, id).toContain("## `" + id + "`");
    // The specialists name the tools of their subject.
    const framing = await read("chriscut-framing");
    for (const s of ["reframe_people", "auto_reframe", 'follow: "speaker"', "spread: 4", "sure: false", "<speaker-check>", "backdrop", "cutout", "screenshot", "subtitles.style.y", "## Multicam", "`multicam(", "switch_camera(", "apply: false"]) expect(framing, s).toContain(s);
    const audio = await read("chriscut-audio");
    for (const s of ["search_music", "use_music", "audio.duck", "audio.voice", "list_voices", "voice_sample", "estimate_narration", "generate_narration", "find_beats", "list_recursos", "search_sound_effects", "use_sound_effect", "estimate_sounds", "generate_sound_effect", "generate_music", "## Sound effects", "## Music made to order"]) expect(audio, s).toContain(s);
    const footage = await read("chriscut-footage");
    for (const s of ["read_visual_log", "make_visual_log", "save_visual_log", "search_footage", "find_similar", "get_script", "read_transcript", "cut_script_ranges", "import_media", "screenshot"]) expect(footage, s).toContain(s);
    // The auto edit skill: the creativity levels, the style, learning and the options it may create.
    const auto = await read("chriscut-auto-edit");
    for (const s of ["## Creativity", "| 1 | Faithful |", "| 2 | Balanced |", "| 3 | Creative |", "| 4 | Bold |", "`creativity:`", "`style=`", "`recent requests:`", "save_auto_edit_chip", "`refinements`", "remember", "memory_applied", "chriscut-framing", "chriscut-audio", "chriscut-footage"]) expect(auto, s).toContain(s);
    const sk = new AgentSkills({ official: () => [], engines: () => ({ hyperframes: false, remotion: false }) });
    expect((await sk.read("chriscut", "references/styles.md")).text).toContain("# Styles");
  });

  it("the subtitles skill teaches the Text workspace: the five cut levels, summarising to a length, key words, saved styles, the shadow colour and jump zoom", async () => {
    const md = await readFile(path.join(BUILTIN_SKILLS, "chriscut-subtitles", "SKILL.md"), "utf8");
    // The five levels and the reasons each adds (docs/TEXT-JOURNEY.md, 3.8).
    for (const s of ["## Cut levels", "| Manual |", "| Light |", "| Standard |", "| Tight |", "| Summary |", "`pausa`, `hesitacao`, `som`", "+ `repeticao`, `erro`", "+ `fora`"]) expect(md).toContain(s);
    // The pause cut is the editor's default (PAUSE_CUT_DEFAULT) unless the person asks for another.
    expect(md).toContain(`${PAUSE_CUT_DEFAULT} s`);
    expect(md).toContain("PAUSE_CUT_DEFAULT");
    // "Summarise to a target length": wanted length → get_script → choose → show the plan → cut_script_ranges.
    const summary = md.slice(md.indexOf("## Summarise to a target length"));
    expect(md.indexOf("## Summarise to a target length")).toBeGreaterThan(0);
    const order = ["Wanted length", "`get_script`", "Choose what to remove", "Show the plan", "`cut_script_ranges`"].map((s) => summary.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(md).toContain("## Ask before you cut");
    for (const s of ["### Key-word captions", '`subtitles.style.lines = "word"`', "0.6 s", "Saved styles", "last look", "`shadowColor`", "## Hide the jumps", "autoZoom", String(JUMP_ZOOM), "`subtitles.language`"]) expect(md).toContain(s);
    // Nothing about the old floating window.
    expect(md).not.toMatch(/floating|window/i);
  });

  it("the 3D skill ships with the app: beat sheet for approval first, the toy3d kit, its references", async () => {
    const md = await readFile(path.join(BUILTIN_SKILLS, "chriscut-3d", "SKILL.md"), "utf8");
    const fm = frontMatter(md);
    expect(fm.name).toBe("chriscut-3d");
    expect(fm.description.length).toBeLessThanOrEqual(1024);
    for (const s of ["get_script", "beat sheet", "approval", "build directly", "add_animation_libs", '["toy3d"]', "TOY.film", "beats.json", "window.__timelines", "lib/three.min.js", "lib/toy3d.min.js", "hyperframes snapshot", "add_hyperframes", "references/beats.md", "references/kit.md", "references/review.md"]) expect(md).toContain(s);
    const sk = new AgentSkills({ official: () => [], engines: () => ({ hyperframes: true, remotion: false }) });
    expect((await sk.list()).map((s) => s.name)).toContain("chriscut-3d");
    expect((await sk.read("chriscut-3d", "references/beats.md")).text).toContain("counterLeft");
    // Every set, action and expression the references name exists in the kit.
    const kit = await readFile(path.join(BUILTIN_SKILLS, "..", "animation-libs-src", "toy3d.js"), "utf8");
    for (const n of ["pharmacy(", "room(", "studio(", "crowd(", "tug:", "fall:", "cheer:", "talk:", "hold:", "grit:", "shout:", "pushIn", "orbitLeft", "craneUp"]) expect(kit).toContain(n);
  });

  it("HyperFrames: the official skills come inside the CLI package (its version), ChrisCut's adapts them, and links between them work", async () => {
    const dir = hyperframesSkillsDir()!;
    expect(dir).toBeTruthy();
    const md = await readFile(path.join(BUILTIN_SKILLS, "chriscut-hyperframes", "SKILL.md"), "utf8");
    const fm = frontMatter(md);
    expect(fm.name).toBe("chriscut-hyperframes");
    expect(fm.description.length).toBeLessThanOrEqual(1024);
    for (const s of ["animacoes/", "add_hyperframes", "hyperframes_status", "screenshot", "data-composition-id", "data-var-text", "window.__timelines", "No usage note", "plugin-cli.mjs", "search_music"]) expect(md).toContain(s);
    // Narration and the animation guide: the voice tools, the credits rule and the block the Animation button sends.
    for (const s of ["## Narration (voice-over)", "`narrate`", "`list_voices`", "`voice_sample`", "sounds/narration.mp3", "wait for the OK before recording", "call `voice_sample` for it in the same answer", "## The animation guide", "<animation-guide>"]) expect(md).toContain(s);

    const sk = new AgentSkills({ official: () => [{ dir, source: "hyperframes" }], engines: () => ({ hyperframes: true, remotion: false }) });
    const list = await sk.list();
    expect(list.slice(0, 7)).toMatchObject([
      { name: "chriscut", source: "chriscut" },
      { name: "chriscut-3d", source: "chriscut" },
      { name: "chriscut-audio", source: "chriscut" },
      { name: "chriscut-auto-edit", source: "chriscut" },
      { name: "chriscut-footage", source: "chriscut" },
      { name: "chriscut-framing", source: "chriscut" },
      { name: "chriscut-hyperframes", source: "chriscut" },
    ]);
    for (const n of ["hyperframes", "hyperframes-cli", "media-use"]) expect(list).toContainEqual(expect.objectContaining({ name: n, source: "hyperframes" }));
    expect(list.some((s) => s.name.includes("remotion"))).toBe(false);
    expect((await sk.read("hyperframes")).text).toContain("window.__timelines");
    // hyperframes-cli links to "../hyperframes/references/motion.md".
    expect((await sk.read("hyperframes-cli", "../hyperframes/references/motion.md")).text!.length).toBeGreaterThan(100);
    await expect(sk.read("hyperframes-cli", "../../package.json")).rejects.toThrow(t("skills.outside"));
  });

  it("downloads each file at the pinned commit, checks it, and lists and reads the skills", async () => {
    const dir = await freshDir("agent-skills");
    const { lock, fetchFn, urls } = await fakeSkills();
    const dest = path.join(dir, "skills");
    let bytes = 0;
    await installSkills({ dest, lock, fetch: fetchFn, base: "http://fake-raw", onBytes: (n) => (bytes += n) });
    expect(urls).toHaveLength(lock.files.length);
    expect(urls).toContain("http://fake-raw/remotion-dev/skills/c0ffee/skills/remotion-best-practices/remotion-markup/REFERENCE.md");
    expect(bytes).toBe(lock.files.reduce((a, f) => a + f[2], 0));
    expect(JSON.parse(await readFile(path.join(dest, ".installed.json"), "utf8"))).toMatchObject({ commit: "c0ffee" });

    const sk = new AgentSkills({ official: () => [{ dir: dest, source: "remotion" }], engines: () => ({ hyperframes: true, remotion: true }) });
    expect(await sk.list()).toEqual([
      { name: "chriscut", description: expect.stringContaining("ChrisCut"), source: "chriscut" },
      { name: "chriscut-3d", description: expect.stringContaining("ChrisCut"), source: "chriscut" },
      { name: "chriscut-audio", description: expect.stringContaining("ChrisCut"), source: "chriscut" },
      { name: "chriscut-auto-edit", description: expect.stringContaining("ChrisCut"), source: "chriscut" },
      { name: "chriscut-footage", description: expect.stringContaining("ChrisCut"), source: "chriscut" },
      { name: "chriscut-framing", description: expect.stringContaining("ChrisCut"), source: "chriscut" },
      { name: "chriscut-hyperframes", description: expect.stringContaining("ChrisCut"), source: "chriscut" },
      { name: "chriscut-remotion", description: expect.stringContaining("ChrisCut"), source: "chriscut" },
      { name: "chriscut-subtitles", description: expect.stringContaining("ChrisCut"), source: "chriscut" },
      { name: "remotion-best-practices", description: "Router for all Remotion skills (test copy)", source: "remotion" },
      { name: "remotion-markup", description: "Content, animation and effects best practices (test copy)", source: "remotion" },
    ]);
    // SKILL.md by default; the skill's own relative links as `file`; a folder lists its files.
    expect((await sk.read("remotion-best-practices")).text).toContain("./remotion-markup/REFERENCE.md");
    expect((await sk.read("remotion-best-practices", "./remotion-markup/REFERENCE.md")).text).toBe("# Remotion Markup (test copy)\nAnimate with interpolate() and useCurrentFrame().\n");
    expect(await sk.read("remotion-best-practices", "remotion-markup")).toEqual({ path: "remotion-markup", files: ["REFERENCE.md"] });
    expect((await sk.read("remotion-markup", "timing.md")).text).toBe("Linear timing (test copy).\n");
    // A link to a sibling skill of the same source works; nothing else outside the skill's folder; unknown names and files are refused with a reason.
    expect((await sk.read("remotion-markup", "../remotion-best-practices/SKILL.md")).text).toContain("Router");
    await expect(sk.read("remotion-markup", "../chriscut-remotion/SKILL.md")).rejects.toThrow(t("skills.outside"));
    await expect(sk.read("remotion-markup", "../../.installed.json")).rejects.toThrow(t("skills.outside"));
    await expect(sk.read("remotion-markup", "/etc/passwd")).rejects.toThrow(SkillError);
    await expect(sk.read("../remotion-markup")).rejects.toThrow(t("skills.notFound", { name: "../remotion-markup" }));
    await expect(sk.read("remotion-markup", "nope.md")).rejects.toThrow(t("skills.noFile", { name: "remotion-markup", file: "nope.md" }));
    // Without Remotion: nothing of it, not even ChrisCut's Remotion skill (an assistant never hears of an engine that is off).
    const off = new AgentSkills({ official: () => [], engines: () => ({ hyperframes: true, remotion: false }) });
    expect((await off.list()).map((s) => s.name)).toEqual(["chriscut", "chriscut-3d", "chriscut-audio", "chriscut-auto-edit", "chriscut-footage", "chriscut-framing", "chriscut-hyperframes", "chriscut-subtitles"]);
    await expect(off.read("chriscut-remotion")).rejects.toThrow(t("skills.notFound", { name: "chriscut-remotion" }));
  });

  it("a file that does not match its checksum, or a path that leaves the folder, installs nothing", async () => {
    const dir = await freshDir("agent-skills-bad");
    const { lock, fetchFn } = await fakeSkills();
    const dest = path.join(dir, "skills");
    const bad = { ...lock, files: lock.files.map((f, i) => (i === 1 ? ([f[0], "0".repeat(64), f[2]] as typeof f) : f)) };
    await expect(installSkills({ dest, lock: bad, fetch: fetchFn, base: "http://fake-raw" })).rejects.toThrow(t("remotionKit.badIntegrity", { name: lock.files[1][0] }));
    expect(existsSync(dest)).toBe(false);
    const evil = { ...lock, files: [["../fora.md", lock.files[0][1], lock.files[0][2]]] as SkillsLock["files"] };
    await expect(installSkills({ dest, lock: evil, fetch: fetchFn, base: "http://fake-raw" })).rejects.toThrow(t("remotionKit.badIntegrity", { name: "../fora.md" }));
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(path.join(dir, "fora.md"))).toBe(false);
    expect((await readdir(dir)).filter((n) => n.includes(".download-"))).toEqual([]);
  });

  it("the Remotion install brings them; a kit installed before them gets them later; GitHub out of reach does not stop Remotion", async () => {
    const dir = await freshDir("agent-skills-kit");
    const { lock, fetchFn } = await fakeSkills();
    const kit = new RemotionKit({ dir: path.join(dir, "kit"), packages: [], version: "1.0", skills: lock, fetch: fetchFn, skillsBase: "http://fake-raw" });
    await kit.install();
    expect(kit.skillsDir()).toBe(path.join(kit.root()!, "skills"));
    expect(existsSync(path.join(kit.skillsDir()!, "remotion-best-practices", "SKILL.md"))).toBe(true);

    // Installed without them (GitHub unreachable): Remotion works; ensureSkills() fetches them once it can.
    let online = false;
    const flaky = async (u: string) => (online ? fetchFn(u) : new Response("offline", { status: 503 }));
    const kit2 = new RemotionKit({ dir: path.join(dir, "kit2"), packages: [], version: "1.0", skills: lock, fetch: flaky, skillsBase: "http://fake-raw" });
    await kit2.install();
    expect(kit2.root()).not.toBeNull();
    expect(kit2.skillsDir()).toBeNull();
    await expect(kit2.ensureSkills()).rejects.toThrow(/HTTP 503/);
    online = true;
    await kit2.ensureSkills();
    expect(kit2.skillsDir()).not.toBeNull();

    // A newer pinned commit replaces them.
    const kit3 = new RemotionKit({ dir: path.join(dir, "kit2"), packages: [], version: "1.0", skills: { ...lock, commit: "beef" }, fetch: async () => new Response("x", { status: 404 }), skillsBase: "http://fake-raw" });
    expect(kit3.skillsDir()).toBeNull();
  });

  it("the manual in the prompt: Remotion's parts only when it is installed", async () => {
    const manual = await readFile(path.resolve(import.meta.dirname, "..", "docs", "PROJECT-FORMAT.md"), "utf8");
    const off = engineBlocks(manual, { remotion: false });
    expect(off).not.toMatch(/remotion/i);
    expect(off).not.toContain("<!--");
    expect(off).toContain("`\"hyperframes\"`.");
    expect(off).toContain("**Animation folders.** Each animation lives in its own folder");
    const on = engineBlocks(manual, { remotion: true });
    expect(on).toContain("**Remotion animations**");
    expect(on).toContain('`"hyperframes"` or `"remotion"`.');
    expect(on).not.toContain("<!--");
  });

  it("front matter: quoted values, CRLF, no fences", () => {
    expect(frontMatter('---\r\nname: a\r\ndescription: "b: c"\r\n---\r\nbody')).toEqual({ name: "a", description: "b: c" });
    expect(frontMatter("# no front matter")).toEqual({});
  });
});
