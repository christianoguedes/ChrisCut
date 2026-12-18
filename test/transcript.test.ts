/**
 * Transcripts and automatic cuts: the pure functions shared by the server, the
 * chat tools and the Transcrição screen (pauses, padding, merging, edge cuts,
 * clean text, insertion with captions mapped across the cuts).
 */
import { describe, expect, it } from "vitest";
import { t } from "../src/i18n/index.js";
import { captionGroups } from "../src/core/captions.js";
import { deleteClip, moveClip, moveSubtitle, splitClip, syncLinked, trimEnd, unlinkCaptions } from "../src/core/edit.js";
import { cleanText, insertTranscribed, keptRanges, pauseCuts, tightenWords, trimWordsToSpeech, type CutSuggestion, type Transcript, type TranscriptAnalysis, type TranscriptWord } from "../src/core/transcript.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { fakeEnvelope } from "./helpers.js";
import { AIR_IN, AIR_OUT } from "../src/core/cut-refine.js";

/** Words as [text, start, end] (or [text, start, end, "event"]). */
function tr(words: [string, number, number, ("word" | "event")?][], duration = 10): Transcript {
  return {
    assetId: "v",
    language: "por",
    duration,
    model: "scribe_v1",
    createdAt: "2026-12-08T00:00:00.000Z",
    words: words.map(([text, start, end, type], id): TranscriptWord => ({ id, text, start, end, type: type ?? "word" })),
  };
}

const cut = (id: string, from: number, to: number, tt: Transcript, extra: Partial<CutSuggestion> = {}): CutSuggestion => ({
  id,
  reason: "repeticao",
  from,
  to,
  start: tt.words[from].start,
  end: tt.words[to].end,
  enabled: true,
  ...extra,
});

const analysis = (display: Record<number, string>, cuts: CutSuggestion[] = []): TranscriptAnalysis => ({ display, cuts, createdAt: "2026-12-08T00:00:00.000Z" });

// "olá pessoal ... é ... hoje vamos falar hoje vamos falar de ciência"
const T = tr(
  [
    ["olá", 1.0, 1.4], // 0
    ["pessoal", 1.5, 2.0], // 1
    ["é", 3.5, 3.8], // 2   (1.5 s pause before)
    ["hoje", 4.0, 4.3], // 3
    ["vamos", 4.35, 4.7], // 4
    ["falar", 4.75, 5.1], // 5
    ["hoje", 5.6, 5.9], // 6
    ["vamos", 5.95, 6.3], // 7
    ["falar", 6.35, 6.7], // 8
    ["de", 6.75, 6.9], // 9
    ["ciência", 6.95, 7.6], // 10
    ["(risos)", 7.7, 8.2, "event"], // 11
  ],
  9,
);

const base = (extra: object = {}): Project =>
  parseProject({
    format: { fps: 30 },
    assets: [
      { id: "v", type: "video", path: "v.mp4" },
      { id: "other", type: "video", path: "o.mp4" },
    ],
    tracks: [{ id: "v1" }],
    clips: [],
    ...extra,
  });

describe("pauseCuts", () => {
  it("finds pauses longer than the minimum, leaving the padding next to the words", () => {
    const p = pauseCuts(T, 0.7, 0.1);
    expect(p.map((c) => c.id)).toEqual(["p-1", "p1", "p11"]);
    expect(p[0]).toMatchObject({ reason: "pausa", from: -1, to: 0, start: 0, end: 0.9, enabled: true });
    expect(p[1]).toMatchObject({ from: 1, to: 2, start: 2.1, end: 3.4 });
    expect(p[2]).toMatchObject({ from: 11, to: 12, start: 8.3, end: 9 });
  });

  it("nothing below the threshold; no words, no cuts", () => {
    expect(pauseCuts(T, 2)).toEqual([]);
    expect(pauseCuts(tr([]), 0.1)).toEqual([]);
    // 0.5 s gap between "falar" and "hoje" counts at 0.4, not at 0.5.
    expect(pauseCuts(T, 0.4).map((c) => c.id)).toContain("p5");
    expect(pauseCuts(T, 0.5).map((c) => c.id)).not.toContain("p5");
  });

  it("default padding is 0.12 s", () => {
    expect(pauseCuts(T, 0.7)[1]).toMatchObject({ start: 2.12, end: 3.38 });
  });
});

