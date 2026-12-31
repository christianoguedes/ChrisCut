/**
 * Editing through the script (src/core/script.ts): the text of the edit built
 * from the project and the transcripts, and text edits turned into clip edits.
 */
import { describe, expect, it } from "vitest";
import { FREEZE_SECONDS, freezeFrame, lengthOf, splitClip, trimEnd } from "../src/core/edit.js";
import { syncLinked } from "../src/core/edit.js";
import {
  buildScript, captionsFromScript, copyTokens, correctCaptions, correctWords, cutReport, deleteTokens, moveBlock, noteWordTexts, moveTokens, pasteSegments, reflowCaptions, restoreTokens, searchScript, setCaptionBreak, suggestedCuts, tokenAt,
  type ScriptDoc, type ScriptSources,
} from "../src/core/script.js";
import { cutSource, moveStretch } from "../src/core/script.js";
import { applyCaptionTranslation, spreadWords } from "../src/core/caption-translate.js";
import type { SourceInfo } from "../src/core/timeline.js";
import type { Transcript } from "../src/core/transcript.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { fakeEnvelope } from "./helpers.js";

const TEXTS = ["Olá", "pessoal", "hoje", "vamos", "falar", "de", "edição", "é", "muito", "fácil"];
/** 0.4 s words every 0.5 s from 0.5 s, with a 2 s silence after "falar". */
function transcript(assetId: string, texts = TEXTS): Transcript {
  return {
    assetId,
    language: "pt",
    duration: 10,
    model: "test",
    createdAt: "2026-01-01",
    words: texts.map((text, i) => {
      const start = 0.5 + i * 0.5 + (i >= 5 ? 2 : 0);
      return { id: i, text, start, end: start + 0.4, type: "word" as const };
    }),
  };
}

const sources = new Map<string, SourceInfo>([
  ["fala", { kind: "video", duration: 10, width: 1080, height: 1920, hasAudio: true }],
  ["outra", { kind: "video", duration: 10, width: 1080, height: 1920, hasAudio: true }],
  ["musica", { kind: "audio", duration: 30, width: 0, height: 0, hasAudio: true }],
]);
const scripts: ScriptSources = new Map([
  ["fala", { transcript: transcript("fala"), analysis: null }],
  ["outra", { transcript: transcript("outra", ["um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez"]), analysis: null }],
]);

const base = (): Project =>
  parseProject({
    format: { fps: 30 },
    assets: [
      { id: "fala", type: "video", path: "fala.mp4" },
      { id: "outra", type: "video", path: "outra.mp4" },
      { id: "musica", type: "audio", path: "m.mp3" },
    ],
    tracks: [{ id: "v1" }, { id: "a1" }, { id: "g" }],
    clips: [
      { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10, transcript: "t1" },
      { id: "m", asset: "musica", track: "a1", start: 0, in: 0, out: 12 },
      { id: "logo", asset: "musica", track: "g", start: 8, in: 0, out: 1 },
    ],
  });

const words = (d: ScriptDoc) => d.tokens.filter((k) => k.kind !== "pause" && !k.cut).map((k) => k.text);
const cut = (d: ScriptDoc) => d.tokens.filter((k) => k.cut && k.kind !== "pause").map((k) => k.text);
const keysOf = (d: ScriptDoc, ...texts: string[]) => texts.map((tx) => d.tokens.find((k) => k.text === tx && !k.cut)!.key);
const total = (p: Project, track = "v1") =>
  p.clips.filter((c) => c.track === track).reduce((s, c) => s + lengthOf(c, sources, p.assets), 0);

