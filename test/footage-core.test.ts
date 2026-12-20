/**
 * Footage search, the pure part (src/core/footage-search.ts): the index file
 * (half floats), the search over synthetic vectors (ranking, ranges, spacing,
 * the weak flag, scopes), file time ↔ timeline time through trimmed and
 * sped-up clips, and the text search of transcripts and visual logs.
 */
import { describe, expect, it } from "vitest";
import {
  appendSamples, decodeIndex, decodeIndexHeader, emptyIndex, encodeIndex, fileTimeToTimeline, float16Table, foldText, hitPlaces, mergeHits, queryWords, scoreIndex, searchIndex, searchIndexes, searchText,
  timelineToFileTime, toFloat16, unit, usedRanges, vectorAt, visualSupport, WEAK_SIMILARITY, type FootageIndex, type TextSource,
  curve, joinRelevance, pictureRelevance, PICTURE_CURVE, RELEVANCE_WEAK, type TextHit,
} from "../src/core/footage-search.js";
import { MEANING_CURVE, meaningRank } from "../src/core/meaning-search.js";
import type { SourceInfo } from "../src/core/timeline.js";
import { parseProject } from "../src/schema/project.js";

const DIM = 8;
/** A unit vector mostly along `axis`, with a little of `also` (so neighbours of a shot differ slightly). */
const vec = (axis: number, also: [number, number][] = []) => {
  const v = new Array<number>(DIM).fill(0);
  v[axis] = 1;
  for (const [a, w] of also) v[a] = w;
  return v;
};
/** An index of one sample per second: `shots` gives each second's vector. */
function indexOf(shots: number[][], duration = shots.length): FootageIndex {
  const idx = appendSamples(emptyIndex("test-model", DIM, duration), shots.map((_, i) => i), shots.flat());
  return { ...idx, complete: true };
}

describe("half floats", () => {
  it("round trip every value they can hold, and round to the nearest", () => {
    const table = float16Table();
    for (const x of [0, 1, -1, 0.5, 0.25, -0.333251953125, 65504, 2 ** -14, 2 ** -24, 1023 * 2 ** -24]) expect(table[toFloat16(x)]).toBe(x);
    expect(Object.is(table[toFloat16(-0)], -0)).toBe(true);
    // Every bit pattern survives a round trip (NaNs aside).
    for (let h = 0; h < 65536; h += 7) if (!Number.isNaN(table[h])) expect(toFloat16(table[h])).toBe(h === 0x8000 ? 0x8000 : h);
    // Halfway between two halves: to the even one; a carry goes into the exponent.
    expect(table[toFloat16(1 + 2 ** -11)]).toBe(1);
    expect(table[toFloat16(1 + 3 * 2 ** -11)]).toBe(1 + 2 ** -9);
    expect(table[toFloat16(2 - 2 ** -12)]).toBe(2);
    expect(table[toFloat16(1e6)]).toBe(Infinity);
    expect(table[toFloat16(1e-9)]).toBe(0);
    expect(Number.isNaN(table[toFloat16(NaN)])).toBe(true);
    // A typical embedding component keeps 3–4 digits.
    expect(Math.abs(table[toFloat16(0.0361234)] - 0.0361234)).toBeLessThan(2e-5);
  });
});

