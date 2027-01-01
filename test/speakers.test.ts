/**
 * Who speaks in a transcribed file (src/core/speakers.ts): the names kept in
 * the project, the turns of the script, everything a person says, and what the
 * assistant reads in get_script.
 */
import { describe, expect, it } from "vitest";
import { ProjectSchema, type Project } from "../src/schema/project.js";
import { buildScript, deleteTokens, type ScriptSources } from "../src/core/script.js";
import { mergeSpeakers, personSpeech, renameSpeaker, scriptTurns, speakerLabel, speakerNumber } from "../src/core/speakers.js";
import type { Transcript } from "../src/core/transcript.js";
import { scriptForModel } from "../src/server/chat.js";
import { t } from "../src/i18n/index.js";

// Two people and a voice heard as a third: who says each word.
const SAID: [string, string][] = [
  ["Como", "speaker_0"],
  ["começou?", "speaker_0"],
  ["Comecei", "speaker_1"],
  ["em", "speaker_1"],
  ["casa.", "speaker_1"],
  ["E", "speaker_0"],
  ["hoje?", "speaker_0"],
  ["Hoje", "speaker_2"],
  ["cresceu.", "speaker_2"],
];
const transcript: Transcript = {
  assetId: "fala",
  language: "pt",
  duration: 10,
  model: "scribe_v3",
  createdAt: "2026-01-01T00:00:00Z",
  words: SAID.map(([text, speaker], i) => ({ id: i, text, start: 0.5 + i, end: 0.9 + i, type: "word" as const, speaker })),
};
const scripts: ScriptSources = new Map([["fala", { transcript }]]);
const sources = new Map([["fala", { duration: 10, hasVideo: true, hasAudio: true, width: 320, height: 180 }]]);
function project(): Project {
  return ProjectSchema.parse({
    version: 1,
    output: { width: 320, height: 180, fps: 30 },
    assets: [{ id: "fala", type: "video", path: "fala.mp4" }],
    tracks: [{ id: "v1" }],
    clips: [{ id: "c1", asset: "fala", track: "v1", start: 0, in: 0, out: 10 }],
  });
}
const doc = (p: Project) => buildScript(p, sources as never, scripts);
const labels = (p: Project) => scriptTurns(p, doc(p)).map((x) => x.label);

