/**
 * The editor's agent: Claude Code (the CLI) running on the user's machine,
 * or another assistant's official CLI over ACP (Codex, Gemini, OpenCode; see
 * chat-acp.ts and agents.ts), picked per conversation.
 *
 * Claude Code is driven through the Agent SDK (the CLI binary is found or
 * downloaded by agents.ts). The ACP agents get the same editor tools over
 * MCP/HTTP (handleMcp, /mcp/editor) and the same brakes. Claude Code has
 * its own tools (files, terminal, web) plus the editor's tools, served
 * in-process over MCP: read/patch the project file (the same path the UI edits,
 * so every change shows up live and can be undone), screenshots of the edit
 * at any time or phrase, media import, renders, recursos, music and
 * HyperFrames animations.
 *
 * Autonomy with brakes: it acts without asking, except that deleting files
 * and changing anything outside the project, the recursos folder and its
 * memory files need the user's OK in the chat panel. Deleting inside an
 * animation's folder is not asked: the folder as it was before the turn is
 * kept (animation-versions.ts) and one Ctrl+Z brings it back.
 *
 * Every message carries the exact edit time and what is on screen. The two
 * memories (global and project, see memory.ts) go into the system prompt.
 * Each conversation (each assistant's session id + what the panel shows) is
 * saved in <project>/.chris-cache/chats/<id>.json, and chat.json names the
 * open one; "new conversation" keeps the old ones in the history. A global
 * index next to settings.json lists the projects that have conversations, so
 * the history can show them all. Switching assistant hands the last messages
 * over to the new one (handoffText); "continue with…" starts a conversation
 * seeded with a summary of another one (conversationSummary).
 */
import { cleanLine } from "../core/clean-line.js";
import { cleanMarks, type Marks } from "../core/marks.js";
import { localizedPath } from "./localized-paths.js";
import {
  createSdkMcpServer,
  query as sdkQuery,
  tool,
  type CanUseTool,
  type Options,
  type PermissionResult,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { FrameMarksInput } from "../core/markup-block.js";
import { CACHE_DIR } from "../core/proxy.js";
import { cleanText, insertTranscribed, keptRanges, pauseCuts, type CutSuggestion, type TranscriptBundle } from "../core/transcript.js";
import { clipSpeed, ProjectValidationError, type Project } from "../schema/project.js";
import { CustomCaptionError } from "../core/caption-custom-file.js";
import { withCustomCaption, type CustomCaptionRequest } from "./caption-animation.js";
import { memoryForPrompt, type MemoryFiles } from "./memory.js";
import type { SkillInfo } from "./agent-skills.js";
import { createHash, randomBytes } from "node:crypto";
import type { AudioEnvelope } from "../core/audio-envelope.js";
import { auditSeams, CLEAR_PAUSE, GOOD_PAUSE, joinPauses, joinQualities, placeEdge, clipGrid, SHORT_PAUSE, wordsAround, widenToClean, type SeamQuality } from "../core/cut-refine.js";
import { scriptTurns } from "../core/speakers.js";
import { buildScript, captionOf, correctCaptions, deleteTokens, noteWordTexts, restoreTokens, cutReport, cutSource, type CutReport, type ScriptDoc, type ScriptSources, type ScriptToken } from "../core/script.js";
import { lengthOf, reversedOf, syncLinked, type Sources } from "../core/edit.js";
import { LEVEL_KINDS, PAUSE_CUT_DEFAULT, type TextScreenId } from "../core/text-journey.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { animationLibs, installAnimationLibs } from "./animation-libs.js";
import { cleanGuide, guideBlock, guideIsEmpty, type GuidePicks } from "../core/anim-guide.js";
import { TTS_MAX_CHARS, type Tts } from "./tts.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { AGENT_IDS, AGENTS, type AgentId, type AgentManager } from "./agents.js";
import { openAcpSession, runAcpTurn, setAcpModel, type AcpSessionState } from "./chat-acp.js";
import { extensionLabel, registerExtensionLabels, type ChatExtension, type ToolDef, type ToolResult } from "./chat-extensions.js";
import type { AutoEditOptions } from "../core/auto-edit.js";
import { projectChanges } from "../core/project-diff.js";
import { SkillError } from "./agent-skills.js";
import type {
  CatalogQuery,
  CatalogResult,
  RecursoCategory,
  ChatContext,
  ChatEffort,
  ChatEvent,
  ChatItem,
  ChatModelOption,
  ChatQuestion,
  ChatScreen,
  ChatSessionInfo,
  ChatState,
  JobSummary,
} from "./types.js";
import { getLocale, localeEnglishName, t, tn } from "../i18n/index.js";

export const CHAT_MODELS: ChatModelOption[] = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", get note() { return t("chatSrv.noteSonnet"); } },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", get note() { return t("chatSrv.noteOpus"); } },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", get note() { return t("chatSrv.noteHaiku"); } },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2", get note() { return t("chatSrv.noteFable"); } },
];

/**
 * Which of CHAT_MODELS an account can use, from Claude Code's model list
 * (`supportedModels()`: aliases such as "sonnet" with the id they resolve to,
 * or full ids). Nothing recognised: all of them (better than an empty menu).
 */
export function matchModels(all: ChatModelOption[], infos: { value: string; resolvedModel?: string }[]): string[] {
  const ok = all.filter((m) =>
    infos.some((i) => i.value === m.id || i.resolvedModel === m.id || (i.resolvedModel ?? "").startsWith(`${m.id}[`) || (!i.resolvedModel && /^[a-z]+$/.test(i.value) && m.id.startsWith(`claude-${i.value}-`))),
  );
  return (ok.length ? ok : all).map((m) => m.id);
}

export const CHAT_EFFORTS: ChatState["efforts"] = [
  { id: "low", get label() { return t("chatSrv.effortLow"); } },
  { id: "medium", get label() { return t("chatSrv.effortMedium"); } },
  { id: "high", get label() { return t("chatSrv.effortHigh"); } },
  { id: "xhigh", get label() { return t("chatSrv.effortXhigh"); } },
  { id: "max", get label() { return t("chatSrv.effortMax"); } },
];

/** What the agent needs from the server. */
export interface ChatHost {
  dir(): string;
  projectFile(): string;
  project(): Project;
  /** Summary for the model: timeline, media, warnings. */
  describe(): unknown;
  /** Exact time + what is on screen at t (see core/describe-moment.ts). */
  moment(t: number): string[];
  /** The marked range (I / O) and what is inside it, for the `<editor>` block (core/describe-moment.ts). */
  range(marks: Marks, t: number): string[];
  /** The `<frame-marks>` block for pictures the person drew on (core/markup-block.ts). */
  frameMarks?(inputs: FrameMarksInput[]): string;
  /** Where a phrase is said (subtitles). */
  findPhrase(phrase: string): { index: number; time: number; text: string }[];
  /** The playhead as last saved by the editor. */
  playhead(): number;
  setProject(next: unknown): Promise<void>;
  importFiles(paths: string[]): Promise<string[]>;
  /** PNG of the edit at t (draft render). */
  frame(t: number): Promise<Buffer>;
  /** Writes a frame's picture as a file of the project (the attachments folder) and answers its absolute path. */
  saveFrame?(png: Buffer, t: number): Promise<string>;
  /** PNG of the editor window (desktop app only). */
  captureWindow?(): Promise<Buffer>;
  startRender(o: { draft: boolean; range?: { start: number; end: number } }): JobSummary;
  listRecursos(): Promise<unknown>;
  searchMusic(q: CatalogQuery): Promise<CatalogResult>;
  /** Downloads a catalog track into the recursos folder; returns its relative path there. */
  downloadMusic(id: string): Promise<string>;
  useRecurso(o: { path: string; category: RecursoCategory; where?: "start" | "end"; playhead: number }): Promise<{ clipId: string }>;
  /** Puts a HyperFrames composition on the timeline (or refreshes it). */
  addHyperframes(o: { path: string; start?: number; track?: string; duration?: number; role?: "tarja"; name?: string }): Promise<{ assetId: string; clipId?: string; status: string }>;
  /** Render state of the HyperFrames animations in the project. */
  hyperframesStatus(): Promise<unknown>;
  /** Agent Skills (ChrisCut's and, with Remotion installed, the official Remotion ones). */
  skills?(): SkillsHost;
  /** Starts transcribing a video (ElevenLabs) and analysing it (Claude) in the background. */
  startTranscription(assetId: string, o: { force?: boolean; language?: string }): Promise<JobSummary>;
  /** What the script tools need: media info and the transcripts of the files on the timeline (core/script.ts). */
  script?(): Promise<{ sources: Sources; scripts: ScriptSources }>;
  /** A file's loudness envelope (core/audio-envelope.ts), to place cuts where it is quiet; undefined when none. */
  envelope?(assetId: string): Promise<AudioEnvelope | undefined>;
  /** The stored transcript + analysis of an asset (null: none), and the transcription job running for it. */
  transcript(assetId: string): Promise<{ bundle: TranscriptBundle | null; job?: JobSummary }>;
  /** Text to speech for an animation's narration (ElevenLabs, the person's keys). */
  tts?(): Tts;
  /** Puts a sound in the conversation for the person to hear (set by the session). */
  play?(sound: { src: string; label: string }): void;
  memoryFiles(): MemoryFiles;
  readMemory(): Promise<{ global: string; project: string }>;
  /** Folders the agent may change without asking (besides the project folder). */
  extraDirs(): string[];
  /** Tools of other features (chat-extensions.ts): the visual log, auto edit, the footage search… */
  extensions?(): ChatExtension[];
  /**
   * An auto edit request (a message sent from the Auto edit card with its options): makes the
   * checkpoint and returns the `<auto-edit>` block for the prompt (src/server/auto-edit.ts).
   */
  autoEdit?(options: AutoEditOptions, o: { hasText: boolean; text?: string; shown?: string[] }): Promise<string>;
  /** "Undo auto edit" was pressed after this instant (ms): what changed since then is the undo, not edits by hand. */
  autoEditUndoneSince?(at: number): boolean;
  /**
   * The lines of the `<memory-candidates>` block: preferences the person showed in OTHER projects
   * (src/core/learning.ts, `candidateLines`).
   */
  memoryCandidates?(): Promise<string[]>;
  /** A turn begins, before anything of it runs (told in order, unlike the "busy" events: a turn's last one may come after the next turn began). */
  turnStarted?(): void;
  /**
   * The animations' files before the turn runs (src/server/animation-versions.ts): kept so
   * what the turn changes in them is one undo step, recorded by `animationsAfter` at its end.
   */
  animationsBefore?(): Promise<void>;
  animationsAfter?(label: string): Promise<void>;
  /** Folders whose files this turn can bring back (the animations noted before it): deleting inside them is not asked. */
  safeFolders?(): string[];
  /**
   * A turn ended (after the chat stopped being busy): the memory's reflection pass may run
   * (src/server/memory-reflect.ts). Not told when the person already sent another message.
   */
  turnEnded?(turn: { ok: boolean; agent: AgentId; text: string; answer: string; changes: string[]; refinement: boolean }): void;
  /**
   * A "Who speaks" check (pieces of a cut clip whose person is not clear, sent by the interface
   * when the job ends): returns the `<speaker-check>` block for the prompt (src/server/reframe-chat.ts).
   */
  speakerCheck?(o: { clips: string[] }): Promise<string>;
  emit(ev: ChatEvent): void;
}

/** What the skill tools need from the editor. */
export interface SkillsHost {
  /** The base skill (`chriscut/SKILL.md`) without its front matter: it is part of every system prompt. */
  base?(): string;
  list(): Promise<SkillInfo[]>;
  read(name: string, file?: string): Promise<{ path: string; text?: string; files?: string[] }>;
  /** Remotion installed (the kit), and its official skills there. */
  remotion(): { installed: boolean; skills: boolean };
  /** Downloads the official skills into an installed kit that lacks them. */
  ensure(): Promise<void>;
}

export type { ToolResult } from "./chat-extensions.js";

/**
 * Starts one agent turn. The default runs the real Claude Code CLI; tests pass
 * a scripted fake, which can call the editor's tools through `helpers`.
 */
export type AgentQuery = (
  params: { prompt: string; options: Options },
  helpers: { callTool(name: string, input: unknown): Promise<ToolResult> },
) => AsyncIterable<SDKMessage>;

export interface AgentRuntime {
  query?: AgentQuery;
  /** Claude models this account can use (ids of CHAT_MODELS), as last reported by Claude Code; undefined: not known yet. */
  claudeModels?: () => string[] | undefined;
  /** Claude Code reported the account's models (saved for the next launch). */
  setClaudeModels?: (ids: string[]) => void;
  /** Path of the Claude Code binary (default: the one bundled with the SDK). */
  executable?: () => string | undefined;
  /** Environment of the CLI process (PATH with ffmpeg and hyperframes, API key when chosen…). */
  env?: () => Record<string, string>;
  /** The assistants (Claude Code binary, ACP agents). */
  agents?: AgentManager;
  /** Base URL of the editor's server: the editor's tools are served at <url>/mcp/editor for ACP agents. */
  serverUrl?: () => string | undefined;
}

// ------------------------------------------------------------------ tools

const PatchOp = z.object({
  op: z.enum(["replace", "add", "remove"]),
  path: z.string().startsWith("/"),
  value: z.unknown().optional(),
});

/** Applies RFC 6902 replace/add/remove operations to a copy. */
export function applyPatch(doc: unknown, ops: z.infer<typeof PatchOp>[]): unknown {
  const root = structuredClone(doc) as Record<string, unknown>;
  for (const [i, o] of ops.entries()) {
    const parts = o.path
      .slice(1)
      .split("/")
      .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
    const key = parts.pop()!;
    let parent: unknown = root;
    for (const p of parts) {
      parent = (parent as Record<string, unknown>)?.[p];
      if (parent === undefined || parent === null || typeof parent !== "object") throw new Error(`ops[${i}]: path does not exist: ${o.path}`);
    }
    if (Array.isArray(parent)) {
      const idx = key === "-" ? parent.length : Number(key);
      if (!Number.isInteger(idx) || idx < 0 || idx > parent.length || (o.op !== "add" && idx >= parent.length))
        throw new Error(`ops[${i}]: invalid index: ${o.path}`);
      if (o.op === "add") parent.splice(idx, 0, o.value);
      else if (o.op === "replace") parent[idx] = o.value;
      else parent.splice(idx, 1);
    } else {
      const obj = parent as Record<string, unknown>;
      if (o.op !== "add" && !(key in obj)) throw new Error(`ops[${i}]: field does not exist: ${o.path}`);
      if (o.op === "remove") delete obj[key];
      else obj[key] = o.value;
    }
  }
  return root;
}

function validationMessage(e: unknown): string {
  if (e instanceof ProjectValidationError) return `Invalid project, nothing was changed:\n${e.issues.map((i) => `${i.path}: ${i.message}`).join("\n")}`;
  return (e as Error).message;
}

const text = (v: unknown): ToolResult => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }] });
const fail = (message: string): ToolResult => ({ isError: true, content: [{ type: "text", text: message }] });
/** Where a narration is saved inside its animation's folder. */
const SOUNDS_DIR = "sounds";
/** The language the shared voices are listed in: the interface's ("pt-BR" → "pt"). */
const voiceLang = (): string => getLocale().slice(0, 2).toLowerCase();


/**
 * Tools that only mean something inside the editor's own chat: the memories (cards in the conversation,
 * written by the editor's assistant about its own person), the Auto edit run and its card, the question
 * about who speaks. A program outside the editor (src/server/external-mcp.ts) does not get them.
 */
export const EXTERNAL_HIDDEN: ReadonlySet<string> = new Set(["remember", "forget", "memory_applied", "begin_auto_edit", "auto_edit_progress", "save_auto_edit_chip"]);
export const EXTERNAL_GUIDE_TOOL = "get_editor_guide";
const EXTERNAL_GUIDE_DESCRIPTION =
  "How to edit in ChrisCut: the rules the editor's own assistants follow, what this editor can do on this machine, the project file's format manual and the person's saved preferences. Read it once before the first change of a session; it is long.";
/** What an MCP client shows its model about this server (kept short: the guide tool has the rest). */
export const EXTERNAL_INSTRUCTIONS =
  `ChrisCut is a video editor open on this computer, and these tools edit the project that is open in it: every change shows at once on the person's timeline and preview, and the person can undo it there with Ctrl+Z. ` +
  `Before the first change call ${EXTERNAL_GUIDE_TOOL} (the editing rules and the project format), then get_project. ` +
  `Change the project only through these tools (patch_project, update_project and the others), never by writing the project file. ` +
  `Some tools spend the person's own credits with a paid service (their descriptions say so): show what will be made and its cost and wait for a yes before calling one. ` +
  `A video to watch: render_video starts it, render_status says when it is done and where the file is on this computer, send_render_to_drive puts it in the person's own Google Drive and answers a link for when they are away from the computer; screenshot with save=true also answers the picture's file path. ` +
  `Never cut or remove speech without showing the plan first. list_skills / read_skill hold the editor's guides by subject (subtitles, framing, audio, footage, animations).`;
const EXTERNAL_GUIDE_INTRO =
  `[For a program connected from outside the editor.] What follows is what ChrisCut tells its own assistants; it holds for you too, read like this: ` +
  `where it says the person talks through the editor's chat panel, they talk to you in your own program; a tool written mcp__editor__<name> is this server's tool <name>; ` +
  `tools it names that you were not given (the memories, the Auto edit card) and the blocks it says arrive with each message (<editor>, <auto-edit>, <since-last-turn>) do not apply to you: ` +
  `read the project with get_project instead, and ask the person where the text relies on the chat's own windows.`;

/** Name of the in-process MCP server: its tools reach the model as mcp__editor__<name>. */
export const EDITOR_SERVER = "editor";