describe("the script of the edit", () => {
  it("lists the words in timeline order with their times, and long silences as pauses", () => {
    const d = buildScript(base(), sources, scripts);
    expect(words(d)).toEqual(TEXTS);
    expect(d.blocks).toHaveLength(1);
    const pause = d.tokens.find((k) => k.kind === "pause")!;
    expect(pause.text).toBe("2.1 s");
    expect(pause.srcStart).toBeCloseTo(2.9);
    expect(d.tokens.find((k) => k.text === "de")!.start).toBeCloseTo(5);
    expect(tokenAt(d, 5.1)!.text).toBe("de");
    expect(tokenAt(d, 3.5)!.kind).toBe("pause");
    // Music has no transcript: it is listed to transcribe, nothing else.
    expect(d.untranscribed).toEqual(["musica"]);
  });

  it("deleting words cuts them out and closes the gap on every track; they show struck through", () => {
    const p0 = base();
    const d = buildScript(p0, sources, scripts);
    const p = deleteTokens(p0, sources, d, keysOf(d, "hoje", "vamos"));
    // "hoje vamos" spans 1.5–2.4 s; with the air kept around the neighbours about one second goes.
    const removed = total(p0) - total(p);
    expect(removed).toBeGreaterThan(0.8);
    expect(removed).toBeLessThan(1.1);
    expect(p.clips.filter((c) => c.asset === "fala")).toHaveLength(2);
    // The clip on another track that started later moved left by the same amount; the music (started before) did not.
    expect(p.clips.find((c) => c.id === "logo")!.start).toBeCloseTo(8 - removed, 5);
    expect(p.clips.find((c) => c.id === "m")!.start).toBe(0);
    const d2 = buildScript(p, sources, scripts);
    expect(words(d2)).toEqual(TEXTS.filter((w) => w !== "hoje" && w !== "vamos"));
    expect(cut(d2)).toEqual(["hoje", "vamos"]);
    // Nothing else is touched.
    expect(base()).toEqual(p0);
  });

  it("restoring the struck words puts them back where they were", () => {
    const p0 = base();
    const d = buildScript(p0, sources, scripts);
    const p = deleteTokens(p0, sources, d, keysOf(d, "hoje", "vamos"));
    const d2 = buildScript(p, sources, scripts);
    const back = restoreTokens(p, sources, d2, d2.tokens.filter((k) => k.cut).map((k) => k.key), scripts);
    expect(total(back)).toBeCloseTo(total(p0), 1);
    expect(words(buildScript(back, sources, scripts))).toEqual(TEXTS);
    expect(cut(buildScript(back, sources, scripts))).toEqual([]);
    expect(back.clips.find((c) => c.id === "logo")!.start).toBeCloseTo(8, 1);
    // The two pieces became one clip again, as before the cut.
    expect(back.clips.filter((c) => c.asset === "fala").map((c) => [c.id, c.in, c.out])).toEqual([["c1", 0, 10]]);
  });

  it("a cut that reaches the end of a file that does not end on a frame leaves no sliver of a clip", () => {
    // The file is 10.0015 s long: its end is 1.5 ms after a frame of the project.
    const odd = new Map(sources).set("fala", { ...sources.get("fala")!, duration: 10.0015 });
    const p0 = base();
    p0.clips[0].out = 10.0015;
    const p = cutSource(p0, odd, "c1", 8, 10.0015);
    expect(p.clips.filter((c) => c.asset === "fala").map((c) => [c.id, c.in, c.out])).toEqual([["c1", 0, 8]]);
    // The same at a clip's start: under a frame of it is never left before the cut.
    const q = cutSource(p0, odd, "c1", 0.01, 2);
    expect(q.clips.filter((c) => c.asset === "fala").map((c) => [c.id, c.start, c.in])).toEqual([["c1", 0, 2]]);
  });

  it("deleting a pause removes the silence but keeps a little air", () => {
    const p0 = base();
    const d = buildScript(p0, sources, scripts);
    const pause = d.tokens.find((k) => k.kind === "pause")!;
    const p = deleteTokens(p0, sources, d, [pause.key]);
    const removed = total(p0) - total(p);
    expect(removed).toBeGreaterThan(2.1 - 2 * 0.12 - 0.05);
    expect(removed).toBeLessThan(2.1);
    expect(words(buildScript(p, sources, scripts))).toEqual(TEXTS);
  });

  it("edits made on the timeline show in the text: a trim strikes the words it leaves out", () => {
    const p = trimEnd(base(), sources, "c1", 4);
    const d = buildScript(p, sources, scripts);
    expect(words(d)).toEqual(["Olá", "pessoal", "hoje", "vamos", "falar"]);
    expect(cut(d)).toEqual(["de", "edição", "é", "muito", "fácil"]);
    // A split and a deleted middle: the words of the middle are struck between the two pieces.
    const s1 = splitClip(base(), sources, "c1", 1.4);
    const s2 = splitClip(s1.project, sources, s1.newId!, 2.5);
    const gone = { ...s2.project, clips: s2.project.clips.filter((c) => c.id !== s1.newId) };
    const d2 = buildScript(gone, sources, scripts);
    expect(cut(d2)).toEqual(["hoje", "vamos"]);
    expect(d2.tokens.findIndex((k) => k.text === "hoje")).toBeGreaterThan(d2.tokens.findIndex((k) => k.text === "pessoal"));
  });

  it("moves a sentence: the words play in their new place", () => {
    const p0 = base();
    const d = buildScript(p0, sources, scripts);
    const p = moveTokens(p0, sources, d, keysOf(d, "Olá", "pessoal"), keysOf(d, "fácil")[0], false);
    expect(words(buildScript(p, sources, scripts))).toEqual([...TEXTS.slice(2), "Olá", "pessoal"]);
    expect(total(p)).toBeCloseTo(total(p0), 1);
    // Into its own middle: nothing happens.
    expect(moveTokens(p0, sources, d, keysOf(d, "hoje", "vamos", "falar"), keysOf(d, "vamos")[0], true)).toBe(p0);
  });

  it("after a move the struck words still show once, in their place in the file", () => {
    const p0 = base();
    const d0 = buildScript(p0, sources, scripts);
    const p1 = deleteTokens(p0, sources, d0, keysOf(d0, "é", "muito"));
    const d1 = buildScript(p1, sources, scripts);
    const p2 = moveTokens(p1, sources, d1, keysOf(d1, "hoje", "vamos"), keysOf(d1, "fácil")[0], false);
    const d2 = buildScript(p2, sources, scripts);
    expect(words(d2)).toEqual(["Olá", "pessoal", "falar", "de", "edição", "fácil", "hoje", "vamos"]);
    // Shown once: after "edição" (where the file skips them), not again at the end.
    expect(cut(d2)).toEqual(["é", "muito"]);
    const texts = d2.tokens.filter((k) => k.kind !== "pause").map((k) => (k.cut ? `[${k.text}]` : k.text));
    expect(texts.indexOf("[é]")).toBe(texts.indexOf("edição") + 1);
    // And they come back from there.
    const back = restoreTokens(p2, sources, d2, d2.tokens.filter((k) => k.cut).map((k) => k.key), scripts);
    expect(words(buildScript(back, sources, scripts))).toEqual(["Olá", "pessoal", "falar", "de", "edição", "é", "muito", "fácil", "hoje", "vamos"]);
  });

  it("copies and pastes words: the piece plays twice", () => {
    const p0 = base();
    const d = buildScript(p0, sources, scripts);
    const segs = copyTokens(p0, sources, d, keysOf(d, "muito", "fácil"));
    expect(segs).toHaveLength(1);
    const p = pasteSegments(p0, sources, d, segs, keysOf(d, "Olá")[0], true);
    expect(words(buildScript(p, sources, scripts))).toEqual(["muito", "fácil", ...TEXTS]);
    expect(total(p)).toBeGreaterThan(total(p0) + 0.8);
  });

  it("several files: one paragraph per file, in timeline order", () => {
    const p = base();
    p.clips.push({ ...structuredClone(p.clips[0]), id: "c2", asset: "outra", start: 10, in: 0, out: 2 });
    delete p.clips[3].transcript;
    const d = buildScript(p, sources, scripts);
    expect(d.blocks.map((b) => b.assetId)).toEqual(["fala", "outra"]);
    expect(words(d).slice(-3)).toEqual(["um", "dois", "três"]);
    // Deleting across the two files cuts each.
    const q = deleteTokens(p, sources, d, keysOf(d, "fácil", "um"));
    expect(words(buildScript(q, sources, scripts))).toEqual([...TEXTS.slice(0, -1), "dois", "três"]);
  });

  it("finds words without caring about accents, case or punctuation", () => {
    const d = buildScript(base(), sources, scripts);
    expect(searchScript(d, "EDICAO")).toEqual([keysOf(d, "edição")]);
    expect(searchScript(d, "muito fac")).toEqual([keysOf(d, "muito", "fácil")]);
    expect(searchScript(d, "")).toEqual([]);
  });

  it("captions linked to the clip follow the cut", () => {
    const p0 = base();
    p0.subtitles.items.push({
      id: "s1",
      start: 0.5,
      end: 2.9,
      text: "Olá pessoal hoje vamos falar",
      clip: "c1",
      words: TEXTS.slice(0, 5).map((text, i) => ({ text, start: 0.5 + i * 0.5, end: 0.9 + i * 0.5 })),
    });
    const d = buildScript(p0, sources, scripts);
    const p = deleteTokens(p0, sources, d, keysOf(d, "hoje", "vamos"));
    const texts = p.subtitles.items.map((s) => s.text);
    expect(texts.join(" ")).toBe("Olá pessoal falar");
  });

  it("clips at another speed: words at their sped-up / slowed-down times, and every edit keeps the speed", () => {
    for (const speed of [2, 0.5]) {
      const p0 = base();
      p0.clips.find((c) => c.id === "c1")!.speed = speed;
      const d = buildScript(p0, sources, scripts);
      expect(words(d)).toEqual(TEXTS);
      // "de" is at 5 s in the file: 5 / speed on the timeline; the pause lasts 2.1 / speed.
      expect(d.tokens.find((k) => k.text === "de")!.start).toBeCloseTo(5 / speed, 2);
      expect(tokenAt(d, 5 / speed + 0.05)!.text).toBe("de");
      const pauses = d.tokens.filter((k) => k.kind === "pause");
      expect(pauses.map((k) => k.text)).toContain(`${(2.1 / speed).toFixed(1)} s`);
      // Delete: the timeline gets shorter by the file seconds ÷ speed.
      const p1 = deleteTokens(p0, sources, d, keysOf(d, "hoje", "vamos"));
      const d1 = buildScript(p1, sources, scripts);
      expect(words(d1)).toEqual(TEXTS.filter((w) => w !== "hoje" && w !== "vamos"));
      expect(cut(d1)).toEqual(["hoje", "vamos"]);
      const removed = total(p0) - total(p1);
      expect(removed).toBeGreaterThan(0.8 / speed - 0.1);
      expect(removed).toBeLessThan(1.25 / speed + 0.1);
      for (const c of p1.clips.filter((x) => x.asset === "fala")) expect(c.speed).toBe(speed);
      // Restore: back to one clip, same length.
      const back = restoreTokens(p1, sources, d1, d1.tokens.filter((k) => k.cut).map((k) => k.key), scripts);
      expect(words(buildScript(back, sources, scripts))).toEqual(TEXTS);
      expect(total(back)).toBeCloseTo(total(p0), 1);
      expect(back.clips.filter((c) => c.asset === "fala")).toHaveLength(1);
      // Move and paste keep the words and the length.
      const mv = moveTokens(p0, sources, d, keysOf(d, "Olá", "pessoal"), keysOf(d, "fácil")[0], false);
      expect(words(buildScript(mv, sources, scripts))).toEqual([...TEXTS.slice(2), "Olá", "pessoal"]);
      expect(total(mv)).toBeCloseTo(total(p0), 1);
      const segs = copyTokens(p0, sources, d, keysOf(d, "muito", "fácil"));
      const ps = pasteSegments(p0, sources, d, segs, keysOf(d, "Olá")[0], true);
      expect(words(buildScript(ps, sources, scripts))).toEqual(["muito", "fácil", ...TEXTS]);
      expect(ps.clips.filter((c) => c.asset === "fala").every((c) => c.speed === speed)).toBe(true);
    }
  });

  describe("moving a whole paragraph (a file's piece) before another", () => {
    // fala 0–4 s, outra 4–8 s (b-roll inside it, dissolving in), fala again 8–12 s with a
    // cross dissolve at its cut; music across everything; a caption linked to each piece.
    const three = (): Project =>
      parseProject({
        format: { fps: 30 },
        assets: [
          { id: "fala", type: "video", path: "fala.mp4" },
          { id: "outra", type: "video", path: "outra.mp4" },
          { id: "musica", type: "audio", path: "m.mp3" },
        ],
        tracks: [{ id: "v2" }, { id: "v1" }, { id: "a1" }],
        clips: [
          { id: "f1", asset: "fala", track: "v1", start: 0, in: 0, out: 4 },
          { id: "o1", asset: "outra", track: "v1", start: 4, in: 0, out: 4, transitionIn: { type: "dissolve", duration: 0.5, cross: true } },
          { id: "broll", asset: "musica", track: "v2", start: 5, in: 0, out: 2, transitionIn: { type: "dissolve", duration: 0.5, cross: false } },
          { id: "f2", asset: "fala", track: "v1", start: 8, in: 4, out: 8, transitionIn: { type: "dissolve", duration: 0.5, cross: true } },
          { id: "m", asset: "musica", track: "a1", start: 0, in: 0, out: 12 },
        ],
        subtitles: {
          items: [
            { id: "s1", start: 0.5, end: 1.4, text: "Olá pessoal", clip: "f1" },
            { id: "s2", start: 4.5, end: 5.4, text: "um dois", clip: "o1" },
            { id: "s3", start: 8.5, end: 9.4, text: "x", clip: "f2" },
            { id: "free", start: 6, end: 6.5, text: "solta" },
          ],
        },
      });
    const at = (p: Project, id: string) => p.clips.find((c) => c.id === id)!;
    const sub = (p: Project, id: string) => p.subtitles.items.find((x) => x.id === id)!;

    it("goes before the target with what lies inside its stretch; the rest closes up and opens up", () => {
      const p0 = three();
      const d = buildScript(p0, sources, scripts);
      expect(d.blocks.map((b) => b.assetId)).toEqual(["fala", "outra", "fala"]);
      const p = moveBlock(p0, sources, d, 1, 0);
      expect(at(p, "o1").start).toBe(0);
      expect(at(p, "broll").start).toBe(1); // came along, same place over the clip
      expect(at(p, "broll").track).toBe("v2");
      expect(at(p, "f1").start).toBe(4);
      expect(at(p, "f2").start).toBe(8);
      expect(at(p, "m").start).toBe(0); // across the stretch: stays, not cut
      expect(p.clips).toHaveLength(5);
      // Dissolves stay with their clips.
      expect(at(p, "o1").transitionIn?.duration).toBe(0.5);
      expect(at(p, "f2").transitionIn?.duration).toBe(0.5);
      expect(at(p, "broll").transitionIn?.cross).toBe(false);
      // Captions: linked ones follow their clips, the free one inside the stretch too.
      expect(sub(p, "s2").start).toBeCloseTo(0.5);
      expect(sub(p, "s1").start).toBeCloseTo(4.5);
      expect(sub(p, "s3").start).toBeCloseTo(8.5);
      expect(sub(p, "free").start).toBeCloseTo(2);
      const d2 = buildScript(p, sources, scripts);
      expect(d2.blocks.map((b) => b.assetId)).toEqual(["outra", "fala"]);
      expect(words(d2).slice(0, 3)).toEqual(["um", "dois", "três"]);
      expect(total(p)).toBeCloseTo(12);
    });

    it("to the end, and nothing happens when dropped where it already is", () => {
      const p0 = three();
      const d = buildScript(p0, sources, scripts);
      const p = moveBlock(p0, sources, d, 0, 3);
      expect(at(p, "o1").start).toBe(0);
      expect(at(p, "broll").start).toBe(1);
      expect(at(p, "f2").start).toBe(4);
      expect(at(p, "f1").start).toBe(8);
      expect(sub(p, "s1").start).toBeCloseTo(8.5);
      for (const [f, t] of [[0, 0], [0, 1], [1, 2], [2, 3], [5, 0], [0, 9]]) expect(moveBlock(p0, sources, d, f, t)).toBe(p0);
    });

    it("a clip on another track keeps its track; one playing across the target on that track is split", () => {
      const p0 = three();
      // The second piece of fala plays on v2 instead, and a long b-roll crosses 4 s there.
      const f2 = at(p0, "f2");
      f2.track = "v2";
      p0.clips.push({ ...structuredClone(at(p0, "broll")), id: "long", start: 3, in: 0, out: 2 } as never);
      p0.clips = p0.clips.filter((c) => c.id !== "broll");
      const d = buildScript(p0, sources, scripts);
      expect(d.blocks.map((b) => b.clipIds)).toEqual([["f1"], ["o1"], ["f2"]]);
      const p = moveBlock(p0, sources, d, 2, 1);
      expect(at(p, "f2").start).toBe(4);
      expect(at(p, "f2").track).toBe("v2");
      expect(at(p, "o1").start).toBe(8);
      // "long" (3–5 s on v2) was split at 4 s: its first second stays, the rest goes after the moved piece.
      const pieces = p.clips.filter((c) => c.id.startsWith("long")).sort((x, y) => x.start - y.start);
      expect(pieces.map((c) => [c.start, lengthOf(c, sources, p.assets)])).toEqual([[3, 1], [8, 1]]);
    });
  });
});

