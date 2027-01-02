/**
 * The journey plan, pure (src/core/journey.ts): the registry, applicability, the resolver's
 * sources in order, the model's answer checked, learning from runs, the build's block.
 */
import { describe, expect, it } from "vitest";
import {
  allowedValue,
  fieldHow,
  isAnimated,
  journeyCheck,
  journeyPlanBlock,
  lineStarts,
  MUSIC_LEVEL_VOLUME,
  musicLevelOf,
  buildProgress,
  JOURNEY_FIELDS,
  lookKey,
  observationsFor,
  orderCheck,
  ProposalSchema,
  resolvePlan,
  routineReady,
  sequenceSeconds,
  shotsOf,
  stepApplies,
  validateProposal,
  type DirectorScript,
  type JourneyContext,
  type MaterialFile,
  type Proposal,
} from "../src/core/journey.js";
import { type JourneyRun, type StyleObs } from "../src/core/learning.js";
import type { EditFacts } from "../src/core/edit-digest.js";
import { parseProject, SubtitleStyleSchema } from "../src/schema/project.js";

const NOW = Date.UTC(2026, 11, 19);
const interview: MaterialFile = { id: "cam", type: "video", name: "interview.mp4", seconds: 180, width: 1920, height: 1080, speech: "yes", transcript: true };

export function ctxOf(o: Partial<JourneyContext> = {}): JourneyContext {
  return {
    now: NOW,
    lang: "en-US",
    scope: "video",
    newVideo: false,
    request: "",
    chosen: {},
    material: [interview],
    frame: { aspect: "9:16", width: 1080, height: 1920 },
    facts: null,
    reuse: null,
    example: null,
    memories: [],
    learning: { edits: [], obs: [], runs: [], forgotten: [] },
    ready: { assistant: true, reframeModel: true, elevenLabs: "paid", voices: [{ id: "v1", name: "Ana", usable: true }, { id: "v2", name: "Lib", usable: false }], ownMusic: false, catalog: true },
    ...o,
  };
}

const facts = (o: Partial<EditFacts> = {}): EditFacts => ({
  kind: "talk",
  format: { aspect: "9:16", width: 1080, height: 1920, fps: 30 },
  duration: 45,
  sources: { video: 1, image: 0, audio: 0, animation: 0 },
  cuts: { clips: 10, perMinute: 12, median: 3 },
  captions: { count: 20, animation: "palavra", lines: "two", font: "Inter", size: 0.033, uppercase: false, color: "#FFFFFF", highlight: "#FFD400", background: false, y: null },
  music: null,
  narration: null,
  voice: null,
  framing: { clips: 3, follow: "person", framing: "tight", smoothness: 0.5 },
  zooms: { jump: 0, keyframed: 0 },
  animations: { clips: 0, engines: [], names: [], lowerThirds: 0 },
  overlays: { video: 0, image: 0 },
  effects: { chroma: 0, cutout: 0, backdrop: 0, crop: 0, dissolves: 0, fades: 0 },
  ...o,
});

const obs = (field: string, values: string[], kind: "talk" | "footage" = "talk"): StyleObs[] => values.map((value, i) => ({ edit: `e0000000${i}`, kind, field, value, how: "kept", at: NOW - i * 1000 }));
const proposal = (o: Partial<Proposal> = {}): Proposal => ({ kind: "talk", asked: [], memory: [], suggested: [], script: { title: "T", seconds: 10, beats: [{ id: "b1", title: "One", seconds: 10, shows: "x", how: "", uses: ["footage"] }] }, ask: null, ...o });

describe("the registry", () => {
  it("ids unique, steps exist, covers exist, fromFacts values allowed", () => {
    const ids = JOURNEY_FIELDS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of JOURNEY_FIELDS) {
      expect(["request", "script", "text", "framing", "narration", "music", "captions"]).toContain(f.step);
      for (const c of f.covers ?? []) expect(ids).toContain(c);
      for (const fx of [facts(), facts({ captions: null, framing: null, music: { tracks: 1, share: 1, volume: 0.1, ducked: true } })]) {
        const v = f.fromFacts?.(fx);
        if (v !== undefined) expect(allowedValue(f, v), `${f.id} = ${v}`).toBe(true);
      }
    }
  });
});

describe("stepApplies", () => {
  it("every reason code", () => {
    expect(stepApplies("text", ctxOf({ material: [{ ...interview, speech: "no", transcript: false }] }), {})).toEqual({ ok: false, why: "no-speech" });
    expect(stepApplies("framing", ctxOf({ scope: "piece" }), {})).toEqual({ ok: false, why: "piece" });
    expect(stepApplies("framing", ctxOf({ material: [{ ...interview, width: 1080, height: 1920 }] }), {})).toEqual({ ok: false, why: "same-shape" });
    expect(stepApplies("framing", ctxOf({ material: [] }), {})).toEqual({ ok: false, why: "no-video" });
    expect(stepApplies("music", ctxOf({ scope: "piece" }), {})).toEqual({ ok: false, why: "piece" });
    expect(stepApplies("captions", ctxOf({ material: [] }), {})).toEqual({ ok: false, why: "no-words" });
    expect(stepApplies("captions", ctxOf({ material: [] }), { narration: true })).toEqual({ ok: true });
    expect(stepApplies("narration", ctxOf({ material: [] }), {})).toEqual({ ok: true });
  });
});

