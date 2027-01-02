/**
 * The journey's draft (src/core/journey-draft.ts, docs/AI-JOURNEY.md 4 and 21.1). Pure: no
 * browser, no disk.
 */
import { describe, expect, it } from "vitest";
import { contentKey } from "../src/core/content-key.js";
import { lengthOf } from "../src/core/edit.js";
import {
  addStep, afterTextEditor, beatMoment, beatStarts, buildTranslation, canReorder, cutKeys, editorBase, editorProposals, fieldStyle, handRanges, fixTranslation, kindOn, draftCuts, draftFinals, draftProject, leftOut, markedStretch, moveBeat, newDraft, placeMaterial, prebuild, removeBeat, removeStep, restoreBeat, setField,
  stale, summaryCuts, summaryInstruction, syncScriptToText, targetSeconds, textDoc, textPhrases, timelineKey, trail, untranslated, value, withPlan, withRevision, withTranslation, type JourneyDraft,
} from "../src/core/journey-draft.js";
import { readRequest } from "../src/core/journey-request.js";
import { getLocale, LOCALES, setLocale } from "../src/i18n/index.js";
import { resolvePlan, type DirectorScript, type JourneyContext, type JourneyPlan, type MaterialFile } from "../src/core/journey.js";
import { buildScript, deleteTokens, moveTokens, type ScriptSources } from "../src/core/script.js";
import type { SourceInfo } from "../src/core/timeline.js";
import type { Transcript } from "../src/core/transcript.js";
import { parseProject, type Project } from "../src/schema/project.js";
import { fakeEnvelope } from "./helpers.js";

const NOW = Date.UTC(2026, 11, 19);
const TEXTS = ["Olá", "pessoal", "hoje", "vamos", "falar", "de", "edição", "é", "muito", "fácil"];
/** 0.4 s words every 0.5 s from 0.5 s, with a 2 s silence after "falar" (word 4). */
function transcript(assetId: string, texts = TEXTS): Transcript {
  return {
    assetId,
    language: "pt",
    duration: 10,
    model: "test",
    createdAt: "2026-01-01",
    words: texts.map((text, i) => {
      const start = 0.5 + i * 0.5 + (i >= 5 ? 2 : 0);
      return { id: i, text, start, end: start + 0.4, type: "word" as const };
    }),
  };
}
const video = (duration = 10, hasAudio = true): SourceInfo => ({ kind: "video", duration, width: 1920, height: 1080, hasAudio });
const sources = new Map<string, SourceInfo>([
  ["fala", video()],
  ["outra", video()],
  ["foto", { kind: "image", duration: 0, width: 1080, height: 1080, hasAudio: false }],
]);
const scripts: ScriptSources = new Map([
  ["fala", { transcript: transcript("fala"), analysis: null }],
  ["outra", { transcript: transcript("outra", ["um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez"]), analysis: null }],
]);
const S = { sources, scripts };
const assets = [
  { id: "fala", type: "video", path: "fala.mp4" },
  { id: "outra", type: "video", path: "outra.mp4" },
  { id: "foto", type: "image", path: "foto.png" },
];
const empty = (): Project => parseProject({ format: { fps: 30, width: 1080, height: 1920 }, assets, tracks: [{ id: "v1" }], clips: [] });
const placed = (): Project => parseProject({ format: { fps: 30, width: 1080, height: 1920 }, assets, tracks: [{ id: "v1" }], clips: [{ id: "f1", asset: "fala", track: "v1", start: 0, in: 0, out: 10 }] });

const mat = (id: string, o: Partial<MaterialFile> = {}): MaterialFile => ({ id, type: "video", name: `${id}.mp4`, seconds: 10, width: 1920, height: 1080, speech: "yes", transcript: true, ...o });
function ctxOf(o: Partial<JourneyContext> = {}): JourneyContext {
  return {
    now: NOW,
    lang: "en-US",
    scope: "video",
    newVideo: false,
    request: "",
    chosen: {},
    material: [mat("fala")],
    frame: { aspect: "9:16", width: 1080, height: 1920 },
    facts: null,
    reuse: null,
    example: null,
    memories: [],
    learning: { edits: [], obs: [], runs: [], forgotten: [] },
    ready: { assistant: true, reframeModel: true, elevenLabs: "paid", voices: [{ id: "v1", name: "Ana", usable: true }], ownMusic: false, catalog: true },
    ...o,
  };
}
const talkPlan = (o: Partial<JourneyContext> = {}): JourneyPlan => resolvePlan(ctxOf(o), null, { id: "plan1" });
const draft = (plan: JourneyPlan = talkPlan(), o: Parameters<typeof newDraft>[1] = { material: ["fala"] }): JourneyDraft => withPlan(newDraft("p.chris", o), plan);

/** Two camera lines: "Olá … falar" (0.5–2.9) and "de … fácil" (5–7.4) of fala. */
const script2 = (): DirectorScript => ({
  title: "T",
  seconds: 4.8,
  layout: "sequence",
  beats: [
    { id: "b1", title: "Abertura", seconds: 2.4, shows: "fala", how: "", uses: ["footage"], type: "camera", words: { asset: "fala", from: 0.5, to: 2.9 } },
    { id: "b2", title: "Fim", seconds: 2.4, shows: "fala", how: "", uses: ["footage"], type: "camera", words: { asset: "fala", from: 5, to: 7.4 } },
  ],
});
const played = (p: Project) => buildScript(p, sources, scripts).tokens.filter((k) => !k.cut && k.kind === "word").map((k) => k.text);