describe("the index file", () => {
  it("normalises what it is given and survives the round trip, complete or partial", () => {
    let idx = emptyIndex("siglip-test", DIM, 3.4);
    expect(idx.complete).toBe(false);
    idx = appendSamples(idx, [0, 1], [...vec(0).map((x) => x * 13), ...vec(1, [[2, 1]])]);
    idx = appendSamples(idx, [2, 3], [...vec(3), ...vec(4)]);
    expect(idx.times).toEqual(Float32Array.from([0, 1, 2, 3]));
    expect(Array.from(vectorAt(idx, 0)!)).toEqual(vec(0));
    const second = vectorAt(idx, 1.2)!;
    expect(second[1]).toBeCloseTo(Math.SQRT1_2, 3);
    expect(Math.hypot(...second)).toBeCloseTo(1, 3);
    expect(vectorAt(idx, 9)).toBeNull();
    const bytes = encodeIndex(idx);
    // 12 bytes, the header, 4 per time, 2 per number.
    expect(bytes.length % 4).toBe(0);
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("CCFI");
    const back = decodeIndex(bytes)!;
    expect(back).toEqual(idx);
    expect(decodeIndex(encodeIndex({ ...idx, complete: true }))!.complete).toBe(true);
    // Read from the middle of a larger buffer (a file read into a pool).
    const pool = new Uint8Array(bytes.length + 3);
    pool.set(bytes, 3);
    expect(decodeIndex(pool.subarray(3))).toEqual(idx);
    expect(() => appendSamples(idx, [4], [1, 2, 3])).toThrow(/numbers/);
  });

  it("is 1536 bytes per second for the model's 768 numbers: 5.5 MB per hour", () => {
    const hour = 12 + 200 + 3600 * 4 + 3600 * 768 * 2;
    expect(hour / 1e6).toBeLessThan(5.6);
    const idx = appendSamples(emptyIndex("m", 768, 2), [0, 1], new Float32Array(2 * 768).fill(0.1));
    const bytes = encodeIndex(idx);
    expect(bytes.length).toBeLessThan(12 + 200 + 2 * (4 + 1536));
    expect(bytes.length).toBeGreaterThan(2 * 1536);
  });

  it("refuses what is not an index: another version, cut short, damaged", () => {
    const bytes = encodeIndex(indexOf([vec(0), vec(1)]));
    expect(decodeIndex(new Uint8Array())).toBeNull();
    // The header alone says what the file holds, from its first bytes.
    expect(decodeIndexHeader(bytes.subarray(0, 200))).toMatchObject({ model: "test-model", dim: DIM, count: 2, interval: 1, duration: 2, complete: true, bytes: bytes.length });
    expect(decodeIndexHeader(bytes.subarray(0, 20))).toBeNull();
    expect(decodeIndexHeader(new Uint8Array(64))).toBeNull();
    expect(decodeIndex(bytes.subarray(0, bytes.length - 2))).toBeNull();
    const other = Uint8Array.from(bytes);
    other[4] = 99;
    expect(decodeIndex(other)).toBeNull();
    const magic = Uint8Array.from(bytes);
    magic[0] = 0;
    expect(decodeIndex(magic)).toBeNull();
    const head = Uint8Array.from(bytes);
    head[12] = 0x21;
    expect(decodeIndex(head)).toBeNull();
  });
});

