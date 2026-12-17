import { describe, expect, it } from "vitest";
import { linkSeconds, parseTimeLink, timeLinkTarget } from "../src/core/time-link.js";
import type { Project } from "../src/schema/project.js";

const project = {
  format: { fps: 30 },
  assets: [
    { id: "v", type: "video" },
    { id: "a", type: "hyperframes" },
  ],
  clips: [
    { id: "c1", asset: "v", start: 10, in: 2, duration: 5 },
    { id: "c2", asset: "a", start: 20, in: 1, duration: 4, speed: 2 },
  ],
} as unknown as Project;

describe("time links", () => {
  it("parses only the strict fragments", () => {
    expect(parseTimeLink("#t=4.4")).toEqual({ time: 4.4 });
    expect(parseTimeLink("#f=132")).toEqual({ frame: 132 });
    expect(parseTimeLink("#t=6&clip=c_3")).toEqual({ time: 6, clip: "c_3" });
    for (const bad of ["#t=", "#t=-1", "#x=1", "t=1", "#t=1&clip=", "#t=1&clip=a b", "javascript:1"]) expect(parseTimeLink(bad)).toBeNull();
    expect(linkSeconds({ frame: 45 }, 30)).toBe(1.5);
  });

  it("maps to the timeline: plain time as is, a clip's own time through its in point and speed, inside the clip", () => {
    expect(timeLinkTarget(project, { time: 4.4 })).toBe(4.4);
    expect(timeLinkTarget(project, { frame: 60 })).toBe(2);
    expect(timeLinkTarget(project, { time: 4, clip: "c1" })).toBe(12);
    expect(timeLinkTarget(project, { time: 5, clip: "c2" })).toBe(22);
    expect(timeLinkTarget(project, { time: 0, clip: "c1" })).toBe(10);
    expect(timeLinkTarget(project, { time: 99, clip: "c1" })).toBeCloseTo(15, 2);
    expect(timeLinkTarget(project, { time: 1, clip: "gone" })).toBeNull();
  });
});
