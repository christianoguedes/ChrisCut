/** `shift_timeline` (src/server/shift.ts): the assistant moves everything from a point on, in one project change. */
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadProject, saveProject } from "../src/core/project-io.js";
import { setLocale } from "../src/i18n/index.js";
import type { Project } from "../src/schema/project.js";
import { extensionLabel } from "../src/server/chat-extensions.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { makeSample } from "../examples/make-sample.js";
import { freshDir } from "./helpers.js";
import { textOf, toolCaller } from "./tool-caller.js";

let srv: RunningServer;
const tools = toolCaller();
const project = async (): Promise<Project> => (await (await fetch(srv.url + "/api/project")).json()).project;

beforeAll(async () => {
  const dir = await freshDir("shift");
  const sample = await makeSample(dir, { long: false });
  const file = path.join(path.dirname(sample), "Shift.chris");
  const { project: base } = await loadProject(sample);
  const video = base.assets.find((a) => a.type === "video")!;
  await saveProject(file, {
    format: { fps: 30 },
    assets: [video],
    tracks: [{ id: "v1" }, { id: "v2" }, { id: "lk", locked: true }],
    clips: [
      { id: "c1", asset: video.id, track: "v1", start: 0, in: 0, out: 1 },
      { id: "c2", asset: video.id, track: "v1", start: 1, in: 1, out: 2 },
      { id: "o", asset: video.id, track: "v2", start: 0.5, in: 0, out: 1 },
    ],
    subtitles: {
      items: [
        { id: "s1", clip: "c1", start: 0.2, end: 0.8, text: "oi", words: [{ text: "oi", start: 0.2, end: 0.8 }] },
        { id: "s2", clip: "c2", start: 1.2, end: 1.8, text: "tchau", words: [{ text: "tchau", start: 1.2, end: 1.8 }] },
      ],
    },
  });
  srv = await startServer({ projectFile: file, port: 0, log: false, agentQuery: tools.query });
  await tools.start(srv.url);
}, 120_000);
afterAll(() => srv?.close());

describe("shift_timeline", () => {
  it("opens room at the start: clips, captions and words, one change", async () => {
    expect(await tools.json("shift_timeline", { from: 0, by: 5.2 })).toEqual({ by: 5.2, clips: ["c1", "c2", "o"], captions: 2 });
    const p = await project();
    expect(p.clips.map((c) => c.start)).toEqual([5.2, 6.2, 5.7]);
    expect(p.subtitles.items.map((s) => [s.start, s.end, s.words![0].start, s.words![0].end])).toEqual([
      [5.4, 6, 5.4, 6],
      [6.4, 7, 6.4, 7],
    ]);
    expect(await tools.json("shift_timeline", { from: 0, by: -5.2 })).toMatchObject({ by: -5.2 });
    expect((await project()).clips.map((c) => c.start)).toEqual([0, 1, 0.5]);
  });

  it("one layer; what spans the point is said, not moved", async () => {
    expect(await tools.json("shift_timeline", { from: 0.9, by: 1, tracks: ["v1"] })).toEqual({ by: 1, clips: ["c2"], captions: 1, spanning: ["c1"] });
    const p = await project();
    expect(p.clips.map((c) => c.start)).toEqual([0, 2, 0.5]);
    expect(p.subtitles.items[1]).toMatchObject({ clip: "c2", start: 2.2, words: [{ start: 2.2 }] });
  });

  it("refusals change nothing and say why", async () => {
    const before = await project();
    for (const [input, says] of [
      [{ from: 2, by: -1.5, tracks: ["v1"] }, "at most 1 s"],
      [{ from: 0, by: 1, tracks: ["nope"] }, "Unknown track(s): nope"],
      [{ from: 0, by: 1, tracks: ["lk"] }, "Locked track(s): lk"],
      [{ from: 50, by: 1 }, "Nothing starts"],
      [{ from: 0, by: 0.001 }, "less than one frame"],
    ] as const) {
      const r = await tools.call("shift_timeline", { ...input });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain(says);
    }
    expect((await project()).clips).toEqual(before.clips);
  });

  it("the chat's line", () => {
    setLocale("pt-BR");
    expect(extensionLabel("shift_timeline", { from: 0, by: 5.2 })).toBe("Moveu tudo a partir de 0 s em 5.2 s para frente");
    setLocale("en-US");
    expect(extensionLabel("shift_timeline", { from: 2, by: -1 })).toBe("Moved everything from 2 s on 1 s earlier");
  });
});
