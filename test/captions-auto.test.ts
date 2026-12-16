/**
 * "Words per line: Automatic" is the default look (S3.2, 6.3): "My style" and a
 * new project open on it (`wordsPerGroup` = WORDS_AUTO), so S3 shows Automatic.
 */
import { describe, expect, it } from "vitest";
import { applyCaptionPreset, builtinCaptionStyles, captionPreset, captionPresetMatches, defaultCaptionStyle, WORDS_AUTO } from "../src/core/captions.js";
import { newProject } from "../src/core/project-io.js";
import { parseProject } from "../src/schema/project.js";

describe("Words per line opens on Automatic", () => {
  it("'My style', the other built-ins and a new project use Automatic; a saved 'My style' keeps its own value", () => {
    expect(WORDS_AUTO).toBe(12);
    expect(defaultCaptionStyle(1080, 1920).wordsPerGroup).toBe(WORDS_AUTO);
    for (const b of builtinCaptionStyles()) expect(applyCaptionPreset(b.style, 1080, 1920).wordsPerGroup).toBe(WORDS_AUTO);
    expect(builtinCaptionStyles({ captionFont: "Arial" })[0].style.style.wordsPerGroup).toBe(WORDS_AUTO);
    for (const aspect of ["9:16", "16:9"] as const) {
      const fresh = parseProject(newProject("x", aspect)).subtitles.style;
      expect(fresh.wordsPerGroup).toBe(WORDS_AUTO);
      const [w, h] = aspect === "9:16" ? [1080, 1920] : [1920, 1080];
      expect(captionPresetMatches(fresh, builtinCaptionStyles()[0].style, w, h)).toBe(true);
    }
    // A look the person saved with 5 words is theirs: it stays 5.
    const own = captionPreset({ ...parseProject(newProject("x", "9:16")).subtitles.style, wordsPerGroup: 5 }, 1080, 1920);
    expect(applyCaptionPreset(builtinCaptionStyles({ myStyle: own })[0].style, 1080, 1920).wordsPerGroup).toBe(5);
    // A file that does not say keeps the schema's 5 (no format change).
    expect(parseProject({ format: { fps: 30 } }).subtitles.style.wordsPerGroup).toBe(5);
  });
});
