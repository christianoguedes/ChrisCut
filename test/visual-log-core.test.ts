/**
 * The visual log's pure part (src/core/visual-log.ts): scenes from shot
 * changes, the contact sheets' plan, the text for the model and the check of
 * what an assistant saves.
 */
import { describe, expect, it } from "vitest";
import {
  applySave,
  blankLog,
  CAPTION_MAX,
  cellLabel,
  FRAMES_PER_SCENE,
  isComplete,
  missingScenes,
  planScenes,
  planSheets,
  saidDuring,
  SCENE_MAX,
  SCENE_MIN,
  SCENES_CAP,
  scenesOfPage,
  sceneTable,
  SHEET_CELLS,
  sheetPages,
  SHEETS_PER_PAGE,
  VisualLogInvalid,
  visualLogForModel,
  type VisualLog,
} from "../src/core/visual-log.js";

const lens = (scenes: { start: number; end: number }[]) => scenes.map((s) => +(s.end - s.start).toFixed(3));

/** Scenes cover the file with no hole and no overlap, indexed from 0. */
function expectCovers(scenes: { index: number; start: number; end: number }[], duration: number): void {
  expect(scenes[0].start).toBe(0);
  expect(scenes[scenes.length - 1].end).toBeCloseTo(duration, 3);
  scenes.forEach((s, i) => {
    expect(s.index).toBe(i);
    expect(s.end).toBeGreaterThan(s.start);
    if (i) expect(s.start).toBe(scenes[i - 1].end);
  });
}

describe("planScenes", () => {
  it("makes one scene per shot", () => {
    const scenes = planScenes(10, [2, 4.5, 8]);
    expect(scenes).toEqual([
      { index: 0, start: 0, end: 2 },
      { index: 1, start: 2, end: 4.5 },
      { index: 2, start: 4.5, end: 8 },
      { index: 3, start: 8, end: 10 },
    ]);
  });

  it("merges cuts closer than the shortest scene, at the start, in a burst and at the end", () => {
    // 0.4: too close to the start. 5.3 and 5.6: a burst after 5. 9.7: too close to the end.
    const scenes = planScenes(10, [0.4, 5, 5.3, 5.6, 7, 9.7]);
    expect(scenes.map((s) => s.start)).toEqual([0, 5, 7]);
    expectCovers(scenes, 10);
    expect(Math.min(...lens(scenes))).toBeGreaterThanOrEqual(SCENE_MIN);
  });

  it("ignores cuts outside the file, repeated or not numbers, in any order", () => {
    expect(planScenes(6, [9, 3, -1, 3, Number.NaN, 0, 6]).map((s) => s.start)).toEqual([0, 3]);
  });

  it("splits a long shot in equal parts no longer than the longest scene", () => {
    const scenes = planScenes(60, [30]);
    expectCovers(scenes, 60);
    // Two 30 s shots, each in three parts of 10 s.
    expect(lens(scenes)).toEqual([10, 10, 10, 10, 10, 10]);
    expect(scenes.some((s) => s.start === 30)).toBe(true);
    const one = planScenes(25, []);
    expect(lens(one)).toEqual([8.333, 8.334, 8.333]);
    expect(Math.max(...lens(one))).toBeLessThanOrEqual(SCENE_MAX);
  });

  it("widens the scenes of a long file instead of dropping its end", () => {
    // Two hours without a cut: 600 scenes of 12 s would be over the cap.
    const long = planScenes(7200, []);
    expect(long.length).toBeLessThanOrEqual(SCENES_CAP);
    expect(long.length).toBeGreaterThan(SCENES_CAP * 0.8);
    expectCovers(long, 7200);
    // A cut every 2 s for an hour: 1800 shots.
    const cuts = Array.from({ length: 1799 }, (_, i) => (i + 1) * 2);
    const busy = planScenes(3600, cuts);
    expect(busy.length).toBeLessThanOrEqual(SCENES_CAP);
    expect(busy.length).toBeGreaterThan(SCENES_CAP / 2);
    expectCovers(busy, 3600);
    // Scene starts are still real cuts.
    for (const s of busy.slice(1)) expect(s.start % 2).toBe(0);
    // A small cap of the caller's.
    const capped = planScenes(100, [10, 20, 30, 40, 50, 60, 70, 80, 90], { maxScenes: 4 });
    expect(capped.length).toBeLessThanOrEqual(4);
    expectCovers(capped, 100);
  });

  it("gives an image one scene", () => {
    expect(planScenes(0, [])).toEqual([{ index: 0, start: 0, end: 0 }]);
    expect(planScenes(Number.NaN, [1])).toEqual([{ index: 0, start: 0, end: 0 }]);
  });
});