function editorTools(h: ChatHost): Record<string, ToolDef> {
  return {
    get_project: {
      description:
        "Reads the open project file (.chris, JSON, exactly as saved) and a summary: duration, timeline warnings and media information. Read it again before editing if you are not sure of the current state: the user edits in the interface while you talk. `project.editor` holds the user's playhead and In / Out marks as last saved (up to a second behind; the playhead is not saved while playing).",
      shape: {},
      run: async () => text({ file: h.projectFile(), project: h.project(), summary: h.describe() }),
    },
    patch_project: {
      description:
        'Edits parts of the project file (the .chris JSON) with JSON Patch operations (RFC 6902: replace, add, remove; JSON Pointer paths, e.g. "/clips/2/start", "/clips/-" to append, "/subtitles/items/0/text"). Applied at once and validated; if the result is invalid nothing changes and the error names the field. Prefer this tool for targeted changes. The change shows in the interface at once and the user can undo it.',
      shape: { ops: z.array(PatchOp).min(1) },
      run: async (i) => {
        const prev = h.project();
        await h.setProject(applyPatch(prev, i.ops as z.infer<typeof PatchOp>[]));
        return text({ ok: true, ...(await roughCuts(h, prev)), summary: h.describe() });
      },
    },
    update_project: {
      description: "Replaces the whole content of the project file (the .chris JSON; validated before saving). Use it for large restructurings; for adjustments, use patch_project.",
      shape: { project: z.record(z.string(), z.unknown()) },
      run: async (i) => {
        const prev = h.project();
        await h.setProject(i.project);
        return text({ ok: true, ...(await roughCuts(h, prev)), summary: h.describe() });
      },
    },
    cut_time_ranges: {
      description:
        "CUTS stretches of one clip by TIME, for what is not words: a clip whose file has no transcript (music, ambience, b-roll sound), or a stretch chosen by time. ranges are TIMELINE seconds inside the clip (from < to). Each end moves up to 0.15 s to the quietest frame near it (snap: false keeps them on the nearest frame), the cut is faded by itself, and everything after moves left to close the gap (ripple, on every track; linked captions follow). Undoable (Ctrl+Z). Returns the seconds removed, how each cut sounds (seams) and the new duration. To remove SPEECH use get_script + cut_script_ranges (ranges of words): a range that cuts into a word of a transcribed clip is refused.",
      shape: {
        clip: z.string().min(1),
        ranges: z.array(z.object({ from: z.number().min(0), to: z.number().min(0) })).min(1),
        snap: z.boolean().optional(),
      },
      run: async (i) => cutTimeRanges(h, i),
    },
    screenshot: {
      description:
        'Shows how the edit looks (the final video, as a draft) at an instant, so you can check something. Give the instant in one of these ways: time (seconds on the timeline), frame (frame number on the timeline, from 0, at the project frame rate), phrase (a piece of speech/subtitle: uses the moment it is said) or at="cursor" (the current position of the user\'s playhead). Use it whenever you need to check framing, subtitles, animations, chroma key and so on. interface=true also shows the editor window (app only). save=true also writes the picture as a PNG file in the project\'s attachments folder and answers its path on the person\'s computer: for when the picture itself must go somewhere (sent to the person, attached, opened by another program), not for a check of your own.',
      shape: {
        time: z.number().min(0).optional(),
        frame: z.number().int().min(0).optional(),
        phrase: z.string().min(1).optional(),
        at: z.enum(["cursor"]).optional(),
        interface: z.boolean().optional(),
        save: z.boolean().optional(),
      },
      run: async (i) => {
        let t: number;
        let note = "";
        if (typeof i.time === "number") t = i.time;
        else if (typeof i.frame === "number") t = i.frame / h.project().format.fps;
        else if (typeof i.phrase === "string") {
          const found = h.findPhrase(i.phrase);
          if (!found.length) return { isError: true, content: [{ type: "text", text: `The phrase "${i.phrase}" is not in the subtitles. Use time in seconds.` }] };
          t = found[0].time;
          note = ` (subtitle ${found[0].index}: "${found[0].text}")` + (found.length > 1 ? `; also appears at ${found.slice(1).map((f) => `${f.time.toFixed(2)} s`).join(", ")}` : "");
        } else t = h.playhead();
        const content: ToolResult["content"] = [];
        const png = await h.frame(t);
        content.push({ type: "image", data: png.toString("base64"), mimeType: "image/png" });
        if (i.interface && h.captureWindow) {
          const win = await h.captureWindow().catch(() => null);
          if (win) content.push({ type: "image", data: win.toString("base64"), mimeType: "image/png" });
        }
        const saved = i.save && h.saveFrame ? await h.saveFrame(png, t) : "";
        content.push({ type: "text", text: `Frame at ${t.toFixed(3)} s${note}.${saved ? ` Saved as ${saved}` : ""}\n${h.moment(t).join("\n")}` });
        return { content };
      },
    },
    import_media: {
      description: "Adds media files (video, image, audio) from the computer to the project's assets, by absolute path. Returns the ids created.",
      shape: { paths: z.array(z.string().min(1)).min(1) },
      run: async (i) => text({ ids: await h.importFiles(i.paths as string[]) }),
    },
    add_hyperframes: {
      description:
        "Puts an animation on the timeline as a block, like a video with a transparent background: a HyperFrames composition (its folder or the path of the index.html/.html composition), or the folder of an animation of another engine enabled in the editor (see «Animation engines» in the instructions). The editor renders the animation by itself (in the background) and renders again when its files change; call again with the same path after editing to refresh at once. start (s, default: playhead), track (track id; default: a new track on top), duration (default: the composition's), role=\"tarja\" for a name lower third (animated subtitles move up while it shows).",
      shape: {
        path: z.string().min(1),
        start: z.number().min(0).optional(),
        track: z.string().optional(),
        duration: z.number().positive().optional(),
        role: z.enum(["tarja"]).optional(),
        name: z.string().optional(),
      },
      run: async (i) => text(await h.addHyperframes(i as Parameters<ChatHost["addHyperframes"]>[0])),
    },
    list_skills: {
      description:
        "Lists the available Agent Skills (agentskills.io; in English, as published): ChrisCut's (how each animation engine works inside the editor) and the official skills of the engines enabled here. Each has a name, a description and a source. Read the right ones with read_skill before writing an animation.",
      shape: {},
      run: async () => {
        const sk = h.skills?.();
        if (!sk) return text({ skills: [] });
        const st = sk.remotion();
        let note: string | undefined;
        if (st.installed && !st.skills) {
          await sk.ensure().catch((e: Error) => {
            note = `The official Remotion skills could not be downloaded now (${e.message}); follow chriscut-remotion and the documentation at remotion.dev.`;
          });
        }
        return text({ skills: await sk.list(), ...(note ? { note } : {}) });
      },
    },
    read_skill: {
      description:
        "Reads an Agent Skill: without file, its SKILL.md; file is a path inside the skill's folder as its links write it (e.g. \"references/motion.md\", \"./references/format.md\", or a sibling skill's file such as \"../hyperframes/references/motion.md\"); a folder gives the list of its files. Follow the links the skill gives for the task, reading them here too.",
      shape: { name: z.string().min(1), file: z.string().optional() },
      run: async (i) => {
        const sk = h.skills?.();
        const { name, file } = i as { name: string; file?: string };
        if (!sk) return { content: [{ type: "text", text: "No skills in this editor." }], isError: true };
        if (sk.remotion().installed && !sk.remotion().skills) await sk.ensure().catch(() => {});
        const r = await sk.read(name, file);
        if (r.files) return text({ skill: name, folder: r.path, files: r.files });
        return { content: [{ type: "text", text: `<skill name="${name}" file="${r.path}">\n${r.text}\n</skill>` }] };
      },
    },
    list_animation_libs: {
      description:
        "Lists the JavaScript libraries that come with the editor for HyperFrames animations (three.js for 3D, Matter.js for 2D physics, cannon-es for 3D physics, D3 for data graphics, toy3d for animated toy-3D scenes with characters on three.js): id, version, the global each defines and what it is for. They are not on a CDN: install the ones an animation needs with add_animation_libs, and read the chriscut-hyperframes skill (references/libs.md) for how to use each one so the render stays frame-exact (toy3d: the chriscut-3d skill).",
      shape: {},
      run: async () => text({ libs: animationLibs(), install: "add_animation_libs", skill: "chriscut-hyperframes › references/libs.md; toy3d: chriscut-3d" }),
    },
    add_animation_libs: {
      description:
        "Copies bundled libraries into an animation's folder (<folder>/lib/<file>.js) so its HTML can load them with <script src=\"lib/three.min.js\"> (no internet, same file in the preview and in the render). folder: the animation's folder (absolute, or relative to the project folder; it must already exist). libs: ids from list_animation_libs (three, matter, cannon, d3, toy3d; toy3d brings three with it). Returns the <script> tags to put in the composition's <head>, before your own script. Safe to repeat.",
      shape: { folder: z.string().min(1), libs: z.array(z.string().min(1)).min(1) },
      run: async (i) => {
        try {
          const { folder, libs } = i as { folder: string; libs: string[] };
          const r = await installAnimationLibs(h.dir(), folder, libs);
          return text({
            ...r,
            scripts: r.libs.map((l) => `<script src="${l.src}"></script>`),
            note: "Put the tags in <head> before your own script. Drive every library from the paused GSAP timeline (no requestAnimationFrame, timers or real-time physics): the render asks for frames in any order. Read chriscut-hyperframes › references/libs.md.",
          });
        } catch (e) {
          return { isError: true, content: [{ type: "text", text: (e as Error).message }] };
        }
      },
    },
    list_voices: {
      description:
        "Lists the ElevenLabs voices the person's account can use for the narration (voice-over) of an animation: id, name, gender, age, accent, language, description, usable (false: their plan may not use it through the API) and hasSample; recommended (the best voices for this language and plan, best first); account (plan: \"free\" | \"paid\" | \"unknown\", tier, credits used and limit in characters) and a note on what the plan allows. On Free only the account's own and premade voices are listed (paidOnly counts the Library voices left out). Offer only usable voices, the recommended first: on a paid plan the best one (a Library narrator in the language), on Free one of these; never one the plan cannot use. Spends no credits. hasKey=false: no ElevenLabs key is set up; tell the person to add one in Settings › Transcription.",
      shape: {},
      run: async () => {
        const tts = h.tts?.();
        if (!tts) return fail("Narration is not available here.");
        try {
          return text(await tts.voices(voiceLang()));
        } catch (e) {
          return fail((e as Error).message);
        }
      },
    },
    voice_sample: {
      description: "Plays an ElevenLabs voice's sample in the chat for the person to hear before choosing (free: spends no credits). voice: id or name from list_voices.",
      shape: { voice: z.string().min(1) },
      run: async (i) => {
        const tts = h.tts?.();
        if (!tts) return fail("Narration is not available here.");
        try {
          const v = await tts.voice(voiceLang(), String(i.voice));
          if (!v) return fail(`No voice "${i.voice}": see list_voices.`);
          // A voice the plan cannot use is not played as an option: the person would choose it for nothing.
          const no = await tts.refusal(voiceLang(), v);
          if (no) return fail(no);
          if (!(await tts.sample(v.id))) return fail(`The voice "${v.name}" has no sample.`);
          h.play?.({ src: `/api/tts/sample/${v.id}`, label: v.name });
          return text({ played: v.name, note: "The sample is in the chat for the person to hear." });
        } catch (e) {
          return fail((e as Error).message);
        }
      },
    },
    narrate: {
      description:
        `Says a text with an ElevenLabs voice and saves the audio inside an animation's folder (<folder>/sounds/<name>.mp3): the narration (voice-over) of an animation. Returns the file (relative to the folder: play it in the composition with <audio src="sounds/<name>.mp3" data-start="…">), its length in seconds, every word's start and end (build the animation's timing on them) and the credits spent. It SPENDS THE PERSON'S ELEVENLABS CREDITS (about 1 per character; the same text with the same voice and settings again is free, from the cache): call it only after the person approved the narration text. folder: the animation's folder, inside the project folder (created if missing). text: up to ${TTS_MAX_CHARS} characters, the whole narration or one beat per call; tags in square brackets such as [calm], [excited], [curious], [whispers] steer the delivery (expressive model only). name: the file's name (default "narration"; one per beat: "beat-1"…). voice: id or name from list_voices (default: the best voice the account can use, list_voices' first recommended; when the person chose one, pass it every time and note it in the memory). speed 0.7–1.2 (default 1). model: "expressive" (default) or "fast" (half the credits, ignores the tags). The audio also shows in the chat for the person to hear.`,
      shape: {
        folder: z.string().min(1),
        text: z.string().min(1).max(TTS_MAX_CHARS),
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/).optional(),
        voice: z.string().optional(),
        speed: z.number().min(0.7).max(1.2).optional(),
        model: z.enum(["expressive", "fast"]).optional(),
      },
      run: async (i) => {
        const tts = h.tts?.();
        if (!tts) return fail("Narration is not available here.");
        if (!tts.hasKey) return fail("No ElevenLabs key is set up: the person adds one in Settings › Transcription.");
        try {
          const o = i as { folder: string; text: string; name?: string; voice?: string; speed?: number; model?: "expressive" | "fast" };
          const root = path.resolve(h.dir());
          const dir = path.resolve(root, o.folder);
          const rel = path.relative(root, dir);
          if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return fail("The folder must be an animation folder inside the project folder.");
          const v = await tts.voice(voiceLang(), o.voice);
          if (!v) return fail(o.voice ? `No voice "${o.voice}": see list_voices.` : "The account has no voice it can use: see list_voices.");
          const no = await tts.refusal(voiceLang(), v);
          if (no) return fail(no);
          const r = await tts.speak({ voiceId: v.id, text: o.text.trim(), model: o.model ?? "expressive", speed: o.speed ?? 1, variation: "natural" });
          const file = path.join(SOUNDS_DIR, `${o.name ?? "narration"}.mp3`);
          await mkdir(path.join(dir, SOUNDS_DIR), { recursive: true });
          await copyFile(tts.cached(r.id)!.audio, path.join(dir, file));
          h.play?.({ src: `/tts/${r.id}.mp3`, label: o.text.trim().replace(/\[[^\]]*\]\s*/g, "").slice(0, 80) });
          return text({ file: file.split(path.sep).join("/"), folder: rel.split(path.sep).join("/"), voice: v.name, seconds: r.seconds, words: r.words, credits: r.credits, ...(r.credits ? {} : { note: "From the cache: no credits spent." }) });
        } catch (e) {
          return fail((e as Error).message);
        }
      },
    },
    hyperframes_status: {
      description: "Render state of the project's animations (ready, rendering, error with its message) and the variables each one declares (texts editable per clip: values in clips[].variables).",
      shape: {},
      run: async () => text(await h.hyperframesStatus()),
    },
    render_video: {
      description:
        "Starts a render in the background (the interface shows the progress). draft=true is fast, from the proxies; draft=false is final quality, with the finished mix brought to the standard volume (-14 LUFS: one gain for the whole video, peaks limited); a draft keeps the mix as edited. start/end limit the range. Only render in final quality when the user asks.",
      shape: { draft: z.boolean().default(true), start: z.number().min(0).optional(), end: z.number().positive().optional() },
      run: async (i) => {
        const { draft, start, end } = i as { draft: boolean; start?: number; end?: number };
        const range = start !== undefined || end !== undefined ? { start: start ?? 0, end: end ?? Number.MAX_SAFE_INTEGER } : undefined;
        const job = h.startRender({ draft: draft !== false, range });
        return text({ job: job.id, status: job.status, note: "The render runs in the background; the user sees the progress and the file link in the interface. render_status with this job tells when it is done and where the file is." });
      },
    },
    list_recursos: {
      description:
        "Lists the user's resources folder, shared between projects: transitions (videos on a green/blue background), logos (PNG), stings, music and sound effects already downloaded or made, with duration, resolution and license.",
      shape: {},
      run: async () => text(await h.listRecursos()),
    },
    search_music: {
      description:
        'Searches free background music. provider "incompetech" (default): ~1,400 tracks by Kevin MacLeod, CC BY 4.0; the result brings the genre and mood ids (e.g. "Uplifting", "Calming", "Epic") to filter by. provider "openverse": Creative Commons music by many artists, searches in English work best; commercial=true excludes NC licenses. length: short (<1 min), medium (1–3 min), long (>3 min).',
      shape: {
        provider: z.enum(["incompetech", "openverse"]).default("incompetech"),
        q: z.string().optional(),
        genre: z.string().optional(),
        mood: z.string().optional(),
        length: z.enum(["short", "medium", "long"]).optional(),
        commercial: z.boolean().optional(),
        page: z.number().int().min(1).optional(),
      },
      run: async (i) => {
        const r = await h.searchMusic(i as unknown as CatalogQuery);
        return text({
          total: r.total,
          page: r.page,
          pages: r.pages,
          genres: r.genres.map((g) => `${g.id}=${g.label}`).join(", "),
          moods: r.moods.map((m) => `${m.id}=${m.label}`).join(", "),
          tracks: r.tracks.map((t) => ({
            id: t.id,
            title: t.title,
            artist: t.artist,
            duration: Math.round(t.duration),
            genres: t.genres,
            moods: t.moods,
            bpm: t.bpm,
            license: t.license,
            commercial: t.commercial,
            description: t.description?.slice(0, 160),
            downloaded: !!t.downloaded,
          })),
        });
      },
    },
    use_music: {
      description:
        'Downloads a catalog track (id from search_music) into the resources music folder, if not downloaded yet, and places it as background music: a "Music" track, from the start to the end of the video, volume 30% and a 2 s fade at the end. The license credit stays in the asset (credit field).',
      shape: { id: z.string().min(1) },
      run: async (i) => {
        const p = await h.downloadMusic(i.id as string);
        const r = await h.useRecurso({ path: p, category: "musicas", playhead: h.playhead() });
        return text({ ok: true, recurso: p, clip: r.clipId, summary: h.describe() });
      },
    },
    transcribe_video: {
      description:
        "Transcribes a library video/audio (asset) with ElevenLabs, word by word and verbatim (with fillers, repetitions and sounds), then analyses the transcript with Claude, which suggests cuts (mistakes, repetitions, hesitations, sounds, off-topic speech) and a clean text for subtitles. Runs in the background (the interface shows the progress); follow it with read_transcript. If a valid transcript exists, only the missing analysis is redone; force=true transcribes again. language: an ISO code (\"eng\" for English) only if the user asks; by default it is detected.",
      shape: { asset: z.string().min(1), force: z.boolean().optional(), language: z.string().min(2).max(8).optional() },
      run: async (i) => {
        const job = await h.startTranscription(i.asset as string, { force: i.force as boolean | undefined, language: i.language as string | undefined });
        return text({ job: job.id, status: job.status, note: "Transcribing in the background. Use read_transcript to see the result when it finishes." });
      },
    },
    read_transcript: {
      description:
        "Reads an asset's transcript and analysis in compact form: the numbered words (id, time in the file, verbatim text; [sound] for sounds; ~~struck~~ what a suggested cut removes), the suggested cuts (id, reason, words, whether it is on by default, note), the long pauses and the resulting clean text. Also says whether the transcription is still running or the analysis failed.",
      shape: { asset: z.string().min(1), pauseMin: z.number().positive().optional() },
      run: async (i) => {
        const { bundle, job } = await h.transcript(i.asset as string);
        if (!bundle)
          return text(
            job
              ? `Still transcribing (${Math.round(job.progress * 100)}%${job.stage ? `, ${job.stage}` : ""}). Try again in a moment.`
              : `O asset "${i.asset}" has not been transcribed yet: use transcribe_video.`,
          );
        return text(transcriptForModel(bundle, (i.pauseMin as number | undefined) ?? PAUSE_CUT_DEFAULT) + (job ? `\n\n(A new analysis is running: ${Math.round(job.progress * 100)}%.)` : ""));
      },
    },
    apply_transcript_cuts: {
      description:
        "Puts the transcribed video on the timeline ALREADY CUT (one clip per kept range, butted together, on a free or new track) and, with captions=true, creates the subtitles with the clean text and each word's timing (replacing the subtitles in that range). By default it uses the suggested cuts that are on; enable/disable change cuts by id (\"c3\", or \"p12\" for a pause). pauseMin: cuts pauses longer than this (s; null turns it off; default " + PAUSE_CUT_DEFAULT + ", the editor's pause cut: keep it unless the user asks for another). pad: silence kept around each cut (default 0.12 s; where the file's sound shows a pause, the cut is placed inside it by itself, with about 0.1 s of it kept). at: where to insert on the timeline (s; default: the playhead). ONLY use it after the user approves the cuts.",
      shape: {
        asset: z.string().min(1),
        enable: z.array(z.string()).optional(),
        disable: z.array(z.string()).optional(),
        pauseMin: z.number().positive().nullable().optional(),
        pad: z.number().min(0).max(1).optional(),
        captions: z.boolean().default(true),
        at: z.number().min(0).optional(),
      },
      run: async (i) => {
        const { bundle } = await h.transcript(i.asset as string);
        if (!bundle) throw new Error(`O asset "${i.asset}" has not been transcribed yet: use transcribe_video.`);
        const options = { pauseMin: i.pauseMin === undefined ? PAUSE_CUT_DEFAULT : (i.pauseMin as number | null), pad: i.pad as number | undefined };
        const enable = new Set((i.enable as string[] | undefined) ?? []);
        const disable = new Set((i.disable as string[] | undefined) ?? []);
        // Every pause between words (any length) has an id "p<word>": those can be turned on or off too.
        const allPauses = pauseCuts(bundle.transcript, 0, options.pad);
        const known = new Set([...(bundle.analysis?.cuts ?? []).map((c) => c.id), ...allPauses.map((c) => c.id)]);
        const unknown = [...enable, ...disable].filter((id) => !known.has(id));
        if (unknown.length) throw new Error(`unknown cuts: ${unknown.join(", ")} (see the ids in read_transcript)`);
        const cuts: CutSuggestion[] = (bundle.analysis?.cuts ?? []).map((c) => ({ ...c, enabled: disable.has(c.id) ? false : enable.has(c.id) ? true : c.enabled }));
        for (const pc of allPauses) {
          if (disable.has(pc.id)) cuts.push({ ...pc, enabled: false });
          else if (enable.has(pc.id)) cuts.push(pc);
        }
        const at = (i.at as number | undefined) ?? h.playhead();
        const before = new Set(h.project().clips.map((c) => c.id));
        // The file's loudness: each clip's ends land where it is quiet (core/cut-refine.ts).
        const envelope = await h.envelope?.(i.asset as string).catch(() => undefined);
        const next = insertTranscribed(h.project(), { assetId: i.asset as string, transcript: bundle.transcript, analysis: bundle.analysis, cuts, options: { ...options, envelope }, at, captions: i.captions !== false });
        const prev = h.project();
        await h.setProject(next);
        const added = next.clips.filter((c) => !before.has(c.id));
        // How the new clips' joins sound (the file's envelope; nothing without one).
        const audit = envelope ? auditSeams(prev, next, new Map(), new Map([[i.asset as string, envelope]])).filter((x) => added.some((c) => c.id === x.clip)) : [];
        const counts = { clean: 0, soft: 0, hard: 0 };
        for (const x of audit) if (x.quality !== "unknown") counts[x.quality]++;
        const total = keptRanges(bundle.transcript, cuts, options).reduce((s, k) => s + k.end - k.start, 0);
        return text({
          ok: true,
          clips: added.map((c) => c.id),
          track: added[0]?.track,
          start: added[0]?.start,
          duration: Math.round(total * 100) / 100,
          removedSeconds: Math.round((bundle.transcript.duration - total) * 100) / 100,
          captions: i.captions !== false,
          ...(audit.length ? { seams: counts } : {}),
          ...(counts.hard ? { rough: audit.filter((x) => x.quality === "hard").map(({ clip, side, at }) => ({ clip, side, at })) } : {}),
          summary: h.describe(),
        });
      },
    },
    get_script: {
      description:
        "Reads the script of the edit: every word spoken in the clips of transcribed files, in timeline order, numbered. Each entry is index@time (timeline seconds) and the word; [pause N s] marks a silence of 1 s or more; ~~word~~ is a word that the edit does not play (cut, restorable); {caption: \"x\"} shows when the caption displays a different text for that word; entries are two spaces apart. A mark right after a word tells how a cut after it sounds: word‖ a clear pause follows, word| a short pause (the best places to start or end a cut); word= it runs straight into the next word, so a cut between the two is audible: cut at another join when you can. Sentences end where the words carry . ! or ?. When the transcript says who speaks, «Name» stands before the first word of each turn (that person speaks until the next «…»; names come from the file's `speakers` in the project, speaker id → name, which you may set with patch_project when the person tells you who is who). Also gives the edit's duration, the revision of the script and the files on the timeline that have no transcript yet. Indices change after every cut or restore: read again before the next change. from/to limit the listing to a range of indices.",
      shape: { from: z.number().int().min(0).optional(), to: z.number().int().min(0).optional() },
      run: async (i) => {
        const s = await scriptState(h);
        if (!s) return text("No script: nothing on the timeline comes from a transcribed file. Transcribe the videos first (transcribe_video).");
        return text(scriptForModel(h.project(), s, i.from as number | undefined, i.to as number | undefined));
      },
    },
    cut_script_ranges: {
      description:
        "CUTS the edit by the script: removes the words (and pauses) of each range of indices (from get_script, inclusive) from the video. The clips are cut at word boundaries (never mid-word), each cut placed by the editor where the sound is quietest near the boundary and faded, and everything after moves left to close the gap (ripple, on every track; captions linked to the clips follow). Live and undoable (Ctrl+Z) like any edit. All ranges refer to the same reading of the script; pass revision from get_script so a script changed in the meantime is refused. Words already cut are ignored. Returns what was cut (text, seconds), the new duration and how the cuts sound: seams (counts clean/soft/hard) and rough (each hard seam: the kept word next to it and, when there is one, suggest: a slightly wider range of indices whose two ends are clean). This is for removing speech; to fix the spelling of a word use correct_script_words.",
      shape: {
        ranges: z.array(z.object({ from: z.number().int().min(0), to: z.number().int().min(0) })).min(1),
        revision: z.string().optional(),
      },
      run: async (i) => scriptEdit(h, i, "cut"),
    },
    restore_script_ranges: {
      description:
        "Puts cut words back into the edit: the ~~struck~~ words of each range of indices (from get_script, inclusive) go back next to the clip they were cut from, and everything after moves right (ripple). Played words in the ranges are ignored. Pass revision from get_script. Undoable (Ctrl+Z).",
      shape: {
        ranges: z.array(z.object({ from: z.number().int().min(0), to: z.number().int().min(0) })).min(1),
        revision: z.string().optional(),
      },
      run: async (i) => scriptEdit(h, i, "restore"),
    },
    correct_script_words: {
      description:
        "Fixes the TEXT of words in the captions (a misheard word, the spelling of a name, punctuation, casing): each correction is the index of a played word (from get_script) and its new text (\"\" removes the word from the caption only). Only the caption text changes: no clip, cut or timing moves, and the video keeps the speech as it is. Pass revision from get_script. Undoable (Ctrl+Z). Words with no caption are reported back.",
      shape: {
        corrections: z.array(z.object({ index: z.number().int().min(0), text: z.string() })).min(1),
        revision: z.string().optional(),
      },
      run: async (i) => {
        const s = await scriptState(h);
        if (!s) return { isError: true, content: [{ type: "text", text: "No script: nothing on the timeline comes from a transcribed file." }] };
        const stale = staleRevision(s.doc, i.revision);
        if (stale) return stale;
        const list = i.corrections as { index: number; text: string }[];
        const bad = list.filter((c) => !s.doc.tokens[c.index] || s.doc.tokens[c.index].cut || s.doc.tokens[c.index].kind === "pause");
        const ok = list.filter((c) => !bad.includes(c));
        const r = correctCaptions(h.project(), s.doc, ok.map((c) => ({ key: s.doc.tokens[c.index].key, text: c.text })));
        // Kept with the transcript too: the Text screen shows the corrected words, and captions made again keep them.
        const noted = noteWordTexts(r.project, s.doc, s.scripts, ok.map((c) => [s.doc.tokens[c.index].key, c.text] as [string, string]));
        if (noted !== h.project()) await h.setProject(noted);
        const idx = new Map(s.doc.tokens.map((k, n) => [k.key, n]));
        return text({
          ok: r.changed.length > 0,
          changed: r.changed.map((c) => ({ index: idx.get(c.key), subtitle: c.item, from: c.from, to: c.to })),
          ...(bad.length ? { notWords: bad.map((c) => c.index), notWordsNote: "not a played word (cut, a pause or out of range)" } : {}),
          ...(r.missing.length ? { noCaption: r.missing.map((k) => idx.get(k)), noCaptionNote: "no caption shows these words; add or edit subtitles with patch_project if needed" } : {}),
          note: "Only caption text changed; the timing and the cut are the same.",
        });
      },
    },
    set_caption_animation: {
      description:
        'Creates or updates the project\'s CUSTOM subtitle animation ("✦ <name> · AI" next to the built-in ones) and applies it to every caption (subtitles.style.animation = "custom"). code: a plain-JS script body declaring function draw(w, u) that returns each word\'s look at time w.t ({opacity, x, y, scale, rotate, color, textShadow, backgroundColor, fontWeight, letters}) and, optionally, function css(o) returning extra CSS; no DOM, network, modules, timers, Date or random (the exact contract is in the chriscut-subtitles skill, references/custom-animation.md: read it first). The editor keeps phrases, line modes, the raise over a lower third and neighbours pushed by a word that grows. colors: the colors the person may change in the inspector (id → {label in the interface language, value "#RRGGBB"}), given to draw as w.colors[id]. letters: true splits words into letters (for typing effects: return letters 0–1). The file is checked and parsed, never run on the server; a refusal says why. The same name updates the same file; omit code to change only the name, colors or letters. style: other subtitles.style fields to set at once (fontFamily, fontSize, color…). Undoable (Ctrl+Z). Check with screenshot.',
      shape: {
        name: z.string().min(1).max(40),
        code: z.string().optional(),
        colors: z.record(z.string(), z.object({ label: z.string(), value: z.string() })).optional(),
        letters: z.boolean().optional(),
        style: z.record(z.string(), z.unknown()).optional(),
      },
      run: async (i) => {
        let next: Project;
        try {
          next = await withCustomCaption(h.dir(), h.project(), i as unknown as CustomCaptionRequest);
        } catch (e) {
          if (e instanceof CustomCaptionError) return { isError: true, content: [{ type: "text", text: `Refused, nothing was changed: ${e.message}` }] };
          throw e;
        }
        await h.setProject(next);
        return text({ ok: true, custom: next.subtitles.style.custom, note: "Applied to every caption with word timings. Check it with screenshot (phrase: …)." });
      },
    },
    use_recurso: {
      description:
        'Puts a file from the resources folder (path from list_recursos) into the edit with its category\'s default: a transition with green chroma key centred on the cut nearest the playhead; a logo in the top right corner for the whole video; a sting at the start (where="start") or the end (where="end"); music as the background track; a sound effect ("efeitos") on the effects track at the playhead, at 70 %.',
      shape: {
        path: z.string().min(1),
        category: z.enum(["transicoes", "logos", "vinhetas", "musicas", "efeitos"]),
        where: z.enum(["start", "end"]).optional(),
      },
      run: async (i) => {
        const o = i as { path: string; category: RecursoCategory; where?: "start" | "end" };
        const r = await h.useRecurso({ ...o, playhead: h.playhead() });
        return text({ ok: true, clip: r.clipId, summary: h.describe() });
      },
    },
  };
}

