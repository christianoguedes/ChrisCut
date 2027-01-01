/**
 * The Text workspace's journey logic (src/core/text-journey.ts, docs/TEXT-JOURNEY.md 6.1):
 * Sources, a file's passages, the review of the cuts per level, "hide the jumps" and the
 * per-step suggestions. Pure: no browser, no disk.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lengthOf, setAnimated, setPropAt, syncLinked, toggleKeyframe, updateClip } from "../src/core/edit.js";
import { buildScript, captionsFromScript, deleteTokens, type ScriptDoc, type ScriptSources } from "../src/core/script.js";
import {
  applyJumpZoom, applyReview, applySources, assetDoc, JUMP_ZOOM, LEVEL_KINDS, levelSavings, recommendLevel, removeJumpZoom, reviewCuts, reviewSavings, sourceRows, stepSuggestions,
  type ReviewCut,
} from "../src/core/text-journey.js";
import type { SourceInfo } from "../src/core/timeline.js";
import { DEFAULT_PAD, type CutSuggestion, type StepSuggestion, type Transcript, type TranscriptAnalysis } from "../src/core/transcript.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { fakeEnvelope } from "./helpers.js";

const TEXTS = ["Olá", "pessoal", "hoje", "vamos", "falar", "de", "edição", "é", "muito", "fácil"];
/** 0.4 s words every 0.5 s from 0.5 s, with a 2 s silence after "falar" (word 4). */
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
const NUMS = ["um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez"];
const LETTERS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];

const video = (duration = 10, hasAudio = true): SourceInfo => ({ kind: "video", duration, width: 1080, height: 1920, hasAudio });
const sources = new Map<string, SourceInfo>([
  ["fala", video()],
  ["outra", video()],
  ["nova", video()],
  ["broll", video(10, false)],
  ["voz", { kind: "audio", duration: 10, width: 0, height: 0, hasAudio: true }],
]);
const scripts: ScriptSources = new Map([
  ["fala", { transcript: transcript("fala"), analysis: null }],
  ["outra", { transcript: transcript("outra", NUMS), analysis: null }],
  ["nova", { transcript: transcript("nova", LETTERS), analysis: null }],
]);

const assets = [
  { id: "fala", type: "video", path: "fala.mp4" },
  { id: "outra", type: "video", path: "outra.mp4" },
  { id: "nova", type: "video", path: "nova.mp4" },
  { id: "broll", type: "video", path: "broll.mp4" },
  { id: "voz", type: "audio", path: "voz.mp3" },
];
/** fala 0–4 s, outra 4–8 s on v1; b-roll over each on v2; a logo at the end on g. */
const two = (): Project =>
  parseProject({
    format: { fps: 30 },
    assets,
    tracks: [{ id: "v2" }, { id: "v1" }, { id: "g" }],
    clips: [
      { id: "f1", asset: "fala", track: "v1", start: 0, in: 0, out: 4 },
      { id: "o1", asset: "outra", track: "v1", start: 4, in: 0, out: 4 },
      { id: "b1", asset: "broll", track: "v2", start: 1, in: 0, out: 1 },
      { id: "b2", asset: "broll", track: "v2", start: 5, in: 3, out: 4 },
      { id: "logo", asset: "broll", track: "g", start: 8, in: 0, out: 1 },
    ],
    subtitles: { items: [{ id: "free", start: 1.2, end: 1.6, text: "solta" }] },
  });
/** The same with captions made from the text (linked to f1 and o1), and the loose one. */
const twoWithCaptions = (): Project => {
  const p = two();
  const free = p.subtitles.items[0];
  const next = captionsFromScript(p, sources, buildScript(p, sources, scripts));
  next.subtitles.items = [...next.subtitles.items, free].sort((a, b) => a.start - b.start);
  return next;
};

const at = (p: Project, id: string) => p.clips.find((c) => c.id === id)!;
const played = (d: ScriptDoc) => d.tokens.filter((k) => k.kind !== "pause" && !k.cut).map((k) => k.text);
const rowsOf = (p: Project) => sourceRows(p, sources, new Set(scripts.keys()));
const ok = (p: Project) => expect(() => parseProject(structuredClone(p))).not.toThrow();
/** What the store does with the result: a second syncLinked changes nothing. */
const stable = (before: Project, after: Project) => expect(syncLinked(before, after)).toEqual(after);

describe("sourceRows", () => {
  it("lists the files on the timeline first (checked, in order), then the others in library order", () => {
    const p = two();
    const rows = sourceRows(p, sources, new Set(["fala"]));
    expect(rows.map((r) => [r.assetId, r.checked, r.onTimeline])).toEqual([
      ["fala", true, true],
      ["outra", true, true],
      ["nova", false, false],
      // The b-roll has no audio: never a speech clip, listed unchecked.
      ["broll", false, false],
      ["voz", false, false],
    ]);
    expect(rows[0]).toMatchObject({ transcribed: true, hasAudio: true, kind: "video", duration: 10, movable: true });
    expect(rows[1].transcribed).toBe(false);
    expect(rows.find((r) => r.assetId === "broll")!.hasAudio).toBe(false);
    expect(rows.find((r) => r.assetId === "voz")!.kind).toBe("audio");
    expect(rows.every((r) => r.picks === undefined)).toBe(true);
  });

  it("a file in two separate places cannot be moved", () => {
    const p = two();
    p.clips.push({ ...structuredClone(at(p, "f1")), id: "f2", start: 8, in: 5, out: 7 });
    at(p, "logo").start = 10;
    const rows = rowsOf(p);
    expect(rows.slice(0, 2).map((r) => [r.assetId, r.movable])).toEqual([
      ["fala", false],
      ["outra", true],
    ]);
  });

  it("a muted track or a muted clip is not on the timeline", () => {
    const p = two();
    at(p, "o1").audio.muted = true;
    expect(rowsOf(p).filter((r) => r.onTimeline).map((r) => r.assetId)).toEqual(["fala"]);
  });
});

