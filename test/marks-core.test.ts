/** The marked range's rules (src/core/marks.ts) and what the assistant is told of it (describeRange). */
import { describe, expect, it } from "vitest";
import { describeRange } from "../src/core/describe-moment.js";
import { cleanMarks, earRange, markAt, marksRange, moveMark } from "../src/core/marks.js";
import { resolveTimeline, type SourceInfo } from "../src/core/timeline.js";
import { parseProject } from "../src/schema/project.js";

describe("marks: cleaned", () => {
  it("K1: milliseconds", () => expect(cleanMarks({ in: 1.23456, out: 3 })).toEqual({ in: 1.235, out: 3 }));
  it("K2: anything that is not a time is dropped", () => {
    for (const m of [{ in: "2", out: NaN }, null, undefined, "x", 7, { in: -1 }, { in: Infinity }]) expect(cleanMarks(m)).toEqual({});
  });
  it("K3: the In is before the Out", () => {
    expect(cleanMarks({ in: 5, out: 2 })).toEqual({ in: 5 });
    expect(cleanMarks({ in: 2, out: 2 })).toEqual({ in: 2 });
  });
  it("K4: inside the edit", () => {
    expect(cleanMarks({ in: 3, out: 50 }, 12)).toEqual({ in: 3, out: 12 });
    expect(cleanMarks({ in: 20 }, 12)).toEqual({});
  });
});

describe("marks: set and moved", () => {
  it("K5: I and O drop the mark they would cross", () => {
    expect(markAt({ out: 4 }, "in", 2)).toEqual({ in: 2, out: 4 });
    expect(markAt({ out: 4 }, "in", 6)).toEqual({ in: 6 });
    expect(markAt({ in: 2 }, "out", 1)).toEqual({ out: 1 });
  });
  it("K6: the left ear marks up to the playhead, on a frame", () => expect(earRange("in", 10, 6.01, 30, 60)).toEqual({ in: 6, out: 10 }));
  it("K7: the right ear marks from the playhead, inside the edit", () => {
    expect(earRange("out", 10, 14, 30, 60)).toEqual({ in: 10, out: 14 });
    expect(earRange("out", 10, 99, 30, 60)).toEqual({ in: 10, out: 60 });
  });
  it("K8: the wrong way, or under a frame, is no range", () => {
    expect(earRange("in", 10, 12, 30, 60)).toBeNull();
    expect(earRange("out", 10, 8, 30, 60)).toBeNull();
    expect(earRange("in", 10, 9.99, 30, 60)).toBeNull();
    expect(earRange("in", 10, -3, 30, 60)).toEqual({ in: 0, out: 10 });
    // One frame is a range, at any frame rate.
    for (const fps of [24, 25, 30, 60]) expect(earRange("out", 1, 1 + 1 / fps, fps, 60)).not.toBeNull();
  });
  it("K9, K10: a bracket stays a frame away from the other one", () => {
    expect(moveMark({ in: 2, out: 8 }, "in", 9, 30, 60)).toEqual({ in: 7.967, out: 8 });
    expect(moveMark({ in: 2, out: 8 }, "out", 1, 30, 60)).toEqual({ in: 2, out: 2.033 });
    expect(moveMark({ in: 2 }, "in", 5, 30, 60)).toEqual({ in: 5 });
  });
  it("K11: the range of the marks; one alone runs to the start or the end", () => {
    expect(marksRange({}, 10)).toBeUndefined();
    expect(marksRange({ in: 2 }, 10)).toEqual({ start: 2, end: 10 });
    expect(marksRange({ out: 4 }, 10)).toEqual({ start: 0, end: 4 });
    expect(marksRange({ in: 2, out: 4 }, 10)).toEqual({ start: 2, end: 4 });
    expect(marksRange({ in: 12 }, 10)).toBeUndefined();
  });
});