describe("withPlan, setField, value", () => {
  it("fills fields as kept; a second plan keeps what the person chose", () => {
    const d = draft();
    expect(d.fields["text.on"]).toEqual({ final: "yes", how: "kept" });
    expect(d.screen).toBe("text");
    const c = setField(d, "text.level", "tight", "chose");
    expect(c.fields["text.level"].how).toBe("chose");
    const again = withPlan(c, talkPlan());
    expect(value(again, "text.level")).toBe("tight");
    expect(again.fields["text.level"].how).toBe("chose");
  });

  it("back to the proposed value is kept again", () => {
    const d = draft();
    const proposed = value(d, "framing.framing")!;
    const c = setField(d, "framing.framing", "wide", "chose");
    expect(setField(c, "framing.framing", proposed, "chose").fields["framing.framing"].how).toBe("kept");
  });

  it("a caption look sets the covered fields the person did not choose", () => {
    let d = draft();
    d = setField(d, "captions.lines", "one", "chose");
    d = setField(d, "captions.look", "look:x", "chose", { look: { lines: "two", animation: "karaoke", uppercase: true } });
    expect(value(d, "captions.lines")).toBe("one");
    expect(value(d, "captions.animation")).toBe("karaoke");
    expect(value(d, "captions.uppercase")).toBe("yes");
    // The next look changes what the last look set.
    d = setField(d, "captions.look", "look:y", "chose", { look: { animation: "subir", uppercase: false } });
    expect(value(d, "captions.animation")).toBe("subir");
    expect(value(d, "captions.uppercase")).toBe("no");
  });

  it("withRevision: the changed fields are asked; the script follows the answer", () => {
    const d = draft();
    const plan: JourneyPlan = { ...d.plan!, fields: { ...d.plan!.fields, "framing.framing": { id: "framing.framing", value: "tight", source: "request" } }, script: script2() };
    const r = withRevision(d, plan, ["framing.framing"]);
    expect(r.fields["framing.framing"]).toEqual({ final: "tight", how: "asked" });
    expect(r.script).toEqual(script2());
  });
});

describe("trail, leftOut, addStep, removeStep", () => {
  it("before a plan: request and review", () => {
    expect(trail(newDraft("p")).map((s) => s.id)).toEqual(["request", "review"]);
  });

  it("a talk plan, then text.review = no and narration off", () => {
    const d = draft();
    expect(trail(d).map((s) => s.id)).toEqual(["request", "text", "script", "framing", "captions", "summary", "review"]);
    expect(trail(d).map((s) => s.state)).toEqual(["done", "current", "todo", "todo", "todo", "todo", "todo"]);
    const noText = removeStep(d, "text");
    expect(trail(noText).map((s) => s.id)).not.toContain("text");
    expect(leftOut(noText).find((l) => l.id === "text")).toMatchObject({ applicable: true, mode: "auto" });
    expect(leftOut(d).find((l) => l.id === "narration")).toMatchObject({ applicable: true, mode: "feature-off" });
    const noSpeech = draft(talkPlan({ material: [mat("fala", { speech: "no", transcript: false })] }));
    expect(leftOut(noSpeech).find((l) => l.id === "text")).toMatchObject({ applicable: false, reason: "no-speech" });
  });

  it("a station already opened stays reachable when the person goes back", () => {
    const d: JourneyDraft = { ...draft(), screen: "script", visited: { text: true, script: true, framing: true, captions: true, summary: true } };
    expect(Object.fromEntries(trail(d).map((s) => [s.id, s.state]))).toEqual({ request: "done", text: "done", script: "current", framing: "done", captions: "done", summary: "done", review: "todo" });
  });

  it("addStep and removeStep write the fields of 6.3 and 6.4", () => {
    const d = draft();
    expect(value(addStep(d, "narration"), "narration.on")).toBe("yes");
    expect(trail(addStep(d, "narration")).map((s) => s.id)).toContain("narration");
    const m = addStep(d, "music");
    expect([value(m, "music.on"), value(m, "music.review")]).toEqual(["yes", "yes"]);
    expect(value(removeStep(d, "captions"), "captions.on")).toBe("no");
    expect(value(removeStep(d, "framing"), "framing.review")).toBe("no");
    expect(value(removeStep(d, "framing"), "framing.on")).toBe("yes");
    expect(value(removeStep(m, "music"), "music.review")).toBe("no");
    expect(value(removeStep(d, "text"), "text.review")).toBe("no");
    expect(value(removeStep(addStep(d, "narration"), "narration"), "narration.on")).toBe("no");
  });
});

