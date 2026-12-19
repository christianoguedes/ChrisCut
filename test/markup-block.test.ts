import { describe, expect, it } from "vitest";
import { cropAt, transformAt } from "../src/core/animation.js";
import { cropOf, croppedPlacement, placeClip } from "../src/core/layout.js";
import { clipBoxesAt, frameMarksBlock } from "../src/core/markup-block.js";
import type { Mark } from "../src/core/markup.js";
import { resolveTimeline, type SourceInfo } from "../src/core/timeline.js";
import { parseProject } from "../src/schema/project.js";

const project = parseProject({
  format: { width: 1920, height: 1080, fps: 30 },
  assets: [
    { id: "vid", type: "video", path: "v.mp4", name: "interview" },
    { id: "logo", type: "image", path: "logo.png", name: "logo" },
  ],
  tracks: [{ id: "v1", name: "Video" }, { id: "v2", name: "Logo" }],
  clips: [
    { id: "c1", asset: "vid", track: "v1", start: 0, duration: 10 },
    { id: "c3", asset: "logo", track: "v2", start: 0, duration: 10, transform: { x: 1700, y: 100, scale: 0.5 } },
  ],
  subtitles: { items: [{ start: 2, end: 4, text: "quem edita todo dia" }] },
});
const sources = new Map<string, SourceInfo>([
  ["vid", { kind: "video", width: 1920, height: 1080, duration: 10, hasAudio: false } as SourceInfo],
  ["logo", { kind: "image", width: 400, height: 200, duration: 0, hasAudio: false } as SourceInfo],
]);
const tl = resolveTimeline(project, sources);
const frame = { width: 1920, height: 1080 };

describe("frame marks: clip boxes", () => {
  it("the small image's box is what placeClip gives", () => {
    const boxes = clipBoxesAt(project, tl, 3);
    expect(boxes.map((b) => b.clip)).toEqual(["c3", "c1"]);
    const c = tl.clips.find((x) => x.clip.id === "c3")!;
    const p = croppedPlacement(placeClip({ width: 400, height: 200 }, frame, transformAt(c.clip, 3)), cropOf(cropAt(c.clip, 3)));
    expect(boxes[0].box).toEqual({ left: p.cx - p.width / 2, top: p.cy - p.height / 2, right: p.cx + p.width / 2, bottom: p.cy + p.height / 2 });
    expect(boxes[1].box).toEqual({ left: 0, top: 0, right: 1920, bottom: 1080 });
  });
});

describe("frame marks: the block", () => {
  const box = clipBoxesAt(project, tl, 3)[0].box;
  const cx = (box.left + box.right) / 2;
  const cy = (box.top + box.bottom) / 2;
  const marks: Mark[] = [
    { id: "1", kind: "ellipse", color: "#ff4d4d", width: 4, x1: cx - 20, y1: cy - 10, x2: cx + 20, y2: cy + 10 },
    { id: "2", kind: "rect", color: "#4da3ff", width: 4, x1: 100, y1: 500, x2: 300, y2: 700 },
    { id: "3", kind: "arrow", color: "#ff4d4d", width: 4, x1: cx, y1: cy, x2: 450, y2: 500 },
    { id: "4", kind: "highlight", color: "#ffd23f", width: 4, points: [[600, 960], [1200, 960]] },
  ];

  it("says which clip each mark is over, both ends of an arrow, and the subtitle", () => {
    const b = frameMarksBlock([{ file: "anexos/quadro-m.png", original: "anexos/quadro.png", time: 3, size: frame, marks }], project, tl);
    expect(b.startsWith("<frame-marks>")).toBe(true);
    expect(b.endsWith("</frame-marks>")).toBe(true);
    expect(b).toContain('"anexos/quadro-m.png" (with the marks); without marks: "anexos/quadro.png"');
    expect(b).toContain("marks (pixels of the 1920x1080 frame, origin top-left):");
    expect(b).toMatch(/1\. ellipse, red, .*over clip "c3" \(image "logo"\)/);
    expect(b).toMatch(/2\. rectangle, blue, 100,500 to 300,700; over clip "c1" \(video "interview"\)/);
    expect(b).toMatch(/3\. arrow, red, from \d+,\d+ \(over clip "c3".*\) to 450,500 \(over clip "c1"/);
    expect(b).toMatch(/4\. highlighter, yellow, .*a subtitle is on screen: "quem edita todo dia"/);
    expect(b).toContain('clip "c3"');
    expect(b).toMatch(/subtitle 0 .*quem edita todo dia/);
  });

  it("scales marks drawn on a smaller picture to project pixels", () => {
    const half = [{ id: "r", kind: "rect", color: "#ff4d4d", width: 2, x1: 50, y1: 250, x2: 150, y2: 350 } as Mark];
    const b = frameMarksBlock([{ file: "a.png", time: 3, size: { width: 960, height: 540 }, marks: half }], project, tl);
    expect(b).toContain("100,500 to 300,700");
  });

  it("without a time names no clip", () => {
    const b = frameMarksBlock([{ file: "photo-marked.png", size: { width: 800, height: 600 }, marks }], project, tl);
    expect(b).toContain("pixels of the 800x600 picture");
    expect(b).not.toContain("over clip");
    expect(b).not.toContain("time:");
  });

  it("nothing for no pictures", () => {
    expect(frameMarksBlock([], project, tl)).toBe("");
  });
});