describe("applySources", () => {
  it("with the draft equal to the timeline returns the same project object", () => {
    const p = twoWithCaptions();
    expect(applySources(p, sources, rowsOf(p))).toBe(p);
    // Moving an unchecked file around, or checking nothing new, is still nothing.
    const rows = rowsOf(p);
    expect(applySources(p, sources, [rows[0], rows[1], rows[4], rows[2], rows[3]])).toBe(p);
    expect(applySources(p, sources, rows.map((r) => ({ ...r, picks: [] })))).toBe(p);
  });

  it("inserts a new file between two: before the next file's first clip, the rest moves right with its captions", () => {
    const p0 = twoWithCaptions();
    const rows = rowsOf(p0);
    const nova = { ...rows.find((r) => r.assetId === "nova")!, checked: true };
    const p = applySources(p0, sources, [rows[0], nova, rows[1]]);
    const added = p.clips.filter((c) => c.asset === "nova");
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ track: "v1", start: 4, in: 0, out: 10 });
    expect(added[0].id).toMatch(/^c\d+$/);
    // fala stays; outra, its b-roll and the logo move 10 s later.
    expect(at(p, "f1").start).toBe(0);
    expect(at(p, "b1").start).toBe(1);
    expect(at(p, "o1").start).toBe(14);
    expect(at(p, "b2").start).toBe(15);
    expect(at(p, "logo").start).toBe(18);
    // Linked captions follow their clips.
    const before = p0.subtitles.items.filter((s) => s.clip === "o1");
    const after = p.subtitles.items.filter((s) => s.clip === "o1");
    expect(after.map((s) => s.start)).toEqual(before.map((s) => s.start + 10));
    expect(after.map((s) => s.text)).toEqual(before.map((s) => s.text));
    expect(p.subtitles.items.filter((s) => s.clip === "f1")).toEqual(p0.subtitles.items.filter((s) => s.clip === "f1"));
    expect(buildScript(p, sources, scripts).blocks.map((b) => b.assetId)).toEqual(["fala", "nova", "outra"]);
    ok(p);
    stable(p0, p);
    // Nothing of the input changed.
    expect(p0).toEqual(twoWithCaptions());
  });

  it("a new file last goes after the last speech clip, on its track", () => {
    const p0 = two();
    const rows = rowsOf(p0);
    const p = applySources(p0, sources, [rows[0], rows[1], { ...rows[2], checked: true }]);
    const added = p.clips.find((c) => c.asset === "nova")!;
    expect(added).toMatchObject({ track: "v1", start: 8 });
    expect(at(p, "logo").start).toBe(18); // it started at the insert point: it moves on
    ok(p);
  });

  it("with an empty timeline the file goes at 0 on a new video track", () => {
    const p0 = parseProject({ format: { fps: 30 }, assets });
    const rows = sourceRows(p0, sources, new Set());
    expect(rows.every((r) => !r.checked)).toBe(true);
    const p = applySources(p0, sources, rows.map((r) => (r.assetId === "fala" || r.assetId === "nova" ? { ...r, checked: true } : r)));
    expect(p.tracks).toHaveLength(1);
    expect(p.clips.map((c) => [c.asset, c.track, c.start, c.out])).toEqual([
      ["fala", p.tracks[0].id, 0, 10],
      ["nova", p.tracks[0].id, 10, 10],
    ]);
    ok(p);
  });

  it("a new project's own empty tracks are used before a new one is made: the lowest that can take a clip", () => {
    const track = (id: string, more: object = {}) => ({ id, name: id, hidden: false, muted: false, locked: false, ...more });
    const rows = (q: Project) => sourceRows(q, sources, new Set()).map((r) => (r.assetId === "fala" ? { ...r, checked: true } : r));
    const fresh = parseProject({ format: { fps: 30 }, assets, tracks: [track("v1"), track("v2"), track("v3")] });
    const p = applySources(fresh, sources, rows(fresh));
    expect(p.tracks.map((x) => x.id)).toEqual(["v1", "v2", "v3"]);
    expect(p.clips.map((c) => [c.asset, c.track, c.start])).toEqual([["fala", "v1", 0]]);
    // A locked or hidden one is passed over; with none free, a new track.
    const locked = parseProject({ format: { fps: 30 }, assets, tracks: [track("v1", { locked: true }), track("v2", { hidden: true }), track("v3")] });
    expect(applySources(locked, sources, rows(locked)).clips[0].track).toBe("v3");
    const none = parseProject({ format: { fps: 30 }, assets, tracks: [track("v1", { locked: true })] });
    const q = applySources(none, sources, rows(none));
    expect(q.tracks).toHaveLength(2);
    expect(q.clips[0].track).toBe(q.tracks[1].id);
    ok(p);
  });

  it("unchecking a file removes its speech clips and closes the gap", () => {
    const p0 = twoWithCaptions();
    const rows = rowsOf(p0);
    const p = applySources(p0, sources, [{ ...rows[0], checked: false }, rows[1]]);
    expect(p.clips.some((c) => c.asset === "fala")).toBe(false);
    expect(at(p, "o1").start).toBe(0);
    expect(at(p, "logo").start).toBe(4);
    // Its captions went with it; outra's moved with outra.
    expect(p.subtitles.items.some((s) => s.clip === "f1")).toBe(false);
    expect(p.subtitles.items.filter((s) => s.clip === "o1").map((s) => s.start)).toEqual(
      p0.subtitles.items.filter((s) => s.clip === "o1").map((s) => s.start - 4),
    );
    expect(buildScript(p, sources, scripts).blocks.map((b) => b.assetId)).toEqual(["outra"]);
    ok(p);
    stable(p0, p);
  });

  it("reordering two files moves the b-roll and the captions inside each stretch with it", () => {
    const p0 = twoWithCaptions();
    const rows = rowsOf(p0);
    const p = applySources(p0, sources, [rows[1], rows[0]]);
    expect(at(p, "o1").start).toBe(0);
    expect(at(p, "b2").start).toBe(1);
    expect(at(p, "f1").start).toBe(4);
    expect(at(p, "b1").start).toBe(5);
    expect(at(p, "logo").start).toBe(8);
    expect(p.subtitles.items.find((s) => s.id === "free")!.start).toBeCloseTo(5.2);
    for (const [clip, d] of [["f1", 4], ["o1", -4]] as const) {
      expect(p.subtitles.items.filter((s) => s.clip === clip).map((s) => s.start)).toEqual(
        p0.subtitles.items.filter((s) => s.clip === clip).map((s) => Math.round((s.start + d) * 1e6) / 1e6),
      );
    }
    expect(buildScript(p, sources, scripts).blocks.map((b) => b.assetId)).toEqual(["outra", "fala"]);
    ok(p);
    stable(p0, p);
  });

  it("passages with the file's envelope: a passage's edge lands where it is quiet", () => {
    const p0 = parseProject({ format: { fps: 30 }, assets, tracks: [{ id: "v1" }], clips: [{ id: "f1", asset: "fala", track: "v1", start: 0, in: 0, out: 10 }] });
    const w = scripts.get("fala")!.transcript.words;
    // "hoje" really ends at 1.97 and "vamos" starts right at 2.0: the pad (to 2.02) would let "vamos" in.
    const env = fakeEnvelope(10, w.map((x) => [x.start, x.id === 2 ? 1.97 : x.end] as [number, number]));
    const withEnv: ScriptSources = new Map([...scripts, ["fala", { ...scripts.get("fala")!, envelope: env }]]);
    const picks = [{ from: w[1].start - DEFAULT_PAD, to: w[2].end + DEFAULT_PAD }];
    const rows = sourceRows(p0, sources, new Set(["fala"]));
    const plain = applySources(p0, sources, [{ ...rows[0], picks }]);
    const p = applySources(p0, sources, [{ ...rows[0], picks }], withEnv);
    const end = (q: Project) => {
      const c = q.clips.find((x) => x.asset === "fala")!;
      return c.in + lengthOf(c, sources, q.assets);
    };
    expect(end(plain)).toBeCloseTo(61 / 30, 6);
    expect(end(p)).toBeCloseTo(2, 6);
    expect(played(buildScript(p, sources, withEnv))).toEqual(["pessoal", "hoje"]);
    ok(p);
  });

  it("applyReview with envelopes cuts as deleteTokens does with them", () => {
    const p0 = parseProject({ format: { fps: 30 }, assets, tracks: [{ id: "v1" }], clips: [{ id: "f1", asset: "fala", track: "v1", start: 0, in: 0, out: 10 }] });
    const w = scripts.get("fala")!.transcript.words;
    // "pessoal" really ends at 1.3: the cut lands AIR_OUT after it, not where the word times put it.
    const env = fakeEnvelope(10, w.map((x) => [x.start, x.text === "pessoal" ? 1.3 : x.end + 0.05] as [number, number]));
    const withEnv: ScriptSources = new Map([...scripts, ["fala", { ...scripts.get("fala")!, envelope: env }]]);
    const d = buildScript(p0, sources, withEnv);
    const keys = d.tokens.filter((k) => k.text === "hoje" || k.text === "vamos").map((k) => k.key);
    const cuts: ReviewCut[] = [{ id: "x", kind: "repeticao", keys, enabled: true, confident: true } as unknown as ReviewCut];
    expect(applyReview(p0, sources, d, cuts, { jumpZoom: false }, withEnv)).toEqual(deleteTokens(p0, sources, d, keys, withEnv));
    expect(applyReview(p0, sources, d, cuts, { jumpZoom: false }, withEnv)).not.toEqual(applyReview(p0, sources, d, cuts, { jumpZoom: false }));
  });

  it("passages of a file already on the timeline: only the picked words stay played", () => {
    const p0 = parseProject({ format: { fps: 30 }, assets, tracks: [{ id: "v1" }], clips: [{ id: "f1", asset: "fala", track: "v1", start: 0, in: 0, out: 10 }] });
    const w = scripts.get("fala")!.transcript.words;
    // "pessoal hoje" and "edição é", as S1b stores them: first word start − pad, last word end + pad.
    const picks = [
      { from: w[1].start - DEFAULT_PAD, to: w[2].end + DEFAULT_PAD },
      { from: w[6].start - DEFAULT_PAD, to: w[7].end + DEFAULT_PAD },
    ];
    const rows = sourceRows(p0, sources, new Set(["fala"]));
    const p = applySources(p0, sources, [{ ...rows[0], picks }]);
    expect(played(buildScript(p, sources, scripts))).toEqual(["pessoal", "hoje", "edição", "é"]);
    const total = p.clips.reduce((s, c) => s + lengthOf(c, sources, p.assets), 0);
    // Cuts land on whole frames.
    expect(Math.abs(total - picks.reduce((s, r) => s + r.to - r.from, 0))).toBeLessThan(4 / 30);
    expect(p.clips.filter((c) => c.asset === "fala").map((c) => c.start)[0]).toBe(0);
    ok(p);
  });

  it("passages of a new file: only those pieces go in, in order", () => {
    const p0 = two();
    const rows = rowsOf(p0);
    const w = scripts.get("nova")!.transcript.words;
    const picks = [
      { from: w[6].start - DEFAULT_PAD, to: w[7].end + DEFAULT_PAD },
      { from: w[0].start - DEFAULT_PAD, to: w[1].end + DEFAULT_PAD },
    ];
    const p = applySources(p0, sources, [{ ...rows[2], checked: true, picks }, rows[0], rows[1]]);
    const d = buildScript(p, sources, scripts);
    expect(d.blocks.map((b) => b.assetId)).toEqual(["nova", "fala", "outra"]);
    expect(d.blocks[0].tokens.filter((k) => !k.cut && k.kind === "word").map((k) => k.text)).toEqual(["a", "b", "g", "h"]);
    // The words left out show struck, so they can come back from the editor.
    expect(d.blocks[0].tokens.filter((k) => k.cut && k.kind === "word").map((k) => k.text)).toEqual(["c", "d", "e", "f", "i", "j"]);
    expect(at(p, "f1").start).toBeCloseTo(picks.reduce((s, r) => s + r.to - r.from, 0), 1);
    ok(p);
  });

  it("everything at once is one result that passes parseProject", () => {
    const p0 = twoWithCaptions();
    const rows = rowsOf(p0);
    const p = applySources(p0, sources, [rows[1], { ...rows[2], checked: true }, { ...rows[0], checked: false }]);
    expect(buildScript(p, sources, scripts).blocks.map((b) => b.assetId)).toEqual(["outra", "nova"]);
    expect(at(p, "o1").start).toBe(0);
    ok(p);
    stable(p0, p);
  });
});