// ------------------------------------------------------------------ script tools

export interface ScriptState {
  doc: ScriptDoc;
  sources: Sources;
  scripts: ScriptSources;
}

async function scriptState(h: ChatHost): Promise<ScriptState | null> {
  if (!h.script) return null;
  const { sources, scripts } = await h.script();
  const doc = buildScript(h.project(), sources, scripts);
  return doc.tokens.length || doc.untranscribed.length ? { doc, sources, scripts } : null;
}

/** A short fingerprint of the script (which words, where, cut or not): edits made in between change it. */
export function scriptRevision(doc: ScriptDoc): string {
  const hash = createHash("sha1");
  for (const k of doc.tokens) hash.update(`${k.key}|${k.cut ? 1 : 0}|${k.start.toFixed(3)};`);
  return hash.digest("hex").slice(0, 10);
}

function staleRevision(doc: ScriptDoc, revision: unknown): ToolResult | null {
  if (typeof revision !== "string" || !revision || revision === scriptRevision(doc)) return null;
  return { isError: true, content: [{ type: "text", text: `The script changed since you read it (revision ${revision}, now ${scriptRevision(doc)}): nothing was changed. Call get_script again.` }] };
}

/** End of the edit on the timeline (s). */
function editEnd(p: Project, sources: Sources): number {
  return p.clips.reduce((m, c) => Math.max(m, c.start + lengthOf(c, sources, p.assets)), 0);
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const tokenWord = (k: ScriptToken) => (k.kind === "pause" ? `[pause ${k.text}]` : k.text);

/** What the marks after a word mean (get_script, the Text AI jobs). */
export const RUNS_ON_LEGEND = "word‖ a clear pause after it, word| a short pause: the best places to start or end a cut. word= runs straight into the next word: a cut there is audible; cut at another join when you can.";

/**
 * How a cut between played token i and the next one would sound (indices of
 * `doc.tokens`): a pause, a clip's edge or a word already cut next to it is a
 * fine place; two neighbouring words of one clip are judged by the file's sound.
 */
function joinAfterOf(s: ScriptState): (i: number) => SeamQuality {
  const { doc } = s;
  return (i) => {
    const a = doc.tokens[i];
    const b = doc.tokens[i + 1];
    if (!a || !b || a.cut || b.cut || a.kind === "pause" || b.kind === "pause" || a.clipId !== b.clipId) return "clean";
    const src = s.scripts.get(a.assetId);
    if (!src || a.wordId === undefined || b.wordId !== a.wordId + 1) return "unknown";
    return joinQualities(src.transcript.words, src.envelope)[a.wordId] ?? "unknown";
  };
}

/**
 * The silence of the voice between played token i and the next one when they
 * are two neighbouring words of one clip (s); undefined otherwise, or when the
 * file's envelope cannot show pauses.
 */
function pauseAfterOf(s: ScriptState): (i: number) => number | undefined {
  const { doc } = s;
  return (i) => {
    const a = doc.tokens[i];
    const b = doc.tokens[i + 1];
    if (!a || !b || a.cut || b.cut || a.kind === "pause" || b.kind === "pause" || a.clipId !== b.clipId) return undefined;
    const src = s.scripts.get(a.assetId);
    if (!src || a.wordId === undefined || b.wordId !== a.wordId + 1) return undefined;
    return joinPauses(src.transcript.words, src.envelope)?.[a.wordId];
  };
}

/**
 * Whether a cut between played token i and the next is a good place (`suggest`): a
 * pause, a clip's edge or a cut word next to it; between two words, a silence of
 * GOOD_PAUSE or more (or, when the envelope cannot show pauses, a join that is not hard).
 */
function goodJoinOf(s: ScriptState): (i: number) => boolean {
  const join = joinAfterOf(s);
  const pause = pauseAfterOf(s);
  return (i) => {
    const q = join(i);
    const p = pause(i);
    return p === undefined ? q !== "hard" : p >= GOOD_PAUSE;
  };
}

/** How far (in joins, about words) the Summary and Highlights move a limit to a pause. */
export const SNAP_WORDS = 2;

/**
 * A range of script indices (the Summary's removed ranges, the Highlights' kept ones) with
 * each limit moved to the nearest join with a silence of GOOD_PAUSE or more (a pause, a
 * clip's edge or a cut word next to it counts too), at most SNAP_WORDS joins away; of two
 * at the same distance, the one that removes less of the video. A limit already at such a
 * join, one between words of a file whose envelope cannot show pauses, and one with no such
 * join near stay where they are (W6 of docs/PLAN-AUDIO-CUTS-2.md).
 */
export function snapRangeToPauses(s: ScriptState, from: number, to: number, kind: "removed" | "kept"): { from: number; to: number } {
  const n = s.doc.tokens.length;
  const pause = pauseAfterOf(s);
  /** The join after token j: "good", "bad" (two words in one breath, judged by the voice), or "unknown" (no envelope to judge by). */
  const joinOf = (j: number): "good" | "bad" | "unknown" => {
    if (j < 0 || j >= n - 1) return "good";
    const a = s.doc.tokens[j]!;
    const b = s.doc.tokens[j + 1]!;
    if (a.kind === "pause" || b.kind === "pause" || a.cut || b.cut || a.clipId !== b.clipId) return "good";
    const p = pause(j);
    return p === undefined ? "unknown" : p >= GOOD_PAUSE ? "good" : "bad";
  };
  // A limit is the join after token j: before `from` (j = from − 1), after `to` (j = to).
  const snap = (j: number, lo: number, hi: number, lessIsLeft: boolean): number => {
    if (joinOf(j) !== "bad") return j;
    for (let d = 1; d <= SNAP_WORDS; d++) {
      const order = lessIsLeft ? [j - d, j + d] : [j + d, j - d];
      for (const c of order) if (c >= lo && c <= hi && joinOf(c) === "good") return c;
    }
    return j;
  };
  // Removing less: a removed range shrinks (its start moves right, its end left); a kept range grows.
  const shrink = kind === "removed";
  const a = snap(from - 1, -1, to - 1, !shrink) + 1;
  const b = snap(to, a, n - 1, shrink);
  return { from: a, to: b };
}

/** The mark after each played word of get_script: `‖` a clear pause, `|` a short one, `=` a join that cannot be cut cleanly. */
function joinMarks(s: ScriptState): Map<string, string> {
  const out = new Map<string, string>();
  const join = joinAfterOf(s);
  const pause = pauseAfterOf(s);
  s.doc.tokens.forEach((k, i) => {
    if (k.cut || k.kind === "pause") return;
    const p = pause(i);
    if (p !== undefined && p >= CLEAR_PAUSE) out.set(k.key, "‖");
    else if (p !== undefined && p >= SHORT_PAUSE) out.set(k.key, "|");
    else if (join(i) === "hard") out.set(k.key, "=");
  });
  return out;
}

/** The script as compact text for the model (see get_script). */
export function scriptForModel(p: Project, s: ScriptState, from = 0, to = Number.MAX_SAFE_INTEGER): string {
  const { doc } = s;
  const played = doc.tokens.filter((k) => !k.cut && k.kind !== "pause");
  const spoken = played.reduce((a, k) => a + (k.end - k.start), 0);
  const turnAt = new Map(scriptTurns(p, doc).map((turn) => [turn.first, turn.label]));
  const lines = [
    `Script of the edit, revision ${scriptRevision(doc)}: ${played.length} words played (${doc.tokens.filter((k) => k.cut && k.kind !== "pause").length} cut), ${doc.blocks.length} paragraph(s); the edit lasts ${editEnd(p, s.sources).toFixed(2)} s (words alone: ${spoken.toFixed(1)} s).`,
    "Legend: index@start text (timeline seconds), entries two spaces apart; [pause N s]; ~~text~~ cut (not in the video, restorable); {caption: \"x\"} when the caption shows another text. Indices change after every cut or restore.",
    ...(turnAt.size ? ["«Name» before a word: from there on that person speaks (the names are the file's `speakers`, speaker id → name, in the project; an unnamed one is \"Person N\")."] : []),
    `${RUNS_ON_LEGEND}`,
  ];
  const marks = joinMarks(s);
  let n = 0;
  for (const [bi, b] of doc.blocks.entries()) {
    const parts: string[] = [];
    for (const k of b.tokens) {
      const i = n++;
      if (i < from || i > to) continue;
      const who = turnAt.get(i);
      if (who !== undefined) parts.push(`«${who}»`);
      if (k.cut) parts.push(`${i} ~~${tokenWord(k)}~~`);
      else {
        const cap = captionOf(p, k);
        const capNote = cap && cap.text !== k.text ? ` {caption: "${cap.text}"}` : "";
        parts.push(`${i}@${k.start.toFixed(2)} ${tokenWord(k)}${marks.get(k.key) ?? ""}${capNote}`);
      }
    }
    if (!parts.length) continue;
    lines.push("", `¶${bi + 1} file "${b.assetId}", clips ${b.clipIds.join(", ")}, from ${b.start.toFixed(2)} s:`, parts.join("  "));
  }
  if (doc.untranscribed.length) lines.push("", `On the timeline without a transcript (not in the script): ${doc.untranscribed.join(", ")} (transcribe_video).`);
  return lines.join("\n");
}

/**
 * How the cuts of a deletion sound, for the tool's answer: counts per quality
 * and each hard seam with the kept word next to it (index of the reading the
 * model cut from) and a computed `suggest` (a slightly wider range whose two
 * ends are clean). Nothing when the files have no envelope.
 */
function seamReport(s: ScriptState, ranges: { from: number; to: number }[], report: CutReport[]): { seams?: Record<string, number>; rough?: unknown[] } {
  const idx = new Map(s.doc.tokens.map((k, n) => [k.key, n]));
  const counts = { clean: 0, soft: 0, hard: 0 };
  const rough: { after?: number; before?: number; word: string; suggest?: { from: number; to: number } }[] = [];
  const good = goodJoinOf(s);
  const suggestFor = (at: number) => {
    const r = ranges.find((x) => at >= x.from - 1 && at <= x.to + 1);
    return r ? widenToClean(s.doc.tokens.length, r.from, r.to, good) : undefined;
  };
  for (const c of report) {
    for (const [seam, kept, side] of [[c.seamOut, c.before, "after"], [c.seamIn, c.after, "before"]] as const) {
      if (!seam || seam.quality === "unknown") continue;
      counts[seam.quality]++;
      if (seam.quality !== "hard" || !kept) continue;
      const at = idx.get(kept.key)!;
      const suggest = suggestFor(at);
      rough.push({ [side]: at, word: kept.text, ...(suggest ? { suggest } : {}) });
    }
  }
  if (!counts.clean && !counts.soft && !counts.hard) return {};
  return { seams: counts, ...(rough.length ? { rough } : {}) };
}

/**
 * After a project edit by hand (patch_project / update_project): the seams it
 * left in the middle of speech, to tell the model. Reports only: nothing is
 * refused or moved (the seam fade already removes the click; a patch often
 * sets in/out for reasons that are not speech cuts; a refusal makes weaker
 * models loop).
 */
async function roughCuts(h: ChatHost, prev: Project): Promise<Record<string, unknown>> {
  if (!h.script) return {};
  const got = await h.script().catch(() => null);
  if (!got) return {};
  const envs = new Map([...got.scripts].map(([id, s]) => [id, s.envelope]));
  if (![...envs.values()].some(Boolean)) return {};
  const hard = auditSeams(prev, h.project(), got.sources, envs).filter((x) => x.quality === "hard");
  if (!hard.length) return {};
  return {
    roughCuts: hard.map(({ clip, side, at }) => ({ clip, side, at })),
    roughCutsNote:
      "These clips now start or end in the middle of speech. Speech is cut with get_script + cut_script_ranges, which place the cut by the sound; times typed into in/out are not checked against the audio.",
  };
}

/** Seconds an end of cut_time_ranges may move to a quiet frame. */
const TIME_CUT_REACH = 0.15;

/** cut_time_ranges: cuts stretches of one clip by timeline time, each end at the quietest frame near it. */
async function cutTimeRanges(h: ChatHost, i: Record<string, unknown>): Promise<ToolResult> {
  const fail = (msg: string): ToolResult => ({ isError: true, content: [{ type: "text", text: msg }] });
  const p = h.project();
  const c = p.clips.find((x) => x.id === i.clip);
  if (!c) return fail(`No clip "${String(i.clip)}". Nothing was changed.`);
  if (reversedOf(c, p.assets)) return fail(`The clip "${c.id}" plays in reverse: its sound is not speech to cut by pauses. Change its in/out (or split it) with patch_project instead. Nothing was changed.`);
  const got = h.script ? await h.script().catch(() => null) : null;
  const sources: Sources = got?.sources ?? new Map();
  const len = lengthOf(c, sources, p.assets);
  if (!(len > 0)) return fail(`The clip "${c.id}" has no length the editor knows yet. Nothing was changed.`);
  const sp = clipSpeed(c);
  const fps = p.format.fps;
  const toSrc = (t: number) => c.in + (t - c.start) * sp;
  const ranges = (i.ranges as { from: number; to: number }[]).map((r) => ({ from: Math.min(r.from, r.to), to: Math.max(r.from, r.to) }));
  const outside = ranges.filter((r) => r.from < c.start - 1e-6 || r.to > c.start + len + 1e-6 || r.to - r.from < 1 / fps);
  if (outside.length) return fail(`Each range must lie inside the clip (${c.start.toFixed(3)}–${(c.start + len).toFixed(3)} s on the timeline) and last at least one frame. Nothing was changed.`);
  const sorted = [...ranges].sort((a, b) => a.from - b.from);
  if (sorted.some((r, n) => n > 0 && r.from < sorted[n - 1]!.to)) return fail("The ranges overlap. Nothing was changed.");
  const script = got?.scripts.get(c.asset);
  const words = script?.transcript.words ?? [];
  // Speech is cut by words: a range that cuts into a word of a transcribed clip is refused.
  if (script) {
    const partial = sorted.some((r) => {
      const a = toSrc(r.from);
      const b = toSrc(r.to);
      return words.some((w) => w.start < b && w.end > a && (w.start < a - 1e-3 || w.end > b + 1e-3));
    });
    if (partial) return fail("This clip has a transcript: cut speech with get_script + cut_script_ranges (ranges of words), not by time. A time range must hold whole words only. Nothing was changed.");
  }
  const env = script?.envelope ?? (await h.envelope?.(c.asset).catch(() => undefined));
  const grid = clipGrid(c, fps);
  const lo = c.in;
  const hi = c.in + len * sp;
  const snap = i.snap !== false;
  const placed = sorted.map((r) => {
    const a = toSrc(r.from);
    const b = toSrc(r.to);
    const edge = (side: "in" | "out", wanted: number, fixed: boolean) => {
      if (fixed) return undefined;
      const reach = snap ? TIME_CUT_REACH * sp : 0;
      const near = wordsAround(words, wanted);
      return placeEdge(env, { side, wanted, kept: side === "out" ? near.before : near.after, grid, bounds: { lo: Math.max(lo, wanted - reach), hi: Math.min(hi, wanted + reach) } });
    };
    const out = edge("out", a, a <= lo + 1e-6);
    const inn = edge("in", b, b >= hi - 1e-6);
    let from = out?.time ?? a;
    let to = inn?.time ?? b;
    if (to - from < 1e-6) ((from = a), (to = b));
    return { from, to, out, inn };
  });
  let next = p;
  // Last first: earlier positions do not move.
  for (const r of [...placed].reverse()) next = cutSource(next, sources, c.id, r.from, r.to);
  if (next === p) return fail("Nothing was cut (each range must cover at least one frame of the clip).");
  next = syncLinked(p, next);
  const before = editEnd(p, sources);
  await h.setProject(next);
  const after = editEnd(h.project(), sources);
  const counts = { clean: 0, soft: 0, hard: 0 };
  for (const r of placed) for (const e of [r.out, r.inn]) if (e && e.quality !== "unknown") counts[e.quality]++;
  return text({
    ok: true,
    cut: placed.map((r) => ({ from: r2(c.start + (r.from - c.in) / sp), to: r2(c.start + (r.to - c.in) / sp) })),
    removedSeconds: r2(before - after),
    ...(counts.clean || counts.soft || counts.hard ? { seams: counts } : {}),
    durationBefore: r2(before),
    durationAfter: r2(after),
    summary: h.describe(),
  });
}

/** Cuts or restores ranges of the script (one reading, one project edit). */
async function scriptEdit(h: ChatHost, i: Record<string, unknown>, mode: "cut" | "restore"): Promise<ToolResult> {
  const s = await scriptState(h);
  if (!s) return { isError: true, content: [{ type: "text", text: "No script: nothing on the timeline comes from a transcribed file." }] };
  const stale = staleRevision(s.doc, i.revision);
  if (stale) return stale;
  const ranges = (i.ranges as { from: number; to: number }[]).map((r) => ({ from: Math.min(r.from, r.to), to: Math.max(r.from, r.to) }));
  const out = ranges.filter((r) => r.from >= s.doc.tokens.length);
  if (out.length) return { isError: true, content: [{ type: "text", text: `Indices out of range (the script has ${s.doc.tokens.length} entries, 0–${s.doc.tokens.length - 1}). Nothing was changed.` }] };
  const want = mode === "cut" ? (k: ScriptToken) => !k.cut : (k: ScriptToken) => k.cut;
  const picked = ranges.map((r) => s.doc.tokens.slice(r.from, r.to + 1).filter(want));
  const keys = picked.flat().map((k) => k.key);
  if (!keys.length) return { isError: true, content: [{ type: "text", text: mode === "cut" ? "Nothing to cut: the words in these ranges are already cut." : "Nothing to restore: the words in these ranges are played." }] };
  const p = h.project();
  const before = editEnd(p, s.sources);
  const seams = mode === "cut" ? seamReport(s, ranges, cutReport(p, s.sources, s.doc, keys, s.scripts)) : {};
  const next = mode === "cut" ? deleteTokens(p, s.sources, s.doc, keys, s.scripts) : restoreTokens(p, s.sources, s.doc, keys, s.scripts);
  if (next === p) return { isError: true, content: [{ type: "text", text: "The edit did not change (the words may sit on clips that cannot be cut here)." }] };
  await h.setProject(next);
  const after = editEnd(h.project(), s.sources);
  return text({
    ok: true,
    [mode === "cut" ? "cut" : "restored"]: ranges.map((r, n) => ({
      from: r.from,
      to: r.to,
      text: picked[n].filter((k) => k.kind !== "pause").map((k) => k.text).join(" "),
      // About how long the stretch is (the exact total is removedSeconds / addedSeconds).
      seconds: picked[n].length ? r2(mode === "cut" ? picked[n].at(-1)!.end - picked[n][0].start : picked[n].at(-1)!.srcEnd - picked[n][0].srcStart) : 0,
    })),
    durationBefore: r2(before),
    durationAfter: r2(after),
    [mode === "cut" ? "removedSeconds" : "addedSeconds"]: r2(Math.abs(before - after)),
    ...seams,
    note: `Indices changed: call get_script again before the next script edit. The user can undo with Ctrl+Z.${"rough" in seams ? ' "rough" seams were cut at the best point available and faded; widen the range to "suggest" only if it does not change the meaning (the indices of "suggest" are of the reading you cut from: read the script again first).' : ""}`,
  });
}

/** Transcript + analysis as compact text for the model. */
export function transcriptForModel(b: TranscriptBundle, pauseMin = PAUSE_CUT_DEFAULT): string {
  const t = b.transcript;
  const a = b.analysis;
  const cuts = a?.cuts ?? [];
  const inCut = new Map<number, CutSuggestion>();
  for (const c of cuts) for (let i = c.from; i <= c.to; i++) inCut.set(i, c);
  const lines: string[] = [`asset "${t.assetId}": ${t.duration.toFixed(1)} s, language ${t.language || "?"}, ${t.words.length} words (ElevenLabs ${t.model}).`];
  lines.push("", "Words (id@start text; ~~x~~ = removed by a cut that is on, ~x~ = suggested cut that is off):");
  const parts: string[] = [];
  for (const w of t.words) {
    const c = inCut.get(w.id);
    const label = w.type === "event" ? `[sound] ${w.text}` : w.text;
    parts.push(`${w.id}@${w.start.toFixed(1)} ${c ? (c.enabled ? `~~${label}~~` : `~${label}~`) : label}`);
  }
  lines.push(parts.join(" | "));
  if (a) {
    lines.push("", `Suggested cuts (${cuts.length}):`);
    for (const c of cuts)
      lines.push(
        `- ${c.id} [${c.reason}] words ${c.from}–${c.to} (${c.start.toFixed(2)}–${c.end.toFixed(2)} s) ${c.enabled ? "on" : "off (uncertain)"}: "${t.words
          .slice(c.from, c.to + 1)
          .map((w) => w.text)
          .join(" ")}"${c.note ? ` — ${c.note}` : ""}`,
      );
    if (a.summary) lines.push("", `Analysis summary: ${a.summary}`);
  } else lines.push("", b.analysisError ? `Claude's analysis failed: ${b.analysisError}` : "No analysis yet.");
  const pauses = pauseCuts(t, pauseMin);
  lines.push("", `Pauses longer than ${pauseMin} s (${pauses.length}): ${pauses.map((p) => `${p.id} ${p.start.toFixed(1)}–${p.end.toFixed(1)} s`).join(", ") || "none"}.`);
  const enabled = cuts.filter((c) => c.enabled);
  const total = keptRanges(t, enabled, { pauseMin }).reduce((s, k) => s + k.end - k.start, 0);
  lines.push(`With the cuts that are on and these pauses: ${total.toFixed(1)} s of ${t.duration.toFixed(1)} s.`);
  lines.push("", `Clean text: ${cleanText(t, a, enabled)}`);
  return lines.join("\n");
}

// ------------------------------------------------------------------ prompt

const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "PROJECT-FORMAT.md");