describe("keptRanges", () => {
  it("no cuts, no pause rule: the whole media", () => {
    expect(keptRanges(T, [], { pauseMin: null })).toEqual([{ start: 0, end: 9 }]);
  });

  it("pause rule cuts the silences", () => {
    expect(keptRanges(T, [], { pauseMin: 0.7, pad: 0.1 })).toEqual([
      { start: 0.9, end: 2.1 },
      { start: 3.4, end: 8.3 },
    ]);
  });

  it("a word cut takes the silence around it, keeping the padding (or half a short gap)", () => {
    // Cut the first take "hoje vamos falar" (3..5): gap before is 0.2 (keep 0.1), after is 0.5 (keep 0.1).
    const r = keptRanges(T, [cut("c1", 3, 5, T)], { pauseMin: null, pad: 0.1 });
    expect(r).toEqual([
      { start: 0, end: 3.9 },
      { start: 5.5, end: 9 },
    ]);
    // Tight gaps: half of it on each side.
    const r2 = keptRanges(T, [cut("c1", 4, 4, T)], { pauseMin: null, pad: 0.1 });
    expect(r2).toEqual([
      { start: 0, end: 4.325 },
      { start: 4.725, end: 9 },
    ]);
  });

  it("disabled cuts are ignored; overlapping and touching cuts merge", () => {
    expect(keptRanges(T, [cut("c1", 3, 5, T, { enabled: false })], { pauseMin: null })).toEqual([{ start: 0, end: 9 }]);
    const merged = keptRanges(T, [cut("c1", 2, 3, T), cut("c2", 3, 5, T), cut("c3", 4, 4, T)], { pauseMin: null, pad: 0.1 });
    expect(merged).toEqual([
      { start: 0, end: 2.1 },
      { start: 5.5, end: 9 },
    ]);
    // Adjacent words cut separately leave nothing between them.
    const adj = keptRanges(T, [cut("c1", 3, 3, T), cut("c2", 4, 5, T)], { pauseMin: null, pad: 0.1 });
    expect(adj).toEqual([
      { start: 0, end: 3.9 },
      { start: 5.5, end: 9 },
    ]);
  });

  it("cuts at the edges remove up to the start/end of the media", () => {
    expect(keptRanges(T, [cut("c1", 0, 1, T)], { pauseMin: null, pad: 0.1 })).toEqual([{ start: 3.4, end: 9 }]);
    expect(keptRanges(T, [cut("c1", 11, 11, T, { reason: "som" })], { pauseMin: null, pad: 0.1 })).toEqual([{ start: 0, end: 7.65 }]);
    expect(keptRanges(T, [cut("c1", 0, 11, T)], { pauseMin: null })).toEqual([]);
  });

  it("drops slivers shorter than 2 frames at 30 fps", () => {
    const tt2 = tr([["a", 0, 1], ["b", 1.05, 1.08], ["c", 1.1, 2]], 2);
    // Cutting a and c leaves only the tiny "b" (0.06 s with padding clipped) → dropped.
    const r = keptRanges(tt2, [cut("x", 0, 0, tt2), cut("y", 2, 2, tt2)], { pauseMin: null, pad: 0.01 });
    expect(r).toEqual([]);
  });

  it("a pause turned off by the user stays; an enabled pause cut passed in is applied", () => {
    const off: CutSuggestion = { ...pauseCuts(T, 0.7, 0.1)[1], enabled: false };
    expect(keptRanges(T, [off], { pauseMin: 0.7, pad: 0.1 })).toEqual([{ start: 0.9, end: 8.3 }]);
    const on = pauseCuts(T, 0.7, 0.1)[1];
    expect(keptRanges(T, [on], { pauseMin: null, pad: 0.1 })).toEqual([
      { start: 0, end: 2.1 },
      { start: 3.4, end: 9 },
    ]);
  });

  it("UI style: pause cuts computed by the caller, toggled, passed in `cuts` with pauseMin null; never counted twice", () => {
    const pauses = pauseCuts(T, 0.4, 0.1); // p-1, p1, p5, p11
    expect(pauses.map((c) => c.id)).toEqual(["p-1", "p1", "p5", "p11"]);
    const toggled = pauses.map((c) => (c.id === "p5" ? { ...c, enabled: false } : c));
    const ui = keptRanges(T, toggled, { pauseMin: null, pad: 0.1 });
    expect(ui).toEqual([
      { start: 0.9, end: 2.1 },
      { start: 3.4, end: 8.3 },
    ]);
    // The same cuts plus the rule with the same threshold: identical result (union, no double count).
    expect(keptRanges(T, toggled, { pauseMin: 0.4, pad: 0.1 })).toEqual(ui);
    // Leading pause: ends at/before the first word; trailing: starts after the last one.
    expect(pauses[0]).toMatchObject({ from: -1, to: 0, start: 0 });
    expect(pauses[0].end).toBeLessThanOrEqual(T.words[0].start);
    expect(pauses.at(-1)).toMatchObject({ from: 11, to: 12, end: 9 });
  });

  it("duration 0 falls back to the end of the last word", () => {
    const tt3 = { ...tr([["a", 0.5, 1]]), duration: 0 };
    expect(keptRanges(tt3, [], { pauseMin: 0.3, pad: 0.1 })).toEqual([{ start: 0.4, end: 1 }]);
  });
});