describe("placeMaterial", () => {
  it("an empty project: the files with speech in the order marked; images never", () => {
    const d = draft(talkPlan({ material: [mat("outra"), mat("fala"), mat("foto", { type: "image", speech: "no", transcript: false })] }), { material: ["outra", "fala", "foto"] });
    const p = placeMaterial(empty(), d, sources, scripts);
    expect(p.clips.map((c) => c.asset)).toEqual(["outra", "fala"]);
    expect(p.clips[0].start).toBe(0);
  });

  it("a stretch: at the end of the timeline; with a range nothing is placed; a video on a project with clips: nothing", () => {
    const stretch = draft(talkPlan(), { material: ["outra"], scope: "stretch" });
    const p = placeMaterial(placed(), stretch, sources, scripts);
    expect(p.clips.map((c) => c.asset)).toEqual(["fala", "outra"]);
    expect(p.clips[1].start).toBeCloseTo(10, 6);
    const ranged = draft(talkPlan(), { material: ["outra"], scope: "stretch", range: { start: 0, end: 4 } });
    const q = placed();
    expect(placeMaterial(q, ranged, sources, scripts)).toBe(q);
    expect(placeMaterial(q, draft(talkPlan(), { material: ["outra"] }), sources, scripts)).toBe(q);
  });
});

describe("the text: cuts, prebuild, draftProject", () => {
  it("prebuild = material + cuts + hand cuts + fixes + breaks + look, never caption items", () => {
    let d = draft(talkPlan(), { material: ["fala"] });
    d = setField(d, "text.pause", "1", "chose");
    const { doc } = textDoc(empty(), d, sources, scripts);
    const vamos = doc.tokens.find((k) => k.text === "vamos")!.key;
    const hoje = doc.tokens.find((k) => k.text === "hoje")!.key;
    const muito = doc.tokens.find((k) => k.text === "muito")!.key;
    d = { ...d, text: { ...d.text, cut: [vamos], fixes: [[hoje, "agora"]] }, captions: { ...d.captions, breaks: [[muito, true]], style: { color: "#FF0000" } } };
    d = setField(d, "captions.on", "yes", "chose");
    const p = prebuild(empty(), d, S);
    const words = played(p);
    expect(words).not.toContain("vamos");
    expect(words).toContain("agora");
    // The 2 s pause after "falar" is a cut at 1 s.
    expect(draftCuts(d, doc, scripts).some((c) => c.kind === "pausa" && c.enabled)).toBe(true);
    expect(p.subtitles.items).toEqual([]);
    expect(p.subtitles.style.color).toBe("#FF0000");
    expect(p.assets.find((a) => a.id === "fala")!.transcriptEdits?.breaks).toBeTruthy();
    const total = p.clips.reduce((s, c) => s + lengthOf(c, sources, p.assets), 0);
    expect(total).toBeLessThan(9.5);
    // draftProject makes captions only when asked to (the Captions screen).
    const withCaps = draftProject(empty(), d, S, { captions: (q) => ({ ...q, subtitles: { ...q.subtitles, items: [{ id: "c", start: 0, end: 1, text: "x" } as never] } }) });
    expect(withCaps.subtitles.items.length).toBe(1);
    expect(draftProject(empty(), d, S).subtitles.items).toEqual([]);
    // A cut turned back on (kept) and a kind switched off.
    const pause = draftCuts(d, doc, scripts).find((c) => c.kind === "pausa")!;
    expect(cutKeys({ ...d, text: { ...d.text, keep: [pause.id] } }, doc, scripts).has(pause.keys[0])).toBe(false);
    expect(cutKeys({ ...d, text: { ...d.text, kinds: { pausa: false } } }, doc, scripts).has(pause.keys[0])).toBe(false);
  });

  it("prebuild with an envelope: every cut edge lies in silence", () => {
    const w = scripts.get("fala")!.transcript.words;
    const env = fakeEnvelope(10, w.map((x) => [x.start, x.end] as [number, number]));
    const withEnv: ScriptSources = new Map([...scripts, ["fala", { ...scripts.get("fala")!, envelope: env }]]);
    let d = draft(talkPlan(), { material: ["fala"] });
    const { doc } = textDoc(empty(), d, sources, withEnv);
    d = { ...d, text: { ...d.text, cut: doc.tokens.filter((k) => k.text === "hoje" || k.text === "muito").map((k) => k.key) } };
    const p = prebuild(empty(), d, { sources, scripts: withEnv });
    const loud = (t: number) => w.some((x) => t > x.start + 1e-3 && t < x.end - 1e-3);
    for (const c of p.clips) {
      expect(loud(c.in)).toBe(false);
      expect(loud(c.in + lengthOf(c, sources, p.assets))).toBe(false);
    }
  });

  it("summaryCuts: everything outside the beats' words is cut; a beat's range is kept", () => {
    const d = { ...draft(), script: { ...script2(), beats: [script2().beats[0]] } };
    const { doc } = textDoc(empty(), d, sources, scripts);
    const cuts = summaryCuts(doc, d.script, scripts, 10);
    const cut = new Set(cuts.flatMap((c) => c.keys));
    const text = (k: string) => doc.tokens.find((x) => x.key === k)!.text;
    const cutWords = [...cut].map(text).filter(Boolean);
    expect(cutWords).toEqual(expect.arrayContaining(["de", "edição", "fácil"]));
    expect(cutWords).not.toContain("Olá");
    expect(cutWords).not.toContain("falar");
    expect(cuts.every((c) => c.kind === "fora")).toBe(true);
  });

  it("syncScriptToText: a fully cut line goes, kept speech no line covers becomes a new line, lines without words never change", () => {
    const anim = { id: "b9", title: "Anim", seconds: 3, shows: "", how: "", uses: ["animation" as const], type: "animation" as const };
    const s: DirectorScript = { ...script2(), beats: [script2().beats[0], anim] };
    const d = draft();
    const { doc } = textDoc(empty(), d, sources, scripts);
    const first = new Set(doc.tokens.filter((k) => ["Olá", "pessoal", "hoje", "vamos", "falar"].includes(k.text)).map((k) => k.key));
    const r = syncScriptToText(s, doc, first);
    expect(r.removed.map((b) => b.id)).toEqual(["b1"]);
    // "de … fácil" (2.4 s) is new, after nothing of fala: before the animation that closed the script.
    expect(r.script.beats.map((b) => b.id)).toEqual(["b10", "b9"]);
    expect(r.script.beats[0].words).toMatchObject({ asset: "fala" });
    expect(r.script.beats[1]).toBe(anim);
    expect(r.script.seconds).toBeCloseTo(3 + r.script.beats[0].seconds, 6);
    // Nothing cut: b1 keeps its place, the rest comes right after it.
    const r2 = syncScriptToText(s, doc, new Set());
    expect(r2.script.beats.map((b) => b.id)).toEqual(["b1", "b10", "b9"]);
    // A move then a sync keeps the person's order.
    const moved = moveBeat({ ...d, script: s }, "b9", 0);
    expect(syncScriptToText(moved.script!, doc, new Set()).script.beats.map((b) => b.id)).toEqual(["b9", "b1", "b10"]);
  });

  it("syncScriptToText: a camera line with no words stands for the speech, and a closing animation stays last (bug of 21/12)", () => {
    const d = draft();
    const { doc } = textDoc(empty(), d, sources, scripts);
    const anim = { id: "b2", title: "Animação final", seconds: 7, shows: "", how: "", uses: ["animation" as const], type: "animation" as const };
    const summary = { id: "b1", title: "Resumo da fala", seconds: 38, shows: "fala", how: "Enquadramento fechado em quem fala", uses: ["footage" as const], type: "camera" as const };
    const r = syncScriptToText({ ...script2(), beats: [summary, anim] }, doc, new Set());
    // The speech takes the summary line's place, with its treatment; the animation is still last.
    expect(r.script.beats.at(-1)).toBe(anim);
    expect(r.script.beats.some((b) => b.id === "b1")).toBe(false);
    const speech = r.script.beats.slice(0, -1);
    expect(speech.length).toBeGreaterThan(0);
    for (const b of speech) expect(b).toMatchObject({ type: "camera", words: { asset: "fala" }, how: "Enquadramento fechado em quem fala" });
    expect(r.removed).toEqual([]);
    // With a camera line that has words, new speech goes after the last camera line, before the ending.
    const intro = { ...anim, id: "b8", title: "Abertura" };
    const r2 = syncScriptToText({ ...script2(), beats: [intro, script2().beats[0], anim] }, doc, new Set());
    expect(r2.script.beats[0]).toBe(intro);
    expect(r2.script.beats.at(-1)).toBe(anim);
  });
});