describe("the search", () => {
  // 0–9 "street" (axis 0), 10–19 "beach" (1), 20–29 street again, 30–39 "logo" (2), 40–59 "room" (3).
  const shot = (t: number) => (t < 10 ? 0 : t < 20 ? 1 : t < 30 ? 0 : t < 40 ? 2 : 3);
  // Inside a shot the picture drifts a little: the middle of the beach is the most "beach".
  const frames = Array.from({ length: 60 }, (_, t) => vec(shot(t), [[7, 0.02 * Math.abs((t % 10) - 5)], [6, 0.3]]));
  const idx = indexOf(frames);

  it("finds the shot, as one range around its best moment", () => {
    const res = searchIndex(idx, vec(1));
    expect(res.samples).toBe(60);
    expect(res.seconds).toBe(60);
    expect(res.hits[0]).toMatchObject({ start: 9.5, end: 19.5, peak: 15, score: 1 });
    expect(res.hits[0].weak).toBeUndefined();
    expect(res.hits[0].similarity).toBeGreaterThan(0.9);
    // The rest of the footage is the typical score: nothing else is a hit.
    expect(res.hits).toHaveLength(1);
    expect(res.baseline).toBeLessThan(0.05);
  });

  it("gives every place a thing shows, best first, each as its own range", () => {
    const res = searchIndex(idx, vec(0));
    expect(res.hits.map((h) => [h.start, h.end])).toEqual([[0, 9.5], [19.5, 29.5]]);
    expect(res.hits.map((h) => h.score)).toEqual([1, 1]);
    expect(searchIndex(idx, vec(0), { limit: 1 }).hits).toHaveLength(1);
  });

  it("keeps hits apart, and a range no longer than asked", () => {
    // One long shot whose score falls slowly: without the keep fraction it would be one 30 s range.
    const slope = Array.from({ length: 40 }, (_, t) => (t < 30 ? vec(0, [[1, 1 - t / 40]]) : vec(3)));
    const res = searchIndex(indexOf(slope), vec(1), { rangeKeep: 0.8, minSpacing: 4, limit: 3 });
    expect(res.hits[0].peak).toBe(0);
    expect(res.hits[0].end).toBeLessThan(12);
    // The next hit starts at least 4 s after the first one's end.
    expect(res.hits[1].start - res.hits[0].end).toBeGreaterThanOrEqual(4 - 1);
    expect(res.hits[1].score).toBeLessThan(1);
    const short = searchIndex(indexOf(Array.from({ length: 80 }, (_, t) => (t < 60 ? vec(1) : vec(3)))), vec(1), { maxRange: 5 });
    expect(short.hits[0].end - short.hits[0].start).toBeLessThanOrEqual(11);
  });

  it("flags a hit that scores low against the query as weak, and still answers", () => {
    // Nothing like the query: every frame scores about the same, one a hair more.
    const flat = Array.from({ length: 30 }, (_, t) => vec(0, [[1, t === 12 ? 0.05 : 0.02]]));
    const res = searchIndex(indexOf(flat), vec(1));
    expect(res.hits[0]).toMatchObject({ peak: 12, weak: true, score: 1 });
    expect(res.hits[0].similarity).toBeLessThan(WEAK_SIMILARITY);
    // The same score is not weak when asked for less.
    expect(searchIndex(indexOf(flat), vec(1), { weakSimilarity: 0.01 }).hits[0].weak).toBeUndefined();
    // A thing that is there is sure however little it stands out from the rest (the score itself tells, not the lift):
    // here it shows a little in every frame and well in one.
    const everywhere = Array.from({ length: 30 }, (_, t) => vec(0, [[1, t === 12 ? 0.14 : 0.1]]));
    const there = searchIndex(indexOf(everywhere), vec(1));
    expect(there.hits[0]).toMatchObject({ peak: 12 });
    expect(there.hits[0].similarity - there.baseline).toBeLessThan(0.06);
    expect(there.hits[0].weak).toBeUndefined();
    // "More like this" goes by the lift: pictures score high against pictures.
    expect(searchIndex(indexOf(everywhere), vec(1), { weakSimilarity: 0, weakLift: 0.08 }).hits[0].weak).toBe(true);
    expect(searchIndex(idx, vec(1), { weakSimilarity: 0, weakLift: 0.08 }).hits[0].weak).toBeUndefined();
  });

  it("gives the frame of a part of a file that looks most like the query", () => {
    const found = searchIndex(idx, vec(1));
    const files = [{ asset: "v", index: idx }];
    const seen = visualSupport(files, vec(1), found);
    // The beach shot: its middle is the most beach.
    expect(seen({ asset: "v", start: 10, end: 20 })).toMatchObject({ peak: 15, score: 1 });
    expect(seen({ asset: "v", start: 10, end: 20 })!.similarity).toBeGreaterThan(0.9);
    // A scene of something else still has a best frame, with nothing over the typical score.
    expect(seen({ asset: "v", start: 30, end: 40 })).toMatchObject({ score: 0 });
    // The sample at a scene's end is the next scene's first frame: 20 is street, not beach.
    expect(seen({ asset: "v", start: 16, end: 20 })!.peak).toBe(16);
    // A photo: its one sample.
    const photo = { ...appendSamples(emptyIndex("test-model", DIM, 0), [0], vec(1)), complete: true };
    expect(visualSupport([{ asset: "p", index: photo }], vec(1), found)({ asset: "p", start: 0, end: 0 })).toMatchObject({ peak: 0 });
    // Only the parts searched; a file that is not indexed, or a part with no sample: nothing.
    const scoped = visualSupport([{ asset: "v", index: idx, ranges: [[17, 40]] }], vec(1), found);
    expect(scoped({ asset: "v", start: 10, end: 20 })!.peak).toBe(17);
    expect(scoped({ asset: "v", start: 0, end: 9 })).toBeNull();
    expect(seen({ asset: "other", start: 0, end: 9 })).toBeNull();
    expect(seen({ asset: "v", start: 70, end: 80 })).toBeNull();
  });

  it("searches only the parts asked (the timeline's scope) and skips what is left out", () => {
    const part = searchIndex(idx, vec(0), { ranges: [[20, 40]] });
    expect(part.hits.map((h) => [h.start, h.end])).toEqual([[19.5, 29.5]]);
    expect(part.samples).toBe(21);
    const scores = scoreIndex({ index: idx, ranges: [[20, 40]] }, unit(vec(0)));
    expect(Number.isNaN(scores[0])).toBe(true);
    expect(scores[25]).toBeGreaterThan(0.9);
    // "More like this": not the moment itself.
    const like = searchIndex(idx, vectorAt(idx, 5)!, { skip: [[0, 9.5]] });
    expect(like.hits[0]).toMatchObject({ start: 19.5, end: 29.5 });
    expect(() => searchIndex(idx, [1, 0])).toThrow(/query/);
  });

  it("ranks several files together against what is typical of all of them", () => {
    const beach = indexOf(Array.from({ length: 8 }, () => vec(1)));
    const street = indexOf(Array.from({ length: 30 }, () => vec(0)));
    const photo = { ...appendSamples(emptyIndex("test-model", DIM, 0), [0], vec(1, [[0, 0.5]])), complete: true };
    const res = searchIndexes([{ asset: "street", index: street }, { asset: "beach", index: beach }, { asset: "photo", index: photo }], vec(1));
    // The beach file is all beach: its own median would hide it; the pooled one does not.
    expect(res.hits.map((h) => h.asset)).toEqual(["beach", "photo"]);
    expect(res.hits[0]).toMatchObject({ start: 0, end: 8, score: 1 });
    // A photo is one moment.
    expect(res.hits[1]).toMatchObject({ start: 0, end: 0, peak: 0 });
    expect(res.hits[1].score).toBeLessThan(1);
    expect(res.seconds).toBe(38);
    expect(searchIndexes([], vec(1))).toEqual({ hits: [], baseline: 0, samples: 0, seconds: 0 });
    // One photo alone still answers, and how much it looks like the query says how sure.
    expect(searchIndexes([{ asset: "photo", index: photo }], vec(1)).hits).toMatchObject([{ asset: "photo", score: 1 }]);
    expect(searchIndexes([{ asset: "photo", index: photo }], vec(1)).hits[0].weak).toBeUndefined();
    expect(searchIndexes([{ asset: "photo", index: photo }], vec(3)).hits).toMatchObject([{ asset: "photo", weak: true }]);
  });

  it("searches a partial index as far as it goes", () => {
    const partial = { ...idx, complete: false, times: idx.times.slice(0, 15), vectors: idx.vectors.slice(0, 15 * DIM) };
    const res = searchIndex(partial, vec(1));
    expect(res.hits[0]).toMatchObject({ start: 9.5, peak: 14 });
    expect(res.samples).toBe(15);
  });
});