describe("pauses: a threshold, and cut ones that come back", () => {
  it("the threshold picks which silences show; a deleted pause shows struck and comes back", () => {
    const p0 = base();
    expect(buildScript(p0, sources, scripts, { pauseMin: 3 }).tokens.some((k) => k.kind === "pause")).toBe(false);
    const d = buildScript(p0, sources, scripts);
    const pause = d.tokens.find((k) => k.kind === "pause" && !k.cut)!;
    const p = deleteTokens(p0, sources, d, [pause.key]);
    const d2 = buildScript(p, sources, scripts);
    const gone = d2.tokens.filter((k) => k.kind === "pause" && k.cut);
    expect(gone).toHaveLength(1);
    expect(Number.parseFloat(gone[0].text)).toBeGreaterThan(1.7);
    expect(Number.parseFloat(gone[0].text)).toBeLessThan(2.1);
    const back = restoreTokens(p, sources, d2, [gone[0].key], scripts);
    expect(total(back)).toBeCloseTo(total(p0), 1);
    expect(back.clips.filter((c) => c.asset === "fala")).toHaveLength(1);
  });
});

describe("the text, apart from the cut", () => {
  const withCaptions = () => {
    const p0 = base();
    // Small enough for five words a phrase.
    p0.subtitles.style.fontSize = 40;
    return captionsFromScript(p0, sources, buildScript(p0, sources, scripts));
  };

  it("captions from the text: linked to the clip, a word's timing each, phrases split at the long silence", () => {
    const p = withCaptions();
    const items = p.subtitles.items;
    expect(items.every((it) => it.clip === "c1")).toBe(true);
    expect(items.map((it) => it.text)).toEqual(["Olá pessoal hoje vamos falar", "de edição é muito fácil"]);
    expect(items[0].words![2]).toEqual({ text: "hoje", start: 1.5, end: 1.9 });
    // Made again: replaced, not added.
    expect(captionsFromScript(p, sources, buildScript(p, sources, scripts)).subtitles.items).toHaveLength(2);
    // Loose captions (linked to no clip) over the clip are replaced too; one past its end stays.
    const withLoose = structuredClone(p);
    const end = withLoose.clips.find((c) => c.id === "c1")!;
    withLoose.subtitles.items.push({ id: "old1", start: 1, end: 2, text: "velha" }, { id: "old2", start: end.start + 500, end: end.start + 501, text: "longe" });
    const remade = captionsFromScript(withLoose, sources, buildScript(withLoose, sources, scripts)).subtitles.items.map((it) => it.text);
    expect(remade).not.toContain("velha");
    expect(remade).toContain("longe");
    // They follow a cut like any linked caption.
    const d = buildScript(p, sources, scripts);
    const cutP = deleteTokens(p, sources, d, keysOf(d, "hoje", "vamos"));
    expect(cutP.subtitles.items.flatMap((it) => it.words!.map((w) => w.text))).not.toContain("hoje");
  });

  it("correcting a word changes its text and its caption, never the clips nor the timing", () => {
    const p = withCaptions();
    const d = buildScript(p, sources, scripts);
    const next = correctWords(p, d, scripts, [[keysOf(d, "edição")[0], "Edição!"]]);
    expect(next.clips).toEqual(p.clips);
    expect(next.assets.find((a) => a.id === "fala")!.transcriptEdits).toEqual({ text: { "6": "Edição!" } });
    const d2 = buildScript(next, sources, scripts);
    const k = d2.tokens.find((x) => x.wordId === 6)!;
    expect([k.text, k.edited]).toEqual(["Edição!", true]);
    expect(next.subtitles.items[1].text).toBe("de Edição! é muito fácil");
    expect(next.subtitles.items.map((it) => [it.start, it.end])).toEqual(p.subtitles.items.map((it) => [it.start, it.end]));
    // "" leaves it out of the captions (still said); back to the transcript's text drops the correction.
    const hidden = correctWords(next, d2, scripts, [[k.key, ""]]);
    expect(hidden.subtitles.items[1].text).toBe("de é muito fácil");
    const undone = correctWords(next, d2, scripts, [[k.key, "edição"]]);
    expect(undone.assets.find((a) => a.id === "fala")!.transcriptEdits).toBeUndefined();
    expect(undone.subtitles.items[1].text).toBe("de edição é muito fácil");
    // Captions made later keep the correction.
    expect(captionsFromScript(next, sources, d2).subtitles.items.map((it) => it.text)).toEqual(["Olá pessoal hoje vamos falar", "de Edição!", "é muito fácil"]);
  });

  it("a correction made in the captions (the assistant's) is noted with the transcript, captions untouched", () => {
    const p = withCaptions();
    const d = buildScript(p, sources, scripts);
    const next = noteWordTexts(p, d, scripts, [[keysOf(d, "muito")[0], "bem"]]);
    expect(next.subtitles).toEqual(p.subtitles);
    expect(next.clips).toEqual(p.clips);
    expect(buildScript(next, sources, scripts).tokens.find((x) => x.wordId === 8)!.text).toBe("bem");
    expect(noteWordTexts(next, d, scripts, [[keysOf(d, "muito")[0], "muito"]]).assets.find((a) => a.id === "fala")!.transcriptEdits).toBeUndefined();
  });

  it("a caption break splits the caption there and is kept; taking it away joins them again", () => {
    const p = withCaptions();
    const d = buildScript(p, sources, scripts);
    const key = keysOf(d, "hoje")[0];
    const next = setCaptionBreak(p, d, key, true);
    expect(next.clips).toEqual(p.clips);
    expect(next.subtitles.items.map((it) => it.text)).toEqual(["Olá pessoal", "hoje vamos falar", "de edição é muito fácil"]);
    expect(next.subtitles.items[0].end).toBeLessThanOrEqual(next.subtitles.items[1].start);
    expect(next.assets.find((a) => a.id === "fala")!.transcriptEdits).toEqual({ breaks: [2] });
    const d2 = buildScript(next, sources, scripts);
    expect(d2.tokens.find((k) => k.key === key)!.br).toBe(true);
    expect(captionsFromScript(next, sources, d2).subtitles.items.map((it) => it.text)).toEqual(["Olá pessoal", "hoje vamos falar", "de edição é muito fácil"]);
    const off = setCaptionBreak(next, d2, key, false);
    expect(off.subtitles.items.map((it) => it.text)).toEqual(["Olá pessoal hoje vamos falar", "de edição é muito fácil"]);
    expect(off.assets.find((a) => a.id === "fala")!.transcriptEdits).toBeUndefined();
  });

  it("the analysis' suggested cuts still in the edit, with their words", () => {
    const withAnalysis: ScriptSources = new Map(scripts);
    withAnalysis.set("fala", {
      transcript: transcript("fala"),
      analysis: {
        display: {},
        createdAt: "",
        cuts: [
          { id: "c1", reason: "repeticao", from: 2, to: 3, start: 1.5, end: 2.4, enabled: true },
          { id: "c2", reason: "hesitacao", from: 8, to: 8, start: 4.5, end: 4.9, enabled: false },
        ],
      },
    });
    const p0 = base();
    const d = buildScript(p0, sources, withAnalysis);
    const s = suggestedCuts(d, withAnalysis);
    expect(s.map((x) => [x.cut.id, x.keys.length])).toEqual([["c1", 2]]);
    const p = deleteTokens(p0, sources, d, s[0].keys);
    expect(suggestedCuts(buildScript(p, sources, withAnalysis), withAnalysis)).toEqual([]);
  });
});