/** How the prompt describes the open project file. */
function projectFileNote(file: string): string {
  return path.extname(file).toLowerCase() === ".chris"
    ? "a .chris file is plain UTF-8 JSON, in the format of the manual"
    : "an older project, project.json: the same JSON format as .chris files";
}

/** The base skill as a section of the system prompt (its title becomes the section's). */
function baseSkillSection(h: ChatHost): string {
  const text = h.skills?.().base?.().trim();
  if (!text) return "";
  return `\n${text.replace(/^# .*$/m, "## The base skill (chriscut)")}\n`;
}

/** The `<memory-candidates>` block (omitted when there are none). */
function candidatesBlock(lines: string[]): string {
  if (!lines.length) return "";
  return `
<memory-candidates>
Preferences the person showed in OTHER projects. When this project shows the same one (they ask for it, or correct your work toward it), save it as global with remember({ scope: "global", promotes: "<id>", … }).
${lines.join("\n")}
</memory-candidates>
`;
}

function systemPrompt(h: ChatHost, memory: { global: string; project: string }, candidates: string[] = []): string {
  // Remotion is installed by the user: until then the assistant does not hear of it (prompt, manual, skills).
  const remotion = h.skills?.().remotion().installed ?? false;
  const manual = engineBlocks(existsSync(DOCS) ? readFileSync(DOCS, "utf8") : "", { remotion });
  const mf = h.memoryFiles();
  // The app's language: the user reads it in the interface, so the answers follow it.
  const lang = `\n## Language\n\nThe app is in ${localeEnglishName()} (${getLocale()}). Answer the user in ${localeEnglishName()}, unless they write in another language; texts you create in the video (subtitles, lower thirds) follow the video's language. What you name for the person to read in the editor (a new track, a saved style, an option) is named in ${localeEnglishName()} too: a music track is not "Music" in an app that is not in English.\n`;
  return lang + `
# ChrisCut

You are Claude Code running inside ChrisCut, a video editor on the user's computer (usually Windows or a Mac). The user talks to you through the editor's chat panel. You have autonomy: you may create files, run commands, download things and use the internet to do what was asked. Deleting files and touching anything outside the project folder, the resources folder and your memories need the user's approval in the panel (they see a request and click Allow); if they deny it, carry on without it. The exception: deleting files inside an animation's own folder (with plain paths, e.g. \`rm -f <animations>/<name>/old.html\`, no variables) is not asked, because the editor keeps that folder as it was before your turn and the person's Ctrl+Z brings it back; when you adjust an animation, change it in place (no copies of the whole folder) and delete what you replaced.

## The project
- Project folder (current directory): ${h.dir()}
- Edit file: ${h.projectFile()} (${projectFileNote(h.projectFile())}; format in the manual below).
- Change the edit through the mcp__${EDITOR_SERVER}__* tools (patch_project, update_project…): they validate, the change shows at once on the user's timeline and preview, and they can undo it with Ctrl+Z. Do not write ${path.basename(h.projectFile())} directly.
- The user also edits in the interface: read it again (get_project) when you need the current state.
- Each user message starts with an <editor> block: the EXACT time of the playhead on the timeline and what is on screen at that instant (clips top to bottom, subtitle, audio), the selection (the clip, subtitle or transition selected on the timeline, with track and times), the active track (the layer the user is working on) and the marked range: the stretch the user marked with In and Out, with its length and the clips and subtitles inside it, or "marked range: none". "Here", "now", "this clip" and "on this layer" refer to the block: what you create without other directions goes on the active track, and "this clip" is the selected one. With a range marked, "this part", "this stretch", "this range", "the selection" and a request that names no place ("cut this", "caption this", "what is said here?") are about the marked range: not the whole edit, and not only the playhead's instant. With none marked they are about the selected clip, else the playhead's instant.
- To check something visually, call mcp__${EDITOR_SERVER}__screenshot when you think it is needed: by time (seconds), by frame number, by spoken phrase (subtitle) or at the playhead's current position.
- Whenever you mention a moment of the video in your answer (a time, a frame, a range's start), write it as a time link, so one click puts the user's playhead there: \`[0:04.4](#t=4.4)\` for seconds on the timeline, \`[frame 132](#f=132)\` for a timeline frame, and \`[4.4 s](#t=4.4&clip=<clipId>)\` for a time inside a clip's own source (an animation's composition time, as in \`hyperframes snapshot\` or the sequence editor; a video file's time). Prefer timeline time; use the clip form only when the number you have is the clip's own. The text of the link is the time as the user reads it (in their language's number format, e.g. "4,4 s" in Portuguese); never a bare time without the link. A range: link its start and its end.
- Final renders take time: only call render_video with draft=false when the user asks.
${baseSkillSection(h)}${enginesSection(h, remotion)}
## HyperFrames animations
The \`hyperframes\` command is available in the terminal (the HyperFrames CLI: HTML + GSAP compositions rendered to video). To create or download an animation:
- create it in ${path.join(localizedPath(h.dir(), "animations"), "<name>")} (\`hyperframes init --skip-skills\`, or write the index.html: a root element with data-composition-id, data-width/data-height equal to the video's size, data-duration; a paused GSAP timeline registered in window.__timelines); to download ready-made blocks: \`hyperframes catalog\` / \`hyperframes add <block>\`; \`hyperframes docs\` explains the format;
- check it with \`hyperframes lint\` and, to see frames, \`hyperframes snapshot\`;
- then call mcp__${EDITOR_SERVER}__add_hyperframes: the animation becomes a block on the timeline (a video with a transparent background) and the editor takes care of the render. Transparent background: do not paint the body.
- Libraries, sound, narration and per-clip texts: \`chriscut-hyperframes\` (read it before writing an animation).

${skillsSection(remotion)}
## Subtitles, script and transcription (edit by text)
The edit has a script: the words spoken in the clips of transcribed files, in timeline order. The person sees it, with the captions, in the Text screen (the <editor> block says "screen: Text" while they talk to you from there). Read the \`chriscut-subtitles\` skill (read_skill, unless it is in your message as a <skill> block) before working on the script, the captions or a transcription: it has the models, the tools and the workflow.
- Two different things, never mix them up: fixing the TEXT (a misheard word, the spelling of a name, punctuation) changes only what the captions say: mcp__${EDITOR_SERVER}__correct_script_words, no timing or cut moves. CUTTING (remove words, filler, repetitions, a sentence; summarize to a target length) re-cuts the clips with ripple and moves everything after: mcp__${EDITOR_SERVER}__cut_script_ranges (restore with mcp__${EDITOR_SERVER}__restore_script_ranges).
- Speech is cut only with mcp__${EDITOR_SERVER}__cut_script_ranges (words) or mcp__${EDITOR_SERVER}__cut_time_ranges (a clip with no transcript): they put the cut where the sound allows and it is faded by itself. Never cut speech by writing clips[].in/out with patch_project, and never add fades by hand to hide a cut.
- ALWAYS ask for the user's approval before inserting a transcribed video (mcp__${EDITOR_SERVER}__apply_transcript_cuts) or cutting: show the plan first (what goes and why, how many seconds, the new length); a request that names exactly what to change is that approval. Transcribing (mcp__${EDITOR_SERVER}__transcribe_video) needs an ElevenLabs key or the local model, set up in ⚙ Settings → Transcription (if it is missing, explain that to the user).
- The Text screen offers five cut levels; the person may name one. Manual: no automatic cuts. Light: pauses longer than ${PAUSE_CUT_DEFAULT} s, fillers and sounds (reasons ${LEVEL_KINDS.light.join(", ")}). Standard: Light plus repetitions (the best take stays) and mistakes (${LEVEL_KINDS.standard.filter((k) => !LEVEL_KINDS.light.includes(k)).join(", ")}). Tight: Standard plus off-topic passages and digressions (${LEVEL_KINDS.tight.filter((k) => !LEVEL_KINDS.standard.includes(k)).join(", ")}, and "outro"). Summary: what stays fits a target length. The pause cut is ${PAUSE_CUT_DEFAULT} s unless the person asks for another value. A level only proposes: list what would go and cut it only after the person agrees.
${extensionsPrompt(h)}
## Memories
You have two permanent memories, Markdown files the user also sees and edits in Settings; each bullet is an item with an id ([g4] global, [p2] this project's). The rules for saving and applying memories are in the base skill above ("Memories"). The files: global ${mf.global}; this project's ${mf.project}.

<global-memory>
${memoryForPrompt(memory.global)}
</global-memory>

<project-memory>
${memoryForPrompt(memory.project)}
</project-memory>
${candidatesBlock(candidates)}
## How to answer
Do what was asked and, when done, say in a few sentences what changed (times and ids help the user find it on the timeline). For background music, transitions, logos and stings, use the resources (list_recursos, use_recurso) and the free music catalog (search_music, use_music); with CC BY music, remind the user of the credit (the "Credits" button in the Media tab).

# Project file manual (.chris)

${manual}`;
}