describe("Sources with a music bed (W1)", () => {
  /** two() plus the audio file "voz" under everything on its own track, with no transcript: a music bed. */
  const withBed = (start = 0, out = 9): Project => {
    const p = two();
    p.tracks.push({ id: "m", name: "m", hidden: false, muted: false, locked: false });
    p.clips.push({ ...structuredClone(at(p, "f1")), id: "bed", asset: "voz", track: "m", start, in: 0, out });
    return parseProject(p);
  };

  it("an untranscribed audio-only file on the timeline starts unchecked, listed with the other files", () => {
    const rows = rowsOf(withBed());
    expect(rows.map((r) => [r.assetId, r.checked, r.onTimeline])).toEqual([
      ["fala", true, true],
      ["outra", true, true],
      ["nova", false, false],
      ["broll", false, false],
      ["voz", false, true],
    ]);
    expect(rows.find((r) => r.assetId === "voz")).toMatchObject({ kind: "audio", transcribed: false, startChecked: false });
    expect(rows.filter((r) => r.checked).every((r) => r.startChecked === true)).toBe(true);
  });

  it("a video and a music bed, next without touching anything: the same project object", () => {
    const p = withBed();
    expect(applySources(p, sources, rowsOf(p))).toBe(p);
    // A row built without the mark is worked out the same way.
    expect(applySources(p, sources, rowsOf(p).map(({ startChecked: _, ...r }) => r))).toBe(p);
  });

  it("an audio-only file that is transcribed is narration: it starts checked", () => {
    const p = withBed();
    const rows = sourceRows(p, sources, new Set([...scripts.keys(), "voz"]));
    expect(rows.find((r) => r.assetId === "voz")).toMatchObject({ checked: true, onTimeline: true, startChecked: true });
  });

  it("a music bed starting inside a file's stretch does not stop that file from moving", () => {
    const p0 = withBed(1, 6);
    const rows = rowsOf(p0);
    expect(rows.slice(0, 2).map((r) => [r.assetId, r.movable])).toEqual([
      ["fala", true],
      ["outra", true],
    ]);
    // Reordering works; a bed that runs across the stretches stays where it is, whole (as moveBlock leaves it).
    const p = applySources(p0, sources, [rows[1], rows[0], ...rows.slice(2)]);
    expect(at(p, "o1").start).toBe(0);
    expect(at(p, "f1").start).toBe(4);
    expect(p.clips.filter((c) => c.asset === "voz")).toEqual([at(p0, "bed")]);
    ok(p);
  });

  it("unchecking a row that started checked still removes it; the bed stays", () => {
    const p0 = withBed();
    const rows = rowsOf(p0);
    const p = applySources(p0, sources, rows.map((r) => (r.assetId === "fala" ? { ...r, checked: false } : r)));
    expect(p.clips.some((c) => c.asset === "fala")).toBe(false);
    expect(at(p, "o1").start).toBe(0);
    expect(p.clips.some((c) => c.asset === "voz")).toBe(true);
    expect(buildScript(p, sources, scripts).blocks.map((b) => b.assetId)).toEqual(["outra"]);
    ok(p);
  });

  it("a new file at the end goes after the last speech clip, not after the bed", () => {
    const p0 = withBed(0, 10);
    const rows = rowsOf(p0);
    const p = applySources(p0, sources, rows.map((r) => (r.assetId === "nova" ? { ...r, checked: true } : r)));
    expect(p.clips.find((c) => c.asset === "nova")).toMatchObject({ track: "v1", start: 8 });
    ok(p);
  });

  it("checking the bed makes it a source; it is not removed", () => {
    const p0 = withBed();
    const rows = rowsOf(p0);
    const p = applySources(p0, sources, rows.map((r) => (r.assetId === "voz" ? { ...r, checked: true } : r)));
    expect(p.clips.filter((c) => c.asset === "voz")).toHaveLength(1);
    expect(p.clips.filter((c) => c.asset === "fala" || c.asset === "outra")).toHaveLength(2);
    ok(p);
  });
});