describe("captions from the text on a long video", () => {
  it("makes thousands of captions quickly, with the lowest free ids in order", () => {
    const n = 40000;
    const texts = Array.from({ length: n }, (_, i) => `w${i}`);
    const long: Transcript = {
      assetId: "fala",
      language: "pt",
      duration: n * 0.5 + 1,
      model: "test",
      createdAt: "2026-01-01",
      words: texts.map((text, i) => ({ id: i, text, start: 0.5 + i * 0.5, end: 0.9 + i * 0.5, type: "word" as const })),
    };
    const sc: ScriptSources = new Map([["fala", { transcript: long, analysis: null }]]);
    const src = new Map(sources);
    src.set("fala", { kind: "video", duration: long.duration, width: 1080, height: 1920, hasAudio: true });
    const p0 = base();
    p0.clips[0].out = long.duration;
    p0.clips = p0.clips.filter((c) => c.id === "c1");
    p0.subtitles.style.fontSize = 40;
    // An id already taken past the clip's end stays, and is skipped.
    p0.subtitles.items.push({ id: "s2", start: long.duration + 10, end: long.duration + 11, text: "depois" });
    const d = buildScript(p0, src, sc);
    const t0 = performance.now();
    const items = captionsFromScript(p0, src, d).subtitles.items;
    expect(performance.now() - t0).toBeLessThan(4000);
    const made = items.filter((it) => it.clip === "c1");
    expect(made.length).toBeGreaterThan(n / 6);
    expect(made.flatMap((it) => it.words!.map((w) => w.text))).toEqual(texts);
    const want = Array.from({ length: made.length + 1 }, (_, i) => `s${i + 1}`).filter((id) => id !== "s2");
    expect(made.map((it) => it.id)).toEqual(want);
    expect(new Set(items.map((it) => it.id)).size).toBe(items.length);
  });
});

