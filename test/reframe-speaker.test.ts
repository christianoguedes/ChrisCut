/**
 * Auto reframe's "Who speaks", the pure part (src/core/reframe-speaker.ts):
 * speech spans, who speaks in each span, where the clip is cut, the cut
 * clip, and the assistant's check block. Tracks are made by hand: two people
 * at fixed places; a mouth that "moves" alternates 0.02/0.06, a still one
 * stays at 0.03.
 */
import { describe, expect, it } from "vitest";
import { REFRAME_TRACK_VERSION, type ReframeFrame, type ReframeSpeech, type ReframeTrack } from "../src/core/reframe.js";
import {
  applySpeakerReframe,
  LEAD_S,
  MIN_PIECE_S,
  SMOOTH_LEAD_S,
  speakerCheckBlock,
  speakerPieces,
  speakerTurns,
  speechFromSpans,
  speechFromWords,
  TAIL_S,
  type SpeakerTurn,
} from "../src/core/reframe-speaker.js";
import type { TranscriptWord } from "../src/core/transcript.js";
import { parseProject } from "../src/schema/project.js";

const FPS = 12;
const LEFT = [0.15, 0.2, 0.4, 0.95];
const RIGHT = [0.6, 0.2, 0.85, 0.95];
const MIDDLE = [0.4, 0.25, 0.6, 0.95];

/** The mouth of a person at frame i: "move" alternates 0.02 / 0.06, "still" stays at 0.03, "hidden" is not read. */
type Mouth = "move" | "still" | "hidden";
const mouthAt = (m: Mouth, i: number) => (m === "move" ? (i % 2 ? 0.06 : 0.02) : m === "still" ? 0.03 : -1);

/**
 * Frames from 0 to `len` s at 12 fps: `who(t)` says each person's mouth
 * (left, right); a cut at `cut` (when given) starts a shot with `after(t)`.
 */
function trackOf(len: number, who: (t: number) => [Mouth, Mouth], o: { cuts?: number[]; after?: (t: number) => number[][] } = {}): ReframeTrack {
  const frames: ReframeFrame[] = [];
  for (let i = 0; i < Math.round(len * FPS); i++) {
    const t = Math.round((i / FPS) * 10000) / 10000;
    const cut = o.cuts?.find((c) => t >= c);
    if (cut !== undefined && o.after) {
      frames.push({ t, boxes: o.after(t).map((b) => [...b.slice(0, 4), 0.9, b[4] ?? -1]) });
      continue;
    }
    const [l, r] = who(t);
    frames.push({ t, boxes: [[...LEFT, 0.9, mouthAt(l, i)], [...RIGHT, 0.9, mouthAt(r, i)]] });
  }
  return { version: REFRAME_TRACK_VERSION, source: { width: 1920, height: 1080 }, range: { start: 0, end: len }, fps: FPS, frames, cuts: o.cuts ?? [], mouth: true };
}

const word = (id: number, text: string, start: number, end: number, speaker?: string): TranscriptWord => ({ id, text, start, end, type: "word", ...(speaker ? { speaker } : {}) });

const centre = (box: readonly number[]) => (box[0] + box[2]) / 2;
const sideOf = (box: readonly number[]) => (centre(box) < 0.5 ? "L" : "R");

describe("speech spans", () => {
  it("speechFromWords: a new span at a change of speaker, after a 0.35 s silence, and at 2 s; text and speaker kept", () => {
    const words = [
      word(0, "olá", 0, 0.4, "a"),
      word(1, "tudo", 0.45, 0.8, "a"),
      word(2, "bem", 0.85, 1.2, "b"), // speaker change
      word(3, "sim", 1.6, 2.0, "b"), // gap 0.4 ≥ 0.35
      word(4, "e", 2.05, 2.5, "b"),
      word(5, "você", 2.55, 3.0, "b"),
      word(6, "também", 3.05, 3.7, "b"), // 3.7 − 1.6 > 2
    ];
    expect(speechFromWords(words, { start: 0, end: 10 })).toEqual([
      { start: 0, end: 0.8, speaker: "a", text: "olá tudo" },
      { start: 0.85, end: 1.2, speaker: "b", text: "bem" },
      { start: 1.6, end: 3, speaker: "b", text: "sim e você" },
      { start: 3.05, end: 3.7, speaker: "b", text: "também" },
    ]);
  });

  it("speechFromWords: a 0.2 s span joins its neighbour of the same speaker; clipped to the range; events are not speech", () => {
    const words = [
      word(0, "um", 1, 1.5),
      word(1, "dois", 1.5, 2.5),
      word(2, "três", 2.6, 2.8), // would start a new span (3.0 − 1.0 > 2) and is only 0.2 s long: joins the previous one
      { ...word(3, "(risos)", 3, 4), type: "event" as const },
      word(4, "quatro", 5, 6.5),
    ];
    expect(speechFromWords(words, { start: 1.2, end: 6 })).toEqual([
      { start: 1.2, end: 2.8, text: "um dois três" },
      { start: 5, end: 6, text: "quatro" },
    ]);
  });

  it("speechFromSpans: a 5 s span becomes three parts; tiny parts dropped", () => {
    expect(speechFromSpans([[1, 6], [8, 8.2]], { start: 0, end: 10 })).toEqual([
      { start: 1, end: 2.667 },
      { start: 2.667, end: 4.333 },
      { start: 4.333, end: 6 },
    ]);
  });
});