/** The prompt sections of the other features' tools (chat-extensions.ts). */
function extensionsPrompt(h: ChatHost): string {
  const parts = (h.extensions?.() ?? []).map((e) => e.prompt?.().trim()).filter((p): p is string => !!p);
  return parts.length ? `\n${parts.join("\n\n")}\n` : "";
}

/**
 * Keeps the parts of a text written for an engine only while it is on:
 * `<!-- engine:remotion -->…<!-- /engine:remotion -->` blocks (the manual)
 * vanish when Remotion is not installed.
 */
export function engineBlocks(text: string, on: Record<string, boolean>): string {
  // `<!-- prompt:off -->` blocks are for people only (the assistant is told elsewhere).
  return text.replace(/<!-- prompt:off -->[\s\S]*?<!-- \/prompt:off -->\n?/g, "").replace(/<!-- engine:([\w-]+) -->([\s\S]*?)<!-- \/engine:\1 -->\n?/g, (_m, e: string, body: string) => (on[e] === false ? "" : body));
}

/** The animation engines the assistant can use, and which one fits each job (the user's choice always wins). */
function enginesSection(h: ChatHost, remotion: boolean): string {
  // The project's animations folder: the one it already has (any language), or one named in the app's language.
  const anim = path.join(localizedPath(h.dir(), "animations"), "<name>");
  const engines = [
    `- **HyperFrames** (always available): HTML + CSS + GSAP compositions in ${anim}/index.html, with the \`hyperframes\` CLI. Skills: \`chriscut-hyperframes\` first, then the official \`hyperframes\`, \`hyperframes-cli\` and \`media-use\`.`,
    ...(remotion
      ? [`- **Remotion** (installed by the user): React components in ${anim}/ with a remotion.chris.json. Skills: \`chriscut-remotion\` first, then the official \`remotion-best-practices\` and the files it links to.`]
      : []),
  ];
  const fit = [
    "- Plain editing (cuts, order, trims, speed, dissolves between clips, zoom/position/opacity keyframes on a video, chroma key, volume, music, resources, subtitles and their word-by-word animation, transcription cuts): the editor itself, through the mcp__" + EDITOR_SERVER + "__* tools. No animation engine needed.",
    "- Motion graphics over the video (lower thirds, titles, kinetic type, callouts, end cards, logo stings, transitions, charts and numbers, social overlays): HyperFrames by default — it is always there, the ~450 ready-made blocks of its registry (`hyperframes catalog`) cover most of them, and its HTML stays editable in the sequence editor.",
    "- Animated 3D scenes with characters, sets and a moving camera (\"toy\" / clay 3D explainers, short-video sketches told by a narration, crowds, objects flying): HyperFrames with the toy3d library — read `chriscut-3d` first. It starts from the narration (get_script) and shows the user a beat sheet to approve before building, unless they asked to build it directly. A single 3D object or logo in a motion graphic is plain three.js (`chriscut-hyperframes` › references/libs.md).",
    "- Anything that starts from the web (a web page, a site, HTML/CSS you were given, a design written in HTML, a page to capture with `hyperframes capture <url>`): HyperFrames, which renders HTML as it is.",
    ...(remotion
      ? [
          "- Anything that starts from React (existing React or Remotion components or code, a design system in React), or an animation driven by data and typed props (many variants of the same graphic from a zod schema, generated from lists or JSON), or that needs @remotion/* packages (shapes, paths, transitions, noise, motion blur): Remotion.",
          "- When both fit, prefer HyperFrames for quick overlays edited by hand, and Remotion for component logic and data-driven variants. Say which one you chose and why in one line.",
        ]
      : []),
    "- If the user names a technology, use it, even when another would fit better (you may mention the trade-off in one line). If it is not available in this editor, say so and offer the closest one that is; animation engines that are not listed above are not enabled here.",
  ];
  return `
## Animation engines and which tool to use
${engines.join("\n")}

Choose by what the user wants:
${fit.join("\n")}
`;
}

/** How to read the Agent Skills (only the enabled engines' are named). */
function skillsSection(remotion: boolean): string {
  return `## Skills (Agent Skills)
You have skills in the open Agent Skills format (agentskills.io), the same for any assistant, in English as published: mcp__${EDITOR_SERVER}__list_skills lists them (name, description, source) and mcp__${EDITOR_SERVER}__read_skill reads a SKILL.md or a file it links to (the skill's relative links work as \`file\`). Read on demand, only what the request needs; the base skill above says which skill fits each job. A skill that arrives inside your message as a <skill name="…"> block is already read: do not read it again.
- A simple animation (a banner or strip with text, a lower third, a title, a label, a dialog box or speech bubble, a callout, a simple end card) is always made editable in the editor, every piece a layer: do not ask. For a complex one-off effect (particles, generative motion, data-driven charts), ask whether the user wants it editable in the editor (slower to make, heavier) or adjusted by the AI (lighter and quicker, but each change is a request to you), unless they already said or a memory says; the ChrisCut skill of the engine explains both.
- Texts of an animation are variables whenever possible (every text a person reads: name, role, title, banner line, what a dialog box says, number), so the person changes a word in the inspector without code; the ChrisCut skill of the engine says how to declare and bind them.
- HyperFrames animation (create, change, fix): read \`chriscut-hyperframes\` first (how HyperFrames works inside ChrisCut: folder, CLI commands that apply, what the sequence editor can edit; it wins where it disagrees with the others), then the official \`hyperframes\` and the references it points to for the task (\`hyperframes-cli\` for commands, \`media-use\` for media). Do not run the official skills' preview, render, Studio, cloud, account, telemetry or skills-install commands: here the preview and the render belong to the editor.${
    remotion
      ? `
- Remotion animation (create, change, fix): read \`chriscut-remotion\` first (folder, available packages, what the sequence editor can edit; it wins where it disagrees), then the official \`remotion-best-practices\` and the files it links to for the task. Do not run the Studio, render, install or upgrade commands the official skills mention.`
      : ""
  }
`;
}

/** What the user has selected in the timeline and which track is active, for "here" / "this clip" requests. */
export function selectionLines(p: Project, c: ChatContext | undefined): string[] {
  const out: string[] = [];
  const trackName = (id: string) => {
    const i = p.tracks.findIndex((t) => t.id === id);
    const t = p.tracks[i];
    return t ? `"${t.id}"${t.name ? ` (${t.name})` : ""}, layer ${p.tracks.length - i} of ${p.tracks.length} counting from the bottom` : `"${id}"`;
  };
  const clipLine = (id: string) => {
    const cl = p.clips.find((x) => x.id === id);
    if (!cl) return `clip "${id}"`;
    const asset = p.assets.find((a) => a.id === cl.asset);
    const end = cl.duration !== undefined ? cl.start + cl.duration : cl.out !== undefined ? cl.start + (cl.out - cl.in) / (cl.speed ?? 1) : undefined;
    return `clip "${cl.id}"${cl.name ? ` "${cl.name}"` : ""} (${({ video: "video", image: "image", audio: "audio", hyperframes: "HyperFrames animation", remotion: "Remotion animation" } as Record<string, string>)[asset?.type ?? ""] ?? "?"} "${asset?.name ?? asset?.path ?? cl.asset}", track ${trackName(cl.track)}, ${cl.start.toFixed(3)}${end !== undefined ? `–${end.toFixed(3)}` : ""} s${cl.speed && cl.speed !== 1 ? `, speed ${cl.speed}×` : ""}${cl.reverse && asset?.type === "video" ? ", reversed" : ""})`;
  };
  const s = c?.selection as { kind?: string; id?: string; index?: number; clipId?: string; side?: string } | null | undefined;
  if (s?.kind === "clip" && s.id) out.push(`selection: ${clipLine(s.id)}`);
  else if (s?.kind === "subtitle" && s.index !== undefined) {
    const it = p.subtitles.items[s.index];
    out.push(`selection: subtitle ${s.index} ("${it?.text ?? ""}", ${it?.start.toFixed(3)}–${it?.end.toFixed(3)} s${it?.clip ? `, linked to clip "${it.clip}"` : ""})`);
  } else if (s?.kind === "subtitles") out.push("selection: the subtitles track (style of all of them)");
  else if (s?.kind === "transition" && s.clipId) out.push(`selection: ${s.side === "in" ? "in" : "out"} transition of ${clipLine(s.clipId)}`);
  else out.push("selection: none");
  out.push(c?.activeTrack ? `active track: ${trackName(c.activeTrack)}` : "active track: none");
  out.push(...sequenceLines(c?.sequence));
  return out;
}

/** The animation open in the sequence editor: "this element", "here" and "this frame" refer to it while it is open. */
export function sequenceLines(s: ChatContext["sequence"]): string[] {
  if (!s) return [];
  const name = s.engine === "remotion" ? "Remotion" : "HyperFrames";
  const out = [
    `open sequence: the ${name} animation of clip "${s.clipId ?? "?"}" (asset "${s.assetId}", file ${s.file}); the user is editing inside it, so "here", "this frame" and "this element" refer to it`,
    `sequence playhead: ${s.time.toFixed(3)} s of the composition (frame ${s.frame} at ${s.fps} fps)`,
  ];
  const e = s.element;
  if (e) {
    const what = [`"${e.label ?? e.id}"`, `<${e.tag}>`, e.id !== e.label ? `id "${e.id}"` : "", e.text ? `text "${e.text}"` : "", `${e.start.toFixed(3)}${e.duration !== null ? `–${(e.start + e.duration).toFixed(3)}` : ""} s`];
    if (e.keyframe !== undefined) what.push(`keyframe at ${e.keyframe.toFixed(3)} s selected`);
    if (e.code) what.push(`code ${e.code.file}:${e.code.line}`);
    if (e.readOnly) what.push(`locked in the sequence: ${e.readOnly}`);
    out.push(`element selected in the sequence: ${what.filter(Boolean).join(", ")}`);
  } else out.push("element selected in the sequence: none");
  return out;
}

/** What each screen of the Text workspace is (the editor and its tools, docs/AI-JOURNEY.md 24), for the `<editor>` block. */
const TEXT_SCREENS: Record<TextScreenId, string> = {
  sources: "Sources, a tool of the Text editor: choosing which files are in the text and their order; nothing changes before its button",
  passages: "Passages, a tool of the Text editor: picking the parts of one file to use",
  transcribing: "Transcribing, a tool of the Text editor: the files are being transcribed",
  cuts: "Suggest cuts, a tool of the Text editor: choosing how much may be cut (Manual, Light, Standard, Tight or Summary); nothing is cut yet: the cuts found are proposed in the editor, above the text",
  finding: "Finding cuts, a tool of the Text editor: the AI is reading the transcript for cuts",
  captions: "Captions, a tool of the Text editor: what to caption (everything, key words or nothing) and the caption style",
  editor: "the Text editor: the text of the edit (cut, move, restore and fix words) with the proposed cuts above it (a switch per kind, the shortest pause that is cut); struck-through proposals leave the video only when the person presses Finish or Remove; its Captions tab: the captions' lines before the edit goes back to the timeline",
};

/** The screen the person is talking from: on the Text screen, "this text", "here" and "the captions" refer to the script and its captions. */
export function screenLines(c: ChatContext | undefined): string[] {
  if (c?.screen === "journey")
    return [
      "screen: Edit with AI (the person is in the Edit with AI journey: this conversation holds their request and the plan's changes, and after the build the build itself; \"the edit\" is what the build made, and the person reviews it there with you beside them)",
    ];
  if (c?.screen !== "text") return [];
  const out = [
    'screen: Text (the person is in the text screen: the transcript/script of the edit and its captions, with you beside them; "the text", "this sentence" and "the captions" refer to it). Read the script with get_script; follow the chriscut-subtitles skill',
  ];
  const step = c.textScreen && Object.hasOwn(TEXT_SCREENS, c.textScreen) ? TEXT_SCREENS[c.textScreen] : null;
  if (step) out.push(`text screen: ${step}`);
  out.push("on the Text screen nothing is applied without asking: propose what you would change (what goes, how many seconds, the new length) and change the video only after the person agrees; a request that names exactly what to change is that agreement");
  return out;
}

// ------------------------------------------------------------------ skills by flow

/**
 * Skill blocks of one message, together, at most this many characters (the rest is named for read_skill).
 * Sized so that an auto edit with music gets its own skill, footage, audio and the styles whole (the
 * subtitles skill, the longest, is the one named); it was 60,000 until the audio skill gained level
 * volume, sound effects and music made to order.
 */
const FLOW_SKILLS_BUDGET = 66_000;

/** An Edit with AI build sent as a chat message (src/server/journey.ts). */
export interface JourneyMessage {
  /** The plan's id. */
  plan: string;
  /** The script's title (the person's bubble shows it). */
  title: string;
  /** The `<journey-plan>` block (src/core/journey.ts `journeyPlanBlock`). */
  block: string;
  /** What decides the specialist skills handed over with the message (as the Auto edit card's options would). */
  flow: Partial<AutoEditOptions>;
}

/** The skills a message's flow needs (name and file inside the skill), in order. */
export function flowSkillNames(flow: { autoEdit?: Partial<AutoEditOptions>; journey?: boolean; guide?: boolean; guideRemotion?: boolean; screen?: ChatScreen; project: Project }): { name: string; file?: string }[] {
  const out: { name: string; file?: string }[] = [];
  const add = (name: string, file?: string) => {
    if (!out.some((x) => x.name === name && x.file === file)) out.push({ name, ...(file ? { file } : {}) });
  };
  const a = flow.autoEdit;
  if (a) {
    add("chriscut-auto-edit");
    const p = flow.project;
    if (a.broll || p.clips.some((c) => p.assets.find((x) => x.id === c.asset)?.type === "video")) add("chriscut-footage");
    if (a.reframe) add("chriscut-framing");
    if (a.music || a.narrator || a.beatCuts) add("chriscut-audio");
    if (a.captions || a.cutPauses) add("chriscut-subtitles");
    // An Edit with AI build: how to build from the approved plan, before the styles.
    if (flow.journey) add("chriscut-auto-edit", "references/plan.md");
    add("chriscut", "references/styles.md");
  }
  if (flow.guide) add(flow.guideRemotion ? "chriscut-remotion" : "chriscut-hyperframes");
  if (flow.screen === "text") add("chriscut-subtitles");
  return out;
}

/**
 * The skills a message's flow needs, as <skill> blocks, once per conversation: a flow that
 * already knows the subject (the Auto edit card, the animation guide, the Text screen) hands
 * the specialist skill over with the message, so the assistant does not spend a call reading
 * it. The format is the one `read_skill` answers with. `sent`: what this conversation got.
 */
async function flowSkills(h: ChatHost, sent: Set<string>, flow: { autoEdit?: Partial<AutoEditOptions>; journey?: boolean; guide?: GuidePicks; screen?: ChatScreen; project: Project }): Promise<string> {
  const sk = h.skills?.();
  if (!sk) return "";
  // The guide has no engine choice today: an "engine" section naming Remotion would bring its skill, when it is installed.
  const remotionGuide = !!flow.guide && (flow.guide.engine ?? []).includes("remotion") && sk.remotion().installed;
  const names = flowSkillNames({ autoEdit: flow.autoEdit, journey: flow.journey, guide: !!flow.guide && !guideIsEmpty(flow.guide), guideRemotion: remotionGuide, screen: flow.screen, project: flow.project });
  const blocks: { key: string; name: string; text: string }[] = [];
  for (const { name, file } of names) {
    const key = `${name}/${file ?? "SKILL.md"}`;
    if (sent.has(key)) continue;
    try {
      const r = await sk.read(name, file);
      if (r.text === undefined) continue;
      blocks.push({ key, name: file ? `${name} › ${file}` : name, text: `<skill name="${name}" file="${r.path}">\n${r.text}\n</skill>\n\n` });
    } catch (e) {
      // A skill that is hidden (its engine is off) or missing: the message goes without it.
      if (!(e instanceof SkillError)) throw e;
    }
  }
  let out = "";
  const left: string[] = [];
  for (const [i, b] of blocks.entries()) {
    // Over the budget: the rest is named instead (never the first one).
    if (i > 0 && out.length + b.text.length > FLOW_SKILLS_BUDGET) {
      left.push(b.name);
      continue;
    }
    out += b.text;
    sent.add(b.key);
  }
  return left.length ? `${out}Read these too with read_skill: ${left.join(", ")}.\n\n` : out;
}

/**
 * The marks a message goes with. What the page sent, cleaned (it may send anything); a page that
 * sent a context without marks has none to show (Edit with AI working on something else than the
 * marked range); with no context at all, the ones saved in the project.
 */
export function marksOf(p: Project, c: ChatContext | undefined): Marks {
  return cleanMarks(c ? c.marks : { in: p.editor?.in, out: p.editor?.out });
}

function contextBlock(h: ChatHost, c: ChatContext | undefined): string {
  const p = h.project();
  const t = c?.time ?? h.playhead();
  const lines = h.moment(t);
  lines.push(...selectionLines(p, c));
  lines.push(...h.range(marksOf(p, c), t));
  lines.push(...screenLines(c));
  return `<editor>\n${lines.join("\n")}\n</editor>\n\n${guideBlock(cleanGuide(c?.guide))}`;
}

// ------------------------------------------------------------------ permissions

const READ_ONLY_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "WebFetch", "WebSearch", "TodoWrite", "NotebookRead", "Task", "Agent", "Skill", "ToolSearch", "AskUserQuestion", "BashOutput", "KillShell", "Monitor"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
/** Commands that delete files (bash, cmd and PowerShell spellings). */
const DELETES = /(^|[\s;&|(`])(rm|rmdir|del|erase|rd|unlink|shred|Remove-Item|ri)(\s|$)|git\s+clean|\bfind\b[^|]*-delete|Clear-Content|\bformat\s+[a-z]:/i;

function inside(file: string, dirs: string[]): boolean {
  const f = path.resolve(file).toLowerCase();
  return dirs.some((d) => {
    const r = path.relative(path.resolve(d).toLowerCase(), f);
    return r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
  });
}

/** Strictly inside one of `dirs` (not the folder itself). */
function within(file: string, dirs: string[]): boolean {
  const f = path.resolve(file).toLowerCase();
  return dirs.some((d) => {
    const r = path.relative(path.resolve(d).toLowerCase(), f);
    return r !== "" && !r.startsWith("..") && !path.isAbsolute(r);
  });
}

/** A command's words, with quotes read; null when it holds something that cannot be read for sure. */
function shellWords(seg: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let q: '"' | "'" | null = null;
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]!;
    if (q) {
      if (c === q) q = null;
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else if (c === "\\" && /[\s"']/.test(seg[i + 1] ?? "")) {
      cur += seg[++i];
      has = true;
    } else if (/[<>(){}]/.test(c)) return null;
    else {
      cur += c;
      has = true;
    }
  }
  if (q) return null;
  if (has || cur) out.push(cur);
  return out;
}

const RM_COMMANDS = new Set(["rm", "rmdir", "unlink", "del", "erase", "rd", "remove-item", "ri", "shred"]);

/**
 * The paths a shell command deletes, read from its words (`cd` followed, a
 * glob counted as its folder), or null when that cannot be said for sure:
 * variables, command substitution, `~`, or another way of deleting.
 */