describe("resolvePlan(ctx, null): the deterministic plan", () => {
  const on = (p: ReturnType<typeof resolvePlan>) => Object.fromEntries(p.steps.map((s) => [s.id, s.on]));
  it("talk: text, framing, captions on; narration, music off", () => {
    const p = resolvePlan(ctxOf(), null);
    expect(p.kind).toBe("talk");
    expect(on(p)).toEqual({ text: true, framing: true, narration: false, music: false, captions: true });
    expect(p.model).toBe(false);
    expect(p.script.beats[0]).toMatchObject({ source: "cam", type: "camera", words: { asset: "cam", from: 0, to: 180 } });
  });
  it("footage: music on", () => {
    const p = resolvePlan(ctxOf({ material: [{ ...interview, speech: "no", transcript: false }] }), null);
    expect(p.kind).toBe("footage");
    expect(on(p)).toMatchObject({ music: true, narration: false, text: false, captions: false });
  });
  it("animated: narration on, then captions apply", () => {
    const p = resolvePlan(ctxOf({ material: [] }), null);
    expect(p.kind).toBe("animated");
    expect(on(p)).toMatchObject({ narration: true, captions: false, framing: false });
    expect(p.steps.find((s) => s.id === "captions")!.applicable).toBe(true);
  });
});