describe("who speaks in each span", () => {
  const sp = (start: number, end: number, speaker?: string): ReframeSpeech => ({ start, end, ...(speaker ? { speaker } : {}) });

  it("one person in the shot: that person, sure", () => {
    const tr = trackOf(4, () => ["still", "still"]);
    tr.frames = tr.frames.map((f) => ({ ...f, boxes: [f.boxes[0]] }));
    const { turns } = speakerTurns(tr, [sp(1, 3)]);
    expect(turns).toEqual([{ start: 1, end: 3, person: 0, sure: true }]);
  });

  it("a clear winner is sure; both moving is 'close'; nobody moving is 'still'; no face read is 'hidden'", () => {
    const tr = trackOf(8, (t) => (t < 2 ? ["move", "still"] : t < 4 ? ["move", "move"] : t < 6 ? ["still", "still"] : ["hidden", "hidden"]));
    const { turns } = speakerTurns(tr, [sp(0.2, 1.8), sp(2.2, 3.8), sp(4.2, 5.8), sp(6.2, 7.8)]);
    expect(turns.map((t) => [t.person, t.sure, t.doubt])).toEqual([
      [0, true, undefined],
      [0, false, "close"],
      [0, false, "still"],
      [0, false, "hidden"],
    ]);
  });

  it("path A: a speaker id voted to a person makes its unreadable spans sure", () => {
    // "a" speaks 0–6 s with the right mouth moving; then a span of "a" where no face is read.
    const tr = trackOf(10, (t) => (t < 6 ? ["still", "move"] : ["hidden", "hidden"]));
    const { turns } = speakerTurns(tr, [sp(0, 2, "a"), sp(2, 4, "a"), sp(4, 6, "a"), sp(7, 9, "a")]);
    expect(turns.every((t) => t.person === 1 && t.sure && !t.doubt)).toBe(true);
  });

  it("path A: split votes fall back to each span's reading", () => {
    const tr = trackOf(8, (t) => (t < 4 ? ["move", "still"] : ["still", "move"]));
    const { turns } = speakerTurns(tr, [sp(0, 2, "a"), sp(2, 4, "a"), sp(4, 6, "a"), sp(6, 8, "a")]);
    expect(turns.map((t) => t.person)).toEqual([0, 0, 1, 1]);
    expect(turns.every((t) => t.sure)).toBe(true);
  });

  it("path A: a long, very clear reading against the vote is a 'conflict'", () => {
    const tr = trackOf(10, (t) => (t < 8 ? ["still", "move"] : ["move", "still"]));
    const { turns } = speakerTurns(tr, [sp(0, 2, "a"), sp(2, 4, "a"), sp(4, 6, "a"), sp(6, 8, "a"), sp(8, 10, "a")]);
    expect(turns.slice(0, 4).every((t) => t.person === 1 && t.sure)).toBe(true);
    expect(turns[4]).toMatchObject({ person: 1, sure: false, doubt: "conflict" });
  });

  it("path B: spans A, B, A give three turns", () => {
    const tr = trackOf(6, (t) => (t < 2 || t >= 4 ? ["move", "still"] : ["still", "move"]));
    const { turns, readable } = speakerTurns(tr, [sp(0.1, 1.9), sp(2.1, 3.9), sp(4.1, 5.9)]);
    expect(turns.map((t) => t.person)).toEqual([0, 1, 0]);
    expect(readable).toBe(true);
  });

  it("not readable when most of the speech in a shot of two people could not be read", () => {
    const tr = trackOf(8, () => ["hidden", "hidden"]);
    expect(speakerTurns(tr, [sp(0, 2), sp(2, 4), sp(4, 6)]).readable).toBe(false);
    expect(speakerTurns(tr, [sp(0, 2)]).readable).toBe(true); // too little speech to say
  });
});

