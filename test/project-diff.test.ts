/**
 * What the person changed by hand between two turns of the assistant, as the lines of
 * the `<since-last-turn>` block (src/core/project-diff.ts, pure).
 */
import { describe, expect, it } from "vitest";
import { projectChanges } from "../src/core/project-diff.js";
import { parseProject, type Project } from "../src/schema/project.js";

const base = (): Project =>
  parseProject({
    name: "t",
    format: { aspect: "16:9" },
    assets: [
      { id: "talk", type: "video", path: "media/talk.mp4", name: "Interview" },
      { id: "sky", type: "video", path: "media/b-roll.mp4" },
      { id: "song", type: "audio", path: "../Resources/Music/song.mp3" },
      { id: "spare", type: "video", path: "media/spare.mp4" },
    ],
    tracks: [{ id: "v1" }, { id: "v2" }, { id: "a1" }],
    clips: [
      { id: "c1", asset: "talk", track: "v1", start: 0, in: 1, out: 5 },
      { id: "c2", asset: "sky", track: "v2", start: 4, in: 0, out: 3 },
      { id: "m1", asset: "song", track: "a1", start: 0, in: 0, out: 10, audio: { volume: 0.3, duck: {} } },
    ],
    subtitles: {
      style: { fontFamily: "Inter", fontSize: 60 },
      items: [
        { start: 0, end: 1, text: "one" },
        { start: 1, end: 2, text: "two" },
        { start: 2, end: 3, text: "three" },
      ],
    },
  });
const edit = (fn: (p: Project) => void): Project => {
  const p = structuredClone(base());
  fn(p);
  return p;
};
const clip = (p: Project, id: string) => p.clips.find((c) => c.id === id)!;

describe("projectChanges", () => {
  it("no difference, the screen state and the render settings say nothing", () => {
    expect(projectChanges(base(), base())).toEqual([]);
    const after = edit((p) => {
      p.editor = { ...p.editor, playhead: 12, zoom: 300, selection: { kind: "clip", id: "c1" } };
      p.render = { ...p.render, crf: 30 };
      // A library file without a clip, and a difference too small to see.
      p.assets.push({ id: "extra", type: "video", path: "media/extra.mp4" } as Project["assets"][number]);
      clip(p, "c1").start = 0.001;
    });
    expect(projectChanges(base(), after)).toEqual([]);
  });

  it("the caption style and the format come first", () => {
    const after = edit((p) => {
      p.subtitles.style.fontFamily = "Bebas Neue";
      p.subtitles.style.fontSize = 72;
      p.format.aspect = "9:16";
      clip(p, "c1").start = 2;
    });
    const lines = projectChanges(base(), after);
    expect(lines[0]).toBe('caption style: fontFamily "Inter" → "Bebas Neue"');
    expect(lines).toContain("caption style: fontSize 60 → 72");
    expect(lines).toContain("format: 16:9 → 9:16");
    expect(lines.indexOf("format: 16:9 → 9:16")).toBeLessThan(lines.findIndex((l) => l.startsWith('clip "c1"')));
  });

  it("clips removed and added, with what they were", () => {
    const after = edit((p) => {
      p.clips = p.clips.filter((c) => c.id !== "c2" && c.id !== "m1");
      p.clips.push({ ...structuredClone(clip(base(), "c1")), id: "c9", asset: "spare", track: "v2", start: 12.4 });
    });
    const lines = projectChanges(base(), after);
    expect(lines).toContain('removed clip "c2" (video "b-roll.mp4", 4.00–7.00 s)');
    // An audio file kept in a music folder is music.
    expect(lines).toContain('removed clip "m1" (music "song.mp3", 0.00–10.00 s)');
    expect(lines).toContain('added clip "c9" (video "spare.mp4") at 12.40 s on track "v2"');
  });

  it("one line per changed clip, listing what changed", () => {
    const after = edit((p) => {
      const c = clip(p, "c1");
      c.start = 6;
      c.in = 2.5;
      c.speed = 1.5;
      c.transform = { ...c.transform, scale: 1.2 };
      c.audio = { ...c.audio, muted: true };
      const m = clip(p, "m1");
      m.audio = { ...m.audio, volume: 0.15, duck: undefined };
    });
    const lines = projectChanges(base(), after);
    const c1 = lines.find((l) => l.startsWith('clip "c1": '))!;
    for (const part of ["moved 0 → 6 s", "trimmed (in 1 → 2.5)", "speed 1 → 1.5", "transform (scale 1 → 1.2)", "muted"]) expect(c1, part).toContain(part);
    expect(lines.find((l) => l.startsWith('clip "m1": '))).toBe('clip "m1": volume 0.3 → 0.15; ducking turned off');
  });

  it("captions as counts; tracks hidden or muted", () => {
    const after = edit((p) => {
      p.subtitles.items[0].text = "ONE";
      p.subtitles.items.splice(1, 1);
      p.subtitles.items.push({ ...p.subtitles.items[0], start: 9, end: 10, text: "new" });
      p.tracks.find((t) => t.id === "v2")!.hidden = true;
      p.tracks.find((t) => t.id === "a1")!.muted = true;
    });
    const lines = projectChanges(base(), after);
    expect(lines).toContain("captions: 1 text edited, 1 removed, 1 added");
    expect(lines).toContain('track "v2" hidden');
    expect(lines).toContain('track "a1" muted');
    expect(projectChanges(base(), edit((p) => void (p.subtitles.hidden = true)))).toEqual(["captions hidden"]);
  });

  it("at most `max` lines: the rest is counted", () => {
    const after = edit((p) => {
      p.subtitles.style.fontFamily = "Bebas Neue";
      p.subtitles.style.fontSize = 72;
      p.format.aspect = "9:16";
      for (const c of p.clips) c.start += 1;
      p.tracks[0].hidden = true;
    });
    const all = projectChanges(base(), after);
    expect(all.length).toBeGreaterThan(4);
    const cut = projectChanges(base(), after, { max: 4 });
    expect(cut).toHaveLength(4);
    expect(cut.slice(0, 3)).toEqual(all.slice(0, 3));
    expect(cut[3]).toBe(`… and ${all.length - 3} more changes`);
  });
});
