/**
 * The capability catalog (src/core/capabilities.ts) as it is on THIS machine,
 * for the assistant: a section of every prompt ("What this editor can do
 * here") and the `get_capabilities` tool, which gives the same as JSON when
 * asked (the state changes while a conversation goes on: a key added, a model
 * downloaded).
 *
 * What is checked: ElevenLabs keys, the local Whisper model and its program,
 * deep-filter, the MODNet model, the auto reframe model, Remotion, the desktop
 * app. What this module cannot know is asked through optional lookups
 * (`footageModel`, `claude`): absent or undefined counts as available, so a
 * feature that is not wired yet is never reported as missing.
 *
 * Like the rest of the prompt, an engine that is not enabled stays invisible
 * (Remotion), and so does a capability whose tools are not registered.
 */
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { capabilitiesSection, capabilityStates, type CapabilityState, type RequirementState } from "../core/capabilities.js";
import { modnetPath } from "../core/cutout.js";
import { deepFilterPath } from "../core/voice.js";
import { t } from "../i18n/index.js";
import { z } from "zod";
import { EDITOR_SERVER } from "./chat.js";
import { textResult, type ChatExtension } from "./chat-extensions.js";
import { whisperPath } from "./whisper.js";

/** How the model calls a tool of the `editor` server. */
const TOOL_PREFIX = `mcp__${EDITOR_SERVER}__`;

export interface CapabilitiesHost {
  /** ElevenLabs keys are set up (Settings › Transcription). */
  elevenLabs(): boolean;
  /** The local Whisper model is downloaded. */
  whisperModel(): boolean;
  /** The auto reframe model is downloaded. */
  reframeModel(): boolean;
  /** Remotion is installed (the engine is enabled for the assistants). */
  remotion(): boolean;
  /** Running inside the desktop app (not a browser). */
  desktop(): boolean;
  /** The face model ("Who speaks") is downloaded; absent: not asked (taken as available). */
  faceModel?(): boolean | undefined;
  /** The footage search model is downloaded; absent: not asked (taken as available). */
  footageModel?(): boolean | undefined;
  /** The speech meaning model is downloaded (meaning-model.ts). */
  meaningModel?(): boolean | undefined;
  /** The model that reads the text on screen is downloaded (screen-text-model.ts). */
  screenTextModel?(): boolean | undefined;
  /** Claude Code is signed in; absent or undefined: not known (taken as available). */
  claude?(): boolean | undefined;
  /** A Google account is connected for Drive; absent or undefined: not known (taken as available). */
  googleDrive?(): boolean | undefined;
  /** Names of the tools the ChatExtensions registered (a capability whose tools are missing is not told). */
  extensionTools(): Iterable<string>;
}

/** Is the program there? A path is looked at; a bare name is searched in the PATH. */
function programExists(p: string): boolean {
  if (path.isAbsolute(p) || p.includes(path.sep)) return existsSync(p);
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    try {
      if (statSync(path.join(dir, p)).isFile()) return true;
    } catch {
      /* not here */
    }
  }
  return false;
}

/** What this machine has, right now. */
export function requirementState(h: CapabilitiesHost): RequirementState {
  const state: RequirementState = {
    elevenlabs: h.elevenLabs(),
    whisperModel: h.whisperModel(),
    whisperBinary: !!whisperPath(),
    deepFilter: programExists(deepFilterPath()),
    modnet: existsSync(modnetPath()),
    reframeModel: h.reframeModel(),
    remotion: h.remotion(),
    desktop: h.desktop(),
  };
  const face = h.faceModel?.();
  if (face !== undefined) state.faceModel = face;
  const footage = h.footageModel?.();
  if (footage !== undefined) state.footageModel = footage;
  const meaning = h.meaningModel?.();
  if (meaning !== undefined) state.meaningModel = meaning;
  const screen = h.screenTextModel?.();
  if (screen !== undefined) state.screenTextModel = screen;
  const claude = h.claude?.();
  if (claude !== undefined) state.claude = claude;
  const drive = h.googleDrive?.();
  if (drive !== undefined) state.googleDrive = drive;
  return state;
}

/** The capabilities visible on this machine, with their state. */
export function capabilitiesNow(h: CapabilitiesHost): CapabilityState[] {
  const tools = new Set(h.extensionTools());
  return capabilityStates(requirementState(h), { engines: { remotion: h.remotion() }, hasTool: (name) => tools.has(name) });
}

export function capabilitiesExtension(h: CapabilitiesHost): ChatExtension {
  return {
    tools: {
      get_capabilities: {
        description:
          "Everything this editor can do on this computer right now, as JSON: for each capability its id, what it is for, how to use it (tools, project fields, the manual sections and the skill to read), whether it is ready, and for each way of having it what is missing and what it costs. The same list is in your instructions («What this editor can do here») as it was when the message was sent: call this when the state may have changed (the person added a key, downloaded a model, installed an engine), or to check one capability before promising it. ids limits the answer to those capabilities (the ids in brackets in the instructions).",
        shape: { ids: z.array(z.string().min(1)).optional() },
        run: async (i) => {
          const all = capabilitiesNow(h);
          const ids = i.ids as string[] | undefined;
          if (!ids?.length) return textResult({ capabilities: all });
          const unknown = ids.filter((id) => !all.some((c) => c.id === id));
          return textResult({ capabilities: all.filter((c) => ids.includes(c.id)), ...(unknown.length ? { unknown, known: all.map((c) => c.id) } : {}) });
        },
      },
    },
    label: () => t("cap.toolGet"),
    prompt: () => capabilitiesSection(capabilitiesNow(h), TOOL_PREFIX),
  };
}
