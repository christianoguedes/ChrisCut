/**
 * The chips of Edit with AI's Request screen (src/core/journey-chips.ts) and the list of requests
 * behind them (`learning.asks`): what is born when an edit is exported, what joins, what becomes
 * usual, what leaves; which chips a text, a picked edit and a click turn on; what the plan gets.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allOff, chipLabel, chipsRequest, chipStates, chipValueLabel, editChips, MAX_START_CHIPS, parseLength, readAsks, setUsual, startChips, usualLine, usualOn, type ChipChoice, type StartChip } from "../src/core/journey-chips.js";
import { journeyPlanBlock, resolvePlan, type JourneyContext } from "../src/core/journey.js";
import { addChip, dropEdit, forgetAsk, forgetNote, learningDefault, parseLearning, recordAsks, sameAsk, setObs, styleKey, type FoundAsk, type Learning } from "../src/core/learning.js";
import type { EditKind } from "../src/core/edit-digest.js";
import { getLocale, setLocale } from "../src/i18n/index.js";

const NOW = Date.UTC(2026, 11, 22);
const DAY = 86_400_000;
const logo: FoundAsk = { label: "Logo no canto", meaning: "Coloque a logo no canto superior direito o vídeo todo", type: "logo", file: "C:\\marca\\logo.png" };
const qr: FoundAsk = { label: "QR code no final", meaning: "Mostre um QR code nos 3 segundos finais", type: "code" };

/** One exported edit, as the digest records it. */
function edit(l: Learning, n: number, kind: EditKind, fields: Record<string, string>, asks: FoundAsk[] = [], marked: string[] = []): string {
  const id = `e${String(n).padStart(8, "0")}`;
  const at = NOW - (100 - n) * DAY;
  l.edits.unshift({ id, file: `/p/${n}.chris`, title: `Vídeo ${n}`, kind, rendered: at, renders: 1, aspect: "4:5", duration: 45, line: "", reuse: {} });
  setObs(l, id, kind, Object.entries(fields).map(([field, value]) => ({ field, value, how: "result" as const })), at);
  recordAsks(l, { id, kind, title: `Vídeo ${n}`, at }, asks, marked);
  return id;
}
const TALK = { "text.on": "yes", "text.level": "summary", "text.target": "45", "framing.on": "yes", "framing.framing": "tight", "captions.on": "yes", "captions.lines": "two", "music.on": "yes", "music.mood": "calm" };
/** Three talking videos with everything, the logo in all of them, a QR code in the last. */
function history(): Learning {
  const l = learningDefault();
  edit(l, 1, "talk", TALK, [logo]);
  edit(l, 2, "talk", TALK, [{ ...logo, label: "Coloque a logo" }]);
  edit(l, 3, "talk", { ...TALK, "animations.on": "yes", "animations.lowerThird": "yes" }, [logo, qr]);
  return l;
}
const start = (l: Learning, kind: EditKind = "talk") => startChips(l, kind, { now: NOW });
const byId = <T extends { id: string }>(list: T[], id: string) => list.find((c) => c.id === id)!;
const states = (chips: StartChip[], text = "", choice: ChipChoice = {}, o: { kind?: EditKind; example?: Record<string, string> } = {}) => chipStates({ kind: o.kind ?? "talk", chips, text, choice, example: o.example });
const onIds = (list: { id: string; on: boolean; label?: string }[]) => list.filter((c) => c.on).map((c) => c.label ?? c.id.slice(4));

let was: ReturnType<typeof getLocale>;
beforeAll(() => {
  was = getLocale();
  setLocale("pt-BR");
});
afterAll(() => setLocale(was));