describe("assetDoc", () => {
  it("the whole file as if it were alone, whatever part of it the timeline plays", () => {
    const p = parseProject({ format: { fps: 30 }, assets, tracks: [{ id: "v1" }], clips: [{ id: "f1", asset: "fala", track: "v1", start: 7, in: 2, out: 5 }] });
    const d = assetDoc(p, sources, scripts, "fala");
    expect(played(d)).toEqual(TEXTS);
    expect(d.tokens.some((k) => k.cut)).toBe(false);
    // Times are the file's own.
    const hoje = d.tokens.find((k) => k.text === "hoje")!;
    expect(hoje.start).toBeCloseTo(hoje.srcStart);
    // The 2.1 s silence after "falar", and the 2.6 s after the last word.
    expect(d.tokens.filter((k) => k.kind === "pause").map((k) => k.text)).toEqual(["2.1 s", "2.6 s"]);
    // A file that is not on the timeline, and one with no transcript.
    expect(played(assetDoc(p, sources, scripts, "nova"))).toEqual(LETTERS);
    expect(assetDoc(p, sources, scripts, "voz").tokens).toEqual([]);
  });

  it("shows the person's corrections", () => {
    const p = two();
    p.assets.find((a) => a.id === "fala")!.transcriptEdits = { text: { "2": "Hoje" } };
    expect(played(assetDoc(p, sources, scripts, "fala"))[2]).toBe("Hoje");
  });
});