describe("the sources, pairwise", () => {
  const F = "framing.framing";
  const value = (c: JourneyContext, prop: ReturnType<typeof proposal> | null = null) => {
    const p = resolvePlan(c, prop ? validateProposal(c, prop) : null);
    return p.fields[F];
  };
  const learned = { edits: [{ id: "e00000000", file: "/a.chris", title: "Clinic", kind: "talk" as const, rendered: NOW, renders: 1, aspect: "9:16", duration: 45, line: "", reuse: {} }], obs: obs(F, ["wide", "wide", "wide"]), runs: [], forgotten: [] };
  const example = { id: "e1111111a", file: "/x.chris", title: "Example", kind: "talk" as const, rendered: NOW, renders: 1, aspect: "9:16", duration: 45, line: "", reuse: {}, digest: { v: 1 as const, id: "e1111111a", key: "k", first: 0, at: 0, rendered: 0, renders: 1, facts: facts({ framing: { clips: 1, follow: "person", framing: "medium", smoothness: 0.5 } }) } };
  it("1 request beats 2 example", () => {
    const f = value(ctxOf({ request: "frame it wide please", example }), proposal({ asked: [{ field: F, value: "wide", quote: "frame it wide" }] }));
    expect(f).toMatchObject({ value: "wide", source: "request" });
    expect(f.because).toContain("frame it wide");
  });
  it("2 example beats 3 project", () => {
    expect(value(ctxOf({ example, facts: facts() }))).toMatchObject({ value: "medium", source: "example" });
  });
  it("3 project beats 4 project memory", () => {
    const c = ctxOf({ facts: facts(), memories: [{ id: "p1", text: "Always wide shots" }] });
    expect(value(c, proposal({ memory: [{ id: "p1", field: F, value: "wide" }] }))).toMatchObject({ value: "tight", source: "project" });
  });
  it("4 project memory beats 5 global memory", () => {
    const c = ctxOf({ memories: [{ id: "g1", text: "Tight framing" }, { id: "p1", text: "Wide here" }] });
    const f = value(c, proposal({ memory: [{ id: "g1", field: F, value: "tight" }, { id: "p1", field: F, value: "wide" }] }));
    expect(f).toMatchObject({ value: "wide", source: "project-memory", ref: "p1" });
  });
  it("5 global memory beats 6 profile", () => {
    const c = ctxOf({ memories: [{ id: "g1", text: "Tight framing" }], learning: learned });
    const f = value(c, proposal({ memory: [{ id: "g1", field: F, value: "tight" }] }));
    expect(f).toMatchObject({ value: "tight", source: "global-memory" });
    // The habit is offered as an alternative.
    expect(f.alternatives?.[0]).toMatchObject({ value: "wide", source: "profile" });
  });
  it("6 profile beats 7 last edit", () => {
    const c = ctxOf({ learning: { ...learned, obs: [...obs(F, ["tight"]).map((o) => ({ ...o, at: NOW })), ...obs(F, ["wide", "wide", "wide", "wide"]).map((o, i) => ({ ...o, at: NOW - 10_000 - i }))] } });
    expect(value(c)).toMatchObject({ value: "wide", source: "profile" });
  });
  it("7 last edit beats 8 suggested", () => {
    const c = ctxOf({ learning: { ...learned, obs: obs(F, ["wide"]) } });
    const f = value(c, proposal({ suggested: [{ field: F, value: "tight", because: "a close interview" }] }));
    expect(f).toMatchObject({ value: "wide", source: "last-edit", confidence: "likely" });
    expect(f.because).toContain("Clinic");
  });
  it("8 suggested beats 9 default", () => {
    const f = value(ctxOf(), proposal({ suggested: [{ field: F, value: "tight", because: "a close interview" }] }));
    expect(f).toMatchObject({ value: "tight", source: "suggested", confidence: "guess", because: "a close interview" });
  });
  it("a habit says how, never that: nothing is added or shortened unless asked (e-mail of 22/12)", () => {
    const yes = (f: string, v = "yes") => obs(f, [v, v, v]);
    const learning = { ...learned, obs: [...yes("music.on"), ...yes("text.level", "summary"), ...yes("text.target", "45"), ...yes("duration", "31-60"), ...yes("animations.on"), ...yes("framing.framing", "wide"), ...yes("music.level", "high"), ...yes("captions.lines", "one")] };
    const on = (p: ReturnType<typeof resolvePlan>) => p.steps.filter((s) => s.on).map((s) => s.id);
    // What the person wrote: captions and framing. No cuts, no music.
    const c = ctxOf({ request: "coloque legendas e arrume o enquadramento, deixo pouco espaço cabeça acima", learning });
    const p = resolvePlan(c, validateProposal(c, proposal({ suggested: [{ field: "music.on", value: "yes", because: "it would be nice" }] })));
    expect(on(p)).toEqual(["framing", "captions"]);
    expect(p.fields["text.on"]).toMatchObject({ value: "no", source: "default" });
    expect(p.fields["framing.framing"]).toMatchObject({ value: "tight", source: "request" });
    // How it is done still comes from the habit.
    expect(p.fields["captions.lines"]).toMatchObject({ value: "one", source: "profile" });
    // What they usually do is offered, with the reason.
    expect(p.fields["music.on"].alternatives?.[0]).toMatchObject({ value: "yes", source: "profile" });
    expect(p.fields["music.on"].because).toContain("Not in your request");
    expect(p.fields["music.on"].because).toContain("3 of your last 3");
    expect(p.fields["text.target"].value).toBeUndefined();
    expect(p.fields["text.target"].alternatives?.[0].value).toBe("45");
    expect(p.fields["text.level"]).toMatchObject({ value: "standard", source: "default" });
    expect(p.fields["text.level"].alternatives?.[0].value).toBe("summary");
    // A request that names nothing: the usual of its kind, still no music and no summary.
    const g = resolvePlan(ctxOf({ request: "edite este vídeo", learning }), null);
    expect(on(g)).toEqual(["text", "framing", "captions"]);
    expect(g.fields["text.level"].value).toBe("standard");
    expect(g.fields["animations.on"].value).not.toBe("yes");
    // "The usual", by its button or in words: the habits are asked for.
    for (const u of [resolvePlan(ctxOf({ usual: true, learning }), null), resolvePlan(ctxOf({ request: "edite do jeito de sempre", learning }), null)]) {
      expect(on(u)).toEqual(["text", "framing", "music", "captions"]);
      expect(u.fields["text.target"]).toMatchObject({ value: "45", source: "profile" });
      expect(u.fields["text.level"].value).toBe("summary");
    }
  });
  it("what the request needs to be possible stays: cuts for a length, framing for a new shape", () => {
    const on = (request: string, o: Partial<JourneyContext> = {}) => resolvePlan(ctxOf({ request, ...o }), null).steps.filter((s) => s.on).map((s) => s.id);
    expect(on("45 segundos com legenda")).toEqual(["text", "captions"]);
    expect(on("vertical com legenda")).toEqual(["framing", "captions"]);
    expect(on("com legenda", { newVideo: true })).toEqual(["framing", "captions"]);
    expect(on("com legenda")).toEqual(["captions"]);
    expect(on("sem música")).toEqual(["text", "framing", "captions"]);
  });
  it("9: the default", () => {
    expect(value(ctxOf())).toMatchObject({ value: "medium", source: "default", confidence: "default" });
  });
  it("material: two people → follow who speaks", () => {
    const p = resolvePlan(ctxOf({ material: [{ ...interview, people: 2 }] }), null);
    expect(p.fields["framing.follow"]).toMatchObject({ value: "speaker", source: "material" });
  });
});