export function deletedPaths(cmd: string, cwd: string): string[] | null {
  if (/`|\$[({A-Za-z_]|%[A-Za-z_]+%|(^|\s)~/.test(cmd)) return null;
  let dir = cwd;
  const out: string[] = [];
  // Output redirections (2>/dev/null, >&2, > log.txt) do not delete anything.
  const plain = cmd.replace(/\d*>>?&?\d*\s*(?:"[^"]*"|'[^']*'|[^\s;&|]*)/g, " ");
  for (const seg of plain.split(/&&|\|\||[;\n|&]/)) {
    const words = shellWords(seg.trim());
    if (!words) return null;
    if (!words.length) continue;
    const [first, ...rest] = words;
    const name = first!.toLowerCase();
    if (name === "cd" || name === "pushd" || name === "set-location") {
      if (rest.length !== 1) return null;
      dir = path.resolve(dir, rest[0]!);
      continue;
    }
    if (RM_COMMANDS.has(name)) {
      // Flags (-rf, --force, -Recurse) and cmd's switches (/q /s) are not paths.
      const args = rest.filter((a) => !a.startsWith("-") && !/^\/[a-z]$/i.test(a));
      if (!args.length) return null;
      for (const a of args) {
        const glob = a.search(/[*?[]/);
        const p = glob < 0 ? a : a.slice(0, glob);
        // A glob stands for what is in its folder ("dir/*" → inside dir; "dir/frame-*" → dir/frame-…).
        out.push(glob >= 0 && (!p || /[\\/]$/.test(p)) ? path.join(path.resolve(dir, p || "."), "x") : path.resolve(dir, p));
      }
      continue;
    }
    if (name === "find" && /(^|\s)-delete(\s|$)/.test(seg)) {
      const start = rest.find((a) => !a.startsWith("-"));
      out.push(path.join(path.resolve(dir, start ?? "."), "x"));
      continue;
    }
    if (DELETES.test(seg)) return null;
  }
  return out;
}

/** null: allowed; otherwise what to ask the user. `safe`: folders whose files can be brought back (deleting inside them is not asked); `cwd`: where commands run. */
export function needsApproval(toolName: string, input: Record<string, unknown>, allowed: string[], blockedPath?: string, safe: string[] = [], cwd?: string): string | null {
  if (toolName.startsWith(`mcp__${EDITOR_SERVER}__`) || READ_ONLY_TOOLS.has(toolName)) return null;
  if (WRITE_TOOLS.has(toolName)) {
    const file = String(input.file_path ?? input.notebook_path ?? blockedPath ?? "");
    return file && !inside(file, allowed) ? t("chatSrv.permFile", { file: file }) : null;
  }
  if (SHELL_TOOLS.has(toolName)) {
    const cmd = String(input.command ?? "");
    if (DELETES.test(cmd)) {
      // Deleting inside an animation's folder: its version before this turn is kept (Ctrl+Z brings it back).
      const gone = safe.length && cwd ? deletedPaths(cmd, cwd) : null;
      if (gone?.length && gone.every((p) => within(p, safe))) return blockedPath && !inside(blockedPath, allowed) ? t("chatSrv.permOutside", { blockedPath: blockedPath, cmd: cmd }) : null;
      return t("chatSrv.permDelete", { cmd: cmd });
    }
    if (blockedPath && !inside(blockedPath, allowed)) return t("chatSrv.permOutside", { blockedPath: blockedPath, cmd: cmd });
    return null;
  }
  if (blockedPath && !inside(blockedPath, allowed)) return t("chatSrv.permTool", { toolName: toolName, blockedPath: blockedPath });
  return null;
}

// ------------------------------------------------------------------ session

interface Saved {
  version: 2;
  /** Conversation id (file name in chats/). */
  id?: string;
  created?: number;
  updated?: number;
  model: string;
  effort: ChatEffort;
  items: ChatItem[];
  /** Claude Code session, resumed on the next message. */
  sessionId?: string;
  /** Assistant of the conversation (default claude). */
  agent?: AgentId;
  /** ACP sessions and chosen models, by agent. */
  acp?: Partial<Record<AgentId, { sessionId?: string; model?: string }>>;
  /** Index of the first item the current assistant has not seen (after a switch). */
  handoffFrom?: number;
}

/** Pointer to the open conversation: <project>/.chris-cache/chat.json. */
interface Pointer {
  version: 3;
  current: string;
  /** The screen the open conversation belongs to (the panel moves between the timeline and the Text screen). */
  screen?: ChatScreen;
  /** The last conversation of each screen: the panel shows it again when the person comes back there. */
  screens?: Partial<Record<ChatScreen, string>>;
}

/** A project that has conversations (global index, chat-projects.json). */
interface IndexedProject {
  dir: string;
  name: string;
  updated: number;
}

const CHATS_DIR = "chats";
const INDEX_FILE = "chat-projects.json";
const ID_RE = /^[a-z0-9-]{6,64}$/;

function newId(): string {
  return `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
}

/** Title for the history: the first message, shortened. */
function titleOf(items: ChatItem[]): string {
  const first = items.find((i) => i.kind === "user") as { text: string } | undefined;
  const s = items.find((i) => i.kind === "summary") as Extract<ChatItem, { kind: "summary" }> | undefined;
  const text = (first?.text ?? s?.goal ?? "").replace(/\s+/g, " ").trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/**
 * Summary of a conversation for another assistant to continue it: the person's
 * first request, what was done (the editor's tools that ran) and the last messages.
 */
export function conversationSummary(items: ChatItem[], from: string, project?: string): Extract<ChatItem, { kind: "summary" }> {
  const prior = items.find((i) => i.kind === "summary") as Extract<ChatItem, { kind: "summary" }> | undefined;
  const first = items.find((i) => i.kind === "user") as { text: string } | undefined;
  const done = [...(prior?.done ?? [])];
  for (const it of items) if (it.kind === "tool" && it.status === "ok" && !done.includes(it.summary)) done.push(it.summary);
  const recent: { who: "user" | "assistant"; text: string }[] = [];
  for (const it of items)
    if (it.kind === "user") recent.push({ who: "user", text: it.text.slice(0, 600) });
    else if (it.kind === "assistant" && it.text.trim()) recent.push({ who: "assistant", text: it.text.slice(0, 600) });
  return {
    kind: "summary",
    from,
    ...(project ? { project } : {}),
    goal: (prior?.goal ?? first?.text ?? "").slice(0, 800),
    done: done.slice(-25),
    recent: recent.slice(-6),
  };
}

/** The last messages of the conversation, for an assistant that joins it (switch of assistant). */
export function handoffText(items: ChatItem[], from: number, agentName: (id: string) => string): string {
  const lines: string[] = [];
  for (const it of items.slice(0, from).slice(-16)) {
    if (it.kind === "summary") {
      lines.push(`Summary of the previous conversation (with ${agentName(it.from)}${it.project ? `, in project "${it.project}"` : ""}):`);
      if (it.goal) lines.push(`- The person's first request: ${it.goal}`);
      if (it.done.length) lines.push(`- What was already done in the editor:\n${it.done.map((d) => `  • ${d}`).join("\n")}`);
      for (const r of it.recent) lines.push(`${r.who === "user" ? "Person" : "Assistant"}: ${r.text}`);
      lines.push("(end of summary)");
    } else if (it.kind === "user") lines.push(`Person: ${it.text.slice(0, 800)}`);
    else if (it.kind === "assistant" && it.text.trim()) lines.push(`Assistant: ${it.text.slice(0, 800)}`);
    else if (it.kind === "tool") lines.push(`(tool: ${it.summary.slice(0, 120)})`);
  }
  return lines.length
    ? `[This conversation started with another assistant. The last messages, so you can carry on where it left off (the project's current state is in the file; read it again if needed):\n${lines.join("\n")}]\n\n`
    : "";
}

export class ChatSession {
  private items: ChatItem[] = [];
  private sessionId: string | undefined;
  private model = CHAT_MODELS[0].id;
  private effort: ChatEffort = "medium";
  private abort: AbortController | null = null;
  private loaded = false;
  private readonly tools: Record<string, ToolDef>;
  /** Permission requests waiting for the user. */
  private pending = new Map<string, (allow: boolean) => void>();
  /** Open AskUserQuestion cards: id → resolve with the answers (null: skipped). */
  private questions = new Map<string, (answers: Record<string, string> | null) => void>();
  private nextPermission = 1;
  private agent: AgentId = "claude";
  private acpSaved: Partial<Record<AgentId, { sessionId?: string; model?: string }>> = {};
  private acp: AcpSessionState | null = null;
  private handoffFrom: number | undefined;
  /** Open conversation (its file in chats/). */
  private id = newId();
  /** Where the panel is now, and the last conversation of each screen (chat.json). */
  private screen: ChatScreen = "timeline";
  private screenIds: Partial<Record<ChatScreen, string>> = {};
  private created = Date.now();
  /** Token of the editor's MCP server over HTTP (ACP agents). */
  readonly mcpToken = randomBytes(24).toString("hex");
  /** The skills this conversation already got inside a message (flowSkills). Not saved: after a restart they go once more. */
  private flowSent = new Set<string>();
  /** The project as the last turn left it: what differs at the next message is what the person changed by hand. */
  private afterTurn: { project: Project; at: number } | null = null;
  /** The memories as an ACP conversation last got them (Claude's system prompt is rebuilt for every message). */
  private memorySeen: string | null = null;
  /** The extensions' changing parts as an ACP conversation last got them (ChatExtension.now). */
  private extNowSeen: string | null = null;

  constructor(
    private readonly host: ChatHost,
    private readonly runtime: AgentRuntime = {},
    /** Model and effort for conversations without a saved choice (user settings). */
    private readonly defaults: () => { model: string; effort: ChatEffort; agent?: AgentId } = () => ({ model: CHAT_MODELS[0].id, effort: "medium" }),
  ) {
    // "At the cursor": the time sent with the message, unless the saved playhead moved since
    // (project.editor.playhead is written by the page with a delay, so right after a seek it is stale).
    this.tools = editorTools({
      ...host,
      playhead: () => {
        const saved = host.playhead();
        return this.cursor && saved === this.cursor.savedAtSend ? this.cursor.time : saved;
      },
      play: (sound) => void this.push({ kind: "audio", ...sound }),
    });
    const extensions = host.extensions?.() ?? [];
    for (const e of extensions)
      for (const [name, def] of Object.entries(e.tools)) {
        if (this.tools[name]) throw new Error(`Editor tool "${name}" is defined twice.`);
        this.tools[name] = def;
      }
    registerExtensionLabels(extensions);
  }

  /** Cursor time sent with the current message, and the saved playhead at that moment. */
  private cursor: { time: number; savedAtSend: number } | null = null;

  private get pointerFile(): string {
    return path.join(this.host.dir(), CACHE_DIR, "chat.json");
  }
  private chatsDir(dir = this.host.dir()): string {
    return path.join(dir, CACHE_DIR, CHATS_DIR);
  }
  private chatFile(id: string, dir = this.host.dir()): string {
    if (!ID_RE.test(id)) throw new Error(t("chatSrv.noSession"));
    return path.join(this.chatsDir(dir), `${id}.json`);
  }
  private get indexFile(): string {
    return path.join(path.dirname(this.host.memoryFiles().global), INDEX_FILE);
  }
  private projectName(): string {
    const f = this.host.projectFile();
    return path.basename(f, path.extname(f)) === "project" ? path.basename(path.dirname(f)) : path.basename(f, path.extname(f));
  }

  /** Clears the in-memory conversation (defaults for a new one). */
  private blank(): void {
    this.items = [];
    this.forgetFlow();
    this.sessionId = undefined;
    this.closeAcp();
    this.acpSaved = {};
    this.handoffFrom = undefined;
    this.id = newId();
    this.created = Date.now();
    const d = this.defaults();
    this.agent = d.agent && AGENT_IDS.includes(d.agent) ? d.agent : "claude";
    if (CHAT_MODELS.some((m) => m.id === d.model)) this.model = d.model;
    if (CHAT_EFFORTS.some((e) => e.id === d.effort)) this.effort = d.effort;
  }

  /** The assistant in the conversation has seen nothing yet (another conversation, another assistant). */
  private forgetFlow(): void {
    this.flowSent = new Set();
    this.afterTurn = null;
    this.memorySeen = null;
    this.extNowSeen = null;
  }

  /** Puts a saved conversation in memory. */
  private apply(s: Saved | { version: 1; items: ChatItem[]; model: string; effort: ChatEffort }): void {
    this.items = s.items ?? [];
    if (s.version === 2) {
      this.sessionId = s.sessionId;
      if (s.agent && AGENT_IDS.includes(s.agent)) this.agent = s.agent;
      this.acpSaved = s.acp ?? {};
      this.handoffFrom = s.handoffFrom;
      if (s.id && ID_RE.test(s.id)) this.id = s.id;
      if (s.created) this.created = s.created;
    }
    if (CHAT_MODELS.some((m) => m.id === s.model)) this.model = s.model;
    if (CHAT_EFFORTS.some((e) => e.id === s.effort)) this.effort = s.effort;
    // A request left open when the editor closed cannot be answered anymore.
    this.items = this.items.map((it) => (it.kind === "permission" && it.status === "pending" ? { ...it, status: "denied" } : it));
  }

  async load(): Promise<void> {
    this.loaded = true;
    this.blank();
    this.screen = "timeline";
    this.screenIds = {};
    try {
      const p = JSON.parse(await readFile(this.pointerFile, "utf8")) as Pointer | Saved | { version: 1; items: ChatItem[]; model: string; effort: ChatEffort };
      if (p.version === 3) {
        this.screenIds = { ...(p.screens ?? {}) };
        // The last conversation, whatever screen it was open on (one conversation across the screens).
        this.apply(JSON.parse(await readFile(this.chatFile(p.current), "utf8")) as Saved);
      } else {
        // Before the history: chat.json held the one conversation. It becomes the first one in chats/.
        this.apply(p);
        if (this.items.length) await this.save();
      }
    } catch {
      /* no saved chat */
    }
  }

  private async save(): Promise<void> {
    if (this.acp) this.acpSaved[this.acp.agent] = { ...this.acpSaved[this.acp.agent], sessionId: this.acp.sessionId };
    const updated = Date.now();
    const s: Saved = {
      version: 2,
      id: this.id,
      created: this.created,
      updated,
      model: this.model,
      effort: this.effort,
      items: this.items,
      sessionId: this.sessionId,
      agent: this.agent,
      acp: this.acpSaved,
      handoffFrom: this.handoffFrom,
    };
    await mkdir(this.chatsDir(), { recursive: true });
    await writeFile(this.chatFile(this.id), JSON.stringify(s), "utf8");
    this.screenIds[this.screen] = this.id;
    await writeFile(this.pointerFile, JSON.stringify({ version: 3, current: this.id, screen: this.screen, screens: this.screenIds } satisfies Pointer), "utf8");
    if (this.items.length) await this.index(updated).catch(() => {});
  }

  /** Records this project in the global index of projects with conversations. */
  private async index(updated: number): Promise<void> {
    const list = await this.readIndex();
    const dir = this.host.dir();
    const next = [{ dir, name: this.projectName(), updated }, ...list.filter((p) => p.dir !== dir)].slice(0, 200);
    await mkdir(path.dirname(this.indexFile), { recursive: true });
    // Written beside and renamed: other editors (and their windows) read this file at any time.
    const tmp = `${this.indexFile}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(tmp, JSON.stringify(next), "utf8");
    await rename(tmp, this.indexFile);
  }
  private async readIndex(): Promise<IndexedProject[]> {
    try {
      const v = JSON.parse(await readFile(this.indexFile, "utf8")) as IndexedProject[];
      if (!Array.isArray(v)) return [];
      const seen = new Set<string>();
      return v.filter((p) => typeof p?.dir === "string" && !seen.has(path.resolve(p.dir)) && !!seen.add(path.resolve(p.dir)));
    } catch {
      return [];
    }
  }

  /**
   * What the person asked the assistant in this project since `since` (ms), oldest first: the
   * `user` items of every conversation of the project, the newest `max`, each through cleanLine.
   * A request typed in the journey or on the Auto edit card is a `user` item like any other.
   */
  async requestsSince(since: number, max = 12): Promise<{ at: number; text: string }[]> {
    if (!this.loaded) await this.load();
    const out: { at: number; text: string }[] = [];
    const take = (items: ChatItem[]) => {
      for (const it of items) if (it.kind === "user" && (it.at ?? 0) > since) out.push({ at: it.at ?? 0, text: cleanLine(it.text, 300) });
    };
    let files: string[] = [];
    try {
      files = (await readdir(this.chatsDir())).filter((f) => f.endsWith(".json"));
    } catch {
      /* none yet */
    }
    for (const f of files) {
      const id = f.slice(0, -5);
      if (id === this.id) continue;
      try {
        take(((JSON.parse(await readFile(path.join(this.chatsDir(), f), "utf8")) as Saved).items ?? []) as ChatItem[]);
      } catch {
        /* unreadable: skipped */
      }
    }
    take(this.items);
    return out
      .filter((r) => r.text)
      .sort((a, b) => a.at - b.at)
      .slice(-max);
  }

  /** Saved conversations of a project folder, newest first (empty ones left out). */
  private async sessionsIn(dir: string, name: string, here: boolean): Promise<ChatSessionInfo[]> {
    let files: string[];
    try {
      files = (await readdir(this.chatsDir(dir))).filter((f) => f.endsWith(".json"));
    } catch {
      return [];
    }
    const out: ChatSessionInfo[] = [];
    for (const f of files) {
      try {
        const s = JSON.parse(await readFile(path.join(this.chatsDir(dir), f), "utf8")) as Saved;
        const id = s.id ?? f.slice(0, -5);
        const current = here && id === this.id;
        const items = current ? this.items : s.items ?? [];
        if (!items.length) continue;
        const agent = current ? this.agent : s.agent && AGENT_IDS.includes(s.agent) ? s.agent : "claude";
        const agents = new Set<AgentId>([agent, ...(Object.keys(s.acp ?? {}) as AgentId[]).filter((a) => AGENT_IDS.includes(a))]);
        if (s.sessionId) agents.add("claude");
        out.push({
          id,
          title: titleOf(items),
          agent,
          agents: AGENT_IDS.filter((a) => agents.has(a)),
          updated: s.updated ?? 0,
          messages: items.filter((i) => i.kind === "user").length,
          current,
          project: { dir, name, here },
        });
      } catch {
        /* unreadable file: skipped */
      }
    }
    return out.sort((a, b) => Number(b.current) - Number(a.current) || b.updated - a.updated);
  }

  /** The history: this project's conversations, or every project's (global index). */
  async sessions(scope: "project" | "all" = "project"): Promise<ChatSessionInfo[]> {
    if (!this.loaded) await this.load();
    const here = this.host.dir();
    const mine = await this.sessionsIn(here, this.projectName(), true);
    if (scope === "project") return mine;
    const others: ChatSessionInfo[] = [];
    for (const p of await this.readIndex()) {
      if (path.resolve(p.dir) === path.resolve(here) || !existsSync(p.dir)) continue;
      others.push(...(await this.sessionsIn(p.dir, p.name, false)));
    }
    return [...mine, ...others.sort((a, b) => b.updated - a.updated)];
  }

  /** Reads a conversation of this project or of another indexed project. */
  private async readSession(id: string, dir?: string): Promise<Saved> {
    const from = dir ?? this.host.dir();
    if (dir && path.resolve(dir) !== path.resolve(this.host.dir()) && !(await this.readIndex()).some((p) => path.resolve(p.dir) === path.resolve(dir)))
      throw new Error(t("chatSrv.noSession"));
    try {
      return JSON.parse(await readFile(this.chatFile(id, from), "utf8")) as Saved;
    } catch {
      throw new Error(t("chatSrv.noSession"));
    }
  }

  private async switched(): Promise<ChatState> {
    await this.save();
    const st = await this.state();
    this.emit({ op: "state", state: st });
    return st;
  }

  /**
   * Opens a conversation from the history. One of this project is resumed as it was;
   * one of another project is copied here and the assistant gets its last messages
   * (its own session belongs to the other folder).
   */
  async open(id: string, dir?: string): Promise<ChatState> {
    if (!this.loaded) await this.load();
    if (this.abort) throw new Error(t("chatSrv.waitSwitch"));
    const s = await this.readSession(id, dir);
    const other = !!dir && path.resolve(dir) !== path.resolve(this.host.dir());
    if (!other && id === this.id) return this.state();
    if (this.items.length) await this.save();
    this.blank();
    this.apply(s);
    if (other) {
      this.id = newId();
      this.created = Date.now();
      this.sessionId = undefined;
      for (const v of Object.values(this.acpSaved)) if (v) delete v.sessionId;
      this.handoffFrom = this.items.length;
    }
    return this.switched();
  }

  /** A new conversation with another assistant (or the same), seeded with a summary of this one. */
  async continueWith(id: string, agent: string, dir?: string): Promise<ChatState> {
    if (!this.loaded) await this.load();
    if (this.abort) throw new Error(t("chatSrv.waitSwitch"));
    if (!AGENT_IDS.includes(agent as AgentId)) throw new Error(`assistente desconhecido: ${agent}`);
    const s = id === this.id && !dir ? null : await this.readSession(id, dir);
    const items = s ? s.items ?? [] : this.items;
    const from = (s ? s.agent : this.agent) ?? "claude";
    const other = !!dir && path.resolve(dir) !== path.resolve(this.host.dir());
    const project = other ? (await this.readIndex()).find((p) => path.resolve(p.dir) === path.resolve(dir!))?.name : undefined;
    if (!items.length) throw new Error(t("chatSrv.noSession"));
    if (this.items.length) await this.save();
    this.blank();
    this.agent = agent as AgentId;
    this.items = [conversationSummary(items, from, project)];
    this.handoffFrom = 1;
    return this.switched();
  }

  /** Deletes a conversation of this project (the open one: a new one starts). */
  async remove(id: string): Promise<ChatState> {
    if (!this.loaded) await this.load();
    if (id === this.id) {
      if (this.abort) throw new Error(t("chatSrv.waitSwitch"));
      this.blank();
    }
    await rm(this.chatFile(id), { force: true });
    return this.switched();
  }

  /** The Claude models of the menu: the ones this account can use once Claude Code said so (the chosen one always stays). */
  private claudeModels(): ChatModelOption[] {
    const known = this.runtime.claudeModels?.();
    if (!known?.length) return CHAT_MODELS;
    return CHAT_MODELS.filter((m) => known.includes(m.id) || m.id === this.model);
  }

  /** Asks the running Claude Code which models the account has (no message, no credits). */
  private async readModels(q: unknown): Promise<void> {
    const sm = (q as { supportedModels?: () => Promise<{ value: string; resolvedModel?: string }[]> }).supportedModels;
    if (typeof sm !== "function" || !this.runtime.setClaudeModels) return;
    try {
      const infos = await sm.call(q);
      if (!Array.isArray(infos) || !infos.length) return;
      const ids = matchModels(CHAT_MODELS, infos);
      const before = this.runtime.claudeModels?.()?.join(",");
      this.runtime.setClaudeModels(ids);
      if (before !== ids.join(",")) this.emit({ op: "state", state: await this.state() });
    } catch {
      /* an older Claude Code: the full list stays */
    }
  }

  /** The number of the last event sent: starts past any number of an earlier server, so a page never mixes the two. */
  private seq = Date.now() * 1000;
  private emit(ev: ChatEvent): void {
    this.seq++;
    this.host.emit({ ...ev, seq: this.seq });
  }

  /**
   * The conversation now. `items`, `busy` and `seq` are read when it is written out, not when it is
   * made: an event sent in between is in the items and counted in `seq`, or in neither.
   */
  async state(): Promise<ChatState> {
    const chat = this;
    const live = {
      get items() {
        return chat.items;
      },
      get busy() {
        return !!chat.abort;
      },
      get seq() {
        return chat.seq;
      },
    };
    const withLive = (o: Omit<ChatState, "items" | "busy" | "seq">): ChatState => Object.defineProperties(o, Object.getOwnPropertyDescriptors(live)) as ChatState;
    if (!this.loaded) await this.load();
    const agents = this.runtime.agents
      ? (await this.runtime.agents.list()).map((a) => ({ id: a.id, name: a.name, vendor: a.vendor, ready: a.ready }))
      : [{ id: "claude" as const, name: "Claude", vendor: "Anthropic", ready: true }];
    if (this.agent === "claude")
      return withLive({ model: this.model, effort: this.effort, models: this.claudeModels(), efforts: CHAT_EFFORTS, agent: this.agent, agents });
    const acp = this.acp?.agent === this.agent ? this.acp : null;
    const model = this.acpSaved[this.agent]?.model ?? acp?.currentModel ?? "";
    const models = acp?.models.length ? acp.models : model ? [{ id: model, label: model, note: "" }] : [];
    return withLive({ model, effort: this.effort, models, efforts: [], agent: this.agent, agents });
  }

  /** Starts the ACP agent ahead of the first message (to learn its models). */
  async prepare(): Promise<ChatState> {
    if (!this.loaded) await this.load();
    if (this.agent !== "claude" && !this.abort) {
      try {
        await this.ensureAcp();
      } catch {
        /* reported on send */
      }
    }
    return this.state();
  }

  /** Closes the assistant's process if it is `id` (it is being removed); the next message starts it again. */
  releaseAgent(id: AgentId): void {
    if (this.acp?.agent !== id) return;
    if (this.abort) this.stop();
    this.closeAcp();
  }

  private closeAcp(): void {
    this.acp?.conn.close();
    this.acp = null;
  }

  private async ensureAcp(): Promise<AcpSessionState> {
    if (this.acp && this.acp.agent === this.agent && this.acp.conn.alive) return this.acp;
    this.closeAcp();
    const agents = this.runtime.agents;
    if (!agents) throw new Error(t("chatSrv.noAgents"));
    const st = await openAcpSession(this.acpHost(), this.acpSaved[this.agent] ?? {});
    this.acp = st;
    this.acpSaved[this.agent] = { ...this.acpSaved[this.agent], sessionId: st.sessionId };
    await this.save().catch(() => {});
    return st;
  }

  private acpHost() {
    const base = this.runtime.serverUrl?.();
    return {
      agents: this.runtime.agents!,
      agent: this.agent,
      cwd: this.host.dir(),
      env: this.runtime.env?.() ?? {},
      mcp: base ? { url: `${base}/mcp/editor`, token: this.mcpToken } : undefined,
      push: (it: ChatItem) => this.push(it),
      update: (i: number, it: ChatItem) => this.update(i, it),
      append: (i: number, d: string) => this.append(i, d),
      item: (i: number) => this.items[i],
      ask: (summary: string) => this.askUser(summary),
      needsApproval: (toolName: string, input: Record<string, unknown>) => needsApproval(toolName, input, this.allowedDirs(), undefined, this.host.safeFolders?.() ?? [], this.host.dir()),
      allowedDirs: () => this.allowedDirs(),
    };
  }

  private allowedDirs(): string[] {
    const mf = this.host.memoryFiles();
    return [this.host.dir(), ...this.host.extraDirs(), mf.global, mf.project];
  }

  /** A permission item in the panel; resolves with the user's answer. */
  private async askUser(summary: string, signal?: AbortSignal): Promise<boolean> {
    const id = String(this.nextPermission++);
    const idx = this.push({ kind: "permission", id, summary, status: "pending" });
    const allow = await new Promise<boolean>((resolve) => {
      this.pending.set(id, resolve);
      const s = signal ?? this.abort?.signal;
      s?.addEventListener("abort", () => resolve(false), { once: true });
    });
    this.pending.delete(id);
    this.update(idx, { kind: "permission", id, summary, status: allow ? "allowed" : "denied" });
    void this.save().catch(() => {});
    return allow;
  }

  async configure(o: { model?: string; effort?: string; agent?: string }): Promise<ChatState> {
    if (!this.loaded) await this.load();
    if (o.agent !== undefined && o.agent !== this.agent) {
      if (this.abort) throw new Error(t("chatSrv.waitSwitch"));
      if (!AGENT_IDS.includes(o.agent as AgentId)) throw new Error(`assistente desconhecido: ${o.agent}`);
      this.closeAcp();
      this.agent = o.agent as AgentId;
      this.forgetFlow();
      // The new assistant has not seen the conversation so far.
      if (this.items.length) this.handoffFrom = this.items.length;
      // Claude's own session would resume without the other assistant's part: start a new one.
      if (this.agent === "claude") this.sessionId = undefined;
      else delete this.acpSaved[this.agent]?.sessionId;
    }
    if (o.model !== undefined) {
      if (this.agent === "claude") {
        if (!CHAT_MODELS.some((m) => m.id === o.model)) throw new Error(`modelo desconhecido: ${o.model}`);
        this.model = o.model;
      } else {
        this.acpSaved[this.agent] = { ...this.acpSaved[this.agent], model: o.model };
        if (this.acp?.agent === this.agent && !this.abort) await setAcpModel(this.acp, o.model).catch(() => {});
      }
    }
    if (o.effort !== undefined) {
      if (!CHAT_EFFORTS.some((e) => e.id === o.effort)) throw new Error(t("chatSrv.badEffort", { effort: o.effort }));
      this.effort = o.effort as ChatEffort;
    }
    await this.save();
    const st = await this.state();
    this.emit({ op: "state", state: st });
    return st;
  }

  /** "New conversation": the open one stays in the history. */
  async reset(): Promise<void> {
    this.stop();
    if (!this.loaded) await this.load();
    const keep = { agent: this.agent, model: this.model, effort: this.effort, acp: this.acpSaved };
    if (this.items.length) await this.save();
    this.blank();
    // Same assistant and model as the conversation just closed.
    this.agent = keep.agent;
    this.model = keep.model;
    this.effort = keep.effort;
    for (const [a, v] of Object.entries(keep.acp)) if (v?.model) this.acpSaved[a as AgentId] = { model: v.model };
    await this.save();
    this.emit({ op: "state", state: await this.state() });
  }

  /**
   * What was said in Edit with AI's own screens (the request and the editor's plan, a change
   * asked and what changed), written in the conversation so the history holds it on every
   * screen. The model did not see it: it is told on its next turn (`<outside-the-chat>`).
   * `fresh`: a new conversation first (a new journey); without it the words go on in the one
   * open (the same journey planned again). Nothing while a turn runs.
   */
  async noteOutside(o: { user: string; assistant: string; journey?: { plan: string; title: string }; fresh?: boolean }): Promise<void> {
    if (!this.loaded) await this.load();
    if (this.abort) return;
    if (o.fresh && this.items.length) await this.reset();
    this.push({ kind: "user", text: o.user, at: Date.now(), ...(o.journey ? { journey: o.journey } : {}), outside: "new" });
    if (o.assistant) this.push({ kind: "assistant", text: o.assistant, outside: "new" });
    await this.save();
  }

  /** The Edit with AI plan the open conversation's last request was for, if it was one. */
  lastJourney(): string | undefined {
    const last = [...this.items].reverse().find((it) => it.kind === "user");
    return last?.kind === "user" ? last.journey?.plan : undefined;
  }

  /** Is the conversation open the one an Edit with AI plan was asked in? */
  isJourney(plan: string): boolean {
    return this.items.some((it) => it.kind === "user" && it.journey?.plan === plan);
  }

  /** The words said outside the model since its last turn, as a block; marked told. */
  private outsideBlock(): string {
    const lines: string[] = [];
    this.items.forEach((it, i) => {
      if ((it.kind === "user" || it.kind === "assistant") && it.outside === "new") {
        lines.push(`- ${it.kind === "user" ? "the person" : "the editor"}: ${cleanLine(it.text, 1200)}`);
        this.update(i, { ...it, outside: "told" });
      }
    });
    return lines.length
      ? `<outside-the-chat>\nSaid in Edit with AI's screens since your last turn (you did not see it; the editor answered from its plan, not you):\n${lines.join("\n")}\n</outside-the-chat>\n\n`
      : "";
  }

  /**
   * The panel moved to another screen (the timeline, Text mode, Edit with AI). The
   * conversation goes with it: one conversation across the screens, so what was asked on
   * one is in the history on the others (the owner's rule). Each message still carries the
   * screen it was sent from (`ChatContext.screen`), so the assistant knows where the person is.
   */
  async useScreen(screen: ChatScreen): Promise<ChatState> {
    if (!this.loaded) await this.load();
    if (screen === this.screen) return this.state();
    if (screen !== "timeline" && screen !== "text" && screen !== "journey") throw new Error(`unknown screen: ${String(screen)}`);
    this.screen = screen;
    return this.switched();
  }

  /** The server closes: stops the turn and the agent process. */
  dispose(): void {
    this.stop();
    this.closeAcp();
  }

  stop(): void {
    for (const [, resolve] of this.pending) resolve(false);
    this.abort?.abort();
  }

  /** Another project was opened: its own conversation. */
  async reopen(): Promise<void> {
    this.stop();
    this.closeAcp();
    this.forgetFlow();
    await this.load();
    this.emit({ op: "state", state: await this.state() });
  }

  /**
   * AskUserQuestion: the questions show as a card in the panel and the turn waits for the
   * person's choice. The answers go back in the tool's input (question text → answer), as the
   * SDK expects; skipped, the agent reads "[No preference]" and goes on with its own choice.
   */
  private async askQuestions(input: Record<string, unknown>, signal: AbortSignal, toolSignal?: AbortSignal): Promise<PermissionResult> {
    const raw = Array.isArray(input.questions) ? (input.questions as Record<string, unknown>[]) : [];
    const questions: ChatQuestion[] = raw.map((q) => ({
      question: String(q.question ?? ""),
      header: typeof q.header === "string" ? q.header : undefined,
      multiSelect: q.multiSelect === true,
      options: (Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : []).map((o) => ({ label: String(o.label ?? ""), description: typeof o.description === "string" ? o.description : undefined })),
    }));
    const id = String(this.nextPermission++);
    const idx = this.push({ kind: "question", id, questions, status: "pending" });
    const answers = await new Promise<Record<string, string> | null>((resolve) => {
      this.questions.set(id, resolve);
      const onAbort = () => resolve(null);
      signal.addEventListener("abort", onAbort, { once: true });
      toolSignal?.addEventListener("abort", onAbort, { once: true });
    });
    this.questions.delete(id);
    if (signal.aborted) {
      this.update(idx, { kind: "question", id, questions, status: "skipped" });
      return { behavior: "deny", message: "The user stopped the turn.", interrupt: true } as PermissionResult;
    }
    const final = answers ?? Object.fromEntries(questions.map((q) => [q.question, "[No preference]"]));
    this.update(idx, { kind: "question", id, questions, status: answers ? "answered" : "skipped", answers: answers ?? undefined });
    void this.save().catch(() => {});
    return { behavior: "allow", updatedInput: { ...input, answers: final }, decisionClassification: "user_temporary" } as PermissionResult;
  }

  /** The user's choice in an AskUserQuestion card (null: skip, the agent decides). */
  answerQuestion(id: string, answers: Record<string, string> | null): void {
    const r = this.questions.get(id);
    if (!r) throw new Error(t("chatSrv.answered"));
    r(answers);
  }

  /** The user's answer to a permission request shown in the panel. */
  answer(id: string, allow: boolean): void {
    const r = this.pending.get(id);
    if (!r) throw new Error(t("chatSrv.answered"));
    r(allow);
  }

  private push(item: ChatItem): number {
    this.items.push(item);
    const index = this.items.length - 1;
    this.emit({ op: "set", index, item });
    return index;
  }
  private update(index: number, item: ChatItem): void {
    this.items[index] = item;
    this.emit({ op: "set", index, item });
  }
  private append(index: number, delta: string): void {
    const it = this.items[index] as { text: string };
    it.text += delta;
    this.emit({ op: "append", index, text: delta });
  }

  /**
   * An item another feature adds to the open conversation (a memory card: src/server/memory-tools.ts).
   * During a turn it sits among the turn's items; after it (the reflection pass, a button of the
   * interface) it goes under the last one.
   */
  note(item: ChatItem): void {
    if (!this.loaded) return;
    this.push(item);
    if (!this.abort) void this.save().catch(() => {});
  }

  /** Changes the last memory card of an item (undone, moved to the other memory). */
  markMemory(id: string, scope: "global" | "project", patch: { undone?: boolean; scope?: "global" | "project"; id?: string }): void {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if (it.kind !== "memory" || it.action === "applied" || it.action === "removed" || it.id !== id || it.scope !== scope) continue;
      this.update(i, { ...it, ...patch });
      if (!this.abort) void this.save().catch(() => {});
      return;
    }
  }

  private async callTool(name: string, input: unknown): Promise<ToolResult> {
    const def = this.tools[name];
    if (!def) return { isError: true, content: [{ type: "text", text: `ferramenta desconhecida: ${name}` }] };
    const parsed = z.object(def.shape).safeParse(input ?? {});
    if (!parsed.success) return { isError: true, content: [{ type: "text", text: t("chatSrv.badInput", { input: JSON.stringify(parsed.error.issues) }) }] };
    try {
      return await def.run(parsed.data as Record<string, unknown>);
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: validationMessage(e) }] };
    }
  }

  /**
   * The editor's tools over MCP (Streamable HTTP, stateless) for ACP agents:
   * POST /mcp/editor with the session's token.
   */
  async handleMcp(req: IncomingMessage & { body?: unknown }, res: ServerResponse): Promise<void> {
    if (req.headers.authorization !== `Bearer ${this.mcpToken}`) {
      res.statusCode = 401;
      res.end();
      return;
    }
    await this.serveMcp(req, res, false);
  }

  /**
   * The same tools for a program outside the editor (src/server/external-mcp.ts, which has already
   * checked its key): without the tools that only mean something inside the editor's own chat
   * (`EXTERNAL_HIDDEN`), with `get_editor_guide` (what the editor's own assistants are told, since an
   * outside program gets no system prompt from us) and the server's short instructions.
   */
  async handleExternalMcp(req: IncomingMessage & { body?: unknown }, res: ServerResponse): Promise<void> {
    await this.serveMcp(req, res, true);
  }

  /** Names of the tools an outside program is given (tests, the Settings line's count). */
  externalToolNames(): string[] {
    return [EXTERNAL_GUIDE_TOOL, ...Object.keys(this.tools).filter((n) => !EXTERNAL_HIDDEN.has(n))];
  }

  private async externalGuide(): Promise<string> {
    const memory = await this.host.readMemory();
    return `${EXTERNAL_GUIDE_INTRO}\n\n${systemPrompt(this.host, memory)}`;
  }

  private async serveMcp(req: IncomingMessage & { body?: unknown }, res: ServerResponse, external: boolean): Promise<void> {
    const server = new McpServer({ name: external ? "chriscut" : EDITOR_SERVER, version: "1.0.0" }, external ? { instructions: EXTERNAL_INSTRUCTIONS } : undefined);
    if (external)
      server.registerTool(EXTERNAL_GUIDE_TOOL, { description: EXTERNAL_GUIDE_DESCRIPTION, inputSchema: {} }, async () => ({ content: [{ type: "text" as const, text: await this.externalGuide() }] }));
    for (const [name, def] of Object.entries(this.tools)) {
      if (external && EXTERNAL_HIDDEN.has(name)) continue;
      server.registerTool(name, { description: def.description, inputSchema: def.shape }, async (args: Record<string, unknown>) => (await this.callTool(name, args)) as never);
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  private mcpServer() {
    return createSdkMcpServer({
      name: EDITOR_SERVER,
      version: "1.0.0",
      alwaysLoad: true,
      tools: Object.entries(this.tools).map(([name, def]) =>
        tool(name, def.description, def.shape, async (args) => (await this.callTool(name, args)) as never),
      ),
    });
  }

  private canUseTool(signal: AbortSignal): CanUseTool {
    return async (toolName, input, opts): Promise<PermissionResult> => {
      if (toolName === "AskUserQuestion") return this.askQuestions(input, signal, opts.signal);
      const mf = this.host.memoryFiles();
      const allowed = [this.host.dir(), ...this.host.extraDirs(), mf.global, mf.project];
      const ask = needsApproval(toolName, input, allowed, opts.blockedPath, this.host.safeFolders?.() ?? [], this.host.dir());
      if (!ask) return { behavior: "allow", updatedInput: input, decisionClassification: "config" } as PermissionResult;
      const id = String(this.nextPermission++);
      const idx = this.push({ kind: "permission", id, summary: ask, status: "pending" });
      const allow = await new Promise<boolean>((resolve) => {
        this.pending.set(id, resolve);
        const onAbort = () => resolve(false);
        signal.addEventListener("abort", onAbort, { once: true });
        opts.signal?.addEventListener("abort", onAbort, { once: true });
      });
      this.pending.delete(id);
      this.update(idx, { kind: "permission", id, summary: ask, status: allow ? "allowed" : "denied" });
      void this.save().catch(() => {});
      return allow
        ? ({ behavior: "allow", updatedInput: input, decisionClassification: "user_temporary" } as PermissionResult)
        : ({ behavior: "deny", message: "The user did not allow this action. Carry on without it or ask what they prefer.", decisionClassification: "user_reject" } as PermissionResult);
    };
  }

  /**
   * Sends a message and runs the agent to the end of its turn. `auto`: the message is an auto
   * edit request; the person sees their text with the options as tags, the model also gets the
   * `<auto-edit>` block (`hasText`: false when the text is only the card's default).
   */
  async send(
    userText: string,
    context?: ChatContext,
    files: string[] = [],
    auto?: { options: AutoEditOptions; hasText: boolean; shown?: string[] },
    check?: { clips: string[] },
    frameMarks: FrameMarksInput[] = [],
    journey?: JourneyMessage,
  ): Promise<void> {
    if (!this.loaded) await this.load();
    if (this.abort) throw new Error(t("chatSrv.busy"));
    const abort = (this.abort = new AbortController());
    const seq = ++this.turnSeq;
    this.host.turnStarted?.();
    this.emit({ op: "busy", busy: true });
    const guide = cleanGuide(context?.guide);
    const outside = this.outsideBlock();
    const firstItem = this.items.length;
    // A follow-up in the conversation an auto edit was asked in is feedback on that edit.
    const refinement = !auto && this.items.some((it) => it.kind === "user" && !!it.autoEdit);
    let changes: string[] = [];
    const range = marksOf(this.host.project(), context);
    const marked = frameMarks.length ? { frameMarks: frameMarks.map((f) => ({ file: f.file, ...(typeof f.time === "number" ? { time: f.time } : {}), count: f.marks.length })) } : {};
    this.push({
      kind: "user",
      text: userText,
      at: Date.now(),
      ...(files.length ? { files } : {}),
      ...(auto ? { autoEdit: auto.options } : {}),
      ...(check ? { speakerCheck: { clips: check.clips } } : {}),
      ...(guideIsEmpty(guide) ? {} : { guide }),
      ...marked,
      ...(range.in !== undefined || range.out !== undefined ? { range } : {}),
      ...(journey ? { journey: { plan: journey.plan, title: journey.title } } : {}),
    });
    this.cursor = typeof context?.time === "number" ? { time: context.time, savedAtSend: this.host.playhead() } : null;
    try {
      await this.host.animationsBefore?.().catch(() => {});
      const memory = await this.host.readMemory();
      const candidates = (await this.host.memoryCandidates?.().catch(() => [])) ?? [];
      // What the person changed by hand since the assistant's last turn (never in a conversation's first message).
      let since = "";
      if (this.afterTurn) {
        changes = this.host.autoEditUndoneSince?.(this.afterTurn.at)
          ? ['pressed "Undo auto edit": the whole automatic edit was discarded']
          : projectChanges(this.afterTurn.project, this.host.project());
        if (changes.length)
          since = `<since-last-turn>\nThe person changed these by hand since your last turn (in the interface, not through you):\n${changes.map((c) => `- ${c}`).join("\n")}\nWhat they changed your work TO is a preference; what they removed is something to avoid. Save what is lasting with remember (base skill, "Memories"), then answer the message.\n</since-last-turn>\n\n`;
      }
      // Pictures the person drew on: their clean originals are files of the message too, and the block says what each mark is.
      const noted = [...files, ...frameMarks.flatMap((f) => (f.original && !files.includes(f.original) ? [f.original] : []))];
      const marksBlock = frameMarks.length && this.host.frameMarks ? `${this.host.frameMarks(frameMarks)}\n\n` : "";
      const attachedNote =
        (noted.length ? `[Files the person attached to this message, in the project folder (read them with the file reading tool; images and PDFs too):\n${noted.map((f) => `- ${f}`).join("\n")}]\n\n` : "") + marksBlock;
      const handoff = this.handoffFrom !== undefined ? handoffText(this.items, this.handoffFrom, (id) => AGENTS[id as AgentId]?.name ?? id) : "";
      // Auto edit: the checkpoint is made before the assistant's first step; the block sits next to <editor>.
      const autoBlock =
        (auto && this.host.autoEdit ? await this.host.autoEdit(auto.options, { hasText: auto.hasText, text: auto.hasText ? userText : "", shown: auto.shown }) : "") +
        (check && this.host.speakerCheck ? await this.host.speakerCheck({ clips: check.clips }) : "") +
        // An Edit with AI build: its <journey-plan> block takes the place of <auto-edit>.
        (journey ? `${journey.block}\n\n` : "");
      // The specialist skills of this message's flow, once per conversation.
      const skills = await flowSkills(this.host, this.flowSent, { autoEdit: auto?.options ?? journey?.flow, journey: !!journey, guide, screen: context?.screen, project: this.host.project() });
      if (this.agent !== "claude") {
        const st = await this.ensureAcp();
        const seen = `${memory.global}\n${memory.project}`;
        const intro = st.fresh ? `[Instructions from the ChrisCut editor, for the whole conversation]\n${systemPrompt(this.host, memory, candidates)}\n\n` : "";
        // The instructions go once: memories that changed since are sent again.
        const memoriesNow =
          !st.fresh && this.memorySeen !== null && this.memorySeen !== seen
            ? `<memories-now>\n<global-memory>\n${memoryForPrompt(memory.global)}\n</global-memory>\n<project-memory>\n${memoryForPrompt(memory.project)}\n</project-memory>\n</memories-now>\n\n`
            : "";
        this.memorySeen = seen;
        // The same for the extensions' changing parts (the record of edits).
        const extNow = (this.host.extensions?.() ?? []).map((e) => e.now?.().trim()).filter((x): x is string => !!x).join("\n\n");
        const notesNow = !st.fresh && this.extNowSeen !== null && this.extNowSeen !== extNow && extNow ? `<editor-notes-now>\n${extNow}\n</editor-notes-now>\n\n` : "";
        this.extNowSeen = extNow;
        const stop = await runAcpTurn(this.acpHost(), st, intro + handoff + memoriesNow + notesNow + contextBlock(this.host, context) + outside + autoBlock + skills + since + attachedNote + userText, abort.signal);
        this.handoffFrom = undefined;
        if (stop === "max_tokens" || stop === "max_turn_requests") this.push({ kind: "error", text: t("chatSrv.maxTurns") });
        else if (stop === "refusal") this.push({ kind: "error", text: t("chatSrv.refused") });
        else if (stop === "cancelled" || abort.signal.aborted) this.push({ kind: "error", text: t("chatSrv.interrupted") });
        return;
      }
      const options: Options = {
        cwd: this.host.dir(),
        additionalDirectories: this.host.extraDirs(),
        model: this.model,
        effort: this.effort,
        resume: this.sessionId,
        abortController: abort,
        permissionMode: "default",
        canUseTool: this.canUseTool(abort.signal),
        mcpServers: { [EDITOR_SERVER]: this.mcpServer() },
        systemPrompt: { type: "preset", preset: "claude_code", append: systemPrompt(this.host, memory, candidates), snapshot: false },
        includePartialMessages: true,
        // The user's own Claude Code settings and skills (e.g. their video skills) are available; its auto-memory is not (ours is above).
        settingSources: ["user"],
        settings: { autoMemoryEnabled: false },
        // The way it has always been sent, and the only one an older Claude Code on the computer understands. Nothing secret is in it.
        settingsDelivery: "argv",
        pathToClaudeCodeExecutable: this.runtime.executable?.(),
        env: this.runtime.env?.(),
        stderr: (d) => (this.stderr = (this.stderr + d).slice(-4000)),
      };
      this.stderr = "";
      const run = this.runtime.query ?? ((p) => sdkQuery(p));
      const attached =
        (noted.length ? `[Files the person attached to this message, in the project folder (read them with the Read tool; images and PDFs too):\n${noted.map((f) => `- ${f}`).join("\n")}]\n\n` : "") + marksBlock;
      const q = run({ prompt: handoff + contextBlock(this.host, context) + outside + autoBlock + skills + since + attached + userText, options }, { callTool: (n, i) => this.callTool(n, i) });
      void this.readModels(q);
      await this.consume(q, abort.signal);
      this.handoffFrom = undefined;
    } catch (e) {
      if (abort.signal.aborted) this.push({ kind: "error", text: t("chatSrv.interrupted") });
      else this.push({ kind: "error", text: friendlyError(e, this.stderr) });
    } finally {
      for (const it of this.items) if (it.kind === "tool" && it.status === "running") it.status = abort.signal.aborted ? "error" : "ok";
      // What the assistant left: the next message is compared against it.
      this.afterTurn = { project: structuredClone(this.host.project()), at: Date.now() };
      const turn = this.items.slice(firstItem);
      // What it changed in the animations' files: one undo step each (before "busy" ends, so the step is there when the person looks).
      await this.host.animationsAfter?.(userText).catch(() => {});
      await this.save().catch(() => {});
      const end = await this.state().catch(() => null);
      // Free only now, in the same step that tells the pages: whoever asks the server and whoever looks at
      // the page get the same answer (a message sent while the two differed was lost).
      this.abort = null;
      if (end) this.emit({ op: "state", state: end });
      this.emit({ op: "busy", busy: false });
      const answer = ([...turn].reverse().find((it) => it.kind === "assistant" && it.text.trim()) as { text: string } | undefined)?.text ?? "";
      // The person already sent another message: that turn is the one to look at.
      if (seq === this.turnSeq) this.host.turnEnded?.({ ok: !abort.signal.aborted && !turn.some((it) => it.kind === "error"), agent: this.agent, text: userText, answer, changes, refinement });
    }
  }

  private stderr = "";
  /** Counts the turns: a turn that ends after a newer one began says nothing of its end to the host. */
  private turnSeq = 0;

  /** Turns the CLI's messages into chat items. */
  private async consume(stream: AsyncIterable<SDKMessage>, signal: AbortSignal): Promise<void> {
    const toolItems = new Map<string, number>();
    let block: { kind: "assistant" | "thinking"; index: number } | null = null;
    /** Messages whose text already arrived as stream events. */
    const streamed = new Set<string>();
    let currentMsg = "";
    for await (const m of stream) {
      if (signal.aborted) break;
      if (m.type === "system" && m.subtype === "init") {
        this.sessionId = m.session_id;
        continue;
      }
      if (m.type === "stream_event") {
        if (m.parent_tool_use_id) continue;
        const ev = m.event;
        if (ev.type === "message_start") currentMsg = ev.message.id;
        else if (ev.type === "content_block_start") {
          const t = ev.content_block.type;
          block = t === "text" ? { kind: "assistant", index: this.push({ kind: "assistant", text: "" }) } : t === "thinking" ? { kind: "thinking", index: this.push({ kind: "thinking", text: "" }) } : null;
          if (block) streamed.add(currentMsg);
        } else if (ev.type === "content_block_delta" && block) {
          if (ev.delta.type === "text_delta") this.append(block.index, ev.delta.text);
          else if (ev.delta.type === "thinking_delta") this.append(block.index, ev.delta.thinking);
        } else if (ev.type === "content_block_stop") block = null;
        continue;
      }
      if (m.type === "assistant") {
        if (m.parent_tool_use_id) continue;
        if (m.error === "authentication_failed" || m.error === "oauth_org_not_allowed") throw new Error("auth: " + m.error);
        for (const b of m.message.content) {
          if (b.type === "text" && !streamed.has(m.message.id) && b.text) this.push({ kind: "assistant", text: b.text });
          else if (b.type === "tool_use") toolItems.set(b.id, this.push({ kind: "tool", name: b.name, summary: describeCall(b.name, b.input), status: "running", ...fullCall(b.name, b.input) }));
        }
        continue;
      }
      if (m.type === "user") {
        if (m.parent_tool_use_id) continue;
        const content = m.message.content;
        if (!Array.isArray(content)) continue;
        for (const b of content) {
          if (typeof b !== "object" || b.type !== "tool_result") continue;
          const idx = toolItems.get(b.tool_use_id);
          if (idx === undefined) continue;
          const prev = this.items[idx] as Extract<ChatItem, { kind: "tool" }>;
          const parts = Array.isArray(b.content) ? b.content : [{ type: "text" as const, text: String(b.content ?? "") }];
          const img = parts.find((p) => p.type === "image");
          const txt = parts
            .filter((p): p is { type: "text"; text: string } => p.type === "text")
            .map((p) => p.text)
            .join("\n");
          this.update(idx, {
            ...prev,
            status: b.is_error ? "error" : "ok",
            // What a command wrote is worth a look when it went well too; the editor's tools answer with data for the model.
            detail: b.is_error ? txt.slice(0, 600) : prev.name === "Bash" && txt.trim() ? txt.trim().slice(0, 1500) : undefined,
            image: img && img.type === "image" && img.source.type === "base64" ? `data:${img.source.media_type};base64,${img.source.data}` : undefined,
          });
        }
        continue;
      }
      if (m.type === "result") {
        this.sessionId = m.session_id || this.sessionId;
        if (m.subtype !== "success") {
          const errs = "errors" in m && Array.isArray(m.errors) ? m.errors.join("\n") : "";
          if (m.subtype === "error_max_turns") this.push({ kind: "error", text: t("chatSrv.maxTurns2") });
          else if (!signal.aborted) this.push({ kind: "error", text: friendlyError(new Error(errs || m.subtype), this.stderr) });
        } else if (m.is_error && m.result) this.push({ kind: "error", text: friendlyError(new Error(m.result), this.stderr) });
      }
    }
  }
}

function short(s: unknown, n = 70): string {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}
/** The whole command, path or search of a built-in tool, for the opened step (`describeCall` shows one short line). */
function fullCall(name: string, input: unknown): { call?: string } {
  const i = (input ?? {}) as Record<string, unknown>;
  const s = name === "Bash" ? i.command : (i.file_path ?? i.pattern ?? i.url ?? i.query);
  return !name.startsWith("mcp__") && typeof s === "string" && s.trim() ? { call: s.trim().slice(0, 2000) } : {};
}
const base = (p: unknown) => String(p ?? "").split(/[\\/]/).pop();

export function describeCall(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const n = name.startsWith(`mcp__${EDITOR_SERVER}__`) ? name.slice(`mcp__${EDITOR_SERVER}__`.length) : name;
  switch (n) {
    case "get_project":
      return t("chatSrv.toolGet");
    case "patch_project": {
      const k = Array.isArray(i.ops) ? i.ops.length : 0;
      return t("chatSrv.toolPatch", { changes: tn("chatSrv.changes", k) });
    }
    case "update_project":
      return t("chatSrv.toolUpdate");
    case "get_script":
      return t("chatSrv.toolGetScript");
    case "cut_script_ranges":
      return t("chatSrv.toolCutScript", { ranges: tn("chatSrv.ranges", Array.isArray(i.ranges) ? i.ranges.length : 0) });
    case "cut_time_ranges":
      return t("chatSrv.toolCutTime", { ranges: tn("chatSrv.ranges", Array.isArray(i.ranges) ? i.ranges.length : 0) });
    case "restore_script_ranges":
      return t("chatSrv.toolRestoreScript", { ranges: tn("chatSrv.ranges", Array.isArray(i.ranges) ? i.ranges.length : 0) });
    case "correct_script_words":
      return t("chatSrv.toolCorrectScript", { words: tn("chatSrv.words", Array.isArray(i.corrections) ? i.corrections.length : 0) });
    case "screenshot":
      return typeof i.time === "number" ? t("chatSrv.toolShotTime", { time: i.time.toFixed(2) }) : i.phrase ? t("chatSrv.toolShotPhrase", { short: short(i.phrase, 40) }) : t("chatSrv.toolShotCursor");
    case "import_media":
      return t("chatSrv.toolImport", { files: tn("common.files", Array.isArray(i.paths) ? i.paths.length : 0) });
    case "add_hyperframes":
      return t("chatSrv.toolHf", { base: base(i.path) });
    case "hyperframes_status":
      return t("chatSrv.toolHfStatus");
    case "list_animation_libs":
      return t("chatSrv.toolLibs");
    case "add_animation_libs":
      return t("chatSrv.toolAddLibs", { libs: Array.isArray(i.libs) ? i.libs.map(String).join(", ") : "" });
    case "list_voices":
      return t("chatSrv.toolVoices");
    case "voice_sample":
      return t("chatSrv.toolVoiceSample", { voice: String(i.voice ?? "") });
    case "narrate":
      return t("chatSrv.toolNarrate", { text: String(i.text ?? "").replace(/\[[^\]]*\]\s*/g, "").slice(0, 60) });
    case "list_skills":
      return t("chatSrv.toolSkills");
    case "read_skill":
      return t("chatSrv.toolReadSkill", { name: short(i.file ? `${i.name} › ${i.file}` : i.name, 60) });
    case "list_recursos":
      return t("chatSrv.toolRecursos");
    case "search_music":
      return t("chatSrv.toolMusic", { q: i.q ? `: “${i.q}”` : "", mood: i.mood ? ` (${i.mood})` : "" });
    case "use_music":
      return t("chatSrv.toolUseMusic");
    case "use_recurso":
      return t("chatSrv.toolUseRecurso", { base: base(i.path) });
    case "transcribe_video":
      return t("chatSrv.toolTranscribe", { short: short(i.asset, 40) });
    case "read_transcript":
      return t("chatSrv.toolReadTranscript", { short: short(i.asset, 40) });
    case "apply_transcript_cuts":
      return t("chatSrv.toolInsert", { short: short(i.asset, 40) });
    case "render_video":
      return i.draft === false ? t("chatSrv.toolRenderFinal") : t("chatSrv.toolRenderDraft");
    case "Bash":
    case "PowerShell":
      return t("chatSrv.toolBash", { short: short(i.command) });
    case "Write":
      return t("chatSrv.toolWrite", { base: base(i.file_path) });
    case "Edit":
    case "MultiEdit":
      return t("chatSrv.toolEdit", { base: base(i.file_path) });
    case "Read":
      return t("chatSrv.toolRead", { base: base(i.file_path) });
    case "Glob":
    case "Grep":
      return t("chatSrv.toolSearch", { short: short(i.pattern, 40) });
    case "WebFetch":
      return t("chatSrv.toolFetch", { short: short(i.url, 60) });
    case "WebSearch":
      return t("chatSrv.toolWebSearch", { short: short(i.query, 50) });
    case "Skill":
      return t("chatSrv.toolSkill", { short: short(i.skill ?? i.command, 40) });
    case "Task":
    case "Agent":
      return t("chatSrv.toolTask", { short: short(i.description, 50) });
    case "TodoWrite":
      return t("chatSrv.toolTodo");
    default:
      return extensionLabel(n, i) ?? n;
  }
}