describe("the review of the cuts", () => {
  const cutOf = (id: string, reason: CutSuggestion["reason"], from: number, to: number, enabled = true, note?: string): CutSuggestion => {
    const w = transcript("fala").words;
    return { id, reason, from, to, start: w[from].start, end: w[to].end, enabled, ...(note ? { note } : {}) };
  };
  const analysis = (cuts: CutSuggestion[], suggestions?: StepSuggestion[]): TranscriptAnalysis => ({ display: {}, createdAt: "", cuts, ...(suggestions ? { suggestions } : {}) });
  /** One cut of every kind on fala's words, "som" not confident; the pause of 2.1 s after word 4. */
  const allKinds = () =>
    new Map([
      [
        "fala",
        {
          transcript: transcript("fala"),
          analysis: analysis([
            cutOf("c1", "som", 0, 0, false),
            cutOf("c2", "erro", 1, 1),
            cutOf("c3", "repeticao", 2, 3, true, "said twice"),
            cutOf("c4", "hesitacao", 7, 7),
            cutOf("c5", "outro", 8, 8),
            cutOf("c6", "fora", 9, 9),
          ]),
        },
      ],
    ]) as ScriptSources;
  /** fala up to just after its last word (7.4 s): one pause, after "falar". */
  const one = (): Project => parseProject({ format: { fps: 30 }, assets, tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 7.5 }] });
  const enabledKinds = (cuts: ReviewCut[]) => [...new Set(cuts.filter((c) => c.enabled).map((c) => c.kind))].sort();

  it("each level turns on exactly its kinds (3.8); a cut the AI is not sure of is listed, off", () => {
    const sc = allKinds();
    const d = buildScript(one(), sources, sc);
    for (const level of ["light", "standard", "tight", "summary"] as const) {
      const cuts = reviewCuts(d, sc, { level, pauseMin: 1 });
      // Every cut found is listed, whatever the level, in reading order.
      expect(cuts.map((c) => c.kind)).toEqual(["som", "erro", "repeticao", "pausa", "hesitacao", "fora", "fora"]);
      const want = LEVEL_KINDS[level].filter((k) => k !== "som").sort();
      expect(enabledKinds(cuts)).toEqual(want);
      const som = cuts.find((c) => c.kind === "som")!;
      expect(som).toMatchObject({ confident: false, enabled: false });
      for (const c of cuts) expect(c.enabled).toBe(LEVEL_KINDS[level].includes(c.kind) && c.confident);
    }
    const cuts = reviewCuts(d, sc, { level: "standard", pauseMin: 1 });
    expect(cuts.find((c) => c.kind === "repeticao")).toMatchObject({ note: "said twice", keys: [expect.any(String), expect.any(String)] });
    expect(new Set(cuts.map((c) => c.id)).size).toBe(cuts.length);
    // "outro" counts as "fora".
    expect(cuts.filter((c) => c.kind === "fora")).toHaveLength(2);
  });

  it("pauses respect pauseMin; each cut says how long it is", () => {
    const sc = allKinds();
    const d = buildScript(one(), sources, sc);
    expect(reviewCuts(d, sc, { level: "light", pauseMin: 2 }).filter((c) => c.kind === "pausa")).toHaveLength(1);
    expect(reviewCuts(d, sc, { level: "light", pauseMin: 2.5 }).filter((c) => c.kind === "pausa")).toHaveLength(0);
    const pause = reviewCuts(d, sc, { level: "light", pauseMin: 1 }).find((c) => c.kind === "pausa")!;
    // 2.1 s of silence, a little air kept on each side.
    expect(pause.seconds).toBeGreaterThan(2.1 - 2 * DEFAULT_PAD - 0.01);
    expect(pause.seconds).toBeLessThan(2.1);
  });

  it("levelSavings grows with the level and matches what applying removes", () => {
    const sc = allKinds();
    const p0 = one();
    const d = buildScript(p0, sources, sc);
    const light = levelSavings(d, sc, "light", 1);
    const standard = levelSavings(d, sc, "standard", 1);
    const tight = levelSavings(d, sc, "tight", 1);
    expect(light).toBeGreaterThan(2);
    expect(standard).toBeGreaterThan(light);
    expect(tight).toBeGreaterThan(standard);
    const cuts = reviewCuts(d, sc, { level: "tight", pauseMin: 1 });
    expect(reviewSavings(d, cuts)).toBe(tight);
    const p = applyReview(p0, sources, d, cuts, { jumpZoom: false });
    const len = (q: Project) => q.clips.reduce((s, c) => s + lengthOf(c, sources, q.assets), 0);
    // An estimate: cuts land on whole frames, and a cut at a clip's very end takes its last silence too.
    expect(Math.abs(len(p0) - len(p) - tight)).toBeLessThan(0.1);
  });

  it("recommendLevel: tight with 8% or more off topic, standard with a repeat or a mistake, else light", () => {
    const d = buildScript(one(), sources, allKinds());
    expect(recommendLevel(d, allKinds(), 1).level).toBe("tight");
    const rep: ScriptSources = new Map([["fala", { transcript: transcript("fala"), analysis: analysis([cutOf("c1", "repeticao", 2, 3), cutOf("c2", "hesitacao", 7, 7)]) }]]);
    const r = recommendLevel(buildScript(one(), sources, rep), rep, 1);
    expect(r.level).toBe("standard");
    expect(r.why).toEqual([
      { kind: "pausa", count: 1 },
      { kind: "hesitacao", count: 1 },
      { kind: "repeticao", count: 1 },
    ]);
    const none: ScriptSources = new Map([["fala", { transcript: transcript("fala"), analysis: null }]]);
    expect(recommendLevel(buildScript(one(), sources, none), none, 1)).toEqual({ level: "light", why: [{ kind: "pausa", count: 1 }] });
    // A not-confident off-topic cut does not count.
    const unsure: ScriptSources = new Map([["fala", { transcript: transcript("fala"), analysis: analysis([cutOf("c1", "fora", 5, 9, false)]) }]]);
    expect(recommendLevel(buildScript(one(), sources, unsure), unsure, 1).level).toBe("light");
  });

  it("summary: the job's ranges are off-topic cuts, all on, and replace the analysis' own", () => {
    const sc = allKinds();
    const d = buildScript(one(), sources, sc);
    const i = (text: string) => d.tokens.findIndex((k) => k.text === text);
    const cuts = reviewCuts(d, sc, { level: "summary", pauseMin: 1, summary: [{ from: i("de"), to: i("fácil"), note: "outro" }] });
    const fora = cuts.filter((c) => c.kind === "fora");
    expect(fora).toHaveLength(1);
    expect(fora[0]).toMatchObject({ id: "summary:1", enabled: true, confident: true, note: "outro" });
    expect(fora[0].keys).toHaveLength(5);
    // The filler inside it is not proposed twice.
    expect(cuts.some((c) => c.kind === "hesitacao")).toBe(false);
  });

  it("applyReview on a clip at 0 with captions, cutting its first sentence: valid, and the store's second syncLinked changes nothing", () => {
    const sc: ScriptSources = new Map([["fala", { transcript: transcript("fala"), analysis: analysis([cutOf("c1", "erro", 0, 1)]) }]]);
    const plain = one();
    const before = captionsFromScript(plain, sources, buildScript(plain, sources, sc));
    expect(before.subtitles.items.length).toBeGreaterThan(0);
    const d = buildScript(before, sources, sc);
    const cuts = reviewCuts(d, sc, { level: "standard", pauseMin: 1 });
    expect(cuts.filter((c) => c.enabled).map((c) => c.kind)).toEqual(["erro", "pausa"]);
    const result = applyReview(before, sources, d, cuts, { jumpZoom: true });
    ok(result);
    expect(syncLinked(before, result)).toEqual(result);
    const first = result.clips.filter((c) => c.asset === "fala").sort((a, b) => a.start - b.start)[0];
    expect(first.start).toBe(0);
    expect(played(buildScript(result, sources, sc))).toEqual(TEXTS.slice(2));
    const ids = new Set(result.clips.map((c) => c.id));
    for (const it of result.subtitles.items) expect(ids.has(it.clip!)).toBe(true);
    expect(result.subtitles.items[0].words![0].text).toBe("hoje");
    // One cut in the middle (the pause) makes a jump: the second piece is zoomed.
    expect(result.clips.filter((c) => c.autoZoom === JUMP_ZOOM)).toHaveLength(1);
  });

  it("nothing enabled and no zoom: the same project", () => {
    const sc = allKinds();
    const p0 = one();
    const d = buildScript(p0, sources, sc);
    const cuts = reviewCuts(d, sc, { level: "light", pauseMin: 1 }).map((c) => ({ ...c, enabled: false }));
    expect(applyReview(p0, sources, d, cuts, { jumpZoom: false })).toBe(p0);
  });
});