describe("resolver rules", () => {
  it("applicability beats a request: cannot is filled", () => {
    const c = ctxOf({ request: "with framing", material: [{ ...interview, width: 1080, height: 1920 }] });
    const p = resolvePlan(c, validateProposal(c, proposal({ asked: [{ field: "framing.on", value: "yes", quote: "with framing" }] })));
    expect(p.steps.find((s) => s.id === "framing")).toMatchObject({ on: false, applicable: false, why: "same-shape" });
    expect(p.cannot).toEqual([{ step: "framing", because: "The video already has the frame's shape" }]);
  });
  it("an asked field pulls its step in", () => {
    const c = ctxOf({ request: "calm music please" });
    const p = resolvePlan(c, validateProposal(c, proposal({ asked: [{ field: "music.mood", value: "calm", quote: "calm music" }] })));
    // On, but a talk's music is chosen by ChrisCut unless the person asks to choose it.
    expect(p.steps.find((s) => s.id === "music")).toMatchObject({ on: true, shown: false });
    expect(p.fields["music.on"].source).toBe("request");
    const q = resolvePlan(c, validateProposal(c, proposal({ asked: [{ field: "music.review", value: "yes", quote: "calm music" }] })));
    expect(q.steps.find((s) => s.id === "music")).toMatchObject({ on: true, shown: true });
  });
  it("music.review asked no: on but not shown", () => {
    const c = ctxOf({ request: "put music, you can choose it" });
    const p = resolvePlan(c, validateProposal(c, proposal({ asked: [{ field: "music.on", value: "yes", quote: "put music" }, { field: "music.review", value: "no", quote: "you can choose it" }] })));
    expect(p.steps.find((s) => s.id === "music")).toMatchObject({ on: true, shown: false });
  });
  it("covered fields follow the look unless asked; the custom animation note", () => {
    const look = SubtitleStyleSchema.parse({ lines: "two", animation: "custom", uppercase: true, custom: { name: "Mine", path: "a/b.js" } });
    const key = lookKey(look);
    const learning = { edits: [{ id: "e00000000", file: "/a.chris", title: "A", kind: "talk" as const, rendered: NOW, renders: 1, aspect: "9:16", duration: 45, line: "", reuse: { captions: look } }], obs: [...obs("captions.look", [key, key]), ...obs("captions.lines", ["one", "one"])], runs: [], forgotten: [] };
    const c = ctxOf({ learning, request: "one line this time" });
    let p = resolvePlan({ ...c, request: "" }, null);
    expect(p.fields["captions.look"]).toMatchObject({ value: key, source: "profile", note: "custom-animation" });
    expect((p.fields["captions.look"].data as { animation: string }).animation).toBe("none");
    // Covered: from the look, not from the lines' own habit.
    expect(p.fields["captions.lines"]).toMatchObject({ value: "two", source: "profile" });
    expect(p.fields["captions.uppercase"].value).toBe("yes");
    p = resolvePlan(c, validateProposal(c, proposal({ asked: [{ field: "captions.lines", value: "one", quote: "one line this time" }] })));
    expect(p.fields["captions.lines"]).toMatchObject({ value: "one", source: "request" });
    // The request's own words, also without the model.
    expect(resolvePlan(c, null).fields["captions.lines"]).toMatchObject({ value: "one", source: "request", ref: "one line" });
  });
  it("an invalid voice falls to the next source", () => {
    const c = ctxOf({ learning: { edits: [], obs: obs("narration.voice", ["v2", "v2"]), runs: [], forgotten: [] } });
    expect(resolvePlan(c, null).fields["narration.voice"]).toMatchObject({ value: "v1", source: "default" });
  });
  it("chosen on the Request screen is the request source", () => {
    expect(resolvePlan(ctxOf({ chosen: { "format.aspect": "4:5" } }), null).fields["format.aspect"]).toMatchObject({ value: "4:5", source: "request" });
  });
});