describe("moving, removing and putting back lines", () => {
  it("sequence: the line moves, starts are the running sum, material follows", () => {
    const s: DirectorScript = {
      ...script2(),
      beats: [
        { ...script2().beats[0] },
        { id: "b2", title: "Outra", seconds: 3, shows: "", how: "", uses: ["footage"], type: "camera", words: { asset: "outra", from: 0.5, to: 3.5 } },
        { ...script2().beats[1], id: "b3" },
      ],
    };
    const d: JourneyDraft = { ...draft(talkPlan(), { material: ["fala", "outra"] }), script: s };
    const m = moveBeat(d, "b2", 0);
    expect(m.script!.beats.map((b) => b.id)).toEqual(["b2", "b1", "b3"]);
    expect(beatStarts(m.script!)).toEqual([0, 3, 5.4]);
    expect(m.ordered).toBe(true);
    expect(m.request.material).toEqual(["outra", "fala"]);
    expect(m.script!.seconds).toBe(s.seconds);
    expect(moveBeat(d, "b2", 1)).toBe(d);
    expect(moveBeat(d, "zz", 0)).toBe(d);
  });

  it("layers: the pieces trade times; single: contiguous again", () => {
    const piece = (id: string, start: number, seconds = 2) => ({ id, title: id, seconds, shows: "", how: "", uses: [] as never[], type: "overlay" as const, start });
    const layers: DirectorScript = { title: "L", seconds: 20, layout: "layers", background: { seconds: 20, shows: "bg" }, beats: [piece("b1", 2), piece("b2", 8), piece("b3", 14)] };
    const d: JourneyDraft = { ...draft(), script: layers };
    const m = moveBeat(d, "b3", 0);
    expect(m.script!.beats.map((b) => [b.id, b.start])).toEqual([["b3", 2], ["b1", 8], ["b2", 14]]);
    const single: DirectorScript = { title: "S", seconds: 9, layout: "single", beats: [piece("b1", 1, 2), piece("b2", 3, 3), piece("b3", 6, 4)].map((b) => ({ ...b, type: "moment" as const })) };
    const s = moveBeat({ ...draft(), script: single }, "b3", 0);
    expect(s.script!.beats.map((b) => [b.id, b.start])).toEqual([["b3", 1], ["b1", 5], ["b2", 7]]);
  });

  it("removeBeat then restoreBeat: back under its line, also after moves; its speech is cut while removed", () => {
    const s: DirectorScript = { ...script2(), beats: [...script2().beats, { id: "b3", title: "A", seconds: 3, shows: "", how: "", uses: [], type: "animation" }] };
    const base = { ...draft(), script: s };
    const { doc } = textDoc(empty(), base, sources, scripts);
    const r = removeBeat(base, "b2", doc);
    expect(r.script!.beats.map((b) => b.id)).toEqual(["b1", "b3"]);
    expect(r.text.cut.length).toBeGreaterThan(0);
    const moved = moveBeat(r, "b3", 0);
    const back = restoreBeat(moved, "b2", doc);
    expect(back.script!.beats.map((b) => b.id)).toEqual(["b3", "b1", "b2"]);
    expect(back.text.cut).toEqual([]);
    // With the line above it gone too: at the end.
    const gone = removeBeat(removeBeat(base, "b2", doc), "b1", doc);
    expect(restoreBeat(gone, "b2", doc).script!.beats.map((b) => b.id)).toEqual(["b3", "b2"]);
  });

  it("a sequence's inserts (a logo, a lower third): no length when lines are removed, restored or moved; a moved one plays from where it was put", () => {
    const logo = { id: "b8", title: "Logo", seconds: 30, shows: "", how: "", uses: [], type: "overlay" as const, source: "logo", start: 0 };
    const third = { id: "b9", title: "Name", seconds: 2, shows: "", how: "", uses: [], type: "overlay" as const, start: 0.4 };
    const row = script2().beats;
    const long = row.reduce((n, b) => n + b.seconds, 0);
    const s: DirectorScript = { ...script2(), seconds: long, beats: [...row, logo, third] };
    const base = { ...draft(), script: s };
    const { doc } = textDoc(empty(), base, sources, scripts);
    // The logo is as long as it was written and still inside the edit; the lower third at its own time.
    expect(beatStarts(s).slice(row.length)).toEqual([0, 0.4]);
    const r = removeBeat(base, row[1].id, doc);
    expect(r.script!.seconds).toBe(row[0].seconds);
    expect(restoreBeat(r, row[1].id, doc).script!.seconds).toBe(long);
    expect(removeBeat(base, "b8", doc).script!.seconds).toBe(long);
    // Put between the two lines, the lower third plays from the start of the second.
    const m = moveBeat(base, "b9", 1);
    expect(m.script!.beats.map((b) => b.id)).toEqual([row[0].id, "b9", row[1].id, "b8"]);
    expect(beatStarts(m.script!)).toEqual([0, row[0].seconds, row[0].seconds, 0]);
    expect(m.script!.seconds).toBe(long);
  });

  it("canReorder: with an assistant always; without, only a sequence code places with one line per file", () => {
    const d: JourneyDraft = { ...draft(), script: { ...script2(), beats: [script2().beats[0], { ...script2().beats[1], id: "b2", words: { asset: "outra", from: 0.5, to: 3 } }] } };
    expect(canReorder(d, placed(), true)).toBe(true);
    expect(canReorder(d, placed(), false)).toBe(false);
    expect(canReorder(d, empty(), false)).toBe(true);
    expect(canReorder({ ...d, script: script2() }, empty(), false)).toBe(false);
  });
});