describe("planSheets", () => {
  it("puts one frame from the middle of each short scene on a 3×3 sheet", () => {
    const scenes = planScenes(10, [2, 4.5, 8]);
    const sheets = planSheets(scenes);
    expect(sheets).toHaveLength(1);
    expect(sheets[0]).toMatchObject({ index: 0, page: 1 });
    expect(sheets[0].cells).toEqual([
      { scene: 0, time: 1 },
      { scene: 1, time: 3.25 },
      { scene: 2, time: 6.25 },
      { scene: 3, time: 9 },
    ]);
    expect(cellLabel(sheets[0].cells[1])).toBe("#1 3.3s");
  });

  it("gives a long scene more frames, spread over it", () => {
    const sheets = planSheets([{ index: 0, start: 0, end: 12 }, { index: 1, start: 12, end: 20 }, { index: 2, start: 20, end: 23 }]);
    const cells = sheets.flatMap((s) => s.cells);
    expect(cells.filter((c) => c.scene === 0).map((c) => c.time)).toEqual([3, 9]);
    expect(cells.filter((c) => c.scene === 1).map((c) => c.time)).toEqual([14, 18]);
    expect(cells.filter((c) => c.scene === 2).map((c) => c.time)).toEqual([21.5]);
    // Never more than the limit, however long the scene.
    const wide = planSheets([{ index: 0, start: 0, end: 90 }]).flatMap((s) => s.cells);
    expect(wide).toHaveLength(FRAMES_PER_SCENE);
    expect(wide.map((c) => c.time)).toEqual([15, 45, 75]);
  });

  it("fills sheets of nine and pages of six sheets, keeping a scene's frames on one page", () => {
    // 40 scenes of 10 s: two frames each, 80 frames.
    const scenes = planScenes(400, Array.from({ length: 39 }, (_, i) => (i + 1) * 10));
    expect(scenes).toHaveLength(40);
    const sheets = planSheets(scenes);
    expect(sheets.flatMap((s) => s.cells)).toHaveLength(80);
    expect(sheets.every((s) => s.cells.length <= SHEET_CELLS)).toBe(true);
    expect(sheetPages(sheets)).toBe(2);
    expect(sheets.filter((s) => s.page === 1)).toHaveLength(SHEETS_PER_PAGE);
    expect(sheets.map((s) => s.index)).toEqual(sheets.map((_, i) => i));
    const first = scenesOfPage(sheets, 1);
    const second = scenesOfPage(sheets, 2);
    expect(first.filter((i) => second.includes(i))).toEqual([]);
    expect([...first, ...second]).toEqual(scenes.map((s) => s.index));
    // Three frames per scene: 18 scenes fill a page exactly; with 19 the last one starts page 2 whole.
    const three = Array.from({ length: 19 }, (_, i) => ({ index: i, start: i * 30, end: (i + 1) * 30 }));
    const s3 = planSheets(three);
    expect(scenesOfPage(s3, 1)).toHaveLength(18);
    expect(scenesOfPage(s3, 2)).toEqual([18]);
    // Two frames then three: a scene that would cross the page boundary moves to the next page.
    const mixed = [...Array.from({ length: 26 }, (_, i) => ({ index: i, start: i * 10, end: (i + 1) * 10 })), { index: 26, start: 260, end: 290 }];
    const sm = planSheets(mixed);
    expect(scenesOfPage(sm, 1)).toHaveLength(26);
    expect(sm.filter((s) => s.page === 1).flatMap((s) => s.cells)).toHaveLength(52);
    expect(scenesOfPage(sm, 2)).toEqual([26]);
  });

  it("shows an image as one frame and never asks for a frame past the end", () => {
    expect(planSheets(planScenes(0, []))).toEqual([{ index: 0, page: 1, cells: [{ scene: 0, time: 0 }] }]);
    const tiny = planSheets([{ index: 0, start: 0, end: 0.06 }]);
    expect(tiny[0].cells[0].time).toBeLessThanOrEqual(0.03);
    expect(tiny[0].cells[0].time).toBeGreaterThanOrEqual(0);
  });
});