describe("file time and timeline time", () => {
  const sources = new Map<string, SourceInfo>([
    ["v", { kind: "video", duration: 60, width: 1920, height: 1080, hasAudio: true }],
    ["pic", { kind: "image", duration: 0, width: 800, height: 600, hasAudio: false }],
  ]);
  const project = parseProject({
    format: { fps: 30 },
    assets: [
      { id: "v", type: "video", path: "v.mp4" },
      { id: "pic", type: "image", path: "p.png" },
    ],
    tracks: [{ id: "v1" }, { id: "v2" }],
    clips: [
      // 10–20 s of the file at the start of the timeline.
      { id: "a", asset: "v", track: "v1", start: 0, in: 10, out: 20 },
      // 30–50 s of the file at twice the speed: 10 s on the timeline, from 10 s.
      { id: "b", asset: "v", track: "v1", start: 10, in: 30, out: 50, speed: 2 },
      // 12–16 s again, in slow motion, on another layer: 8 s from 30 s.
      { id: "c", asset: "v", track: "v2", start: 30, in: 12, out: 16, speed: 0.5 },
      // The rest of the file from 55 s (no out, no duration).
      { id: "d", asset: "v", track: "v1", start: 40, in: 55 },
      { id: "p", asset: "pic", track: "v2", start: 50, duration: 4 },
    ],
  });

  it("maps a file moment to every clip that plays it, through trims and speed", () => {
    expect(fileTimeToTimeline(project, "v", 15, sources)).toEqual([{ clip: "a", time: 5 }, { clip: "c", time: 36 }]);
    expect(fileTimeToTimeline(project, "v", 40, sources)).toEqual([{ clip: "b", time: 15 }]);
    // Cut out of the edit: nowhere.
    expect(fileTimeToTimeline(project, "v", 25, sources)).toEqual([]);
    expect(fileTimeToTimeline(project, "v", 5, sources)).toEqual([]);
    // The clip's first instant is in, its last is not (the next clip starts there).
    expect(fileTimeToTimeline(project, "v", 10, sources)).toEqual([{ clip: "a", time: 0 }]);
    expect(fileTimeToTimeline(project, "v", 20, sources)).toEqual([]);
    // To the end of the file.
    expect(fileTimeToTimeline(project, "v", 58, sources)).toEqual([{ clip: "d", time: 43 }]);
    // Without the file's length that clip cannot be placed; the others still are.
    expect(fileTimeToTimeline(project, "v", 58)).toEqual([]);
    expect(fileTimeToTimeline(project, "v", 15)).toHaveLength(2);
    expect(fileTimeToTimeline(project, "pic", 0, sources)).toEqual([{ clip: "p", time: 50 }]);
    expect(fileTimeToTimeline(project, "nope", 0, sources)).toEqual([]);
  });

  it("maps a timeline time back to the file moments shown then", () => {
    expect(timelineToFileTime(project, 5, sources)).toEqual([{ clip: "a", asset: "v", time: 15 }]);
    expect(timelineToFileTime(project, 15, sources)).toEqual([{ clip: "b", asset: "v", time: 40 }]);
    expect(timelineToFileTime(project, 36, sources)).toEqual([{ clip: "c", asset: "v", time: 15 }]);
    expect(timelineToFileTime(project, 52, sources)).toEqual([{ clip: "p", asset: "pic", time: 0 }]);
    expect(timelineToFileTime(project, 43, sources)).toEqual([{ clip: "d", asset: "v", time: 58 }]);
    expect(timelineToFileTime(project, 25, sources)).toEqual([]);
    // There and back.
    for (const t of [0, 3.25, 12.5, 31, 44.9]) for (const f of timelineToFileTime(project, t, sources)) expect(fileTimeToTimeline(project, f.asset, f.time, sources)).toContainEqual({ clip: f.clip, time: t });
  });

  it("places a hit whose best moment was cut out at the part of it that still plays", () => {
    // In a clip: there, the moment unchanged.
    expect(hitPlaces(project, "v", { start: 14, end: 16, peak: 15 }, sources)).toEqual({ peak: 15, places: [{ clip: "a", time: 5 }, { clip: "c", time: 36 }] });
    // A scene from 8 s whose first two seconds were trimmed: where the clip starts.
    expect(hitPlaces(project, "v", { start: 8, end: 14, peak: 8 }, sources)).toEqual({ peak: 10, places: [{ clip: "a", time: 0 }] });
    // A sample half a second before a clip's first frame (the picture search reaches that far).
    expect(hitPlaces(project, "v", { start: 29, end: 30.5, peak: 29.5 }, sources)).toEqual({ peak: 30, places: [{ clip: "b", time: 10 }] });
    // The best moment after the clip's end: the clip's last instant.
    const tail = hitPlaces(project, "v", { start: 18, end: 24, peak: 22 }, sources);
    expect(tail.peak).toBeCloseTo(20, 2);
    expect(tail.places).toHaveLength(1);
    expect(tail.places[0].clip).toBe("a");
    expect(tail.places[0].time).toBeCloseTo(10, 2);
    // Two clips play parts of it: the one nearest to the moment.
    expect(hitPlaces(project, "v", { start: 18, end: 32, peak: 28 }, sources)).toEqual({ peak: 30, places: [{ clip: "b", time: 10 }] });
    // Nothing of it plays: not in the edit, the moment stays.
    expect(hitPlaces(project, "v", { start: 21, end: 29, peak: 25 }, sources)).toEqual({ peak: 25, places: [] });
    expect(hitPlaces(project, "v", { start: 20, end: 25, peak: 20 }, sources)).toEqual({ peak: 20, places: [] });
    expect(hitPlaces(project, "pic", { start: 0, end: 0, peak: 0 }, sources)).toEqual({ peak: 0, places: [{ clip: "p", time: 50 }] });
  });

  it("gives the parts of a file the edit uses, merged", () => {
    expect(usedRanges(project, "v", sources)).toEqual([[10, 20], [30, 50], [55, 60]]);
    expect(usedRanges(project, "pic", sources)).toEqual([[0, 0]]);
    expect(usedRanges(project, "nope", sources)).toEqual([]);
  });
});