describe("hide the jumps", () => {
  /** fala 0–10 s cut in three places by text: four touching pieces, three jumps. */
  const cut3 = (scale = 1): Project => {
    const p = parseProject({ format: { fps: 30 }, assets, tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10 }] });
    p.clips[0].transform.scale = scale;
    const d = buildScript(p, sources, scripts);
    const keys = ["pessoal", "falar", "muito"].map((tx) => d.tokens.find((k) => k.text === tx)!.key);
    return deleteTokens(p, sources, d, keys);
  };
  const pieces = (p: Project) => p.clips.filter((c) => c.asset === "fala").sort((a, b) => a.start - b.start);

  it("three jumps: the 2nd and 4th clips of the run are zoomed; running it again changes nothing", () => {
    const p0 = cut3();
    expect(pieces(p0)).toHaveLength(4);
    const p = applyJumpZoom(p0, sources);
    expect(pieces(p).map((c) => [c.transform.scale, c.autoZoom])).toEqual([
      [1, undefined],
      [JUMP_ZOOM, JUMP_ZOOM],
      [1, undefined],
      [JUMP_ZOOM, JUMP_ZOOM],
    ]);
    ok(p);
    expect(applyJumpZoom(p, sources)).toBe(p);
    // After one more cut it is worked out again from scratch.
    const d = buildScript(p, sources, scripts);
    const more = deleteTokens(p, sources, d, [d.tokens.find((k) => k.text === "edição" && !k.cut)!.key]);
    const again = applyJumpZoom(more, sources);
    expect(pieces(again).map((c) => c.autoZoom)).toEqual([undefined, JUMP_ZOOM, undefined, JUMP_ZOOM, undefined]);
    expect(pieces(again).map((c) => c.transform.scale)).toEqual([1, JUMP_ZOOM, 1, JUMP_ZOOM, 1]);
  });

  it("removeJumpZoom gives back the original scales exactly", () => {
    for (const scale of [0.7, 1.333333, 2.5]) {
      const p0 = cut3(scale);
      const z = applyJumpZoom(p0, sources);
      expect(pieces(z)[1].transform.scale).not.toBe(scale);
      const back = removeJumpZoom(z);
      expect(back).toEqual(p0);
      expect(removeJumpZoom(back)).toBe(back);
    }
  });

  it("a clip with scale keyframes is left alone; other files and gaps start a new run", () => {
    const p0 = cut3();
    const ps = pieces(p0);
    ps[1].keyframes = { scale: [{ t: 0, v: 1, ease: "linear" }] };
    const p = applyJumpZoom(p0, sources);
    expect(pieces(p).map((c) => c.autoZoom)).toEqual([undefined, undefined, undefined, JUMP_ZOOM]);
    expect(pieces(p)[1].transform.scale).toBe(1);
    // Two different files touching: no jump.
    const files = two();
    expect(applyJumpZoom(files, sources)).toBe(files);
  });

  it("a zoom set by hand on a jump-zoomed clip is the person's: the marker goes and taking the jumps away keeps it", () => {
    const frame = { width: 1080, height: 1920 };
    const z = applyJumpZoom(cut3(), sources);
    const id = pieces(z)[1].id;
    const scaleOf = (p: Project) => p.clips.find((c) => c.id === id)!;
    // Every way the zoom is set by hand: the inspector / handles (setPropAt), a quick reset (updateClip), keyframes.
    const edits: [string, (p: Project) => Project][] = [
      ["setPropAt", (p) => setPropAt(p, id, "scale", 0, 1)],
      ["updateClip", (p) => updateClip(p, id, { transform: { scale: 1 } as never })],
      ["setAnimated", (p) => setAnimated(p, id, "scale", 0, true, frame)],
      ["toggleKeyframe", (p) => toggleKeyframe(p, id, "scale", 0, frame)],
    ];
    for (const [name, edit] of edits) {
      const p = edit(z);
      expect(scaleOf(p).autoZoom, name).toBeUndefined();
      const before = scaleOf(p).transform.scale;
      // "Hide the jumps" off, or worked out again after more cuts: the person's zoom stays.
      expect(scaleOf(removeJumpZoom(p)).transform.scale, name).toBe(before);
      expect(scaleOf(applyJumpZoom(p, sources)).transform.scale, name).not.toBeLessThan(before);
    }
    // Setting the zoom back to 1 by hand: no borders (0.925926) when the jumps' zoom is taken away.
    expect(scaleOf(removeJumpZoom(setPropAt(z, id, "scale", 0, 1))).transform.scale).toBe(1);
    // Other edits keep the marker.
    expect(scaleOf(setPropAt(z, id, "x", 0, 10)).autoZoom).toBe(JUMP_ZOOM);
    expect(scaleOf(updateClip(z, id, { transform: { fit: "cover" } as never })).autoZoom).toBe(JUMP_ZOOM);
    // Zoom keyframes added on a zoomed clip some other way: taking the jumps away leaves the scale alone.
    const kf = structuredClone(z);
    scaleOf(kf).keyframes = { scale: [{ t: 0, v: 1.5, ease: "linear" }] };
    expect(scaleOf(removeJumpZoom(kf))).toMatchObject({ transform: { scale: JUMP_ZOOM } });
    expect(scaleOf(removeJumpZoom(kf)).autoZoom).toBeUndefined();
  });
});