describe("deleting the first words of a clip with linked captions", () => {
  it("a clip at 0: the store's second syncLinked does not throw nor move the clip; the captions stay with it", () => {
    const p0 = base();
    p0.subtitles.style.fontSize = 40;
    const before = captionsFromScript(p0, sources, buildScript(p0, sources, scripts));
    expect(before.subtitles.items.length).toBeGreaterThan(0);
    const d = buildScript(before, sources, scripts);
    const result = deleteTokens(before, sources, d, keysOf(d, "Olá", "pessoal"));
    // What EditorStore.apply does with the result.
    let stored!: Project;
    expect(() => (stored = syncLinked(before, result))).not.toThrow();
    expect(stored).toEqual(result);
    const c1 = stored.clips.find((c) => c.id === "c1")!;
    expect(c1.start).toBe(0);
    expect(c1.in).toBeGreaterThan(0.9);
    expect(words(buildScript(stored, sources, scripts))).toEqual(TEXTS.slice(2));
    // The first remaining caption starts with "hoje", at the clip's start plus its offset in the clip.
    const first = stored.subtitles.items[0];
    expect(first.words![0].text).toBe("hoje");
    expect(first.words![0].start).toBeCloseTo(c1.start + (1.5 - c1.in), 6);
    expect(first.start).toBeGreaterThanOrEqual(c1.start);
    expect(first.start).toBeLessThanOrEqual(first.words![0].start);
    const ids = new Set(stored.clips.map((c) => c.id));
    for (const it of stored.subtitles.items) expect(ids.has(it.clip!)).toBe(true);
    expect(() => parseProject(stored)).not.toThrow();
  });
});

describe("moving a stretch of the timeline (moveStretch, what moveBlock does)", () => {
  // fala 0–4 s with a logo over it, outra 4–8 s, music across everything.
  const p0 = (): Project =>
    parseProject({
      format: { fps: 30 },
      assets: [
        { id: "fala", type: "video", path: "fala.mp4" },
        { id: "outra", type: "video", path: "outra.mp4" },
        { id: "musica", type: "audio", path: "m.mp3" },
      ],
      tracks: [{ id: "g" }, { id: "v1" }, { id: "a1" }],
      clips: [
        { id: "f1", asset: "fala", track: "v1", start: 0, in: 0, out: 4 },
        { id: "o1", asset: "outra", track: "v1", start: 4, in: 0, out: 4 },
        { id: "logo", asset: "musica", track: "g", start: 1, in: 0, out: 1 },
        { id: "m", asset: "musica", track: "a1", start: 0, in: 0, out: 12 },
      ],
      subtitles: { items: [{ id: "free", start: 2, end: 2.5, text: "solta" }] },
    });
  const at = (p: Project, id: string) => p.clips.find((c) => c.id === id)!;

  it("moves the stretch with what lies inside it, the same as moving its paragraph", () => {
    const p = moveStretch(p0(), sources, 0, 4, 8, ["f1"]);
    expect([at(p, "o1").start, at(p, "f1").start, at(p, "logo").start, at(p, "m").start]).toEqual([0, 4, 5, 0]);
    expect(p.subtitles.items[0].start).toBeCloseTo(6);
    const viaBlock = moveBlock(p0(), sources, buildScript(p0(), sources, scripts), 0, 2);
    expect(viaBlock).toEqual(p);
  });

  it("without own clips it carries only what lies entirely inside; a target inside the stretch does nothing", () => {
    const q = p0();
    expect(moveStretch(q, sources, 0, 4, 2)).toBe(q);
    expect(moveStretch(q, sources, 0, 4, 4)).toBe(q);
    expect(moveStretch(q, sources, 4, 4, 0)).toBe(q);
    const p = moveStretch(q, sources, 4, 8, 0);
    expect([at(p, "o1").start, at(p, "f1").start, at(p, "logo").start]).toEqual([0, 4, 5]);
  });
});

describe("suggestedCuts with every cut", () => {
  it("also lists the cuts the analysis left off when asked", () => {
    const sc: ScriptSources = new Map(scripts);
    sc.set("fala", {
      transcript: transcript("fala"),
      analysis: {
        display: {},
        createdAt: "",
        cuts: [
          { id: "c1", reason: "repeticao", from: 2, to: 3, start: 1.5, end: 2.4, enabled: true },
          { id: "c2", reason: "hesitacao", from: 8, to: 8, start: 4.5, end: 4.9, enabled: false },
          { id: "p4", reason: "pausa", from: 4, to: 5, start: 3, end: 4.9, enabled: true },
        ],
      },
    });
    const d = buildScript(base(), sources, sc);
    expect(suggestedCuts(d, sc).map((x) => x.cut.id)).toEqual(["c1"]);
    expect(suggestedCuts(d, sc, { all: true }).map((x) => x.cut.id)).toEqual(["c1", "c2"]);
  });
});

describe("a clip with no transcription insert id (a whole file added from the library, or kept by Sources)", () => {
  const plain = (): Project => {
    const p = base();
    delete p.clips[0].transcript;
    return p;
  };

  it("deleting the first sentence shows it struck before the clip, and Restore brings it back", () => {
    const p0 = plain();
    const d = buildScript(p0, sources, scripts);
    const p = deleteTokens(p0, sources, d, keysOf(d, "Olá", "pessoal"));
    expect(total(p)).toBeLessThan(total(p0) - 0.8);
    const d2 = buildScript(p, sources, scripts);
    expect(words(d2)).toEqual(TEXTS.slice(2));
    expect(cut(d2)).toEqual(["Olá", "pessoal"]);
    // In its place: before the first played word.
    const texts = d2.tokens.filter((k) => k.kind !== "pause").map((k) => (k.cut ? `[${k.text}]` : k.text));
    expect(texts.slice(0, 3)).toEqual(["[Olá]", "[pessoal]", "hoje"]);
    const back = restoreTokens(p, sources, d2, d2.tokens.filter((k) => k.cut).map((k) => k.key), scripts);
    expect(words(buildScript(back, sources, scripts))).toEqual(TEXTS);
    expect(total(back)).toBeCloseTo(total(p0), 1);
  });

  it("deleting the last sentence shows it struck after the clip, and Restore brings it back", () => {
    const p0 = plain();
    // The clip ends with the last word (no silence after it): the cut takes the clip's tail.
    p0.clips[0].out = 7.5;
    const d = buildScript(p0, sources, scripts);
    const p = deleteTokens(p0, sources, d, keysOf(d, "é", "muito", "fácil"));
    const d2 = buildScript(p, sources, scripts);
    expect(words(d2)).toEqual(TEXTS.slice(0, 7));
    expect(cut(d2)).toEqual(["é", "muito", "fácil"]);
    const back = restoreTokens(p, sources, d2, d2.tokens.filter((k) => k.cut).map((k) => k.key), scripts);
    expect(words(buildScript(back, sources, scripts))).toEqual(TEXTS);
  });

  it("the clip is marked once, and a clip that only uses part of a file does not list the rest", () => {
    const p0 = plain();
    const d = buildScript(p0, sources, scripts);
    // Words in the middle: nothing to mark (the gap between the pieces shows anyway).
    expect(deleteTokens(p0, sources, d, keysOf(d, "hoje")).clips.some((c) => c.transcript)).toBe(false);
    const p = deleteTokens(p0, sources, d, keysOf(d, "Olá"));
    expect(p.clips.filter((c) => c.transcript)).toHaveLength(1);
    const d2 = buildScript(p, sources, scripts);
    expect(deleteTokens(p, sources, d2, keysOf(d2, "pessoal")).clips.filter((c) => c.transcript)).toHaveLength(1);
    // A part of a file placed from the library: only what it plays.
    const part = plain();
    part.clips[0].in = 1.4;
    part.clips[0].out = 3;
    const dp = buildScript(part, sources, scripts);
    expect(words(dp)).toEqual(["hoje", "vamos", "falar"]);
    expect(cut(dp)).toEqual([]);
  });

  it("deleting the first or last word of a clip that plays part of a file does not list the rest of the file as cut", () => {
    const part = plain();
    part.clips[0].in = 1.4;
    part.clips[0].out = 3;
    const d = buildScript(part, sources, scripts);
    for (const [gone, left] of [["hoje", ["vamos", "falar"]], ["falar", ["hoje", "vamos"]]] as const) {
      const p = deleteTokens(part, sources, d, keysOf(d, gone));
      expect(lengthOf(p.clips[0], sources, p.assets)).toBeLessThan(lengthOf(part.clips[0], sources, part.assets) - 0.3);
      // Not marked: the words the clip never played stay out of the text.
      expect(p.clips.some((c) => c.transcript)).toBe(false);
      const d2 = buildScript(p, sources, scripts);
      expect(words(d2)).toEqual(left);
      expect(cut(d2)).toEqual([]);
    }
    // A whole file with its leading silence trimmed still plays every word: marked, only the deleted word struck.
    const trimmed = plain();
    trimmed.clips[0].in = 0.3;
    const dt = buildScript(trimmed, sources, scripts);
    const p = deleteTokens(trimmed, sources, dt, keysOf(dt, "Olá"));
    expect(p.clips.filter((c) => c.transcript)).toHaveLength(1);
    expect(cut(buildScript(p, sources, scripts))).toEqual(["Olá"]);
  });

  it("deleting the first sentence of a whole file placed after another clip: struck, the clip stays in its place", () => {
    const p0 = plain();
    p0.clips.push({ ...structuredClone(p0.clips[0]), id: "c2", asset: "outra", start: 10, in: 0, out: 10 });
    p0.clips.find((c) => c.id === "m")!.out = 20;
    p0.subtitles.style.fontSize = 40;
    const before = captionsFromScript(p0, sources, buildScript(p0, sources, scripts));
    const d = buildScript(before, sources, scripts);
    const result = deleteTokens(before, sources, d, keysOf(d, "um", "dois"));
    const stored = syncLinked(before, result);
    expect(stored).toEqual(result);
    expect(stored.clips.find((c) => c.id === "c2")!.start).toBe(10);
    expect(stored.clips.find((c) => c.id === "c2")!.transcript).toBeTruthy();
    const d2 = buildScript(stored, sources, scripts);
    expect(cut(d2)).toEqual(["um", "dois"]);
    expect(words(d2)).toEqual([...TEXTS, "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez"]);
    const back = restoreTokens(stored, sources, d2, d2.tokens.filter((k) => k.cut).map((k) => k.key), scripts);
    expect(words(buildScript(back, sources, scripts))).toEqual(words(d));
  });
});

