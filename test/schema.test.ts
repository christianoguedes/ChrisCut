import { describe, expect, it } from "vitest";
import { frameSize, parseProject, ProjectValidationError, projectJsonSchema, resolveKeyColor } from "../src/schema/project.js";

const base = {
  assets: [
    { id: "v", type: "video", path: "a.mp4" },
    { id: "img", type: "image", path: "logo.png" },
  ],
  tracks: [{ id: "t1" }, { id: "t2" }],
};

describe("project schema", () => {
  it("fills defaults", () => {
    const p = parseProject({ ...base, clips: [{ id: "c", asset: "v", track: "t1", start: 0 }] });
    expect(p.format).toEqual({ aspect: "9:16", fps: 30, background: "#000000" });
    expect(frameSize(p)).toEqual({ width: 1080, height: 1920 });
    expect(p.clips[0].transform).toEqual({ fit: "contain", scale: 1, rotation: 0, opacity: 1 });
    expect(p.clips[0].in).toBe(0);
    expect(p.subtitles.style.fontSize).toBe(64);
    expect(p.render.crf).toBe(17);
  });

  it("16:9 frame size", () => {
    expect(frameSize(parseProject({ format: { aspect: "16:9" } }))).toEqual({ width: 1920, height: 1080 });
  });

  it("reports readable errors", () => {
    try {
      parseProject({
        ...base,
        clips: [
          { id: "c", asset: "nope", track: "t9", start: 0 },
          { id: "c", asset: "img", track: "t1", start: 0 },
          { id: "d", asset: "v", track: "t1", start: 0, in: 5, out: 2 },
        ],
      });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ProjectValidationError);
      const msgs = (e as ProjectValidationError).issues.map((i) => `${i.path}: ${i.message}`);
      expect(msgs).toContain('clips.0.asset: unknown asset "nope"');
      expect(msgs).toContain('clips.0.track: unknown track "t9"');
      expect(msgs).toContain('clips.1.id: duplicate id "c"');
      expect(msgs).toContain("clips.1.duration: image clips need a `duration`");
      expect(msgs).toContain("clips.2.out: `out` must be greater than `in`");
    }
  });

  it("chroma key presets", () => {
    const p = parseProject({ ...base, clips: [{ id: "c", asset: "v", track: "t1", start: 0, chromaKey: {} }] });
    expect(p.clips[0].chromaKey).toEqual({ enabled: true, color: "green", similarity: 0.15, blend: 0.08 });
    expect(resolveKeyColor("green")).toBe("#00FF00");
    expect(resolveKeyColor("blue")).toBe("#0000FF");
    expect(resolveKeyColor("magenta")).toBe("#FF00FF");
    expect(resolveKeyColor("#12ab34")).toBe("#12AB34");
    expect(() => parseProject({ ...base, clips: [{ id: "c", asset: "v", track: "t1", start: 0, chromaKey: { color: "red" } }] })).toThrow();
  });

  it("caption shadow color and clip autoZoom are optional: a project without them stays without them", () => {
    const p = parseProject({ ...base, clips: [{ id: "c", asset: "v", track: "t1", start: 0 }], subtitles: { style: { shadow: true } } });
    expect(p.subtitles.style.shadowColor).toBeUndefined();
    expect("shadowColor" in p.subtitles.style).toBe(false);
    expect(p.clips[0].autoZoom).toBeUndefined();
    expect("autoZoom" in p.clips[0]).toBe(false);
    // Parsing again (what a save and a reopen do) adds nothing.
    expect(parseProject(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });

  it("caption shadow color and clip autoZoom round-trip", () => {
    const p = parseProject({
      ...base,
      clips: [{ id: "c", asset: "v", track: "t1", start: 0, transform: { scale: 1.08 }, autoZoom: 1.08 }],
      subtitles: { style: { shadow: true, shadowColor: "#3366ff" } },
    });
    expect(p.subtitles.style.shadowColor).toBe("#3366ff");
    expect(p.clips[0].autoZoom).toBe(1.08);
    expect(p.clips[0].transform.scale).toBe(1.08);
    const again = parseProject(JSON.parse(JSON.stringify(p)));
    expect(again).toEqual(p);
    expect(again.subtitles.style.shadowColor).toBe("#3366ff");
    expect(again.clips[0].autoZoom).toBe(1.08);
  });

  it("rejects a bad shadow color and an autoZoom that is not greater than 1", () => {
    const clip = { id: "c", asset: "v", track: "t1", start: 0 };
    for (const shadowColor of ["black", "#000", "#00000000", 0]) {
      expect(() => parseProject({ ...base, subtitles: { style: { shadowColor } } })).toThrow(ProjectValidationError);
    }
    for (const autoZoom of [1, 0.9, 0, -2, "1.08", Number.POSITIVE_INFINITY]) {
      expect(() => parseProject({ ...base, clips: [{ ...clip, autoZoom }] })).toThrow(ProjectValidationError);
    }
    try {
      parseProject({ ...base, clips: [{ ...clip, autoZoom: 1 }] });
      expect.unreachable();
    } catch (e) {
      expect((e as ProjectValidationError).issues.map((i) => i.path)).toContain("clips.0.autoZoom");
    }
  });

  it("exports a JSON Schema", () => {
    const s = projectJsonSchema() as { properties: Record<string, unknown> };
    expect(Object.keys(s.properties)).toEqual(expect.arrayContaining(["format", "assets", "tracks", "clips", "subtitles"]));
    const props = s.properties as {
      clips: { items: { properties: Record<string, { type?: string; exclusiveMinimum?: number }>; required?: string[] } };
      subtitles: { properties: { style: { properties: Record<string, { type?: string; pattern?: string }>; required?: string[] } } };
    };
    expect(props.clips.items.properties.autoZoom).toMatchObject({ type: "number", exclusiveMinimum: 1 });
    expect(props.clips.items.required ?? []).not.toContain("autoZoom");
    expect(props.subtitles.properties.style.properties.shadowColor).toMatchObject({ type: "string" });
    expect(props.subtitles.properties.style.required ?? []).not.toContain("shadowColor");
  });
});