describe("the requests behind the chips", () => {
  it("joins the ways of asking for one thing and keeps different things apart", () => {
    expect(sameAsk("Logo no canto", "põe a logo")).toBe(true);
    expect(sameAsk("Coloque o logo no canto", "Logo no canto superior")).toBe(true);
    expect(sameAsk("logo no fim", "vinheta no fim")).toBe(false);
    expect(sameAsk("QR code no final", "Logo no canto")).toBe(false);
    expect(sameAsk("角落放标志", "标志")).toBe(true);
  });

  it("one use per edit, however many times it was asked or rendered; the last file stays", () => {
    const l = history();
    expect(l.asks.map((a) => [a.label, a.uses.length])).toEqual([["Logo no canto", 3], ["QR code no final", 1]]);
    recordAsks(l, { id: "e00000003", kind: "talk", title: "Vídeo 3", at: NOW }, [{ ...logo, file: "/novo/logo2.png" }, logo]);
    expect(l.asks[0].uses).toHaveLength(3);
    expect(l.asks[0].file).toBe("C:\\marca\\logo.png");
    expect(parseLearning(JSON.parse(JSON.stringify(l))).asks).toEqual(l.asks);
  });

  it("a chip that was on when the edit was built counts, whatever the record's writer found", () => {
    const l = history();
    const id = l.asks[1].id;
    edit(l, 4, "talk", TALK, [], [id]);
    expect(l.asks.find((a) => a.id === id)!.uses).toHaveLength(2);
    // An option the assistant saved becomes a request of its own once used.
    const c = addChip(l, { label: "Barra de progresso", meaning: "Uma barra de progresso fina embaixo", scope: "global", project: "", by: "assistant" });
    edit(l, 5, "talk", TALK, [], [c.id]);
    expect(l.asks.at(-1)).toMatchObject({ label: "Barra de progresso", meaning: "Uma barra de progresso fina embaixo" });
  });

  it("taken off the list it stays out until it is asked for twice more; its edits gone, it goes", () => {
    const l = history();
    expect(forgetAsk(l, l.asks[0].id, NOW)).toBe("Logo no canto");
    edit(l, 4, "talk", TALK, [logo]);
    expect(l.asks.map((a) => a.label)).toEqual(["QR code no final"]);
    edit(l, 5, "talk", TALK, [logo]);
    expect(l.asks.map((a) => a.label)).toContain("Logo no canto");
    dropEdit(l, "e00000003");
    expect(l.asks.map((a) => a.label)).toEqual(["Logo no canto"]);
  });
});

describe("which chips show", () => {
  it("nobody's first video: only the basics, none usual", () => {
    const l = learningDefault();
    expect(start(l).map((c) => c.id)).toEqual(["set:text", "set:framing", "set:captions", "set:music"]);
    expect(start(l, "footage").map((c) => c.id)).toEqual(["set:length", "set:framing", "set:music"]);
    expect(start(l).some((c) => c.usual)).toBe(false);
    expect(states(start(l)).some((c) => c.on)).toBe(false);
  });

  it("from three videos on a thing is usual, with its value; what was used once is there, off", () => {
    const chips = start(history());
    expect(chips.filter((c) => c.usual).map((c) => c.label ?? c.id)).toEqual(["set:text", "set:framing", "set:captions", "set:music", "Logo no canto"]);
    expect(byId(chips, "set:text").value).toBe("45");
    expect(byId(chips, "set:framing").value).toBe("tight");
    const l = byId(chips, chips.find((c) => c.label === "Logo no canto")!.id);
    expect(l).toMatchObject({ value: "own", file: "logo.png", uses: 3, last: "Vídeo 3", usual: true });
    expect(chips.find((c) => c.label === "QR code no final")).toMatchObject({ uses: 1 });
    expect(chips.find((c) => c.label === "QR code no final")!.usual).toBeUndefined();
    expect(byId(chips, "set:name").uses).toBe(1);
    expect(usualLine(states(chips))).toBe("Resumo 45 s · Enquadramento fechado · Legendas 2 linhas · Música calma · Logo no canto");
  });

  it("each kind of video has its own; two videos are not a habit; a file that is gone is not offered", () => {
    const l = history();
    expect(start(l, "footage").some((c) => c.usual || c.label)).toBe(false);
    dropEdit(l, "e00000001");
    expect(start(l).some((c) => c.usual)).toBe(false);
    expect(startChips(l, "talk", { now: NOW, fileExists: () => false }).find((c) => c.label === "Logo no canto")!.value).toBeUndefined();
  });

  it("what is not used any more leaves by itself, first from the usual, then from the list", () => {
    const l = history();
    for (let n = 4; n <= 7; n++) edit(l, n, "talk", { "captions.on": "yes" });
    let c = start(l).find((x) => x.label === "Logo no canto")!;
    expect(c.usual).toBeUndefined();
    for (let n = 8; n <= 13; n++) edit(l, n, "talk", { "captions.on": "yes" });
    expect(start(l).find((x) => x.label === "Logo no canto")).toBeUndefined();
    c = byId(start(l), "set:captions");
    expect(c.usual).toBe(true);
  });

  it("the list stays short, and a setting taken off is not usual again", () => {
    const l = history();
    for (let i = 0; i < 20; i++) edit(l, 10 + i, "talk", TALK, [{ label: `Coisa${i} nova${i}`, meaning: "x".repeat(12), type: "other" }]);
    expect(start(l).length).toBeLessThanOrEqual(MAX_START_CHIPS);
    forgetNote(l, { what: "style", key: styleKey("talk", "music.on", "yes"), at: NOW });
    expect(byId(start(l), "set:music").usual).toBeUndefined();
  });
});