describe("validateProposal", () => {
  const c = ctxOf({ request: "Corta as pausas e põe legenda", memories: [{ id: "g1", text: "x" }] });
  it("drops a quote not in the request, an unknown memory, a forgotten suggestion, narration alone", () => {
    const cf = { ...c, learning: { ...c.learning, forgotten: [{ what: "style" as const, key: "talk|framing.framing|wide", at: NOW }] } };
    const v = validateProposal(cf, proposal({
      asked: [{ field: "captions.on", value: "yes", quote: "poe legenda" }, { field: "music.on", value: "yes", quote: "with music" }],
      memory: [{ id: "g9", field: "captions.on", value: "yes" }],
      suggested: [{ field: "framing.framing", value: "wide", because: "because" }, { field: "narration.on", value: "yes", because: "would be nice" }],
    }));
    expect(v.asked.map((a) => a.field)).toEqual(["captions.on"]);
    expect(v.memory).toEqual([]);
    expect(v.suggested.map((s) => s.field)).toEqual(["narration.on"]);
    expect(resolvePlan(cf, v).fields["narration.on"].value).toBe("no");
  });
  it("repairs the script: unknown source removed, words checked, seconds = the sum, types filled", () => {
    const v = validateProposal(c, proposal({ script: { title: "T", seconds: 100, beats: [
      { id: "b1", title: "Hook", seconds: 5, shows: "x", how: "", uses: ["footage"], source: "cam", words: { asset: "cam", from: 10, to: 15 } },
      { id: "b2", title: "Bad", seconds: 5, shows: "y", how: "", uses: ["footage"], source: "nope", words: { asset: "cam", from: 170, to: 200 } },
    ] } }));
    expect(v.script!.seconds).toBe(10);
    expect(v.script!.beats[0]).toMatchObject({ type: "camera", words: { asset: "cam", from: 10, to: 15 } });
    expect(v.script!.beats[1].source).toBeUndefined();
    expect(v.script!.beats[1].words).toBeUndefined();
    expect(v.script!.beats[1].type).toBe("animation");
    expect(v.script!.layout).toBe("sequence");
  });
  // A real plan of a 30 s summary: eight passages, then the logo and the music written as lines of 30 s.
  const withInserts = (extra: NonNullable<Proposal["script"]>["beats"] = []): NonNullable<Proposal["script"]> => ({ title: "T", seconds: 86.7, layout: "sequence", beats: [
    { id: "b1", title: "Hook", seconds: 12, shows: "x", how: "", uses: ["footage"], source: "cam", type: "camera" as const, words: { asset: "cam", from: 10, to: 22 } },
    { id: "b2", title: "Point", seconds: 14.7, shows: "y", how: "", uses: ["footage"], source: "cam", type: "camera" as const, words: { asset: "cam", from: 40, to: 54.7 } },
    { id: "b3", title: "Logo", seconds: 30, shows: "the logo", how: "", uses: [], source: "logo", type: "overlay" as const, start: 0, place: "top-right" as const },
    { id: "b4", title: "Music", seconds: 30, shows: "", how: "", uses: ["music"], source: "song", type: "overlay" as const, start: 0 },
    ...extra,
  ] });
  it("an insert of a sequence (a logo, the music) plays over the lines: no length, no shot, no animation to make", () => {
    const cc = ctxOf({ material: [interview, { id: "logo", type: "image", name: "logo.png" }, { id: "song", type: "audio", name: "song.mp3", seconds: 60, speech: "no" }] as MaterialFile[] });
    const v = validateProposal(cc, proposal({ script: withInserts([{ id: "b5", title: "Name", seconds: 4, shows: "a lower third", how: "", uses: ["animation"], type: "overlay" as const }]) }));
    const script = v.script!;
    expect(script.seconds).toBe(26.7);
    expect(sequenceSeconds(script.beats)).toBe(26.7);
    expect(shotsOf(script).map((b) => b.id)).toEqual(["b1", "b2"]);
    // The logo and the music show a file; the lower third is made.
    expect(script.beats.filter(isAnimated).map((b) => b.id)).toEqual(["b5"]);
    // Each insert at its own time and inside the edit: the lower third, written last with no time, ends with it.
    expect(lineStarts(script)).toEqual([0, 12, 0, 0, 22.7]);
    const all = (["text", "music"] as const).map((id) => ({ id, on: true }));
    expect(buildProgress(all, { ...script, beats: script.beats.slice(0, 4) })).not.toContain("animations");
    expect(buildProgress(all, script)).toContain("animations");
    // Inserts alone: nothing under them, so they count as lines in a row, as before.
    const alone = script.beats.slice(2, 4);
    expect(sequenceSeconds(alone)).toBe(60);
    expect(shotsOf({ layout: "sequence", beats: alone })).toHaveLength(2);
    // Layers and single keep every line and their own times.
    expect(shotsOf({ layout: "layers", beats: script.beats })).toHaveLength(5);
    expect(lineStarts({ layout: "layers", beats: [{ ...script.beats[2]!, start: 3 }, { ...script.beats[3]!, start: undefined }] })).toEqual([3, 33]);
  });
  it("the question is dropped when its field is resolved", () => {
    const cc = ctxOf({ request: "two lines" });
    const v = validateProposal(cc, proposal({ asked: [{ field: "captions.lines", value: "two", quote: "two lines" }], ask: { question: "How many lines?", options: ["one", "two"], field: "captions.lines" } }));
    expect(resolvePlan(cc, v).ask).toBeUndefined();
    const w = validateProposal(cc, proposal({ ask: { question: "Who is it for?", options: ["a", "b"] } }));
    expect(resolvePlan(cc, w).ask?.question).toBe("Who is it for?");
  });
  it("the schema refuses a script without beats", () => {
    expect(ProposalSchema.safeParse({ ...proposal(), script: { title: "x", seconds: 1, beats: [] } }).success).toBe(false);
  });
});

describe("learning from runs", () => {
  const run = (o: Partial<JourneyRun> = {}): JourneyRun => ({ id: "j00000001", at: NOW, project: "/a.chris", kind: "talk", scope: "video", text: "", model: true, steps: [{ id: "music", proposed: false, final: false, visited: false }], fields: [{ id: "captions.lines", proposed: "two", final: "two", how: "kept" }], state: "built", ...o });
  it("fieldHow", () => {
    expect(fieldHow("two", "two", "chose")).toBe("kept");
    expect(fieldHow("two", "one", "kept")).toBe("chose");
    expect(fieldHow("two", "one", "asked")).toBe("asked");
  });
  it("routineReady: three clean runs; one changed step breaks it; undone runs skipped", () => {
    expect(routineReady([run(), run()], "talk")).toBe(false);
    expect(routineReady([run(), run(), run()], "talk")).toBe(true);
    expect(routineReady([run(), run({ steps: [{ id: "music", proposed: false, final: true, visited: true }] }), run()], "talk")).toBe(false);
    expect(routineReady([run(), run(), run(), run({ state: "undone", steps: [{ id: "music", proposed: false, final: true, visited: true }] })], "talk")).toBe(true);
    expect(routineReady([run(), run(), run({ fields: [{ id: "music.review", proposed: "yes", final: "no", how: "chose" }] })], "talk")).toBe(false);
  });
  it("observationsFor: result, the run's how, chose when changed after; .on = no rules", () => {
    const f = facts({ captions: { ...facts().captions!, lines: "one" } });
    const o = observationsFor(f, null, null);
    expect(o.find((x) => x.field === "captions.lines")).toEqual({ field: "captions.lines", value: "one", how: "result" });
    expect(o.find((x) => x.field === "music.on")).toEqual({ field: "music.on", value: "no", how: "result" });
    expect(o.find((x) => x.field === "narration.on")).toBeUndefined();
    expect(o.find((x) => x.field === "text.on")).toBeUndefined();
    const r = run({ fields: [{ id: "captions.lines", proposed: "two", final: "two", how: "kept" }, { id: "music.mood", proposed: "calm", final: "upbeat", how: "chose" }, { id: "framing.framing", final: "tight", how: "asked" }] });
    const o2 = observationsFor(f, null, r);
    expect(o2.find((x) => x.field === "captions.lines")!.how).toBe("chose");
    expect(o2.find((x) => x.field === "music.mood")).toEqual({ field: "music.mood", value: "upbeat", how: "chose" });
    expect(o2.find((x) => x.field === "framing.framing")!.how).toBe("asked");
  });
});