describe("captions are speech only", () => {
  it("sounds kept in the edit are not captioned; a break on one starts the phrase at the next word", () => {
    const tr = transcript("fala");
    tr.words[2] = { ...tr.words[2], text: "[Música]", type: "event" };
    const sc: ScriptSources = new Map([["fala", { transcript: tr, analysis: null }]]);
    const p0 = base();
    p0.subtitles.style.fontSize = 40;
    p0.assets[0].transcriptEdits = { breaks: [2] };
    const d = buildScript(p0, sources, sc);
    // The sound is in the text (As spoken shows it), played…
    expect(d.tokens.find((k) => k.text === "[Música]")).toMatchObject({ kind: "event", cut: false });
    // …but never in a caption.
    const items = captionsFromScript(p0, sources, d).subtitles.items;
    const all = items.flatMap((it) => it.words!.map((w) => w.text));
    expect(all).not.toContain("[Música]");
    expect(items.map((it) => it.text).join(" ")).not.toContain("Música");
    expect(all).toEqual(TEXTS.filter((_, i) => i !== 2));
    expect(items[0].text).toBe("Olá pessoal");
    expect(items[1].words![0].text).toBe("vamos");
  });
});

describe("cut to move, then paste: the captions go with the words", () => {
  const withCaptions = () => {
    const p0 = base();
    p0.subtitles.style.fontSize = 40;
    return captionsFromScript(p0, sources, buildScript(p0, sources, scripts));
  };
  const captionWords = (p: Project) =>
    p.subtitles.items
      .slice()
      .sort((a, b) => a.start - b.start)
      .flatMap((it) => it.words!.map((w) => w.text));

  it("the pasted piece gets its captions back, linked to it, at the words' new times", () => {
    const p0 = withCaptions();
    const d0 = buildScript(p0, sources, scripts);
    const keys = keysOf(d0, "hoje", "vamos");
    const segs = copyTokens(p0, sources, d0, keys);
    const p1 = deleteTokens(p0, sources, d0, keys);
    expect(captionWords(p1)).not.toContain("hoje");
    const d1 = buildScript(p1, sources, scripts);
    const p2 = pasteSegments(p1, sources, d1, segs, keysOf(d1, "Olá")[0], true);
    const d2 = buildScript(p2, sources, scripts);
    expect(words(d2)).toEqual(["hoje", "vamos", "Olá", "pessoal", ...TEXTS.slice(4)]);
    expect(captionWords(p2)).toEqual(words(d2));
    // Linked to the pasted clip, each word at the time it is now played.
    const piece = p2.clips.find((c) => !p1.clips.some((x) => x.id === c.id))!;
    const moved = p2.subtitles.items.filter((it) => it.clip === piece.id);
    expect(moved.flatMap((it) => it.words!.map((w) => w.text))).toEqual(["hoje", "vamos"]);
    const hoje = d2.tokens.find((k) => k.text === "hoje")!;
    expect(moved[0].words![0].start).toBeCloseTo(hoje.start, 3);
    // And they follow the next edit like any linked caption.
    const d3 = buildScript(p2, sources, scripts);
    const p3 = deleteTokens(p2, sources, d3, keysOf(d3, "Olá"));
    expect(captionWords(p3)).toEqual(["hoje", "vamos", "pessoal", ...TEXTS.slice(4)]);
  });

  it("copy and paste: the words play twice and are captioned twice", () => {
    const p0 = withCaptions();
    const d0 = buildScript(p0, sources, scripts);
    const segs = copyTokens(p0, sources, d0, keysOf(d0, "muito", "fácil"));
    const p = pasteSegments(p0, sources, d0, segs, keysOf(d0, "Olá")[0], true);
    expect(captionWords(p)).toEqual(["muito", "fácil", ...TEXTS]);
  });

  it("moving words by drag still carries their own captions once", () => {
    const p0 = withCaptions();
    const d = buildScript(p0, sources, scripts);
    const p = moveTokens(p0, sources, d, keysOf(d, "Olá", "pessoal"), keysOf(d, "fácil")[0], false);
    expect(captionWords(p)).toEqual([...TEXTS.slice(2), "Olá", "pessoal"]);
  });
});