describe("step suggestions", () => {
  const g = (id: string, step: StepSuggestion["step"], title: string): StepSuggestion => ({ id, step, title, prompt: `do: ${title}` });
  const withSuggestions = (list: [string, StepSuggestion[]][]): ScriptSources =>
    new Map(list.map(([id, s]) => [id, { transcript: transcript(id), analysis: { display: {}, cuts: [], createdAt: "", suggestions: s } }]));

  it("every file's suggestions for the step, in file order, repeats dropped, at most max", () => {
    const sc = withSuggestions([
      ["fala", [g("g1", "cuts", "9 long pauses"), g("g2", "text", "Fix 'Cris Cut'"), g("g3", "cuts", "Standard is enough")]],
      ["outra", [g("g1", "cuts", "9 LONG pausés"), g("g2", "cuts", "Cut the sponsor")]],
    ]);
    sc.set("nova", { transcript: transcript("nova"), analysis: null });
    const cuts = stepSuggestions(sc, "cuts", 10);
    expect(cuts.map((s) => s.title)).toEqual(["9 long pauses", "Standard is enough", "Cut the sponsor"]);
    expect(cuts.map((s) => s.id)).toEqual(["fala:g1", "fala:g3", "outra:g2"]);
    expect(cuts[0].prompt).toBe("do: 9 long pauses");
    expect(stepSuggestions(sc, "cuts").map((s) => s.title)).toHaveLength(3);
    expect(stepSuggestions(sc, "cuts", 2)).toHaveLength(2);
    expect(stepSuggestions(sc, "text").map((s) => s.id)).toEqual(["fala:g2"]);
    expect(stepSuggestions(sc, "captions")).toEqual([]);
    expect(stepSuggestions(new Map(), "sources")).toEqual([]);
  });
});