describe("the text search", () => {
  const say = (texts: string, from = 0, step = 0.5) => texts.split(" ").map((text, i) => ({ text, start: from + i * step, end: from + i * step + 0.4 }));
  const talk: TextSource = {
    asset: "talk",
    words: [...say("Olá, pessoal! Hoje a gente vai falar de EDIÇÃO de vídeo.", 1), ...say("O cachorro saiu correndo atrás da bola", 20), ...say("e os cachorros voltaram cansados", 40)],
  };
  const logged: TextSource = {
    asset: "broll",
    scenes: [
      { start: 0, end: 4, caption: "Wide shot of a beach at sunset, two people walking." },
      { start: 4, end: 9, caption: "Close-up of a skateboard on the pavement." },
      { start: 9, end: 15, caption: "A dog runs after a ball on the beach." },
    ],
  };

  it("folds accents, case and punctuation", () => {
    expect(foldText("  EDIÇÃO de Vídeo, né?! ")).toBe("edicao de video ne");
    expect(queryWords("a edição de vídeo")).toEqual(["edicao", "video"]);
    // Only short words: they are all there is.
    expect(queryWords("de a")).toEqual(["de", "a"]);
    expect(queryWords("滑板 skate")).toEqual(["滑板", "skate"]);
    expect(queryWords("   ")).toEqual([]);
  });

  it("finds a phrase said in a row, whatever the accents and the case", () => {
    const hits = searchText([talk], "edicao de video");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ asset: "talk", source: "speech", score: 1, start: 5, peak: 5 });
    expect(hits[0].end).toBeCloseTo(6.4, 5);
    expect(hits[0].text).toContain("EDIÇÃO de vídeo.");
    expect(hits[0].text.startsWith("… ")).toBe(true);
    expect(searchText([talk], "FALAR DE EDIÇÃO")[0]).toMatchObject({ score: 1, start: 4 });
  });

  it("finds the words when they are close but not in a row, a little lower", () => {
    const hits = searchText([talk], "cachorro correndo");
    expect(hits[0]).toMatchObject({ source: "speech", start: 20.5, score: 0.9 });
    expect(hits[0].end).toBeCloseTo(21.9, 5);
    // Half the words is still an answer, lower; under half is none.
    expect(hits[1]).toMatchObject({ start: 41, score: 0.45 });
    expect(searchText([talk], "cachorro azul correndo na praia de noite")).toEqual([]);
  });

  it("finds other forms of a word (plural, a longer ending)", () => {
    const one = searchText([talk], "cachorro");
    expect(one.map((h) => [h.start, h.score])).toEqual([[20.5, 1], [41, 1]]);
    // The plural asked, the singular said.
    expect(searchText([talk], "cachorros").map((h) => [h.start, h.score])).toEqual([[41, 1], [20.5, 0.9]]);
    // A short word must be the whole word.
    expect(searchText([talk], "vai")).toHaveLength(1);
    expect(searchText([talk], "sa")).toEqual([]);
  });

  it("finds what a visual log describes", () => {
    const hits = searchText([logged], "beach at sunset");
    // The moment of a scene is its middle: what its description was written from (its first instant may still show the shot before).
    expect(hits[0]).toEqual({ asset: "broll", start: 0, end: 4, peak: 2, score: 1, source: "log", text: "Wide shot of a beach at sunset, two people walking." });
    // "beach" alone is in two scenes; "sunset" only in one.
    expect(searchText([logged], "beach").map((h) => h.start)).toEqual([0, 9]);
    expect(searchText([logged], "dog ball")[0]).toMatchObject({ start: 9, score: 0.9, source: "log" });
    expect(searchText([logged], "skateboards")[0]).toMatchObject({ start: 4 });
    expect(searchText([logged], "mountain")).toEqual([]);
  });

  it("searches writing without spaces as a run of characters", () => {
    const zh: TextSource = { asset: "zh", words: [{ text: "今天", start: 0, end: 0.5 }, { text: "我们", start: 0.5, end: 1 }, { text: "滑", start: 1, end: 1.2 }, { text: "滑板", start: 1.2, end: 2 }], scenes: [{ start: 3, end: 6, caption: "一个人在海滩上滑滑板。" }] };
    const hits = searchText([zh], "滑滑板");
    expect(hits.map((h) => [h.source, h.start, h.score])).toEqual([["speech", 1, 1], ["log", 3, 1]]);
  });

  it("keeps to the parts asked, orders best first then by file and time, and cuts at the limit", () => {
    expect(searchText([{ ...talk, ranges: [[30, 60]] }], "cachorro").map((h) => h.start)).toEqual([41]);
    expect(searchText([{ ...logged, ranges: [[5, 8]] }], "beach")).toEqual([]);
    // A scene that only touches a searched part is not in it; one partly in it answers from that part.
    expect(searchText([{ ...logged, ranges: [[4, 9]] }], "beach")).toEqual([]);
    expect(searchText([{ ...logged, ranges: [[3, 8]] }], "beach").map((h) => [h.start, h.end, h.peak])).toEqual([[0, 4, 3.5]]);
    expect(searchText([{ ...logged, ranges: [[0, 1], [10, 12], [13, 15]] }], "beach").map((h) => [h.start, h.peak])).toEqual([[0, 0.5], [9, 12]]);
    // A word cut by the start of a part is still heard in it.
    expect(searchText([{ ...talk, ranges: [[41.2, 60]] }], "cachorros").map((h) => h.start)).toEqual([41]);
    const both = searchText([logged, talk], "bola ball dog cachorro");
    expect(both.map((h) => h.asset)).toEqual(["broll", "talk"]);
    expect(searchText([talk, logged], "cachorro beach", { limit: 2 })).toHaveLength(2);
    expect(searchText([talk], "")).toEqual([]);
    expect(searchText([{ asset: "empty" }], "anything")).toEqual([]);
  });
});