describe("translated captions (subtitles.language)", () => {
  const made = () => {
    const p0 = base();
    p0.subtitles.style.fontSize = 40;
    return captionsFromScript(p0, sources, buildScript(p0, sources, scripts));
  };
  const translated = () => applyCaptionTranslation(made(), ["Hello everyone today we will talk", "about editing it is very easy"], "en");

  it("each caption keeps its times and clip; its words are the translation, timed over the original speech by length", () => {
    const p = made();
    const t = translated();
    expect(t.subtitles.language).toBe("en");
    t.subtitles.items.forEach((it, i) => {
      const was = p.subtitles.items[i];
      expect([it.start, it.end, it.clip]).toEqual([was.start, was.end, was.clip]);
      expect(it.words!.map((w) => w.text).join(" ")).toBe(it.text);
      // From the first original word's start to the last one's end, in order, without overlaps.
      expect(it.words![0].start).toBeCloseTo(was.words![0].start, 6);
      expect(it.words!.at(-1)!.end).toBeCloseTo(was.words!.at(-1)!.end, 6);
      for (let j = 1; j < it.words!.length; j++) expect(it.words![j].start).toBeCloseTo(it.words![j - 1].end, 6);
    });
    // A longer word gets more of the time.
    const w = t.subtitles.items[0].words!;
    expect(w[1].end - w[1].start).toBeGreaterThan(w[0].end - w[0].start);
    expect(spreadWords("a bb", 0, 5)).toEqual([
      { text: "a", start: 0, end: 2 },
      { text: "bb", start: 2, end: 5 },
    ]);
    // An empty translation keeps the caption.
    expect(applyCaptionTranslation(made(), ["", "x"], "en").subtitles.items[0].text).toBe("Olá pessoal hoje vamos falar");
  });

  it("a key-word caption stays one word entry, at the original word's time", () => {
    const p = made();
    p.subtitles.items = [{ id: "k1", start: 1.5, end: 2.1, text: "hoje", words: [{ text: "hoje", start: 1.5, end: 1.9 }], clip: "c1" }];
    p.subtitles.style.lines = "word";
    const t = applyCaptionTranslation(p, ["this  day"], "en", { keyword: true });
    expect(t.subtitles.items[0]).toMatchObject({ text: "this day", start: 1.5, end: 2.1, words: [{ text: "this day", start: 1.5, end: 1.9 }] });
  });

  it("correcting the transcript does not touch translated captions, nor does a caption break; a cut still trims them", () => {
    const t = translated();
    const d = buildScript(t, sources, scripts);
    const fixed = correctWords(t, d, scripts, new Map([[keysOf(d, "hoje")[0], "Hoje!"]]));
    expect(fixed.subtitles.items).toEqual(t.subtitles.items);
    expect(fixed.assets.find((a) => a.id === "fala")!.transcriptEdits?.text?.["2"]).toBe("Hoje!");
    const broken = setCaptionBreak(t, d, keysOf(d, "vamos")[0], true);
    expect(broken.subtitles.items).toEqual(t.subtitles.items);
    expect(correctCaptions(t, d, [{ key: keysOf(d, "hoje")[0], text: "x" }]).changed).toEqual([]);
    // Cutting the first two seconds of speech takes the translated words said there.
    const cutP = deleteTokens(t, sources, d, keysOf(d, "Olá", "pessoal"));
    expect(cutP.subtitles.language).toBe("en");
    expect(cutP.subtitles.items[0].text.startsWith("Hello")).toBe(false);
  });

  it("captions made again from the text for every clip are in the language spoken again", () => {
    const t = translated();
    const again = captionsFromScript(t, sources, buildScript(t, sources, scripts));
    expect(again.subtitles.language).toBeUndefined();
    expect(again.subtitles.items.map((it) => it.text)).toEqual(["Olá pessoal hoje vamos falar", "de edição é muito fácil"]);
    // For some clips only (a file transcribed in place): the translation stays.
    expect(captionsFromScript(t, sources, buildScript(t, sources, scripts), ["c1"]).subtitles.language).toBe("en");
  });
});

describe("captions split again for a new look (reflowCaptions)", () => {
  const made = (words = 2) => {
    const p0 = base();
    p0.subtitles.style.fontSize = 40;
    p0.subtitles.style.wordsPerGroup = words;
    return captionsFromScript(p0, sources, buildScript(p0, sources, scripts));
  };
  const look = (p: Project, patch: Partial<Project["subtitles"]["style"]>): Project => {
    const n = structuredClone(p);
    Object.assign(n.subtitles.style, patch);
    return n;
  };
  const texts = (p: Project) => p.subtitles.items.map((it) => it.text);

  it("two lines hold twice the words: the captions are made again, each word keeping its time; back to one line splits them again", () => {
    const p = made();
    expect(texts(p)).toEqual(["Olá pessoal", "hoje vamos", "falar", "de edição", "é muito", "fácil"]);
    const two = reflowCaptions(p, look(p, { lines: "two" }), sources, scripts);
    expect(texts(two)).toEqual(["Olá pessoal hoje vamos", "falar", "de edição é muito", "fácil"]);
    const words = (q: Project) => q.subtitles.items.flatMap((it) => it.words!.map((w) => [w.text, w.start]));
    expect(words(two)).toEqual(words(p));
    expect(two.subtitles.items.every((it) => it.clip)).toBe(true);
    expect(texts(reflowCaptions(two, look(two, { lines: "one" }), sources, scripts))).toEqual(texts(p));
  });

  it("a smaller font fits more words in a line", () => {
    const p = made(12);
    const narrow = look(p, { fontSize: 200 });
    const few = reflowCaptions(p, narrow, sources, scripts);
    expect(few.subtitles.items.length).toBeGreaterThan(p.subtitles.items.length);
    expect(texts(reflowCaptions(few, look(few, { fontSize: 40 }), sources, scripts))).toEqual(texts(p));
  });

  it("speech with commas and short breaths: a look that fits more joins the short phrases (they are not kept as they were)", () => {
    // The clauses end in a comma and a 0.4 s breath, as people speak.
    const said = "Estimadas e estimados, estamos aqui hoje, então, para dar continuidade ao nosso trabalho.".split(" ");
    let at = 0.5;
    const tr: Transcript = {
      assetId: "fala", language: "pt", duration: 10, model: "test", createdAt: "2026-01-01",
      words: said.map((text, id) => {
        const start = at;
        at = start + 0.3 + (text.endsWith(",") ? 0.4 : 0.05);
        return { id, text, start, end: start + 0.3, type: "word" as const };
      }),
    };
    const spoken: ScriptSources = new Map([["fala", { transcript: tr, analysis: null }]]);
    const p0 = base();
    Object.assign(p0.subtitles.style, { fontSize: 64, wordsPerGroup: 12, lines: "one" });
    const p = captionsFromScript(p0, sources, buildScript(p0, sources, spoken));
    expect(texts(p)).toEqual(["Estimadas e estimados,", "estamos aqui hoje,", "então, para dar", "continuidade ao nosso", "trabalho."]);
    // Two lines: the two short clauses share a caption.
    const two = reflowCaptions(p, look(p, { lines: "two" }), sources, spoken);
    expect(texts(two)).toEqual(["Estimadas e estimados, estamos aqui hoje,", "então, para dar continuidade ao nosso trabalho."]);
    // A smaller font on one line: the same.
    const small = reflowCaptions(p, look(p, { fontSize: 30 }), sources, spoken);
    expect(texts(small)).toEqual(["Estimadas e estimados, estamos aqui hoje,", "então, para dar continuidade ao nosso trabalho."]);
    // A wider caption too.
    const wide = reflowCaptions(p, look(p, { maxWidth: 1900 }), sources, spoken);
    expect(wide.subtitles.items.length).toBeLessThan(p.subtitles.items.length);
    // Every word keeps its time, and going back gives the first captions again.
    const timed = (q: Project) => q.subtitles.items.flatMap((it) => it.words!.map((w) => [w.text, w.start]));
    expect(timed(two)).toEqual(timed(p));
    expect(texts(reflowCaptions(two, look(two, { lines: "one" }), sources, spoken))).toEqual(texts(p));
    expect(texts(reflowCaptions(small, look(small, { fontSize: 64 }), sources, spoken))).toEqual(texts(p));
  });

  it("keeps the person's breaks and a caption's own position", () => {
    const p0 = made();
    const d = buildScript(p0, sources, scripts);
    const p = setCaptionBreak(p0, d, keysOf(d, "pessoal")[0], true);
    p.subtitles.items[0].y = 300;
    const two = reflowCaptions(p, look(p, { lines: "two" }), sources, scripts);
    expect(texts(two)).toEqual(["Olá", "pessoal hoje vamos falar", "de edição é muito", "fácil"]);
    expect(two.subtitles.items[0].y).toBe(300);
    expect(two.subtitles.items[1].y).toBeUndefined();
  });

  it("leaves alone: the same words per caption, an edit that also changes the captions, key words, captions changed elsewhere, a translation", () => {
    const p = made();
    const same = look(p, { color: "#FF0000" });
    expect(reflowCaptions(p, same, sources, scripts)).toBe(same);
    const both = look(p, { lines: "two" });
    both.subtitles.items[0].text = "Olá";
    expect(reflowCaptions(p, both, sources, scripts)).toBe(both);
    // Key words: fewer words than said.
    const kw = structuredClone(p);
    kw.subtitles.items = [{ id: "k1", start: 1.5, end: 2.1, text: "hoje", words: [{ text: "hoje", start: 1.5, end: 1.9 }], clip: "c1" }];
    const kwNext = look(kw, { lines: "two" });
    expect(reflowCaptions(kw, kwNext, sources, scripts)).toBe(kwNext);
    const tr = applyCaptionTranslation(p, texts(p).map((x) => `EN ${x}`), "en");
    const trNext = look(tr, { lines: "two" });
    expect(reflowCaptions(tr, trNext, sources, scripts)).toBe(trNext);
  });
});