describe("pieces: where the clip is cut", () => {
  const tr = trackOf(12, () => ["still", "still"]);
  const turn = (start: number, end: number, person: number, sure = true): SpeakerTurn => ({ start, end, person, sure });
  const range = { start: 0, end: 12 };

  it("a pause: the cut comes LEAD_S before the new speaker's first word, never sooner than TAIL_S after the last one", () => {
    const pieces = speakerPieces(tr, [turn(0.5, 4, 0), turn(5, 9, 1)], range, { transition: "cut" });
    expect(pieces.map((p) => [p.start, p.end, p.person])).toEqual([
      [0, 5 - LEAD_S, 0],
      [5 - LEAD_S, 12, 1],
    ]);
    expect(sideOf(pieces[0].target.box)).toBe("L");
    expect(sideOf(pieces[1].target.box)).toBe("R");
    expect(pieces[1].onCut).toBe(false);
    // A pause just long enough for both margins.
    const tight = speakerPieces(tr, [turn(0.5, 4, 0), turn(4 + LEAD_S + TAIL_S, 9, 1)], range, { transition: "cut" });
    expect(tight[1].start).toBeCloseTo(4 + TAIL_S, 6);
  });

  it("a short pause: the middle of it; talking over each other: the new voice's start", () => {
    const short = speakerPieces(tr, [turn(0.5, 4, 0), turn(4.2, 9, 1)], range, { transition: "cut" });
    expect(short[1].start).toBeCloseTo(4.1, 6);
    const over = speakerPieces(tr, [turn(0.5, 4.5, 0), turn(4.2, 9, 1)], range, { transition: "cut" });
    expect(over[1].start).toBeCloseTo(4.2, 6);
  });

  it("smooth: the cut comes SMOOTH_LEAD_S earlier, never before the previous speaker's last word", () => {
    const smooth = speakerPieces(tr, [turn(0.5, 4, 0), turn(5, 9, 1)], range, { transition: "smooth" });
    expect(smooth[1].start).toBeCloseTo(5 - LEAD_S - SMOOTH_LEAD_S, 6);
    const near = speakerPieces(tr, [turn(0.5, 4, 0), turn(4.3, 9, 1)], range, { transition: "smooth" });
    expect(near[1].start).toBeCloseTo(4, 6);
  });

  it("a 0.8 s run is absorbed; silence belongs to the piece before; the pieces cover the range with no hole", () => {
    const pieces = speakerPieces(tr, [turn(0.5, 4, 0), turn(4.4, 5.0, 1), turn(5.2, 7, 0), turn(8.5, 11, 1)], range, { transition: "cut" });
    expect(pieces.map((p) => p.person)).toEqual([0, 1]);
    expect(pieces[0].start).toBe(0);
    expect(pieces[1].start).toBeCloseTo(8.5 - LEAD_S, 6); // the silence 7–8.35 s stays with person 0
    expect(pieces[1].end).toBe(12);
    for (let i = 1; i < pieces.length; i++) expect(pieces[i].start).toBe(pieces[i - 1].end);
    expect(pieces.every((p) => p.end - p.start >= MIN_PIECE_S)).toBe(true);
  });

  it("a shot cut with two people starts a piece (onCut); a shot without speech follows its most prominent person", () => {
    const cutTrack = trackOf(10, () => ["move", "still"], { cuts: [6], after: () => [[...MIDDLE], [0.05, 0.5, 0.12, 0.7]] });
    const pieces = speakerPieces(cutTrack, [turn(0.5, 2.5, 0), turn(3, 5.5, 1)], range && { start: 0, end: 10 }, { transition: "smooth" });
    expect(pieces.map((p) => [p.start, p.end, p.onCut])).toEqual([
      [0, 3 - LEAD_S - SMOOTH_LEAD_S, false],
      [3 - LEAD_S - SMOOTH_LEAD_S, 6, false],
      [6, 10, true],
    ]);
    expect(centre(pieces[2].target.box)).toBeCloseTo(0.5, 6);
    expect(pieces[2].target.t).toBeGreaterThanOrEqual(6);
  });

  it("a run that is mostly unsure makes an unsure piece with its doubt", () => {
    const pieces = speakerPieces(tr, [turn(0.5, 4, 0), { ...turn(5, 9, 1, false), doubt: "close", text: "não, espera" }], range, { transition: "cut" });
    expect(pieces[0].sure).toBe(true);
    expect(pieces[1]).toMatchObject({ sure: false, doubt: "close", text: "não, espera" });
  });
});