describe("who speaks", () => {
  it("counts people from 1 and shows the name once given", () => {
    expect(speakerNumber("speaker_0")).toBe(1);
    expect(speakerNumber("speaker_12")).toBe(13);
    expect(speakerNumber("Ana")).toBeNull();
    expect(speakerLabel(undefined, "speaker_1")).toBe(t("script.person", { n: 2 }));
    expect(speakerLabel({ speakers: { speaker_1: "Ana" } }, "speaker_1")).toBe("Ana");
    expect(speakerLabel(undefined, "narrator")).toBe("narrator");
  });

  it("makes a turn at every change of person, inside one clip", () => {
    const p = project();
    const d = doc(p);
    expect(d.blocks).toHaveLength(1);
    const turns = scriptTurns(p, d);
    expect(turns.map((x) => [x.speaker, d.tokens[x.first].text, d.tokens[x.last].text])).toEqual([
      ["speaker_0", "Como", "começou?"],
      ["speaker_1", "Comecei", "casa."],
      ["speaker_0", "E", "hoje?"],
      ["speaker_2", "Hoje", "cresceu."],
    ]);
    expect(turns.map((x) => x.label)).toEqual([1, 2, 1, 3].map((n) => t("script.person", { n })));
    // The same person in two turns is one person.
    expect(turns[0].person).toBe(turns[2].person);
    expect(turns[0].person).not.toBe(turns[1].person);
  });

  it("names a person for the whole file and takes the name away", () => {
    const ids = ["speaker_0", "speaker_1", "speaker_2"];
    const named = renameSpeaker(project(), "fala", "speaker_1", "  Ana  ", ids);
    expect(named.assets[0].speakers).toEqual({ speaker_1: "Ana" });
    expect(labels(named)).toEqual([t("script.person", { n: 1 }), "Ana", t("script.person", { n: 1 }), t("script.person", { n: 3 })]);
    expect(ProjectSchema.parse(named).assets[0].speakers).toEqual({ speaker_1: "Ana" });
    // The same name again changes nothing (no undo step for it).
    expect(renameSpeaker(named, "fala", "speaker_1", "Ana", ids)).toBe(named);
    const back = renameSpeaker(named, "fala", "speaker_1", "", ids);
    expect(back.assets[0].speakers).toBeUndefined();
    expect(renameSpeaker(project(), "nope", "speaker_1", "Ana")).toEqual(project());
  });

  it("joins a voice heard as two people, and a later rename takes both", () => {
    const ids = ["speaker_0", "speaker_1", "speaker_2"];
    const named = renameSpeaker(project(), "fala", "speaker_1", "Ana", ids);
    const joined = mergeSpeakers(named, "fala", "speaker_2", "speaker_1", ids);
    expect(joined.assets[0].speakers).toEqual({ speaker_1: "Ana", speaker_2: "Ana" });
    const turns = scriptTurns(joined, doc(joined));
    expect(turns.map((x) => x.label)).toEqual([t("script.person", { n: 1 }), "Ana", t("script.person", { n: 1 }), "Ana"]);
    expect(turns[1].person).toBe(turns[3].person);
    const renamed = renameSpeaker(joined, "fala", "speaker_2", "Ana Lima", ids);
    expect(renamed.assets[0].speakers).toEqual({ speaker_1: "Ana Lima", speaker_2: "Ana Lima" });
    // Joining two unnamed people keeps the label of the one joined into.
    const plain = mergeSpeakers(project(), "fala", "speaker_2", "speaker_1", ids);
    expect(new Set(Object.values(plain.assets[0].speakers ?? {}))).toEqual(new Set([t("script.person", { n: 2 })]));
    const after = scriptTurns(plain, doc(plain));
    expect(after[1].person).toBe(after[3].person);
    expect(after[3].label).toBe(t("script.person", { n: 2 }));
  });

  it("gives everything a person says that is still in the video", () => {
    const p = project();
    const d = doc(p);
    const turns = scriptTurns(p, d);
    const one = personSpeech(d, turns, turns[0].person);
    expect(one.turns).toBe(2);
    expect(one.keys.map((k) => d.tokens.find((x) => x.key === k)!.text)).toEqual(["Como", "começou?", "E", "hoje?"]);
    expect(one.seconds).toBeCloseTo(2.8, 1);
    // Their first question cut from the video: only the second is left to select.
    const cut = deleteTokens(p, sources as never, d, one.keys.slice(0, 2), scripts);
    const d2 = doc(cut);
    const turns2 = scriptTurns(cut, d2);
    expect(turns2.map((x) => x.speaker)).toEqual(["speaker_0", "speaker_1", "speaker_0", "speaker_2"]);
    const left = personSpeech(d2, turns2, turns2[0].person);
    expect(left.turns).toBe(1);
    expect(left.keys.map((k) => d2.tokens.find((x) => x.key === k)!.text)).toEqual(["E", "hoje?"]);
  });

  it("tells the assistant who speaks, by name", () => {
    const p = renameSpeaker(project(), "fala", "speaker_1", "Ana", ["speaker_0", "speaker_1", "speaker_2"]);
    const d = doc(p);
    const text = scriptForModel(p, { doc: d, sources: sources as never, scripts } as never);
    expect(text).toContain(`«${t("script.person", { n: 1 })}»  0@0.50 Como`);
    expect(text).toContain("«Ana»  2@2.50 Comecei");
    expect(text).toMatch(/«Name» before a word/);
    // A transcript with no speakers reads as before.
    const plain: ScriptSources = new Map([["fala", { transcript: { ...transcript, words: transcript.words.map(({ speaker: _s, ...w }) => w) } }]]);
    const none = scriptForModel(project(), { doc: buildScript(project(), sources as never, plain), sources: sources as never, scripts: plain } as never);
    expect(none).not.toContain("«");
  });
});