describe("ScriptToken.said", () => {
  it("the word as transcribed, only when the text shown differs", () => {
    const sc: ScriptSources = new Map([["fala", { transcript: transcript("fala"), analysis: { display: { 0: "Olá,", 1: "Pessoal", 3: "" }, cuts: [], createdAt: "" } }]]);
    const p0 = two();
    p0.assets.find((a) => a.id === "fala")!.transcriptEdits = { text: { "2": "Hoje" } };
    const d0 = buildScript(p0, sources, sc);
    const p = deleteTokens(p0, sources, d0, [d0.tokens.find((k) => k.wordId === 1 && k.assetId === "fala")!.key]);
    const d = buildScript(p, sources, sc);
    const byId = (id: number) => d.tokens.find((k) => k.assetId === "fala" && k.wordId === id)!;
    expect([byId(0).text, byId(0).said]).toEqual(["Olá,", "Olá"]);
    expect([byId(2).text, byId(2).said]).toEqual(["Hoje", "hoje"]);
    expect([byId(3).text, byId(3).said]).toEqual(["", "vamos"]);
    expect([byId(4).text, byId(4).said]).toEqual(["falar", undefined]);
    // Cut (struck) words carry it too.
    expect(byId(1)).toMatchObject({ cut: true, text: "Pessoal", said: "pessoal" });
  });
});

describe("pure code", () => {
  it("text-journey.ts and script.ts import no Node module", () => {
    for (const f of ["src/core/text-journey.ts", "src/core/script.ts"]) {
      const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
      const specs = [...src.matchAll(/^\s*(?:import|export)[^;]*?from\s+"([^"]+)"/gms)].map((m) => m[1]);
      expect(specs.length).toBeGreaterThan(0);
      for (const s of specs) expect(s.startsWith("."), `${f} imports ${s}`).toBe(true);
    }
  });
});