describe("what the assistant is told of it", () => {
  type Clip = { id: string; asset: string; track: string; start: number; duration?: number; in?: number; out?: number };
  const project = (clips: Clip[], subtitles: Record<string, unknown> = {}) =>
    parseProject({
      format: { fps: 30, width: 1080, height: 1920 },
      assets: [
        { id: "fala", type: "video", path: "fala.mp4", name: "fala.mp4" },
        { id: "foto", type: "image", path: "foto.png" },
        { id: "som", type: "audio", path: "som.mp3" },
      ],
      tracks: [{ id: "a1", name: "Music" }, { id: "v1", name: "Base" }, { id: "v2", name: "Over" }],
      clips,
      subtitles: { items: [{ start: 0, end: 0.8, text: "zero" }, { start: 1, end: 1.8, text: "to look at the numbers one by one, slowly, and then" }, { start: 2, end: 2.9, text: "decide" }, { start: 3, end: 3.9, text: "three" }], ...subtitles },
    });
  const media = new Map<string, SourceInfo>([
    ["fala", { kind: "video", duration: 10, width: 1920, height: 1080, hasAudio: true }],
    ["foto", { kind: "image", duration: 0, width: 1080, height: 1080, hasAudio: false }],
    ["som", { kind: "audio", duration: 10, width: 0, height: 0, hasAudio: true }],
  ]);
  const base: Clip[] = [
    { id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 2 },
    { id: "c2", asset: "fala", track: "v1", start: 2, in: 2, out: 4 },
    { id: "f1", asset: "foto", track: "v2", start: 1.5, duration: 1 },
  ];
  const all: string[] = [];
  const tell = (marks: { in?: number; out?: number }, at: number, p = project(base), tl: "real" | null = "real") => {
    const lines = describeRange(p, tl && resolveTimeline(p, media), marks, at);
    all.push(...lines);
    return lines;
  };

  it("R1: nothing marked, or a mark past the end", () => {
    expect(tell({}, 1)).toEqual(["marked range: none"]);
    expect(tell({ in: 50 }, 1)).toEqual(["marked range: none"]);
  });
  it("R2, R3: where it is, and where the time is next to it", () => {
    const [first, second] = tell({ in: 1, out: 3 }, 0.5);
    expect(first).toBe("marked range: 00:01.000 → 00:03.000 (1.000 s to 3.000 s, 2.000 s long, frames 30 to 90 at 30 fps)");
    expect(second).toBe("the time above is before the marked range");
    const place = (at: number) => tell({ in: 1, out: 3 }, at)[1];
    for (const at of [1, 2, 3]) expect(place(at)).toBe("the time above is inside the marked range");
    expect(place(3.5)).toBe("the time above is after the marked range");
  });
  it("R4: one mark alone", () => {
    const a = tell({ in: 1 }, 0)[0]!;
    expect(a).toContain("→ 00:04.000");
    expect(a).toMatch(/, only the In is marked: it runs to the end of the edit$/);
    const b = tell({ out: 3 }, 0)[0]!;
    expect(b).toMatch(/^marked range: 00:00\.000 → 00:03\.000/);
    expect(b).toMatch(/, only the Out is marked: it runs from the start of the edit$/);
  });
  it("R5: the clips inside, top first, then the sound", () => {
    const clips = (p: ReturnType<typeof project>, m: { in: number; out: number }) => tell(m, 0, p).filter((l) => l.startsWith("- clip"));
    expect(clips(project([...base, { id: "m1", asset: "som", track: "a1", start: 0, in: 0, out: 4 }]), { in: 1, out: 3 })).toEqual([
      '- clip "f1", image "foto", track "Over", 1.5–2.5 s',
      '- clip "c1", video "fala.mp4", track "Base", 0–2 s',
      '- clip "c2", video "fala.mp4", track "Base", 2–4 s',
      '- clip "m1", audio "som", track "Music", 0–4 s',
    ]);
    // Touching its end is not inside.
    expect(clips(project(base), { in: 0, out: 1.5 })).toEqual(['- clip "c1", video "fala.mp4", track "Base", 0–2 s']);
    expect(tell({ in: 2.5, out: 3 }, 0, project([base[0]!, { ...base[1]!, start: 5 }]))).toContain("in the marked range: no clip");
  });
  it("R6: at most twelve are named", () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ id: `k${i}`, asset: "foto", track: "v2", start: i * 0.2, duration: 0.2 }));
    const lines = tell({ in: 0, out: 3 }, 0, project(many));
    expect(lines.filter((l) => l.startsWith("- clip"))).toHaveLength(12);
    expect(lines).toContain("- and 3 more");
  });
  it("R7: the subtitles inside, by their numbers and their first and last text", () => {
    const subs = (m: { in: number; out: number }, o = {}) => tell(m, 0, project(base, o)).filter((l) => l.startsWith("subtitles"));
    const [line] = subs({ in: 1, out: 3 });
    expect(line).toMatch(/^subtitles in the marked range: 1 to 2 \(2\), from "to look at the numbers one by one, slow…" to "decide"$/);
    expect(subs({ in: 0.8, out: 1 })).toEqual(["subtitles in the marked range: none"]);
    expect(subs({ in: 1, out: 3 }, { hidden: true })).toEqual([]);
  });
  it("R8: with no timeline, only where it is", () => {
    expect(tell({ in: 1, out: 3 }, 2, project(base), null)).toHaveLength(2);
    expect(tell({ in: 1 }, 2, project(base), null)[0]).toBe("marked range: 00:01.000 → the end of the edit (from 1.000 s, frame 30 at 30 fps), only the In is marked: it runs to the end of the edit");
  });
  it('R9: the word "playhead" is never in it', () => expect(all.join("\n")).not.toContain("playhead"));
});
