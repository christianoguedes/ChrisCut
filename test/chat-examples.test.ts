/** The examples of the chat's start screen follow what the project has (src/core/chat-examples.ts, pure). */
import { describe, expect, it } from "vitest";
import { autoEditContext } from "../src/core/auto-edit.js";
import { CHAT_EXAMPLES, chatExampleContext, chatExamples, type ChatExampleContext } from "../src/core/chat-examples.js";
import { t } from "../src/i18n/index.js";
import { parseProject } from "../src/schema/project.js";
import type { SourceInfo } from "../src/core/timeline.js";

const nothing: ChatExampleContext = { clips: 0, speech: false, videoClip: false, videoFiles: 0, wide: false, music: false, captions: false, narrationReady: false, libraryFiles: 0 };
const when = (id: string, c: Partial<ChatExampleContext>) => CHAT_EXAMPLES.find((e) => e.id === id)!.when({ ...nothing, ...c });

describe("chat examples", () => {
  it("an empty project shows only what needs no media", () => {
    expect(chatExamples(null)).toEqual(["check"]);
    expect(chatExamples(nothing)).toEqual(["check"]);
    // Files in the library, nothing on the timeline yet.
    expect(chatExamples({ ...nothing, libraryFiles: 3, videoFiles: 1 })).toEqual(["check", "whatsHere"]);
  });

  it("each condition", () => {
    expect(when("autoEdit", { clips: 1 })).toBe(true);
    expect(when("autoEdit", {})).toBe(false);
    expect(when("cutText", { speech: true })).toBe(true);
    expect(when("vertical", { wide: true, videoClip: true })).toBe(true);
    expect(when("vertical", { wide: false, videoClip: true })).toBe(false);
    expect(when("vertical", { wide: true })).toBe(false);
    expect(when("broll", { speech: true, videoFiles: 2 })).toBe(true);
    expect(when("broll", { speech: true, videoFiles: 1 })).toBe(false);
    expect(when("findShot", { videoFiles: 2 })).toBe(true);
    expect(when("music", { clips: 2 })).toBe(true);
    expect(when("music", { clips: 2, music: true })).toBe(false);
    expect(when("lowerThird", { speech: true })).toBe(true);
    expect(when("captionLook", { captions: true })).toBe(true);
    expect(when("narration", { clips: 1, narrationReady: true })).toBe(true);
    expect(when("narration", { clips: 1, narrationReady: false })).toBe(false);
    expect(when("narration", { clips: 1, speech: true, narrationReady: true })).toBe(false);
    expect(when("check", {})).toBe(true);
    expect(when("whatsHere", { libraryFiles: 1 })).toBe(true);
    expect(when("whatsHere", { libraryFiles: 1, clips: 1 })).toBe(false);
  });

  it("never more than four, in the list's order", () => {
    const full: ChatExampleContext = { clips: 5, speech: true, videoClip: true, videoFiles: 3, wide: true, music: false, captions: true, narrationReady: true, libraryFiles: 6 };
    expect(chatExamples(full)).toEqual(["autoEdit", "cutText", "vertical", "broll"]);
    // A vertical talking video that has music already.
    expect(chatExamples({ ...full, wide: false, videoFiles: 1, music: true })).toEqual(["autoEdit", "cutText", "lowerThird", "captionLook"]);
    // Without the limit: every example whose condition holds (narration needs silence; "what is here" an empty timeline).
    expect(chatExamples(full, 20)).toEqual(["autoEdit", "cutText", "vertical", "broll", "findShot", "music", "lowerThird", "captionLook", "check"]);
  });

  it("the conditions' inputs come from the timeline as auto edit sees it", () => {
    const src = (kind: SourceInfo["kind"], hasAudio: boolean): SourceInfo => ({ kind, duration: 10, width: 1920, height: 1080, hasAudio });
    const p = parseProject({
      name: "t",
      format: { aspect: "16:9" },
      assets: [
        { id: "talk", type: "video", path: "media/talk.mp4" },
        { id: "sky", type: "video", path: "media/sky.mp4" },
        { id: "song", type: "audio", path: "../Resources/Music/song.mp3" },
      ],
      tracks: [{ id: "v1" }, { id: "a1" }],
      clips: [
        { id: "c1", asset: "talk", track: "v1", start: 0, in: 0, out: 5 },
        { id: "m1", asset: "song", track: "a1", start: 0, in: 0, out: 5 },
      ],
    });
    const ctx = autoEditContext(p, { talk: src("video", true), sky: src("video", false), song: src("audio", true) }, { transcribed: [], visualLogs: null }, { width: 1920, height: 1080 });
    expect(chatExampleContext(ctx, { videoFiles: 2, libraryFiles: 3, captions: false, narrationReady: false })).toEqual({ clips: 2, speech: true, videoClip: true, videoFiles: 2, wide: true, music: true, captions: false, narrationReady: false, libraryFiles: 3 });
  });

  it("every example has its text in the interface", () => {
    for (const key of ["chat.ex.autoEdit", "chat.ex.cutText", "chat.ex.vertical", "chat.ex.broll", "chat.ex.findShot", "chat.ex.music", "chat.ex.narration", "chat.ex.whatsHere", "chat.example1", "chat.example2", "chat.example4"]) expect(t(key as never), key).not.toBe(key);
  });
});