describe("the request's own words, without a model (9.5b)", () => {
  it("a 45 s summary with captions in English is pre-filled from the request, its steps on", () => {
    const plan = resolvePlan(ctxOf({ request: "Um resumo de 45s com legenda em inglês", material: [{ ...interview, language: "pt" }] }), null);
    expect(plan.fields["text.level"]).toMatchObject({ value: "summary", source: "request", ref: "resumo" });
    expect(plan.fields["text.target"]).toMatchObject({ value: "45", source: "request" });
    expect(plan.fields.duration.value).toBe("31-60");
    expect(plan.fields["captions.language"]).toMatchObject({ value: "en", source: "request", ref: "legenda em inglês" });
    expect(plan.steps.find((s) => s.id === "captions")!.on).toBe(true);
    expect(plan.steps.find((s) => s.id === "text")!.on).toBe(true);
  });

  it("the model's answer wins for a field it asked; the reader fills what it left out", () => {
    const c = ctxOf({ request: "resumo de 45 s, vertical" });
    const plan = resolvePlan(c, validateProposal(c, proposal({ asked: [{ field: "format.aspect", value: "4:5", quote: "vertical" }] })));
    expect(plan.fields["format.aspect"].value).toBe("4:5");
    expect(plan.fields["text.target"].value).toBe("45");
  });

  it("a voice named in the request turns narration on with that voice; the cut kinds and caption look fields too", () => {
    const plan = resolvePlan(ctxOf({ request: "narração com a voz da Ana, não corte as repetições, legenda amarela embaixo" }), null);
    expect(plan.fields["narration.voice"]).toMatchObject({ value: "v1", source: "request" });
    expect(plan.steps.find((s) => s.id === "narration")!.on).toBe(true);
    expect(plan.fields["text.cut.repeats"]).toMatchObject({ value: "no", source: "request" });
    expect(plan.fields["text.cut.fillers"]).toMatchObject({ value: "yes", source: "default" });
    expect(plan.fields["captions.color"]).toMatchObject({ value: "#FFD400", source: "request" });
    expect(plan.fields["captions.position"]).toMatchObject({ value: "bottom", source: "request" });
  });

  it("captions in the language spoken are the spoken language: nothing to translate", () => {
    const plan = resolvePlan(ctxOf({ request: "legenda em português", material: [{ ...interview, language: "pt-BR" }] }), null);
    expect(plan.fields["captions.language"].value).toBe("spoken");
    // The transcription's three-letter code ("por", from ElevenLabs) is the same language.
    const scribe = resolvePlan(ctxOf({ request: "legenda em português", material: [{ ...interview, language: "por" }] }), null);
    expect(scribe.fields["captions.language"].value).toBe("spoken");
    expect(resolvePlan(ctxOf({ request: "legenda em inglês", material: [{ ...interview, language: "por" }] }), null).fields["captions.language"].value).toBe("en");
    expect(plan.fields["captions.on"].value).toBe("yes");
  });
});

describe("the owner's request of 21 Dec (an English talk, the planner failing)", () => {
  it("every option of the request is filled and its step is in the trail", () => {
    const material = [{ ...interview, language: "eng", width: 1920, height: 1080 }];
    const plan = resolvePlan(ctxOf({ request: "faça um enquadramento na pessoa que fala, nao deixe muito espaço na cabeá, coloque legendas em pt-br, resuma o video para caber em 45, coloque musica tranquila", material }), null);
    const asked = Object.fromEntries(Object.values(plan.fields).filter((f) => f.source === "request").map((f) => [f.id, f.value]));
    expect(asked).toMatchObject({ "text.level": "summary", "text.target": "45", "framing.on": "yes", "framing.follow": "speaker", "framing.framing": "tight", "captions.language": "pt-BR", "music.on": "yes", "music.mood": "calm" });
    expect(plan.steps.filter((s) => s.on).map((s) => s.id)).toEqual(["text", "framing", "music", "captions"]);
  });
});