describe("cleanText", () => {
  it("display text for kept words, verbatim fallback, cut words and events left out", () => {
    const a = analysis({ 0: "Olá,", 1: "pessoal!", 2: "", 6: "Hoje", 10: "ciência." });
    const cuts = [cut("c1", 3, 5, T)];
    expect(cleanText(T, a, cuts)).toBe("Olá, pessoal! Hoje vamos falar de ciência.");
    // A disabled cut brings its words back verbatim.
    expect(cleanText(T, a, [{ ...cuts[0], enabled: false }])).toBe("Olá, pessoal! hoje vamos falar Hoje vamos falar de ciência.");
    // Without analysis: verbatim, no events.
    expect(cleanText(T, null, [])).toBe("olá pessoal é hoje vamos falar hoje vamos falar de ciência");
    // An event with a display text shows.
    expect(cleanText(T, analysis({ 11: "(risos)" }), [cut("c1", 0, 9, T)])).toBe("ciência (risos)");
  });

  it("pause cuts never remove words", () => {
    expect(cleanText(T, null, pauseCuts(T, 0.3))).toBe(cleanText(T, null, []));
  });
});

describe("insertTranscribed", () => {
  const a = analysis({ 0: "Olá,", 1: "pessoal!", 2: "", 6: "Hoje", 10: "ciência." });
  const cuts = [cut("c1", 3, 5, T)];

  it("one clip per kept range, back to back on frames, valid project, input untouched", () => {
    const p0 = base();
    const before = JSON.stringify(p0);
    const p = insertTranscribed(p0, { assetId: "v", transcript: T, analysis: a, cuts, options: { pauseMin: 0.7, pad: 0.1 }, at: 2, captions: false });
    expect(JSON.stringify(p0)).toBe(before);
    expect(() => parseProject(p)).not.toThrow();
    // kept: [0.9, 2.1], [3.4, 3.9], [5.5, 8.3]
    const clips = p.clips;
    expect(clips.map((c) => c.track)).toEqual(["v1", "v1", "v1"]);
    expect(clips.map((c) => c.asset)).toEqual(["v", "v", "v"]);
    expect(clips.map((c) => c.in)).toEqual([0.9, 3.4, 5.5]);
    expect(clips[0].start).toBe(2);
    for (let i = 0; i + 1 < clips.length; i++) {
      const end = clips[i].start + clips[i].out! - clips[i].in;
      expect(end).toBeCloseTo(clips[i + 1].start, 6);
      expect(Math.abs(clips[i + 1].start * 30 - Math.round(clips[i + 1].start * 30))).toBeLessThan(1e-6);
    }
    const last = clips.at(-1)!;
    expect(last.start + last.out! - last.in).toBeCloseTo(2 + 1.2 + 0.5 + 2.8, 1);
    expect(p.subtitles.items).toEqual([]);
  });

  it("with the file's envelope each clip starts and ends where it is quiet, still butted on whole frames", () => {
    // The sound as the transcript says, except "pessoal" really runs to 2.15 and "é" starts at 3.33.
    const env = fakeEnvelope(9, T.words.map((w) => [w.id === 2 ? 3.33 : w.start, w.id === 1 ? 2.15 : w.end] as [number, number]));
    const p = insertTranscribed(base(), { assetId: "v", transcript: T, analysis: a, cuts, options: { pauseMin: 0.7, pad: 0.1, envelope: env }, at: 2, captions: true });
    const clips = p.clips;
    expect(clips).toHaveLength(3);
    // The first clip starts in the quiet before "olá", AIR_IN before it, and ends after the real tail of "pessoal".
    expect(clips[0]!.in).toBeCloseTo(1 - AIR_IN, 6);
    expect(clips[0]!.out!).toBeGreaterThanOrEqual(2.15 + 0.03 - 1e-6);
    // AIR_OUT of the silence after it, to the nearest whole frame.
    expect(clips[0]!.out!).toBeCloseTo(2.15 + AIR_OUT, 1);
    expect(Math.abs(clips[0]!.out! - (2.15 + AIR_OUT))).toBeLessThanOrEqual(1 / 60 + 1e-6);
    // The second starts before the real attack of "é".
    expect(clips[1]!.in).toBeLessThanOrEqual(3.33 - 0.03 + 1e-6);
    expect(clips[1]!.in).toBeGreaterThan(3.1);
    for (let i = 0; i < clips.length; i++) {
      // Whole frames, to the microsecond the times are stored with (× 30).
      const len = clips[i]!.out! - clips[i]!.in;
      expect(len * 30).toBeCloseTo(Math.round(len * 30), 4);
      expect(clips[i]!.start * 30).toBeCloseTo(Math.round(clips[i]!.start * 30), 4);
      if (i + 1 < clips.length) expect(clips[i]!.start + len).toBeCloseTo(clips[i + 1]!.start, 5);
    }
    // Every caption word lies inside the clip that plays it.
    for (const it of p.subtitles.items) {
      const c = clips.find((x) => x.id === it.clip)!;
      for (const w of it.words ?? []) {
        expect(w.start).toBeGreaterThanOrEqual(c.start - 1e-6);
        expect(w.end).toBeLessThanOrEqual(c.start + c.out! - c.in + 1e-6);
      }
    }
  });

  it("uses a free track holding video, else a new one on top", () => {
    const busy = base({ clips: [{ id: "c1", asset: "other", track: "v1", start: 0, out: 5 }] });
    const p = insertTranscribed(busy, { assetId: "v", transcript: T, analysis: null, cuts: [], options: { pauseMin: null }, at: 1, captions: false });
    expect(p.tracks.map((tt4) => tt4.id)).toEqual(["v1", "v2"]);
    expect(p.clips.filter((c) => c.asset === "v").map((c) => c.track)).toEqual(["v2"]);
    expect(p.clips.find((c) => c.id === "c2")).toMatchObject({ start: 1, in: 0, out: 9 });
    // After the existing clip: same track.
    const after = insertTranscribed(busy, { assetId: "v", transcript: T, analysis: null, cuts: [], options: { pauseMin: null }, at: 5, captions: false });
    expect(after.tracks.length).toBe(1);
    expect(after.clips.at(-1)).toMatchObject({ track: "v1", start: 5 });
    // A project without tracks gets one.
    const none = insertTranscribed(base({ tracks: [] }), { assetId: "v", transcript: T, analysis: null, cuts: [], options: { pauseMin: null }, at: 0, captions: false });
    expect(none.tracks).toHaveLength(1);
    expect(() => parseProject(none)).not.toThrow();
  });

  it("captions: clean words mapped to timeline time across the cuts, grouped, replacing overlapped subtitles", () => {
    const p0 = base({
      subtitles: {
        style: { wordsPerGroup: 3 },
        items: [
          { start: 0, end: 1.5, text: "antes" },
          { start: 3, end: 4, text: "velha" },
          { start: 30, end: 31, text: "depois" },
        ],
      },
    });
    const p = insertTranscribed(p0, { assetId: "v", transcript: T, analysis: a, cuts, options: { pauseMin: 0.7, pad: 0.1 }, at: 2, captions: true });
    expect(() => parseProject(p)).not.toThrow();
    const items = p.subtitles.items;
    expect(items[0].text).toBe("antes");
    expect(items.at(-1)!.text).toBe("depois");
    expect(items.map((i) => i.text)).not.toContain("velha");
    const mine = items.slice(1, -1);
    expect(mine.map((i) => i.text)).toEqual(["Olá, pessoal!", "Hoje vamos falar", "de ciência."]);
    // Sorted, ids unique, words inside their items.
    for (let i = 0; i + 1 < items.length; i++) expect(items[i].start).toBeLessThanOrEqual(items[i + 1].start);
    expect(new Set(mine.map((i) => i.id)).size).toBe(mine.length);
    expect(mine.every((i) => /^s\d+$/.test(i.id!))).toBe(true);
    // Timing: "Olá" at source 1.0 → kept piece [0.9, 2.1] starts at 2 → timeline 2.1.
    expect(mine[0].words![0]).toEqual({ text: "Olá,", start: 2.1, end: 2.5 });
    // "Hoje" (source 5.6) is in piece 3 (in 5.5) which starts at 2 + 1.2 + 0.5 = 3.7 (snapped to frames).
    const piece3 = p.clips[2];
    expect(mine[1].words![0].start).toBeCloseTo(piece3.start + (5.6 - piece3.in), 6);
    for (const it of mine) {
      expect(it.start).toBe(it.words![0].start);
      expect(it.end).toBeGreaterThanOrEqual(it.words!.at(-1)!.end);
      expect(it.end).toBeLessThanOrEqual(p.clips.at(-1)!.start + p.clips.at(-1)!.out! - p.clips.at(-1)!.in + 1e-6);
    }
    // The animated subtitles keep the phrases as made here.
    const groups = captionGroups(p).filter((g) => g.item >= 1 && g.item <= mine.length);
    expect(groups.map((g) => g.words.map((w) => w.text).join(" "))).toEqual(mine.map((i) => i.text));
  });

  it("captions follow wordsPerGroup and sentence ends", () => {
    const tt5 = tr([
      ["um", 0, 0.2],
      ["dois", 0.25, 0.5],
      ["três", 0.55, 0.8],
      ["quatro", 0.85, 1.1],
      ["cinco", 1.15, 1.4],
      ["seis.", 1.45, 1.7],
      ["Sete", 1.75, 2],
    ], 2);
    const p = insertTranscribed(base({ subtitles: { style: { wordsPerGroup: 2 } } }), { assetId: "v", transcript: tt5, analysis: null, cuts: [], options: { pauseMin: null }, at: 0, captions: true });
    expect(p.subtitles.items.map((i) => i.text)).toEqual(["um dois", "três quatro", "cinco seis.", "Sete"]);
  });

  it("words inside a removed pause range or overlapping keep order and validity", () => {
    const tt6 = tr([["a", 0, 0.5], ["b", 0.4, 0.6], ["c", 3, 3.5]], 4);
    const p = insertTranscribed(base(), { assetId: "v", transcript: tt6, analysis: null, cuts: [], options: { pauseMin: 1, pad: 0.1 }, at: 0, captions: true });
    expect(() => parseProject(p)).not.toThrow();
    const ws = p.subtitles.items.flatMap((i) => i.words!);
    for (let i = 0; i + 1 < ws.length; i++) expect(ws[i].end).toBeLessThanOrEqual(ws[i + 1].start + 1e-9);
  });

  it("extends an explicit project duration; refuses images and missing assets; nothing left is an error", () => {
    const p = insertTranscribed(base({ duration: 1 }), { assetId: "v", transcript: T, analysis: null, cuts: [], options: { pauseMin: null }, at: 0, captions: false });
    expect(p.duration).toBe(9);
    expect(() => insertTranscribed(base(), { assetId: "nope", transcript: T, analysis: null, cuts: [], options: { pauseMin: null }, at: 0, captions: false })).toThrow(t("edit.noAsset", { assetId: "nope" }));
    const img = base({ assets: [{ id: "v", type: "image", path: "a.png" }] });
    expect(() => insertTranscribed(img, { assetId: "v", transcript: T, analysis: null, cuts: [], options: { pauseMin: null }, at: 0, captions: false })).toThrow(/video/);
    expect(() => insertTranscribed(base(), { assetId: "v", transcript: T, analysis: null, cuts: [cut("x", 0, 11, T)], options: { pauseMin: null }, at: 0, captions: false })).toThrow(/nothing of the video is left/);
  });
});