describe("one list of hits, on one scale", () => {
  const close = (x: number) => Math.round(x * 1000) / 1000;
  const pic = (asset: string, peak: number, similarity: number, score = 1) => ({ asset, start: peak - 0.5, end: peak + 0.5, peak, similarity, score });
  const said = (asset: string, start: number, end: number, score: number, extra: Partial<TextHit> = {}): TextHit => ({ asset, start, end, peak: start, score, source: "speech", text: `${asset} said`, ...extra });

  it("curves: the points themselves, straight lines between them, flat outside; both rise", () => {
    expect(curve([[0, 0], [1, 1]], 0.25)).toBe(0.25);
    expect(curve(PICTURE_CURVE, 0.12)).toBe(0.35);
    expect(curve(PICTURE_CURVE, 0.01)).toBe(0.1);
    expect(curve(PICTURE_CURVE, 0.9)).toBe(0.9);
    expect(close(pictureRelevance(0.09))).toBe(0.167);
    for (const c of [PICTURE_CURVE, MEANING_CURVE]) for (let i = 1; i < c.length; i++) expect(c[i][0] > c[i - 1][0] && c[i][1] >= c[i - 1][1]).toBe(true);
  });

  it("every way on the same scale: words, meaning and pictures in one order; weak under 0.3", () => {
    const visual = [pic("v", 1, 0.09), pic("v2", 5, 0.15, 0.4)];
    const text = [said("t", 0, 2, 0.45), said("t2", 0, 2, 0.9), said("t3", 0, 2, 0.72), said("t4", 0, 20, meaningRank({ similarity: 0.7, lift: 1 }), { match: "meaning", similarity: 0.7 })];
    const list = mergeHits(visual, text);
    expect(list.map((h) => [h.asset, h.score])).toEqual([["t2", 0.9], ["v2", 0.8], ["t3", 0.72], ["t4", 0.68], ["t", 0.45], ["v", 0.167]]);
    expect(list.filter((h) => h.weak).map((h) => h.asset)).toEqual(["v"]);
    expect(RELEVANCE_WEAK).toBe(0.3);
    expect(mergeHits(visual, text, 2)).toHaveLength(2);
  });

  it("the best picture of a search is not 1 by itself: its cosine says how likely it is", () => {
    expect(mergeHits([pic("v", 1, 0.08)], [])[0]).toMatchObject({ score: 0.133, weak: true });
    const sure = mergeHits([pic("v", 1, 0.13)], [])[0];
    expect(sure.score).toBe(0.49);
    expect(sure.weak).toBeUndefined();
  });

  it("a picture inside what is said there is one row: the speech hit's range and text, the picture's frame, both ways", () => {
    const words = said("a", 10, 14, 0.9);
    const [row] = mergeHits([pic("a", 12, 0.12)], [words]);
    expect(row).toMatchObject({ source: "speech", also: ["visual"], start: 10, end: 14, peak: 12, text: "a said", similarity: 0.12, score: close(joinRelevance(0.9, 0.35)) });
    // A hit by meaning alike, a second past its end still counts.
    const meant = said("b", 0, 20, 0.5, { match: "meaning", similarity: 0.65 });
    const [m] = mergeHits([pic("b", 20.5, 0.13)], [meant]);
    expect(m).toMatchObject({ match: "meaning", also: ["visual"], peak: 20.5, score: close(joinRelevance(0.5, 0.49)) });
    // A picture under WEAK_SIMILARITY stays its own row, and the speech row is as it was.
    const apart = mergeHits([pic("a", 12, WEAK_SIMILARITY - 0.005)], [words]);
    expect(apart.map((h) => [h.source, h.score])).toEqual([["speech", 0.9], ["visual", close(pictureRelevance(WEAK_SIMILARITY - 0.005))]]);
    expect(apart[0].also).toBeUndefined();
    expect(apart[0].peak).toBe(10);
    // Another file, or more than a second away: not the same moment.
    expect(mergeHits([pic("a", 15.5, 0.12), pic("z", 12, 0.12)], [words])).toHaveLength(3);
    // The input is not changed.
    expect(words.peak).toBe(10);
  });

  it("two pictures inside one speech hit: the first (the best) joins, the second is a row of its own", () => {
    const list = mergeHits([pic("a", 11, 0.15), pic("a", 13, 0.12)], [said("a", 10, 14, 0.9)]);
    expect(list.map((h) => [h.source, h.peak])).toEqual([["speech", 11], ["visual", 13]]);
    expect(list[0].score).toBe(close(joinRelevance(0.9, 0.8)));
    // Two speech hits around one picture: the more likely one takes it.
    const two = mergeHits([pic("a", 12, 0.12)], [said("a", 10, 14, 0.45), said("a", 11, 13, 0.9)]);
    expect(two.map((h) => [h.start, h.also ?? []])).toEqual([[11, ["visual"]], [10, []]]);
  });

  it("shows a described scene at its best frame, joined with that picture; equal descriptions go by the picture", () => {
    // Three scenes say "wreath"; the picture search likes the third most, then the first.
    const text = [
      { asset: "v", start: 30, end: 36, peak: 33, score: 1, source: "log" as const, text: "A wall with a TV and, above it, a wreath." },
      { asset: "v", start: 36, end: 47, peak: 41.5, score: 1, source: "log" as const, text: "A door, a wreath." },
      { asset: "v", start: 47, end: 52, peak: 49.5, score: 1, source: "log" as const, text: "Two stockings and a wreath." },
      { asset: "v", start: 60, end: 62, peak: 60, score: 1, source: "speech" as const, text: "the wreath" },
      { asset: "other", start: 0, end: 5, peak: 2.5, score: 1, source: "log" as const, text: "A wreath." },
    ];
    const visual = [
      { asset: "v", start: 48.5, end: 50.5, peak: 49, similarity: 0.11, score: 1 },
      { asset: "v", start: 65.5, end: 66.5, peak: 66, similarity: 0.1, score: 0.9 },
      { asset: "v", start: 31.5, end: 32.5, peak: 32, similarity: 0.08, score: 0.5 },
    ];
    const frames: Record<number, { peak: number; similarity: number; score: number }> = { 30: { peak: 32, similarity: 0.08, score: 0.5 }, 36: { peak: 42, similarity: 0.06, score: 0.1 }, 47: { peak: 49, similarity: 0.11, score: 1 } };
    const seen = (h: { asset: string; start: number }) => (h.asset === "v" ? frames[h.start] ?? null : null);
    const merged = mergeHits(visual, text, 8, seen);
    expect(merged.map((h) => [h.source, h.asset, h.peak])).toEqual([
      ["log", "v", 49],
      ["log", "v", 32],
      ["log", "v", 42],
      // No picture to go by: after the ones with one, in the order given.
      ["speech", "v", 60],
      ["log", "other", 2.5],
      // The picture hits inside those scenes are those scenes; the one elsewhere stays.
      ["visual", "v", 66],
    ]);
    expect(merged[0]).toMatchObject({ start: 47, end: 52, score: 1, similarity: 0.11, also: ["visual"], text: "Two stockings and a wreath." });
    // A frame under WEAK_SIMILARITY shows the scene but adds nothing.
    expect(merged[2].also).toBeUndefined();
    expect(merged[3].similarity).toBeUndefined();
    // Without pictures: the order given (file order), every visual hit listed.
    expect(mergeHits(visual, text).map((h) => h.peak)).toEqual([33, 41.5, 49.5, 60, 2.5, 49, 66, 32]);
    // The picture never lifts a partial description over a full one.
    const partial = mergeHits([], [{ ...text[2], score: 0.9 }, text[1]], 8, seen);
    expect(partial.map((h) => h.peak)).toEqual([42, 49]);
    expect(partial[1].score).toBe(close(joinRelevance(0.9, pictureRelevance(0.11))));
    // A description with only some of the words, and the moment the pictures found in its scene: one row, both counted.
    const some = mergeHits(visual, [{ ...text[2], score: 0.45 }], 8, seen);
    expect(some.map((h) => [h.source, h.peak])).toEqual([["log", 49], ["visual", 66], ["visual", 32]]);
    expect(some[0].score).toBe(close(joinRelevance(0.45, pictureRelevance(0.11))));
    // The index's own weak mark does not matter here: the cosine does.
    const marked = mergeHits([{ ...visual[0], weak: true }, visual[1]], [{ ...text[2], score: 0.45 }], 8, seen);
    expect(marked.map((h) => [h.source, h.peak])).toEqual([["log", 49], ["visual", 66]]);
  });

  it("on a tie, text first", () => {
    expect(mergeHits([pic("v", 1, 0.15)], [said("t", 0, 1, 0.8)]).map((h) => h.source)).toEqual(["speech", "visual"]);
  });

  it("\"more like this\" keeps the pictures relative to the best one, and their weak mark", () => {
    const visual = [
      { asset: "v", start: 1, end: 2, peak: 1, similarity: 0.12, score: 1 },
      { asset: "v", start: 9, end: 10, peak: 9, similarity: 0.1, score: 0.7 },
    ];
    const text = [
      { asset: "t", start: 3, end: 4, peak: 3, score: 1, source: "speech" as const, text: "x" },
      { asset: "t", start: 5, end: 6, peak: 5, score: 0.45, source: "log" as const, text: "y" },
    ];
    const rel = { pictures: "relative" as const };
    expect(mergeHits(visual, text, 8, undefined, rel).map((h) => [h.source, h.peak])).toEqual([["speech", 3], ["visual", 1], ["visual", 9], ["log", 5]]);
    const weak = mergeHits([{ ...visual[0], weak: true }], text, 8, undefined, rel);
    expect(weak.map((h) => h.source)).toEqual(["speech", "log", "visual"]);
    expect(weak[2]).toMatchObject({ weak: true, score: 1, similarity: 0.12 });
  });
});