describe("cuts placed by the sound (the file's envelope)", () => {
  // The transcript says "pessoal" ends at 1.4 and "falar" starts at 2.5; the sound says
  // "pessoal" really runs to 1.47 and "falar" starts at 2.43 (word times are off by tens of ms).
  const env = fakeEnvelope(10, [
    [0.5, 0.9], [1, 1.47], [1.5, 1.9], [2, 2.4], [2.43, 2.9], [5, 5.4], [5.5, 5.9], [6, 6.4], [6.5, 6.9], [7, 7.4],
  ]);
  const withEnv: ScriptSources = new Map([["fala", { ...scripts.get("fala")!, envelope: env }], ["outra", scripts.get("outra")!]]);
  const speechClips = (p: Project) => p.clips.filter((c) => c.asset === "fala").sort((a, b) => a.start - b.start);

  it("without an envelope nothing changes: the cut follows the word times", () => {
    const p0 = base();
    const d = buildScript(p0, sources, scripts);
    expect(deleteTokens(p0, sources, d, keysOf(d, "hoje", "vamos"), scripts)).toEqual(deleteTokens(p0, sources, d, keysOf(d, "hoje", "vamos")));
  });

  it("the cut moves past the real tail of the kept word and before the real attack of the next", () => {
    const p0 = base();
    const d = buildScript(p0, sources, withEnv);
    const p = deleteTokens(p0, sources, d, keysOf(d, "hoje", "vamos"), withEnv);
    const [a, b] = speechClips(p);
    // Out edge: 1.5 (the first quiet frame after the tail at 1.47), not today's 1.433.
    expect(a!.in + lengthOf(a!, sources, p.assets)).toBeCloseTo(1.5, 6);
    // In edge: 2.4 (quiet up to the attack at 2.43), not today's 2.433.
    expect(b!.in).toBeCloseTo(2.4, 6);
    // On whole frames of the timeline, butted.
    expect(b!.start * 30).toBeCloseTo(Math.round(b!.start * 30), 6);
    expect(b!.start).toBeCloseTo(a!.start + lengthOf(a!, sources, p.assets), 6);
    // The report says both seams are clean.
    const r = cutReport(p0, sources, d, keysOf(d, "hoje", "vamos"), withEnv);
    expect(r).toHaveLength(1);
    expect(r[0]!.seamOut!.quality).toBe("clean");
    expect(r[0]!.seamIn!.quality).toBe("clean");
    expect(r[0]!.before!.text).toBe("pessoal");
    expect(r[0]!.after!.text).toBe("falar");
  });

  it("captions still follow the clips", () => {
    const p0 = captionsFromScript(base(), sources, buildScript(base(), sources, withEnv));
    const d = buildScript(p0, sources, withEnv);
    const p = deleteTokens(p0, sources, d, keysOf(d, "hoje", "vamos"), withEnv);
    const said = p.subtitles.items.flatMap((s) => s.words?.map((w) => w.text) ?? []);
    expect(said).not.toContain("hoje");
    expect(said).toContain("falar");
    const falar = p.subtitles.items.flatMap((s) => s.words ?? []).find((w) => w.text === "falar")!;
    const b = speechClips(p)[1]!;
    expect(falar.start).toBeGreaterThanOrEqual(b.start - 1e-6);
  });

  it("delete then restore gives back the original clip", () => {
    const p0 = base();
    const d = buildScript(p0, sources, withEnv);
    const p = deleteTokens(p0, sources, d, keysOf(d, "hoje", "vamos"), withEnv);
    const d2 = buildScript(p, sources, withEnv);
    const back = restoreTokens(p, sources, d2, d2.tokens.filter((k) => k.cut && (k.text === "hoje" || k.text === "vamos")).map((k) => k.key), withEnv);
    expect(speechClips(back)).toHaveLength(1);
    expect(speechClips(back)[0]).toMatchObject({ id: "c1", in: 0, start: 0 });
    expect(lengthOf(speechClips(back)[0]!, sources, back.assets)).toBeCloseTo(10, 6);
  });

  it("restoring part of a cut places the edge next to the words that stay cut where it is quiet", () => {
    const p0 = base();
    const d = buildScript(p0, sources, withEnv);
    const p = deleteTokens(p0, sources, d, keysOf(d, "pessoal", "hoje", "vamos"), withEnv);
    const d2 = buildScript(p, sources, withEnv);
    const back = restoreTokens(p, sources, d2, d2.tokens.filter((k) => k.cut && k.text === "pessoal").map((k) => k.key), withEnv);
    const clips = speechClips(back);
    // "pessoal" came back after "Olá": its sound runs to 1.47, so the piece ends at a quiet frame after it.
    const first = clips[0]!;
    const end = first.in + lengthOf(first, sources, back.assets);
    expect(end).toBeGreaterThanOrEqual(1.47 + 0.03 - 1e-6);
    expect(end).toBeLessThanOrEqual(1.54 + 1e-6);
  });

  it("a clip at another speed and frame rate: the cut stays on the frame grid", () => {
    for (const fps of [24, 25, 30, 60]) {
      const p0 = base();
      p0.format.fps = fps;
      p0.clips[0]!.speed = 1.5;
      const d = buildScript(p0, sources, withEnv);
      const r = cutReport(p0, sources, d, keysOf(d, "hoje", "vamos"), withEnv)[0]!;
      const p = deleteTokens(p0, sources, d, keysOf(d, "hoje", "vamos"), withEnv);
      const [a, b] = speechClips(p);
      // The edges the refiner chose are the ones the cut made (no frame drift).
      expect(a!.in + lengthOf(a!, sources, p.assets) * 1.5).toBeCloseTo(r.from, 6);
      expect(b!.in).toBeCloseTo(r.to, 6);
      expect(b!.start * fps).toBeCloseTo(Math.round(b!.start * fps), 6);
    }
  });
});

describe("the script after a freeze frame", () => {
  const withStill = (): Project => ({ ...base(), assets: [...base().assets, { id: "still", type: "image", path: "stills/fala-00-00-02-00.png" }] });
  const srcs = new Map<string, SourceInfo>([...sources, ["still", { kind: "image", duration: 0, width: 1080, height: 1920, hasAudio: false }]]);

  it("the text is the same before and after; the still has no words; a cut by text after it still lands", () => {
    const before = buildScript(withStill(), srcs, scripts);
    const r = freezeFrame(withStill(), srcs, "c1", 2, "still")!;
    const after = buildScript(r.project, srcs, scripts);
    expect(words(after)).toEqual(words(before));
    // Both pieces keep the transcript id; the still has none.
    expect(r.project.clips.filter((c) => c.asset === "fala").map((c) => c.transcript)).toEqual(["t1", "t1"]);
    expect(r.project.clips.find((c) => c.id === r.stillId)!.transcript).toBeUndefined();
    // The words after the cut play 3 s later.
    expect(after.tokens.find((k) => k.text === "falar")!.start).toBeCloseTo(before.tokens.find((k) => k.text === "falar")!.start + FREEZE_SECONDS, 3);
    const cutDone = deleteTokens(r.project, srcs, after, keysOf(after, "edição"), scripts);
    const doc = buildScript(cutDone, srcs, scripts);
    expect(words(doc)).toEqual(TEXTS.filter((w) => w !== "edição"));
    expect(cutDone.clips.find((c) => c.id === r.stillId)).toMatchObject({ start: 2, duration: FREEZE_SECONDS });
  });
});