describe("captions linked to the clips", () => {
  const ins = (p: Project, at = 2) =>
    insertTranscribed(p, { assetId: "v", transcript: T, analysis: null, cuts: [], options: { pauseMin: 0.7, pad: 0.1 }, at, captions: true });

  it("each caption belongs to the piece that plays it; pieces share the transcription id", () => {
    const p = ins(base());
    expect(p.clips.length).toBeGreaterThan(1);
    const group = p.clips[0].transcript;
    expect(group).toMatch(/^tr\d+$/);
    expect(p.clips.every((c) => c.transcript === group)).toBe(true);
    for (const it of p.subtitles.items) {
      const c = p.clips.find((x) => x.id === it.clip)!;
      expect(c).toBeTruthy();
      expect(it.start).toBeGreaterThanOrEqual(c.start - 1e-6);
      expect(it.end).toBeLessThanOrEqual(c.start + (c.out! - c.in) + 1e-6);
    }
  });

  it("move, split, trim and delete carry the captions along", () => {
    const p = ins(base());
    const c = p.clips[0];
    const mine = p.subtitles.items.filter((it) => it.clip === c.id);
    expect(mine.length).toBeGreaterThan(0);
    // Move 3 s later.
    const moved = syncLinked(p, moveClip(p, c.id, c.start + 3));
    const after = moved.subtitles.items.filter((it) => it.clip === c.id);
    expect(after.map((it) => it.start)).toEqual(mine.map((it) => +(it.start + 3).toFixed(6)));
    expect(after[0].words![0].start).toBeCloseTo(mine[0].words![0].start + 3, 6);
    // Delete: its captions go.
    const del = syncLinked(p, deleteClip(p, c.id));
    expect(del.subtitles.items.some((it) => it.clip === c.id)).toBe(false);
    expect(del.subtitles.items.length).toBe(p.subtitles.items.length - mine.length);
    // Split in the middle of "olá pessoal" (source 1.45 → timeline): "pessoal" goes with the new piece.
    const at = c.start + (1.45 - c.in);
    const { project: cut, newId } = splitClip(p, {}, c.id, at);
    const split = syncLinked(p, cut);
    const words = split.subtitles.items.filter((it) => it.clip === c.id || it.clip === newId).flatMap((it) => it.words!.map((w) => [w.text, it.clip]));
    expect(words).toEqual([["olá", c.id], ["pessoal", newId]]);
    // Trim the end before "pessoal": the caption loses the word.
    const trimmed = syncLinked(p, trimEnd(p, {}, c.id, at));
    expect(trimmed.subtitles.items.filter((it) => it.clip === c.id).map((it) => it.text)).toEqual(["olá"]);
  });

  it("dragging a linked caption moves its clip and the other captions; unlinked captions move alone", () => {
    const p = ins(base());
    const c = p.clips.find((x) => x.id === p.subtitles.items[1].clip)!;
    const caps = p.subtitles.items.filter((it) => it.clip === c.id);
    const i = p.subtitles.items.indexOf(caps[0]);
    const dragged = syncLinked(p, moveSubtitle(p, i, caps[0].start + 1));
    expect(dragged.clips.find((x) => x.id === c.id)!.start).toBeCloseTo(c.start + 1, 6);
    for (const it of caps) expect(dragged.subtitles.items.find((x) => x.id === it.id)!.start).toBeCloseTo(it.start + 1, 6);
    const free = unlinkCaptions(p, [c.id]);
    const j = free.subtitles.items.findIndex((x) => x.id === caps[0].id);
    const alone = syncLinked(free, moveSubtitle(free, j, caps[0].start + 1));
    expect(alone.clips.find((x) => x.id === c.id)!.start).toBe(c.start);
  });
});