describe("what the text asks for", () => {
  const labels = (s: string) => readAsks(s).add.map((a) => a.label);
  it("any request is a chip; what the editor's settings say is not one of these", () => {
    expect(readAsks("Resumo de 45 s com legendas, a minha logo no canto e um QR code no final").add).toEqual([
      { label: "Logo no canto", type: "logo" },
      { label: "QR code no final", type: "code" },
    ]);
    expect(labels("Edite esse vídeo com música calma e coloque um mapa da cidade")).toEqual(["Mapa da cidade"]);
    expect(labels("A summary with captions and add my logo")).toEqual(["Logo"]);
    expect(labels("加字幕和片尾")).toEqual(["片尾"]);
  });
  it("prose makes none", () => {
    for (const s of ["Um Reels da entrevista e do João", "quero um vídeo curto", "corta as partes ruins e deixa mais dinâmico", "No final fale do preço", ""]) expect(labels(s)).toEqual([]);
  });
  it("reads what is not wanted, and \"no canto\" denies nothing", () => {
    expect(readAsks("igual ao último, sem a logo")).toEqual({ add: [], not: ["logo"] });
    expect(readAsks("legendas e logo no canto").not).toEqual([]);
  });
  it("lengths as they are typed", () => {
    expect(["45", "45 s", "1:30", "1m30", "2 min", "x", "1", ""].map(parseLength)).toEqual([45, 45, 90, 90, 120, null, null, null]);
  });
});

describe("which chips are on", () => {
  const chips = () => start(history());

  it("opens with the usual; a request that names things leaves only those, and says what is usual", () => {
    const mine = chips();
    const open = states(mine);
    expect(usualOn(open)).toBe(true);
    expect(onIds(open)).toEqual(["text", "framing", "captions", "music", "Logo no canto"]);
    const typed = states(mine, "Resumo de 60 s com legendas e QR code no final");
    expect(onIds(typed)).toEqual(["text", "captions", "QR code no final"]);
    expect(byId(typed, "set:text").value).toBe("60");
    expect(usualLine(typed)).toBe(usualLine(open));
    expect(byId(typed, "set:music")).toMatchObject({ on: false, usual: true });
    expect(typed.map((c) => c.id)).toEqual(open.map((c) => c.id));
    expect(usualOn(typed)).toBe(false);
  });

  it("the logo alone does not send the usual away; a request that names nothing neither", () => {
    expect(onIds(states(chips(), "Edite esse vídeo e coloque uma barra de progresso"))).toEqual(["text", "framing", "captions", "music", "Logo no canto", "Barra de progresso"]);
    expect(usualOn(states(chips(), "Edite esse vídeo"))).toBe(true);
    expect(onIds(states(chips(), "do jeito de sempre, sem música"))).toEqual(["text", "framing", "captions", "Logo no canto"]);
  });

  it("\"summary\" without a length is not the usual 45 s", () => {
    const s = byId(states(chips(), "faça um resumo"), "set:text");
    expect(s).toMatchObject({ on: true, value: "summary" });
    expect([chipLabel(s), chipValueLabel(s, s.value)]).toEqual(["Resumo", ""]);
    expect(chipLabel({ id: "set:text", value: "clean" })).toBe("Limpar a fala");
  });

  it("a click wins over the text; the usual switch and \"turn all off\" do what they say", () => {
    const c = chips();
    const text = "com legendas";
    expect(byId(states(c, text, { marks: { "set:captions": { on: false } } }), "set:captions").on).toBe(false);
    let choice = setUsual(states(c, text), {}, true);
    expect(usualOn(states(c, text, choice))).toBe(true);
    choice = setUsual(states(c, text, choice), choice, false);
    expect(onIds(states(c, text, choice))).toEqual(["captions"]);
    choice = allOff(states(c, text, choice), choice);
    expect(onIds(states(c, text, choice))).toEqual([]);
    // Even the ones the text names and a click had set.
    const both = setUsual(states(c, text), {}, true);
    expect(onIds(states(c, text, allOff(states(c, text, both), both)))).toEqual([]);
    // Written afterwards, it is on: turning all off is not a ban.
    expect(onIds(states(c, "com legendas e música", choice))).toEqual(["music"]);
    // Every usual one named in the text: the switch still turns them off.
    const all = "resumo de 45 s, enquadramento, legendas, música e logo";
    choice = setUsual(states(c, all), {}, false);
    expect(onIds(states(c, all, choice))).toEqual([]);
  });

  it("an edit picked as a model turns on what it had, with its values", () => {
    const l = history();
    edit(l, 4, "talk", { "captions.on": "yes", "captions.lines": "word", "voice.improve": "yes" }, [qr]);
    const model = editChips(l, "e00000004");
    expect(model).toEqual({ "set:captions": "word", "set:voice": "", [`ask:${l.asks[1].id}`]: "" });
    const s = states(start(l), "", {}, { example: model });
    expect(onIds(s)).toEqual(["captions", "QR code no final", "voice"].sort((a, b) => onIds(s).indexOf(a) - onIds(s).indexOf(b)));
    expect(byId(s, "set:captions").value).toBe("word");
  });

  it("\"Other…\" adds one, or turns on the one that is there", () => {
    const s = states(chips(), "", { usual: false, added: ["Logo", "Mapa da cidade"] });
    expect(onIds(s)).toEqual(["Logo no canto", "Mapa da cidade"]);
    expect(s.at(-1)).toMatchObject({ fresh: true, said: false });
  });
});