const sample = (): VisualLog => ({
  version: 1,
  fingerprint: "abc",
  duration: 10,
  scenes: [
    { index: 0, start: 0, end: 2, caption: "Wide shot of a beach at sunrise.", tags: ["outdoor", "wide"] },
    { index: 1, start: 2, end: 4.5, caption: "A woman speaks to the camera, medium shot." },
    { index: 2, start: 4.5, end: 10, caption: 'Title card: "Chapter one".' },
  ],
  summary: "A short intro on a beach.",
  language: "en",
  by: "claude",
  at: "2026-12-16T10:00:00.000Z",
});

const words = {
  language: "en",
  words: [
    { text: "Good", start: 2.1, end: 2.3, type: "word" },
    { text: "morning", start: 2.3, end: 2.8, type: "word" },
    { text: "(waves)", start: 3, end: 3.4, type: "event" },
    { text: "everyone", start: 3.5, end: 4.2, type: "word" },
    { text: "welcome", start: 4.4, end: 4.8, type: "word" },
  ],
};

describe("visualLogForModel", () => {
  it("writes a header, the summary and one line per scene, with what is said during it", () => {
    const text = visualLogForModel(sample(), { asset: "a1", name: "beach.mp4", transcript: words });
    const lines = text.split("\n");
    expect(lines[0]).toBe('Visual log of asset "a1" (beach.mp4): 10.0 s, 3 scenes, written in en (described by claude, 2026-12-16). It says what is SEEN, not what is said.');
    expect(text).toContain("Summary: A short intro on a beach.");
    expect(lines).toContain("0: 0.0–2.0: Wide shot of a beach at sunrise. [outdoor, wide]");
    // "welcome" (4.4–4.8, middle 4.6) belongs to the next scene; the sound event is not speech.
    expect(lines).toContain('1: 2.0–4.5: A woman speaks to the camera, medium shot. — said: "Good morning everyone"');
    expect(lines).toContain('2: 4.5–10.0: Title card: "Chapter one". — said: "welcome"');
    expect(text).not.toContain("Not finished");
    // Without a transcript: no speech, and the header of the list does not promise it.
    const plain = visualLogForModel(sample());
    expect(plain).not.toContain("said:");
    expect(plain.split("\n")[0]).toMatch(/^Visual log: 10\.0 s, 3 scenes/);
  });

  it("says what is missing in a log that is not finished, and that an image is one", () => {
    const log = sample();
    log.scenes[1].caption = "";
    log.summary = "";
    const text = visualLogForModel(log);
    expect(text).toContain("1: 2.0–4.5: (not described yet)");
    expect(text).toContain("Not finished: 1 scene without a description and no summary.");
    expect(text).not.toContain("Summary:");
    const img = visualLogForModel({ ...sample(), duration: 0, scenes: [{ index: 0, start: 0, end: 0, caption: "A logo on white." }] });
    expect(img.split("\n")[0]).toContain("an image, 1 scene,");
  });

  it("fits a size: the speech goes first, then the last scenes, and it says so", () => {
    const log = sample();
    log.scenes = Array.from({ length: 120 }, (_, i) => ({ index: i, start: i * 5, end: (i + 1) * 5, caption: `Scene number ${i} shows a person walking in a park.` }));
    log.duration = 600;
    const talk = { words: log.scenes.flatMap((s) => [{ text: `word${s.index}`, start: s.start + 1, end: s.start + 2, type: "word" }]) };
    const full = visualLogForModel(log, { transcript: talk });
    expect(full).toContain('said: "word119"');
    const noSpeech = visualLogForModel(log, { transcript: talk, maxChars: full.length - 1 });
    expect(noSpeech).not.toContain("said:");
    expect(noSpeech).toContain("119: 595.0–600.0:");
    const cut = visualLogForModel(log, { transcript: talk, maxChars: 2000 });
    expect(cut.length).toBeLessThanOrEqual(2000);
    expect(cut).toContain("0: 0.0–5.0:");
    expect(cut).not.toContain("119: 595.0–600.0:");
    expect(cut).toMatch(/\(… \d+ more scenes not shown: read this asset alone to see them all\.\)/);
    // One more scene would not fit.
    const shown = cut.split("\n").filter((l) => /^\d+: /.test(l)).length;
    expect(shown).toBeGreaterThan(10);
    expect(shown + Number(/… (\d+) more/.exec(cut)![1])).toBe(120);
  });
});