describe("stale and draftFinals", () => {
  it("stale: only after a content change, never for a stretch", () => {
    const p = placed();
    const d = withPlan(newDraft("p", { material: ["fala"] }), talkPlan(), contentKey(p));
    expect(stale(d, p)).toBe(false);
    const q = { ...p, clips: [{ ...p.clips[0], out: 8 }] };
    expect(stale(d, q)).toBe(true);
    expect(stale({ ...d, request: { ...d.request, scope: "stretch" } }, q)).toBe(false);
    // A build changes the timeline, and that is the plan applied: running, done or stopped, never stale.
    for (const state of ["running", "done", "stopped", "failed"] as const) expect(stale({ ...d, build: { run: "r1", state } }, q), state).toBe(false);
  });

  it("stale: a file that only joins the library is not a change of the timeline", () => {
    const p = placed();
    const d = withPlan(newDraft("p", { material: ["fala"] }), talkPlan(), timelineKey(p));
    const more = parseProject({ ...p, assets: [...p.assets, { id: "musica", type: "audio", path: "musica.mp3" }] });
    expect(stale(d, more)).toBe(false);
    expect(stale(d, { ...more, clips: [{ ...more.clips[0], out: 8 }] })).toBe(true);
  });

  it("beatMoment: lines of one file with no words get a picture each, and keep it when moved", () => {
    const line = (id: string) => ({ id, title: id, seconds: 3, shows: "", how: "", uses: [], type: "camera" as const, source: "fala" });
    const s: DirectorScript = { title: "", seconds: 9, layout: "sequence", beats: [line("b1"), line("b2"), line("b3")] };
    const at = s.beats.map((b) => beatMoment(s, b, 30));
    expect(at).toEqual([5, 15, 25]);
    const moved = { ...s, beats: [s.beats[2], s.beats[0], s.beats[1]] };
    expect(moved.beats.map((b) => beatMoment(moved, b, 30))).toEqual([25, 5, 15]);
    // With words: inside them.
    expect(beatMoment(s, { ...line("b1"), words: { asset: "fala", from: 4, to: 5 } }, 30)).toBe(4.5);
  });

  it("draftFinals: visited only for opened steps, how per field", () => {
    let d = draft();
    d = { ...d, visited: { text: true } };
    d = setField(d, "framing.framing", "wide", "chose");
    const f = draftFinals(d);
    expect(f.steps.find((s) => s.id === "text")).toEqual({ id: "text", on: true, visited: true });
    expect(f.steps.find((s) => s.id === "framing")).toEqual({ id: "framing", on: true, visited: false });
    expect(f.fields.find((x) => x.id === "framing.framing")).toEqual({ id: "framing.framing", final: "wide", how: "chose" });
    expect(f.fields.find((x) => x.id === "text.on")?.how).toBe("kept");
  });
});