describe("what the plan gets", () => {
  const ctx = (o: Partial<JourneyContext>): JourneyContext => ({
    now: NOW, lang: "pt-BR", scope: "video", newVideo: false, request: "", chosen: {},
    material: [{ id: "v", type: "video", name: "v", seconds: 100, width: 1920, height: 1080, speech: "yes", transcript: true }],
    frame: { aspect: "9:16", width: 1080, height: 1920 }, facts: null, reuse: null, example: null, memories: [],
    learning: { edits: [], obs: [], runs: [], forgotten: [] },
    ready: { assistant: false, reframeModel: true, elevenLabs: "none", voices: [], ownMusic: false, catalog: true },
    ...o,
  });

  it("the marks as fields, requests by id, and nothing that was not marked", () => {
    const l = history();
    const c = start(l);
    const choice: ChipChoice = { marks: { "set:music": { on: false }, "set:captions": { value: "one" } }, added: ["Mapa da cidade"] };
    const b = chipsRequest(states(c, "", choice), choice);
    expect(b.chosen).toEqual({ "text.on": "yes", "text.level": "summary", "text.target": "45", duration: "31-60", "framing.on": "yes", "framing.framing": "tight", "captions.on": "yes", "captions.lines": "one", "music.on": "no" });
    expect(b.asks).toEqual([{ id: l.asks[0].id, file: "own" }, { label: "Mapa da cidade" }]);
    expect(b.only).toBe(true);
    const plan = resolvePlan(ctx({ chosen: b.chosen, only: true, asks: [{ label: "Mapa da cidade", meaning: "Mapa da cidade" }] }), null);
    expect(plan.steps.filter((s) => s.on).map((s) => s.id)).toEqual(["text", "framing", "captions"]);
    expect(plan.fields["text.target"].value).toBe("45");
    expect(plan.asks).toHaveLength(1);
  });

  it("what only the text says is left to the text: nothing is sent twice", () => {
    const text = "Edite com legendas";
    expect(chipsRequest(states(start(learningDefault()), text), {})).toEqual({ chosen: {}, asks: [], not: [], only: false });
  });

  it("only what is marked: the kind's own standards add nothing", () => {
    expect(resolvePlan(ctx({}), null).steps.some((s) => s.on)).toBe(true);
    expect(resolvePlan(ctx({ only: true }), null).steps.some((s) => s.on)).toBe(false);
  });

  it("a length on footage without speech is a length, not a text step that cannot be done", () => {
    const material = [{ id: "v", type: "video" as const, name: "v", seconds: 100, width: 1920, height: 1080, speech: "no" as const, transcript: false }];
    const plan = resolvePlan(ctx({ material, chosen: { "text.target": "30", duration: "≤30" }, only: true }), null);
    expect(plan.cannot).toEqual([]);
    expect(plan.fields["text.target"].value).toBe("30");
  });

  it("the build is told every request, with its file, and what was turned off", () => {
    const plan = resolvePlan(ctx({ asks: [{ id: "a111111", label: "Logo no canto", meaning: "Logo no canto superior direito", file: { path: "/marca/logo.png", name: "logo.png" } }, { label: "Vinheta", meaning: "Vinheta", file: { asset: "vin", name: "v.mp4" } }], not: ["QR code"] }), null);
    const b = journeyPlanBlock(plan, { fields: [], steps: [], script: plan.script });
    expect(b).toContain("- Logo no canto: Logo no canto superior direito · file: /marca/logo.png (add it with import_media)");
    expect(b).toContain("- Vinheta · file: [vin] v.mp4");
    expect(b).toContain("not wanted: QR code");
  });
});