const loginHelp = (): string => t("chatSrv.notConnected");

export function friendlyError(e: unknown, stderr = ""): string {
  const base = (e as Error)?.message ?? String(e);
  // ACP agents put the real cause in the error's data ("Internal error" alone says nothing).
  const detail = errorDetail((e as { data?: unknown })?.data);
  const msg = detail && !base.includes(detail) ? `${base}: ${detail}` : base;
  const m = `${msg}\n${stderr}`;
  if (/model_not_found|model_not_in_accessible_catalog/i.test(m)) return t("chatSrv.modelNotFound");
  if (/auth|login|logged in|401|invalid api key|oauth/i.test(m)) return loginHelp();
  if (/rate.?limit|usage limit|429/i.test(m)) return t("chatSrv.rateLimit");
  if (/ENOENT|not found.*claude|spawn/i.test(m)) return t("chatSrv.startError", { message: msg });
  return msg.slice(0, 1000);
}

/** Readable text of an error's extra data: a string, its `message` (or `error.message`), else short JSON. */
function errorDetail(data: unknown): string {
  if (data == null) return "";
  if (typeof data === "string") return data.trim();
  if (typeof data === "object") {
    const o = data as { message?: unknown; error?: { message?: unknown } | string; details?: unknown };
    for (const v of [o.message, typeof o.error === "string" ? o.error : o.error?.message, o.details]) if (typeof v === "string" && v.trim()) return v.trim();
  }
  try {
    return JSON.stringify(data).slice(0, 300);
  } catch {
    return "";
  }
}