describe("cutting the clip", () => {
  const tr = trackOf(24, () => ["still", "still"]);
  const project = (clip: Record<string, unknown> = {}) =>
    parseProject({
      format: { aspect: "9:16", fps: 30 },
      assets: [{ id: "a", type: "video", path: "a.mp4" }],
      tracks: [{ id: "v1" }],
      clips: [{ id: "c", asset: "a", track: "v1", start: 10, in: 2, out: 22, ...clip }],
    });
  const sources = { a: { kind: "video" as const, duration: 24, width: 1920, height: 1080, hasAudio: true } };
  const piece = (start: number, end: number, box: number[], sure = true) => ({ start, end, person: box === LEFT ? 0 : 1, target: { t: (start + end) / 2, box: box as [number, number, number, number] }, sure, onCut: false });

  it("three pieces: three clips that add up to the original, the first keeps the id, each on its person; the unsure one is marked", () => {
    const pieces = [piece(2, 8, LEFT), piece(8, 15, RIGHT, false), piece(15, 22, LEFT)];
    const out = applySpeakerReframe(project(), sources, "c", tr, pieces, { smoothness: 0.5, framing: "medium", transition: "cut" });
    expect(out.pieces[0]).toBe("c");
    expect(out.pieces).toHaveLength(3);
    expect(out.unsure).toEqual([out.pieces[1]]);
    const clips = out.pieces.map((id) => out.project.clips.find((c) => c.id === id)!);
    expect(clips.map((c) => [c.start, c.in, c.out])).toEqual([
      [10, 2, 8],
      [16, 8, 15],
      [23, 15, 22],
    ]);
    clips.forEach((c, i) => {
      expect(c.reframe).toMatchObject({ target: pieces[i].target, by: "speaker", smoothness: 0.5, framing: "medium" });
      expect(c.reframe?.enter).toBeUndefined();
      expect(c.transform.fit).toBe("cover");
    });
    expect(clips[1].reframe?.unsure).toBe(true);
    expect(clips[0].reframe?.unsure).toBeUndefined();
  });

  it("smooth: every piece but the first enters smoothly", () => {
    const pieces = [piece(2, 8, LEFT), piece(8, 15, RIGHT), piece(15, 22, LEFT)];
    const out = applySpeakerReframe(project(), sources, "c", tr, pieces, { smoothness: 0.5, framing: "medium", transition: "smooth" });
    const clips = out.pieces.map((id) => out.project.clips.find((c) => c.id === id)!);
    expect(clips.map((c) => c.reframe?.enter)).toEqual([undefined, "smooth", "smooth"]);
    expect(clips[1].keyframes?.x?.[0]).toMatchObject({ t: 0, ease: "ease" });
  });

  it("a clip at speed 2 is cut at the right timeline times; autoZoom is removed", () => {
    const p = project({ speed: 2, autoZoom: 1.1 });
    expect(p.clips[0].autoZoom).toBeDefined();
    const pieces = [piece(2, 8, LEFT), piece(8, 22, RIGHT)];
    const out = applySpeakerReframe(p, sources, "c", tr, pieces, { smoothness: 0.5, framing: "medium", transition: "cut" });
    const clips = out.pieces.map((id) => out.project.clips.find((c) => c.id === id)!);
    expect(clips.map((c) => [c.start, c.in])).toEqual([
      [10, 2],
      [13, 8],
    ]);
    expect(clips.every((c) => c.autoZoom === undefined)).toBe(true);
  });

  it("a boundary on the clip's edge is skipped: its piece joins the one before", () => {
    const pieces = [piece(2, 22, LEFT), piece(22, 22, RIGHT)];
    const out = applySpeakerReframe(project(), sources, "c", tr, pieces, { smoothness: 0.5, framing: "medium", transition: "cut" });
    expect(out.pieces).toEqual(["c"]);
    expect(out.project.clips).toHaveLength(1);
    expect(out.project.clips[0].reframe?.target?.box).toEqual(LEFT);
  });
});

describe("the assistant's check block", () => {
  it("one line per piece with every part, and without doubt or text", () => {
    const block = speakerCheckBlock([
      { clip: "v3_2", start: 35.2, end: 44.9, target: { t: 1, box: [0.6, 0.2, 0.85, 0.9] }, doubt: "close", text: "no, wait, let me finish" },
      { clip: "v3_3", start: 44.9, end: 50, target: { t: 1, box: [0.1, 0.2, 0.3, 0.9] } },
    ]);
    expect(block.startsWith("<speaker-check>\n")).toBe(true);
    expect(block.endsWith("\n</speaker-check>")).toBe(true);
    expect(block).toContain('- clip "v3_2" · timeline 35.20–44.90 s · now follows the person on the right · doubt: close (both mouths move) · said: "no, wait, let me finish"');
    expect(block).toContain('- clip "v3_3" · timeline 44.90–50.00 s · now follows the person on the left\n');
    expect(block).toContain("reframe_people({ clip, spread: 4 })");
  });
});