describe("saidDuring and sceneTable", () => {
  it("lists the scenes to describe with what is said in each", () => {
    const scenes = planScenes(10, [2, 4.5]);
    expect(sceneTable(scenes, words).split("\n")).toEqual(["0: 0.0–2.0 s", '1: 2.0–4.5 s — said: "Good morning everyone"', '2: 4.5–10.0 s — said: "welcome"']);
    expect(sceneTable(scenes)).toBe("0: 0.0–2.0 s\n1: 2.0–4.5 s\n2: 4.5–10.0 s");
  });

  it("shortens long speech in the middle", () => {
    const long = { words: Array.from({ length: 80 }, (_, i) => ({ text: `w${i}`, start: i * 0.1, end: i * 0.1 + 0.05 })) };
    const said = saidDuring(long, 0, 100, 60);
    expect(said.length).toBeLessThanOrEqual(62);
    expect(said.startsWith("w0 w1")).toBe(true);
    expect(said.endsWith("w79")).toBe(true);
    expect(said).toContain(" … ");
    expect(saidDuring(null, 0, 1)).toBe("");
  });
});

describe("applySave", () => {
  const meta = { by: "gemini", at: "2026-12-17T08:00:00.000Z" };
  const blank = () => blankLog("abc", 10, planScenes(10, [2, 4.5]), "claude", "2026-12-16T10:00:00.000Z");

  it("merges pages: a later save keeps the earlier scenes and the log is complete with the summary", () => {
    let log = blank();
    expect(isComplete(log)).toBe(false);
    expect(missingScenes(log)).toEqual([0, 1, 2]);
    let r = applySave(log, { scenes: [{ index: 0, caption: "  A beach.  ", tags: ["outdoor", "outdoor", " wide "] }, { index: 1, caption: "A woman." }] }, meta);
    expect(r).toMatchObject({ saved: 2, missing: [2] });
    expect(r.log.scenes[0]).toEqual({ index: 0, start: 0, end: 2, caption: "A beach.", tags: ["outdoor", "wide"] });
    expect(r.log).toMatchObject({ by: "gemini", at: meta.at, summary: "" });
    // The input log is not changed.
    expect(log.scenes[0].caption).toBe("");
    log = r.log;
    r = applySave(log, { scenes: [{ index: 2, caption: "A title." }, { index: 0, caption: "A beach at dawn." }] }, meta);
    expect(r.missing).toEqual([]);
    expect(r.log.scenes.map((s) => s.caption)).toEqual(["A beach at dawn.", "A woman.", "A title."]);
    // Saved again without tags: the old tags go.
    expect(r.log.scenes[0].tags).toBeUndefined();
    expect(isComplete(r.log)).toBe(false);
    r = applySave(r.log, { summary: "An intro.", language: "en" }, meta);
    expect(r.saved).toBe(0);
    expect(isComplete(r.log)).toBe(true);
    expect(r.log).toMatchObject({ summary: "An intro.", language: "en" });
  });

  it("refuses scenes that do not exist, repeated scenes, empty or long captions and an empty save", () => {
    const log = blank();
    const issues = (input: unknown): string[] => {
      try {
        applySave(log, input, meta);
      } catch (e) {
        expect(e).toBeInstanceOf(VisualLogInvalid);
        return (e as VisualLogInvalid).issues;
      }
      throw new Error("accepted");
    };
    expect(issues({ scenes: [{ index: 3, caption: "x" }, { index: 0, caption: "y" }] })).toEqual(["scene 3 does not exist (the scenes are 0–2)"]);
    expect(issues({ scenes: [{ index: 1, caption: "x" }, { index: 1, caption: "y" }] })).toEqual(["scene 1 appears twice"]);
    expect(issues({ scenes: [{ index: 0, caption: "   " }] })[0]).toBe("scenes.0.caption: empty caption");
    expect(issues({ scenes: [{ index: 0, caption: "x".repeat(CAPTION_MAX + 1) }] })[0]).toContain(`caption longer than ${CAPTION_MAX} characters`);
    expect(issues({ scenes: [{ index: 0.5, caption: "x" }] })[0]).toContain("whole number");
    expect(issues({ scenes: [{ index: -1, caption: "x" }] })[0]).toMatch(/^scenes\.0\.index/);
    expect(issues({ scenes: [{ index: 0 }] })[0]).toMatch(/^scenes\.0\.caption/);
    expect(issues({ scenes: "all of them" })[0]).toMatch(/^scenes/);
    expect(issues({ summary: "" })[0]).toBe("summary: empty summary");
    expect(issues({})).toEqual(["nothing to save: give scenes ([{ index, caption }]) and/or summary"]);
    expect(issues({ scenes: [] })).toEqual(["nothing to save: give scenes ([{ index, caption }]) and/or summary"]);
    // Nothing was written by any refusal.
    expect(missingScenes(log)).toEqual([0, 1, 2]);
  });
});