describe("the captions' language is asked each time", () => {
  const translated = { edits: [], obs: obs("captions.language", ["en", "en", "en"]), runs: [], forgotten: [] };
  it("a summary that names no language keeps the one spoken, whatever earlier edits did", () => {
    const c = ctxOf({ request: "resumo de 45s", learning: translated, facts: facts({ captions: { ...facts().captions!, language: "en" } }) });
    const plan = resolvePlan(c, validateProposal(c, proposal({ suggested: [{ field: "captions.language", value: "en", because: "x" }] })));
    expect(plan.fields["captions.language"]).toMatchObject({ value: "spoken", source: "default" });
  });
  it("a translation asked without the language is into the language the request is written in", () => {
    const material = [{ ...interview, language: "eng" }];
    expect(resolvePlan(ctxOf({ request: "resumo de 45s traduzido", material }), null).fields["captions.language"]).toMatchObject({ value: "pt-BR", source: "request" });
    expect(resolvePlan(ctxOf({ request: "resumen traducido", material }), null).fields["captions.language"].value).toBe("es");
    // Written in the language spoken: nothing to translate.
    expect(resolvePlan(ctxOf({ request: "translate it", material }), null).fields["captions.language"].value).toBe("spoken");
  });
  it("a memory is a standing request: it still applies", () => {
    const c = ctxOf({ request: "resumo de 45s", learning: translated, memories: [{ id: "g1", text: "Legendas sempre em inglês." }] });
    const plan = resolvePlan(c, validateProposal(c, proposal({ memory: [{ id: "g1", field: "captions.language", value: "en" }] })));
    expect(plan.fields["captions.language"]).toMatchObject({ value: "en", source: "global-memory" });
  });
});