describe("the Text step's target and translation", () => {
  it("targetSeconds: the person's target, 0 = free, else the duration's bucket; the summary asks with it", () => {
    let d = draft();
    d = setField(d, "duration", "31-60", "chose");
    expect(targetSeconds(d)).toBe(60);
    d = setField(d, "text.target", "90", "chose");
    expect(targetSeconds(d)).toBe(90);
    expect(summaryInstruction(d)).toContain("at most 90 seconds");
    d = setField(d, "text.target", "0", "chose");
    expect(targetSeconds(d)).toBeUndefined();
    // Never empty: the revise route refuses an empty text.
    expect(summaryInstruction(d).length).toBeGreaterThan(10);
  });

  it("the summary is asked in the app's language, and its level and target are read from it in each", () => {
    const d = setField(draft(), "text.target", "45", "chose");
    const was = getLocale();
    try {
      for (const { id: lang } of LOCALES) {
        setLocale(lang);
        const said = summaryInstruction(d);
        if (lang !== "en-US") expect(said).not.toContain("Make this a summary");
        const read = Object.fromEntries(readRequest(said, { voices: [] }).map((r) => [r.field, r.value]));
        expect(read, lang).toMatchObject({ "text.level": "summary", "text.target": "45" });
      }
    } finally {
      setLocale(was);
    }
  });

  it("textPhrases: split at a long pause, cut words left out; translations follow the words", () => {
    let d = draft(talkPlan(), { material: ["fala"] });
    const { doc } = textDoc(empty(), d, sources, scripts);
    const phrases = textPhrases(doc);
    // The 2 s silence after "falar" ends the first phrase.
    expect(phrases.map((p) => p.text)).toEqual(["Olá pessoal hoje vamos falar", "de edição é muito fácil"]);
    expect(phrases[1].start).toBeGreaterThan(phrases[0].start);
    // A fix changes the phrase's text: it is translated again.
    d = withTranslation(d, "en-US", phrases, ["Hi folks today let's talk", "editing is very easy"]);
    expect(untranslated(phrases, d.text.translation)).toEqual([]);
    const fixed = textPhrases(doc, new Map([[phrases[1].keys[1], "montagem"]]));
    expect(fixed[1].text).toBe("de montagem é muito fácil");
    expect(untranslated(fixed, d.text.translation).map((p) => p.key)).toEqual([phrases[1].key]);
    // The person's own translation stays, also when the machine translates again; empty gives it back.
    d = fixTranslation(d, phrases[0], "Hello everyone");
    d = withTranslation(d, "en-US", phrases, ["machine again", "machine again"]);
    expect(d.text.translation!.phrases[phrases[0].key]).toMatchObject({ text: "Hello everyone", fixed: true });
    expect(untranslated(fixed, d.text.translation).map((p) => p.key)).toEqual([phrases[1].key]);
    expect(fixTranslation(d, phrases[0], " ").text.translation!.phrases[phrases[0].key]).toBeUndefined();
  });

  it("buildTranslation: only for the captions' language, phrases fully cut left out", () => {
    let d = draft(talkPlan(), { material: ["fala"] });
    const { doc } = textDoc(empty(), d, sources, scripts);
    const phrases = textPhrases(doc);
    d = withTranslation(d, "en-US", phrases, ["Hi folks", "Editing is easy"]);
    expect(buildTranslation(d, phrases, new Set())).toBeUndefined();
    d = setField(d, "captions.language", "es", "chose");
    expect(buildTranslation(d, phrases, new Set())).toBeUndefined();
    d = setField(d, "captions.language", "en-US", "chose");
    expect(buildTranslation(d, phrases, new Set())).toEqual({
      language: "en-US",
      lines: [{ said: "Olá pessoal hoje vamos falar", text: "Hi folks" }, { said: "de edição é muito fácil", text: "Editing is easy" }],
    });
    // A phrase partly cut stays; one fully cut goes.
    expect(buildTranslation(d, phrases, new Set([phrases[0].keys[0]]))!.lines.length).toBe(2);
    expect(buildTranslation(d, phrases, new Set(phrases[0].keys))!.lines.map((l) => l.text)).toEqual(["Editing is easy"]);
  });
});