describe("words trimmed to the detected speech (local transcripts)", () => {
  const w = (id: number, text: string, start: number, end: number, type: TranscriptWord["type"] = "word"): TranscriptWord => ({ id, text, start, end, type });

  it("whisper's back-to-back words get the silences between them, so the pause cut finds them", () => {
    // "hoje" carries 1.5 s of silence after it; "vamos" 0.6 s before it.
    const words = [w(0, "Olá", 0, 0.5), w(1, "hoje", 0.5, 2.5), w(2, "vamos", 2.5, 3.6), w(3, "falar.", 3.6, 4.2)];
    const tt = (list: TranscriptWord[]): Transcript => ({ assetId: "a", language: "pt", duration: 4.2, words: list, model: "m", createdAt: "" });
    expect(pauseCuts(tt(words), 0.5)).toEqual([]);
    const trimmed = trimWordsToSpeech(words, [[0.05, 1.0], [3.1, 4.15]]);
    expect(trimmed.map((x) => [x.start, x.end])).toEqual([[0, 0.5], [0.5, 1.12], [3.05, 3.6], [3.6, 4.2]]);
    // Ids, texts and the order stay: analyses and cuts refer to the words by id.
    expect(trimmed.map((x) => [x.id, x.text])).toEqual(words.map((x) => [x.id, x.text]));
    const cuts = pauseCuts(tt(trimmed), 0.5);
    expect(cuts.length).toBe(1);
    expect(cuts[0].reason).toBe("pausa");
    expect(pauseCuts(tt(trimmed), 3)).toEqual([]);
  });

  it("leaves alone a word with no detected speech, sound events and everything when nothing was detected", () => {
    const words = [w(0, "baixinho", 0, 1), w(1, "(risos)", 1, 3, "event"), w(2, "fim", 3, 5)];
    expect(trimWordsToSpeech(words, [])).toBe(words);
    const out = trimWordsToSpeech(words, [[3.5, 4]]);
    expect(out[0]).toBe(words[0]);
    expect(out[1]).toBe(words[1]);
    expect([out[2].start, out[2].end]).toEqual([3.45, 4.12]);
    // Never shorter than a blip, never outside its own time.
    const tiny = trimWordsToSpeech([w(0, "a", 0, 2)], [[1.99, 2.5]])[0];
    expect(tiny.end - tiny.start).toBeGreaterThanOrEqual(0.08 - 1e-9);
    expect(tiny.start).toBeGreaterThanOrEqual(0);
    expect(tiny.end).toBeLessThanOrEqual(2);
  });
});