describe("the build's block", () => {
  it("progress: the steps in the order the skill builds, the speech cut only when the Text step is off (bug of 21/12)", () => {
    const beats = [
      { id: "b1", title: "Fala", seconds: 30, shows: "", how: "", uses: [], type: "camera", words: { asset: "a", from: 0, to: 30 } },
      { id: "b2", title: "Fim", seconds: 5, shows: "", how: "", uses: ["animation"], type: "animation" },
    ] as DirectorScript["beats"];
    const script = { title: "x", idea: "", seconds: 35, layout: "sequence", beats } as DirectorScript;
    const all = (["text", "framing", "narration", "music", "captions"] as const).map((id) => ({ id, on: true }));
    expect(buildProgress(all, script)).toEqual(["framing", "narration", "captions", "animations", "music", "check"]);
    // Without the Text step nothing is cut; the speech is only put in the order set by hand.
    const noText = all.map((s) => (s.id === "text" ? { ...s, on: false } : s));
    expect(buildProgress(noText, script)).toEqual(["framing", "narration", "captions", "animations", "music", "check"]);
    expect(buildProgress(noText, script, [], true)).toEqual(["cuts", "framing", "narration", "captions", "animations", "music", "check"]);
    expect(buildProgress([], { ...script, beats: [] })).toEqual(["check"]);
  });

  it("an insert of a sequence is written at its own time, over the lines, inside the edit", () => {
    const c = ctxOf({ material: [interview, { id: "logo", type: "image", name: "logo.png" }] as MaterialFile[] });
    const script = validateProposal(c, proposal({ script: { title: "T", seconds: 56, layout: "sequence", beats: [
      { id: "b1", title: "Hook", seconds: 12, shows: "x", how: "", uses: ["footage"], source: "cam", type: "camera", words: { asset: "cam", from: 10, to: 22 } },
      { id: "b2", title: "Logo", seconds: 30, shows: "the logo", how: "", uses: [], source: "logo", type: "overlay", start: 0 },
      { id: "b3", title: "Point", seconds: 14, shows: "y", how: "", uses: ["footage"], source: "cam", type: "camera", words: { asset: "cam", from: 40, to: 54 } },
    ] } })).script!;
    const block = journeyPlanBlock(resolvePlan(c, null), { fields: [], steps: [], script });
    expect(block).toContain("script (26 s, sequence):");
    expect(block).toContain("1. [b1] camera · 0–12 s · Hook");
    expect(block).toContain("2. [b2] overlay (over the lines: adds no length) · 0–26 s · Logo");
    // The line after the insert starts where the one before it ended.
    expect(block).toContain("3. [b3] camera · 12–26 s · Point");
  });

  it("has the steps, fields with their sources, done, decisions, order; never because", () => {
    const c = ctxOf({ request: "two lines", usual: true });
    const plan = resolvePlan(c, validateProposal(c, proposal({ asked: [{ field: "captions.lines", value: "two", quote: "two lines" }] })), { id: "j4c81kq0z" });
    const block = journeyPlanBlock(plan, {
      fields: [{ id: "captions.lines", final: "two", how: "asked" }, { id: "text.level", final: "standard", how: "kept" }],
      steps: plan.steps.map((s) => ({ id: s.id, on: s.on, visited: true })),
      script: plan.script,
      ordered: true,
      decisions: { framing: [{ beat: "b1", target: { t: 12.4, box: [0.21, 0.1, 0.48, 0.92] } }, { beat: "b2", offset: { x: 0, y: -0.125 } }, { beat: "b3", center: true }], narration: [], captions: { what: "all" } },
      done: ["19 cuts by the text"],
    });
    expect(block).toContain('<journey-plan id="j4c81kq0z" kind="talk" scope="video">');
    expect(block).toContain("steps: text on · framing on · narration off · music off · captions on");
    expect(block).toContain("- captions.lines = two (asked)");
    expect(block).toContain("- text.level = standard (default)");
    // The music's level goes with the volume it stands for, and that volume reads back as the same level.
    const music = journeyPlanBlock(plan, { fields: [{ id: "music.level", final: "low", how: "asked" }], steps: [], script: plan.script });
    expect(music).toContain("- music.level = low  → the music's audio.volume: 0.1 (asked)");
    for (const [level, volume] of Object.entries(MUSIC_LEVEL_VOLUME)) expect(musicLevelOf(volume), level).toBe(level);
    expect(block).toContain("done in code before your turn (do not redo, do not undo): 19 cuts by the text");
    expect(block).toContain("- framing [b1]: follow the person at t=12.4 box=[0.21,0.1,0.48,0.92]\n");
    // The frame put by hand goes with the words auto_reframe takes.
    expect(block).toMatch(/- framing \[b2\]: the person the camera finds · offset: \{x: 0, y: -0\.1[23]\} \(set by the person/);
    expect(journeyPlanBlock(plan, { fields: [], steps: plan.steps.map((s) => ({ id: s.id, on: s.on, visited: true })), script: plan.script, decisions: { framing: [{ beat: "b2", framing: "wide", smoothness: "high" }], narration: [], captions: { what: "all" } } })).toContain("- framing [b2]: the person the camera finds · framing: wide · smoothness: high (set by the person for this line only");
    expect(block).toContain("- framing [b3]: the person the camera finds · center: true (set by the person");
    expect(block).toContain("order: set by the person by hand.");
    // The Text step's cuts are done in code: not left to the assistant, no progress step for them.
    expect(block).not.toContain("cuts already applied");
    expect(block).toMatch(/progress: report these steps with auto_edit_progress, in this order[^\n]*: framing · captions · animations · check\. Mark a step running when you start it and done when it is finished/);
    expect(block).not.toContain("You asked");
    expect(journeyPlanBlock(plan, { fields: [], steps: [], script: plan.script })).not.toContain("order:");
  });

  it("captions translated in the Text step: the lines go in the block, only for the captions' language", () => {
    const c = ctxOf();
    const plan = resolvePlan(c, null, { id: "jtr" });
    const steps = plan.steps.map((s) => ({ id: s.id, on: s.id === "captions" ? true : s.on, visited: true }));
    const translation = { language: "pt-BR", lines: [{ said: "good morning", text: "bom dia" }, { said: 'a "quote"\nnext', text: "uma citação" }] };
    const block = (lang: string) =>
      journeyPlanBlock(plan, { fields: [{ id: "captions.language", final: lang, how: "chose" }], steps, script: plan.script, decisions: { framing: [], narration: [], captions: { what: "all", translation } } });
    const pt = block("pt-BR");
    expect(pt).toContain("language: pt-BR (use the translation below)");
    expect(pt).toContain('  - "good morning" → "bom dia"');
    expect(pt).not.toMatch(/quote"\n/);
    // Another language than the one translated: the assistant translates after creating.
    const es = block("es");
    expect(es).toContain("language: es (translate after creating)");
    expect(es).not.toContain("bom dia");
  });
});

describe("checks after a build", () => {
  it("journeyCheck lists what the facts contradict", () => {
    expect(journeyCheck([{ id: "captions.lines", final: "one", how: "chose" }, { id: "framing.framing", final: "tight", how: "kept" }], facts())).toEqual([{ field: "captions.lines", wanted: "one", got: "two" }]);
  });
  it("journeyCheck holds only what the person wanted: never a value that was the plan's own idea", () => {
    const one = (how: "kept" | "chose" | "asked", source?: "request" | "global-memory" | "project" | "suggested" | "default" | "last-edit" | "profile" | "material") =>
      journeyCheck([{ id: "captions.lines", final: "one", how, ...(source ? { source } : {}) }], facts()).length;
    // Chosen on screen, asked in words, or kept from the request, this project or a memory: checked.
    expect([one("chose"), one("asked"), one("kept", "request"), one("kept", "project"), one("kept", "global-memory")]).toEqual([1, 1, 1, 1, 1]);
    // Kept from a suggestion, a default, the material or a habit of other edits: nobody asked for it.
    expect([one("kept", "suggested"), one("kept", "default"), one("kept", "material"), one("kept", "last-edit"), one("kept", "profile")]).toEqual([0, 0, 0, 0, 0]);
    // A stretch written before the source was kept: as it was.
    expect(one("kept")).toBe(1);
  });
  it("orderCheck: the shots in the recording's order while the script swapped them", () => {
    const p = parseProject({ assets: [{ id: "cam", type: "video", path: "c.mp4" }], tracks: [{ id: "t" }], clips: [{ id: "a", asset: "cam", track: "t", start: 0, in: 0, out: 5 }, { id: "b", asset: "cam", track: "t", start: 5, in: 20, out: 25 }] });
    const script = { title: "T", seconds: 10, layout: "sequence" as const, beats: [
      { id: "b1", title: "Later", seconds: 5, shows: "", how: "", uses: [], type: "camera" as const, words: { asset: "cam", from: 20, to: 25 } },
      { id: "b2", title: "First", seconds: 5, shows: "", how: "", uses: [], type: "camera" as const, words: { asset: "cam", from: 0, to: 5 } },
    ] };
    expect(orderCheck(script, p)).toEqual({ field: "script.order", wanted: "b1 · b2", got: "b2 · b1" });
    expect(orderCheck({ ...script, beats: [script.beats[1], script.beats[0]] }, p)).toBeNull();
  });
});