describe("fields that reach the edit without their screen", () => {
  it("fieldStyle: lines, capitals, position, colours and font from the fields; a hand-placed caption in the same band stays", () => {
    let d = draft();
    d = setField(d, "captions.lines", "one", "asked");
    d = setField(d, "captions.uppercase", "yes", "asked");
    d = setField(d, "captions.position", "top", "asked");
    d = setField(d, "captions.color", "#FFD400", "asked");
    d = setField(d, "captions.highlight", "#FF3B30", "asked");
    d = setField(d, "captions.font", "Montserrat", "asked");
    expect(fieldStyle(d, empty())).toEqual({ lines: "one", uppercase: true, y: Math.round(1920 * 0.22), color: "#FFD400", highlightColor: "#FF3B30", fontFamily: "Montserrat" });
    expect(fieldStyle({ ...d, captions: { ...d.captions, style: { y: 300 } } }, empty()).y).toBeUndefined();
    // The build applies it with captions on, even when the Captions screen was never opened.
    d = setField(d, "captions.on", "yes", "asked");
    const st = prebuild(empty(), d, S).subtitles.style;
    expect(st).toMatchObject({ lines: "one", uppercase: true, color: "#FFD400", highlightColor: "#FF3B30", fontFamily: "Montserrat" });
  });

  it("a kind of cut switched off by its field keeps its cuts; a summary's own cuts stay", () => {
    let d = draft(talkPlan(), { material: ["fala"] });
    d = setField(d, "text.pause", "1", "chose");
    const { doc } = textDoc(empty(), d, sources, scripts);
    expect(draftCuts(d, doc, scripts).some((c) => c.kind === "pausa" && c.enabled)).toBe(true);
    d = setField(d, "text.cut.pauses", "no", "asked");
    expect(kindOn(d, "pausa")).toBe(false);
    expect(draftCuts(d, doc, scripts).some((c) => c.kind === "pausa" && c.enabled)).toBe(false);
    // The switch of the old drafts still wins.
    expect(kindOn({ ...d, text: { ...d.text, kinds: { pausa: true } } }, "pausa")).toBe(true);
    const sum = { ...setField(setField(d, "text.level", "summary", "asked"), "text.cut.offtopic", "no", "asked"), script: { ...script2(), beats: [script2().beats[0]] } };
    expect(draftCuts(sum, doc, scripts).filter((c) => c.id.startsWith("summary:")).every((c) => c.enabled)).toBe(true);
  });
});

describe("Edit the text (11.5): the Text editor with the journey's cuts, and back", () => {
  it("editorBase places the material and applies word fixes, never a cut", () => {
    let d = draft(talkPlan(), { material: ["fala"] });
    const { doc } = textDoc(empty(), d, sources, scripts);
    const hoje = doc.tokens.find((k) => k.text === "hoje")!.key;
    d = { ...d, text: { ...d.text, cut: [doc.tokens.find((k) => k.text === "vamos")!.key], fixes: [[hoje, "agora"]] } };
    const p = editorBase(empty(), d, S);
    expect(played(p)).toEqual(["Olá", "pessoal", "agora", "vamos", "falar", "de", "edição", "é", "muito", "fácil"]);
    // On a project with the material already there, nothing changes.
    const there = placed();
    expect(editorBase(there, draft(), S)).toBe(there);
  });

  it("the proposals: the level's cuts and the hand cuts; after an edit splits the clip the ids stay and the keys follow", () => {
    let d = setField(draft(), "text.pause", "1", "chose");
    const p0 = placed();
    const doc0 = textDoc(p0, d, sources, scripts).doc;
    const key = (doc: typeof doc0, w: string) => doc.tokens.find((k) => k.text === w && !k.cut)!.key;
    d = { ...d, text: { ...d.text, cut: [key(doc0, "pessoal"), key(doc0, "muito"), key(doc0, "fácil")] } };
    const hand = handRanges(d, doc0);
    // One run per stretch of struck words.
    expect(hand.map((r) => r.asset)).toEqual(["fala", "fala"]);
    const before = editorProposals(d, doc0, scripts, hand);
    expect(before.some((c) => c.kind === "pausa" && c.enabled)).toBe(true);
    expect(before.filter((c) => c.id.startsWith("hand:")).flatMap((c) => c.keys).map((k) => doc0.tokens.find((x) => x.key === k)!.text)).toEqual(["pessoal", "muito", "fácil"]);
    // The person deletes "hoje" in the editor: the clip splits, the keys after it change.
    const p1 = deleteTokens(p0, sources, doc0, [key(doc0, "hoje")], scripts);
    const doc1 = buildScript(p1, sources, scripts);
    const after = editorProposals(d, doc1, scripts, hand);
    // The ids stay, but a pause's (the editor's own, by clip).
    const ids = (l: typeof before) => l.map((c) => (c.kind === "pausa" ? "pause" : c.id));
    expect(ids(after)).toEqual(ids(before));
    for (const c of after) for (const k of c.keys) expect(doc1.tokens.some((x) => x.key === k && !x.cut)).toBe(true);
    expect(after.filter((c) => c.id.startsWith("hand:")).flatMap((c) => c.keys).map((k) => doc1.tokens.find((x) => x.key === k)!.text)).toEqual(["pessoal", "muito", "fácil"]);
    expect(after.find((c) => c.keys.includes(key(doc1, "muito")))!.keys).not.toEqual(before.find((c) => c.keys.includes(key(doc0, "muito")))!.keys);
  });

  it("afterTextEditor: no cut of its own, the level by hand, the base of now, the lines in the text's new order", () => {
    let d: JourneyDraft = { ...draft(), script: script2() };
    d = setField(d, "text.level", "standard", "chose");
    const p0 = placed();
    const doc0 = buildScript(p0, sources, scripts);
    d = { ...d, text: { ...d.text, cut: [doc0.tokens.find((k) => k.text === "hoje")!.key], keep: ["x"], fixes: [[doc0.tokens[0].key, "Oi"]] } };
    // The second line's speech ("de … fácil") moved before the first.
    const second = doc0.tokens.filter((k) => ["de", "edição", "é", "muito", "fácil"].includes(k.text)).map((k) => k.key);
    const p1 = moveTokens(p0, sources, doc0, second, doc0.tokens.find((k) => k.text === "Olá")!.key, true);
    const doc1 = buildScript(p1, sources, scripts);
    expect(doc1.tokens.filter((k) => !k.cut && k.kind === "word")[0].text).toBe("de");
    const n = afterTextEditor(d, doc1, contentKey(p1));
    expect(n.text).toMatchObject({ cut: [], keep: [], fixes: [], edited: true });
    expect(value(n, "text.level")).toBe("manual");
    expect(n.fields["text.level"].how).toBe("chose");
    expect(n.baseKey).toBe(contentKey(p1));
    expect(stale(n, p1)).toBe(false);
    expect(n.script!.beats.map((b) => b.id)).toEqual(["b2", "b1"]);
    expect(n.ordered).toBe(true);
    // Nothing moved: the same order, no "ordered".
    const same = afterTextEditor(d, doc0, contentKey(p0));
    expect(same.script!.beats.map((b) => b.id)).toEqual(["b1", "b2"]);
    expect(same.ordered).toBeUndefined();
    // A line whose speech was all removed there goes to the removed lines.
    const p2 = deleteTokens(p0, sources, doc0, doc0.tokens.filter((k) => ["de", "edição", "é", "muito", "fácil"].includes(k.text)).map((k) => k.key), scripts);
    const gone = afterTextEditor(d, buildScript(p2, sources, scripts), contentKey(p2));
    expect(gone.script!.beats.map((b) => b.id)).toEqual(["b1"]);
    expect(gone.removedBeats.map((b) => b.id)).toEqual(["b2"]);
  });
});