describe("words tightened to the voice's islands (round 2, W3)", () => {
  const w = (id: number, text: string, start: number, end: number, type: TranscriptWord["type"] = "word"): TranscriptWord => ({ id, text, start, end, type });

  it("a word starts and ends with the voice under it; the pauses show; ids stay", () => {
    // "Gente," reported 26.14–26.49, the voice starts at 26.44 (the clip that showed C2).
    const words = [w(0, "fim", 25.5, 26.14), w(1, "Gente,", 26.14, 26.49), w(2, "olha", 26.49, 26.9)];
    const out = tightenWords(words, [[25.5, 25.9], [26.44, 26.85]]);
    expect(out.map((x) => [x.id, x.text])).toEqual(words.map((x) => [x.id, x.text]));
    expect([out[0].start, out[0].end]).toEqual([25.5, 26.02]);
    // Where the voice starts (made TRIM_MIN_WORD long: only 50 ms of it are inside the word's time).
    expect(out[1].start).toBeCloseTo(26.41, 6);
    expect(out[1].end).toBe(26.49);
    expect(out[2].end).toBe(26.9);
    const tt = (list: TranscriptWord[]): Transcript => ({ assetId: "a", language: "pt", duration: 27, words: list, model: "m", createdAt: "" });
    // The silence between "fim" and "Gente," is a pause now.
    expect(pauseCuts(tt(out), 0.3).length).toBe(pauseCuts(tt(words), 0.3).length + 1);
  });

  it("a word with no voice under it keeps its time and is marked loose; events stay as they are", () => {
    // "pra" sits in a sound effect, the voice is silent there.
    const words = [w(0, "vou", 24, 24.32), w(1, "pra", 24.32, 24.81), w(2, "(efeito)", 24.81, 25, "event"), w(3, "casa", 25, 25.4)];
    const out = tightenWords(words, [[24, 24.3], [25.02, 25.4]]);
    expect(out[1]).toEqual({ ...words[1], loose: true });
    expect(out[2]).toBe(words[2]);
    // Tightened again (a newer envelope), the mark is worked out afresh.
    expect(tightenWords(out, [[24, 24.9]])[1].loose).toBeUndefined();
  });

  it("an island across one edge only is the neighbour's sound unless it covers half the word", () => {
    // "Meu" 46.78–47.48: the voice of "aqui" runs 40 ms into it, then silence.
    const words = [w(0, "aqui", 46.63, 46.78), w(1, "Meu", 46.78, 47.48)];
    const out = tightenWords(words, [[46.575, 46.82]]);
    expect(out[1].loose).toBe(true);
    expect([out[1].start, out[1].end]).toEqual([46.78, 47.48]);
    // Half the word: it counts.
    // Half the word: it counts (the start goes back at most TRIM_LEAD).
    expect(tightenWords([w(0, "x", 1, 1.4)], [[0.8, 1.25]])[0]).toMatchObject({ start: 0.95, end: 1.37 });
  });

  it("never before the word before it ends, never shorter than a blip, nothing when there are no islands", () => {
    const words = [w(0, "a", 1, 1.5), w(1, "b", 1.5, 2)];
    const out = tightenWords(words, [[1, 1.52], [1.53, 1.56]]);
    expect(out[1].start).toBeGreaterThanOrEqual(out[0].end);
    expect(out[1].end - out[1].start).toBeGreaterThanOrEqual(0.08 - 1e-9);
    expect(tightenWords(words, [])).toBe(words);
  });
});
