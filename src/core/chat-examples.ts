/**
 * The examples of the chat's start screen, chosen by what the project has (pure: no Node, it
 * runs in the browser). Each example has a condition; the screen shows the first few whose
 * condition holds, in the order of the list. The texts are in `src/i18n/messages/chat.ts`
 * (`web/src/ui/chat.ts` maps an id to its text).
 */
import type { AutoEditContext } from "./auto-edit.js";

export type ChatExampleId = "autoEdit" | "cutText" | "vertical" | "broll" | "findShot" | "music" | "lowerThird" | "captionLook" | "narration" | "check" | "whatsHere";

/** What the conditions look at. */
export interface ChatExampleContext {
  /** Clips on the timeline. */
  clips: number;
  /** A clip with speech (sound that is not background music). */
  speech: boolean;
  /** A video clip on the timeline. */
  videoClip: boolean;
  /** Video files of the project (on the timeline or only in the library). */
  videoFiles: number;
  /** The format is 16:9. */
  wide: boolean;
  /** A music clip on the timeline. */
  music: boolean;
  /** The project has captions. */
  captions: boolean;
  /** Narration can run here (a key is set). */
  narrationReady: boolean;
  /** Files in the library. */
  libraryFiles: number;
}

export const CHAT_EXAMPLES: readonly { id: ChatExampleId; when(c: ChatExampleContext): boolean }[] = [
  { id: "autoEdit", when: (c) => c.clips >= 1 },
  { id: "cutText", when: (c) => c.speech },
  { id: "vertical", when: (c) => c.wide && c.videoClip },
  { id: "broll", when: (c) => c.speech && c.videoFiles >= 2 },
  { id: "findShot", when: (c) => c.videoFiles >= 2 },
  // Background music goes under something: an empty timeline has nothing to put it under.
  { id: "music", when: (c) => c.clips >= 1 && !c.music },
  { id: "lowerThird", when: (c) => c.speech },
  { id: "captionLook", when: (c) => c.captions },
  { id: "narration", when: (c) => c.clips >= 1 && !c.speech && c.narrationReady },
  { id: "check", when: () => true },
  { id: "whatsHere", when: (c) => c.clips === 0 && c.libraryFiles >= 1 },
];

const NOTHING: ChatExampleContext = { clips: 0, speech: false, videoClip: false, videoFiles: 0, wide: false, music: false, captions: false, narrationReady: false, libraryFiles: 0 };

/** The examples to show: the first `max` whose condition holds, in the list's order. No project: only what needs nothing. */
export function chatExamples(ctx: ChatExampleContext | null, max = 4): ChatExampleId[] {
  const c = ctx ?? NOTHING;
  return CHAT_EXAMPLES.filter((e) => e.when(c))
    .slice(0, max)
    .map((e) => e.id);
}

/** The conditions' inputs from the timeline as auto edit sees it (`autoEditContext`) and a few facts of the project. */
export function chatExampleContext(ctx: AutoEditContext, o: { videoFiles: number; libraryFiles: number; captions: boolean; narrationReady: boolean }): ChatExampleContext {
  const { width, height } = ctx.format;
  return {
    clips: ctx.clips.length,
    speech: ctx.clips.some((c) => c.hasAudio && !c.music),
    videoClip: ctx.clips.some((c) => c.type === "video"),
    videoFiles: o.videoFiles,
    wide: Math.abs(width / Math.max(1, height) - 16 / 9) < 0.02,
    music: ctx.clips.some((c) => c.music),
    captions: o.captions,
    narrationReady: o.narrationReady,
    libraryFiles: o.libraryFiles,
  };
}