describe("the marked range (rangeFrom)", () => {
  const srcs = new Map<string, SourceInfo>([["a1", video()], ["a2", video()], ["a3", video()], ["tit", { ...video(8, false) }]]);
  const p = parseProject({
    format: { fps: 30, width: 1080, height: 1920 },
    assets: [...["a1", "a2", "a3"].map((id) => ({ id, type: "video", path: `${id}.mp4` })), { id: "tit", type: "hyperframes", path: "tit/index.html" }],
    tracks: [{ id: "v1" }, { id: "v2" }],
    clips: [
      { id: "c3", asset: "a3", track: "v1", start: 6, in: 0, out: 2 },
      { id: "c1", asset: "a1", track: "v1", start: 0, in: 0, out: 2 },
      { id: "c2", asset: "a2", track: "v1", start: 2, in: 0, out: 2 },
      { id: "t1", asset: "tit", track: "v2", start: 0, in: 0, out: 8 },
    ],
  });

  it("J1: nothing marked, nothing to work on", () => {
    for (const m of [{}, null, { in: "x" }]) expect(markedStretch(p, srcs, m)).toBeNull();
  });
  it("J2, J3: the range, and the files it crosses in the timeline's order", () => {
    expect(markedStretch(p, srcs, { in: 1, out: 3 })).toEqual({ range: { start: 1, end: 3 }, material: ["a1", "a2"] });
    expect(markedStretch(p, srcs, { in: 3 })).toEqual({ range: { start: 3, end: 8 }, material: ["a2", "a3"] });
  });
  it("J4, J5: a title alone is nothing to edit; touching is not crossing", () => {
    expect(markedStretch(p, srcs, { in: 4.5, out: 5.5 })).toBeNull();
    expect(markedStretch(p, srcs, { in: 2, out: 4 })?.material).toEqual(["a2"]);
  });
  it("J6: the draft says where its range came from, only with a range", () => {
    const range = { start: 1, end: 3 };
    expect(newDraft("p.chris", { scope: "stretch", range, rangeFrom: "marks" }).request).toMatchObject({ range, rangeFrom: "marks" });
    expect(newDraft("p.chris", { scope: "stretch", range }).request.rangeFrom).toBeUndefined();
    expect(newDraft("p.chris", { scope: "stretch", rangeFrom: "marks" }).request.rangeFrom).toBeUndefined();
  });
  it("J7: a range that starts inside a clip: only the words inside it are in the text", () => {
    const d = draft(talkPlan({ scope: "stretch" }), { scope: "stretch", range: { start: 1.2, end: 2.45 }, rangeFrom: "marks", material: ["fala"] });
    const { doc } = textDoc(placed(), d, sources, scripts);
    // Words every 0.5 s from 0.5 s: "hoje" (1.5–1.9) and "vamos" (2.0–2.4) are whole inside.
    expect(doc.tokens.filter((x) => x.kind === "word").map((x) => x.text)).toEqual(["hoje", "vamos"]);
  });
});
