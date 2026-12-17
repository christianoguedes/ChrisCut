import { describe, expect, it } from "vitest";
import { cleanGuide, guideBlock, guideHasNarration, guideTags, GUIDE_SECTIONS, toggleGuide, type GuidePicks } from "../src/core/anim-guide.js";
import { MESSAGES } from "../src/i18n/messages/index.js";

const mark = (picks: GuidePicks, ...list: [string, string][]): GuidePicks => list.reduce((p, [s, o]) => toggleGuide(p, s, o), picks);

describe("animation guide: the options", () => {
  it("every section, group and option has its label in the four languages, and ids do not repeat inside a section", () => {
    const keys = Object.keys(MESSAGES);
    for (const s of GUIDE_SECTIONS) {
      expect(keys).toContain(`animGuide.s.${s.id}`);
      const all = s.groups.flatMap((g) => g.options);
      expect(new Set(all).size).toBe(all.length);
      for (const g of s.groups) {
        if (g.id) expect(keys).toContain(`animGuide.g.${s.id}.${g.id}`);
        for (const o of g.options) expect(keys).toContain(`animGuide.o.${s.id}.${o}`);
      }
    }
    // No label left behind by an option that is gone.
    const known = new Set(GUIDE_SECTIONS.flatMap((s) => s.groups.flatMap((g) => g.options.map((o) => `animGuide.o.${s.id}.${o}`))));
    expect(keys.filter((k) => k.startsWith("animGuide.o.") && !known.has(k))).toEqual([]);
  });

  it("one choice replaces the other; several add up in the catalog's order; a second click unmarks", () => {
    let p = mark({}, ["what", "number"], ["what", "chart"]);
    expect(p.what).toEqual(["chart"]);
    p = mark(p, ["style", "cartoon"], ["style", "d3"]);
    expect(p.style).toEqual(["d3", "cartoon"]);
    p = mark(p, ["what", "chart"], ["style", "d3"]);
    expect(p).toEqual({ style: ["cartoon"] });
  });

  it("groups keep their own rule: one color, several moods; no characters clears who, and who clears it", () => {
    let p = mark({}, ["look", "dark"], ["look", "fun"], ["look", "calm"], ["look", "pastel"]);
    expect(p.look).toEqual(["pastel", "calm", "fun"]);
    p = mark({}, ["characters", "mascot"], ["characters", "robot"], ["characters", "two"]);
    expect(p.characters).toEqual(["mascot", "robot", "two"]);
    p = mark(p, ["characters", "none"]);
    expect(p.characters).toEqual(["none", "two"]);
    p = mark(p, ["characters", "animal"]);
    expect(p.characters).toEqual(["animal", "two"]);
  });

  it("the narration is off until marked; the tone lives only with it", () => {
    expect(guideHasNarration({})).toBe(false);
    // A tone alone does not stick.
    expect(mark({}, ["sound", "toneCalm"])).toEqual({});
    let p = mark({}, ["sound", "narration"], ["sound", "toneCalm"], ["sound", "toneSerious"], ["sound", "sfx"]);
    expect(p.sound).toEqual(["narration", "toneSerious", "sfx"]);
    expect(guideHasNarration(p)).toBe(true);
    p = mark(p, ["sound", "narration"]);
    expect(p.sound).toEqual(["sfx"]);
  });

  it("what arrives from outside is cleaned by the same rules", () => {
    expect(cleanGuide(null)).toEqual({});
    expect(cleanGuide({ what: ["chart", "number", "hack"], nope: ["x"], style: "d3", sound: ["toneCalm"], duration: [5, "s10"] })).toEqual({ what: ["number"], duration: ["s10"] });
    expect(guideTags({ style: ["d3"], what: ["number"] })).toEqual([
      ["what", "number"],
      ["style", "d3"],
    ]);
  });
});

describe("animation guide: what the model reads", () => {
  it("nothing marked: no block", () => {
    expect(guideBlock(undefined)).toBe("");
    expect(guideBlock({})).toBe("");
  });

  it("the marked options as hints, the narration off, and the script to approve first", () => {
    const b = guideBlock(mark({}, ["what", "number"], ["duration", "range"], ["where", "over"], ["style", "d3"], ["style", "cartoon"], ["characters", "mascot"], ["motion", "counter"], ["motion", "zoomIn"]));
    expect(b.startsWith("<animation-guide>\n")).toBe(true);
    expect(b.endsWith("</animation-guide>\n\n")).toBe(true);
    // Editable without the question, and no text written as fixed code.
    expect(b).toContain("Make it editable in the editor unless they say otherwise (do not ask which), and bind every text on screen to a variable.");
    expect(b).toContain("hints, not a form");
    expect(b).toContain("- What it is: a number or data point");
    expect(b).toContain("- Length: the marked range");
    expect(b).toContain("- Where it shows: over the video (transparent background)");
    expect(b).toContain("- Style: 3D; cartoon");
    expect(b).toContain("- Characters: a mascot");
    expect(b).toContain("- Motion: a number counting up; camera pushing in");
    expect(b).not.toContain("Text on screen");
    expect(b).toContain("- Narration: off (no voice-over; do not offer one)");
    expect(b).toContain("show a short script for approval");
    expect(b).toContain("Build right away only if the person asked for that");
  });

  it("narration on: the model writes the text when the message brings none, and speech waits for the person's OK", () => {
    const b = guideBlock(mark({}, ["sound", "narration"], ["sound", "toneCalm"], ["sound", "sfx"]));
    expect(b).toContain("- Narration: an ElevenLabs voice-over, calm tone (the narrate tool)");
    expect(b).toContain("If the message brings no narration text, write it yourself in the script");
    expect(b).toContain("only after the person approves the text");
    expect(b).toContain("name the voice you would use (and its tone and pace) and play its sample (the voice_sample tool, free)");
    expect(b).toContain("- Sound effects: yes");
    expect(b).not.toContain("Narration: off");
  });
});
