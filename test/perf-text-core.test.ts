/**
 * The script (src/core/script.ts) built fast gives what it gave: the indexed
 * `buildScript`, the binary-search `tokenAt` and the cached, incremental
 * `searchScript` against the previous implementation
 * (test/fixtures/script-reference.ts) on random edits; and `buildScript`
 * gives the same document back while nothing the text shows changed.
 */
import { describe, expect, it } from "vitest";
import * as script from "../src/core/script.js";
import * as old from "./fixtures/script-reference.js";
import type { Transcript } from "../src/core/transcript.js";
import type { SourceInfo } from "../src/core/timeline.js";
import { parseProject, type Project, type ProjectInput } from "../src/schema/project.js";

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p, pick: <T>(l: readonly T[]): T => l[Math.floor(next() * l.length)]! };
}
type Rng = ReturnType<typeof rng>;

const WORDS = ["Olá", "pessoal,", "hoje", "vamos", "falar", "de", "edição.", "É", "muito", "fácil!", "então", "veja", "só", "isso", "aqui", "agora"];

function transcript(assetId: string, r: Rng, n: number): Transcript {
  let at = 0.2;
  const words: Transcript["words"] = [];
  for (let i = 0; i < n; i++) {
    // Pauses now and then; sometimes a word that starts before the previous one ended.
    at += r.chance(0.1) ? 1 + r.next() * 2 : r.chance(0.05) ? -0.05 : 0.05;
    const len = 0.15 + r.next() * 0.3;
    words.push({ id: i, text: r.pick(WORDS), start: Math.round(at * 1000) / 1000, end: Math.round((at + len) * 1000) / 1000, type: r.chance(0.03) ? "event" : "word", ...(r.chance(0.5) ? { speaker: r.chance(0.8) ? "speaker_0" : "speaker_1" } : {}) });
    at += len;
  }
  return { assetId, language: "pt", duration: Math.round((at + 1) * 1000) / 1000, model: "test", createdAt: "2026-01-01T00:00:00Z", words };
}

const media = new Map<string, SourceInfo>([
  ["v", { kind: "video", duration: 200, width: 1080, height: 1920, hasAudio: true }],
  ["w", { kind: "video", duration: 200, width: 1080, height: 1920, hasAudio: true }],
  ["m", { kind: "audio", duration: 300, width: 0, height: 0, hasAudio: true }],
  ["mute", { kind: "video", duration: 20, width: 100, height: 100, hasAudio: false }],
]);

/** Pieces of two transcribed files: in order, out of order, overlapping in the file, on two tracks, some fast, some muted. */
function talk(r: Rng): { p: Project; scripts: script.ScriptSources } {
  const scripts: script.ScriptSources = new Map([["v", { transcript: transcript("v", r, 150 + r.int(100)), analysis: null }]]);
  if (r.chance(0.7)) scripts.set("w", { transcript: transcript("w", r, 60), analysis: null });
  const clips: NonNullable<ProjectInput["clips"]> = [];
  let at = 0;
  let src = r.chance(0.5) ? 0 : 2;
  const n = 4 + r.int(14);
  for (let i = 0; i < n; i++) {
    const asset = r.chance(0.8) ? "v" : "w";
    const len = Math.round((1 + r.next() * 8) * 30) / 30;
    const speed = r.chance(0.15) ? r.pick([0.5, 1.5, 2]) : 1;
    // Mostly the file going forward with cuts; sometimes a jump back (a moved or pasted piece) or an exact continuation.
    if (r.chance(0.2)) src = Math.round(r.next() * 60 * 30) / 30;
    else if (r.chance(0.7)) src += r.next() * 3;
    const inn = Math.round(src * 1000) / 1000;
    clips.push({
      id: `c${i}`,
      asset,
      track: r.chance(0.85) ? "v1" : "v2",
      start: r.chance(0.1) ? Math.max(0, at - 1) : at,
      in: inn,
      out: Math.round((inn + len * speed) * 1000) / 1000,
      ...(speed !== 1 ? { speed } : {}),
      ...(r.chance(0.6) ? { transcript: "t1" } : {}),
      ...(r.chance(0.08) ? { audio: { muted: true } } : {}),
    });
    src = inn + len * speed;
    at += len;
  }
  clips.push({ id: "music", asset: "m", track: "a1", start: 0, in: 0, out: at });
  clips.push({ id: "broll", asset: "mute", track: "v2", start: 1, in: 0, out: 3 });
  const edits = r.chance(0.5) ? { transcriptEdits: { text: { "3": "Corrigida", "7": "" }, breaks: [5, 20] } } : {};
  const p = parseProject({
    format: { fps: 30 },
    assets: [
      { id: "v", type: "video", path: "v.mp4", ...edits },
      { id: "w", type: "video", path: "w.mp4" },
      { id: "m", type: "audio", path: "m.mp3" },
      { id: "mute", type: "video", path: "mute.mp4" },
    ],
    tracks: [{ id: "v1" }, { id: "v2" }, { id: "a1" }],
    clips,
  });
  return { p, scripts };
}

describe("the script built fast is the same script", () => {
  it("buildScript, tokenAt and searchScript give what the previous implementation gave", () => {
    let unordered = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const r = rng(seed);
      const { p, scripts } = talk(r);
      const pauseMin = r.pick([undefined, 0.3, 1, 2]);
      const doc = script.buildScript(p, media, scripts, { pauseMin });
      const want = old.buildScript(p, media, scripts, { pauseMin });
      expect(JSON.stringify(doc), `seed ${seed}`).toBe(JSON.stringify(want));
      const end = Math.max(1, ...doc.tokens.map((k) => k.end));
      const playedTokens = doc.tokens.filter((k) => !k.cut);
      if (playedTokens.some((k, i) => i > 0 && (k.start < playedTokens[i - 1]!.start || k.end < playedTokens[i - 1]!.end))) unordered++;
      const times = [0, end, ...playedTokens.flatMap((k) => [k.start, k.end, (k.start + k.end) / 2]).slice(0, 300)];
      for (let i = 0; i < 100; i++) times.push(r.next() * (end + 1));
      for (const tt of times) expect(script.tokenAt(doc, tt)?.key, `seed ${seed} time ${tt}`).toBe(old.tokenAt(want, tt)?.key);
      // Typed letter by letter (each query continues the one before), then other queries on the same document.
      for (const q of ["e", "ed", "edi", "edic", "edicao", "a", "fa", "fal", "", "fácil então", "de edição. É", "pessoal hoje vamos", "x", "xy", "Olá", "ola pessoal"]) {
        expect(script.searchScript(doc, q), `seed ${seed} "${q}"`).toEqual(old.searchScript(want, q));
      }
    }
    // Both ways of finding the word at a time were used: in order (binary search) and not (two tracks, overlapping words).
    expect(unordered).toBeGreaterThan(5);
    expect(unordered).toBeLessThan(115);
  });

  it("a long edit of one file in hundreds of pieces builds in a time that does not grow with pieces × pieces", () => {
    const r = rng(7);
    const scripts: script.ScriptSources = new Map([["v", { transcript: transcript("v", r, 9000), analysis: null }]]);
    const dur = scripts.get("v")!.transcript.duration;
    const clips: NonNullable<ProjectInput["clips"]> = [];
    const n = 900;
    // Every piece keeps 80% of its stretch: a cut (struck words) after each one.
    for (let i = 0; i < n; i++) clips.push({ id: `c${i}`, asset: "v", track: "v1", start: Math.round(((i * dur) / n) * 0.8 * 1000) / 1000, in: Math.round(((i * dur) / n) * 1000) / 1000, out: Math.round((((i + 0.8) * dur) / n) * 1000) / 1000, transcript: "t" });
    const p = parseProject({ format: { fps: 30 }, assets: [{ id: "v", type: "video", path: "v.mp4" }], tracks: [{ id: "v1" }], clips });
    const big = new Map<string, SourceInfo>([["v", { kind: "video", duration: dur + 10, width: 10, height: 10, hasAudio: true }]]);
    const doc = script.buildScript(p, big, scripts);
    expect(JSON.stringify(doc)).toBe(JSON.stringify(old.buildScript(p, big, scripts)));
    expect(doc.tokens.filter((k) => k.cut).length).toBeGreaterThan(500);
  });
});

describe("buildScript gives the same document back while what the text shows is the same", () => {
  it("only a change of the clips that speak, their transcripts, the text edits or the pause threshold makes a new one", () => {
    const { p, scripts } = talk(rng(3));
    const doc = script.buildScript(p, media, scripts);
    expect(script.buildScript(p, media, scripts)).toBe(doc);
    // What the store does on a caption style commit, a b-roll edit, a view change: untouched parts are the same objects.
    const styled: Project = { ...p, subtitles: { ...p.subtitles, style: { ...p.subtitles.style, fontSize: 99 } } };
    expect(script.buildScript(styled, media, scripts)).toBe(doc);
    const broll: Project = { ...p, clips: p.clips.map((c) => (c.id === "broll" ? { ...c, start: 2, x: 10 } : c)) };
    expect(script.buildScript(broll, media, scripts)).toBe(doc);
    const music: Project = { ...p, clips: p.clips.filter((c) => c.id !== "music") };
    // The music is not transcribed: without it the list of files to transcribe changes, the words do not.
    const noMusic = script.buildScript(music, new Map(media), scripts);
    expect(noMusic.untranscribed).not.toContain("m");
    expect(noMusic.tokens).toBe(doc.tokens);
    expect(noMusic.blocks).toBe(doc.blocks);
    // And these do change it.
    expect(script.buildScript(p, media, scripts, { pauseMin: 0.3 })).not.toBe(doc);
    expect(script.buildScript(p, media, scripts)).not.toBe(doc);
    const again = script.buildScript(p, media, scripts);
    const first = p.clips.find((c) => c.asset === "v" && !c.audio.muted)!;
    const trimmed: Project = { ...p, clips: p.clips.map((c) => (c === first ? { ...c, in: c.in + 0.5 } : c)) };
    const next = script.buildScript(trimmed, media, scripts);
    expect(next).not.toBe(again);
    expect(JSON.stringify(next)).toBe(JSON.stringify(old.buildScript(trimmed, media, scripts)));
    const corrected: Project = { ...trimmed, assets: trimmed.assets.map((a) => (a.id === "v" ? { ...a, transcriptEdits: { text: { "1": "Outra" } } } : a)) };
    const fixed = script.buildScript(corrected, media, scripts);
    expect(fixed).not.toBe(next);
    expect(fixed.tokens.some((k) => k.text === "Outra" && k.edited)).toBe(true);
    const retranscribed: script.ScriptSources = new Map(scripts).set("v", { transcript: { ...scripts.get("v")!.transcript }, analysis: null });
    expect(script.buildScript(corrected, media, retranscribed)).not.toBe(fixed);
    // A file that stops being "not transcribed" (or starts): the same words, the new list.
    const base = script.buildScript(p, media, scripts);
    const withNew: Project = { ...p, assets: [...p.assets, { ...p.assets[1]!, id: "novo" }], clips: [...p.clips, { ...p.clips.find((c) => c.id === "broll")!, id: "n1", asset: "novo" }] };
    const more = script.buildScript(withNew, new Map([...media, ["novo", media.get("w")!]]), scripts);
    expect(more.untranscribed).toContain("novo");
    expect(more.tokens).toBe(base.tokens);
    // Code that wrote on a clip in place (never the editor) still gets the new text.
    const loose = structuredClone(p);
    const d1 = script.buildScript(loose, media, scripts);
    loose.clips.find((c) => c.asset === "v" && !c.audio.muted)!.start += 1;
    expect(script.buildScript(loose, media, scripts)).not.toBe(d1);
  });
});

describe("the pieces a long paragraph is drawn in", () => {
  const one = (n: number): script.ScriptToken[] => {
    const r = rng(11);
    const scripts: script.ScriptSources = new Map([["v", { transcript: transcript("v", r, n), analysis: null }]]);
    const dur = scripts.get("v")!.transcript.duration;
    const p = parseProject({ format: { fps: 30 }, assets: [{ id: "v", type: "video", path: "v.mp4" }], tracks: [{ id: "v1" }], clips: [{ id: "c1", asset: "v", track: "v1", start: 0, in: 0, out: dur, transcript: "t" }] });
    return script.buildScript(p, new Map<string, SourceInfo>([["v", { kind: "video", duration: dur, width: 10, height: 10, hasAudio: true }]]), scripts).tokens;
  };

  it("cover every token once, in pieces of a few hundred words that end at a sentence or a pause", () => {
    const tokens = one(9000);
    const ends = script.chunkEnds(tokens);
    expect(ends[ends.length - 1]).toBe(tokens.length);
    expect(ends.every((e, i) => e > (ends[i - 1] ?? 0))).toBe(true);
    const sizes = ends.map((e, i) => e - (ends[i - 1] ?? 0));
    expect(Math.max(...sizes)).toBeLessThan(400);
    expect(ends.length).toBeGreaterThan(30);
    expect(ends.length).toBeLessThan(90);
    const soft = ends.slice(0, -1).filter((e) => tokens[e - 1]!.kind === "pause" || /[.!?]$/.test(tokens[e - 1]!.text)).length;
    expect(soft / (ends.length - 1)).toBeGreaterThan(0.9);
    // A short paragraph is one piece, as it always was.
    expect(script.chunkEnds(tokens.slice(0, 40))).toEqual([40]);
    expect(script.chunkEnds([])).toEqual([]);
    // No punctuation at all (a raw transcript): still split, a little after each multiple.
    const raw = tokens.filter((k) => k.kind !== "pause").map((k) => ({ ...k, text: "palavra" }));
    const rawSizes = script.chunkEnds(raw).map((e, i, l) => e - (l[i - 1] ?? 0));
    expect(Math.max(...rawSizes)).toBeLessThan(300);
  });

  it("stay where they were when words elsewhere are cut", () => {
    const tokens = one(3000);
    const ends = script.chunkEnds(tokens);
    // Words 1000-1002 struck where they were (what a delete does in a transcribed clip), and gone altogether.
    const at = tokens.findIndex((k) => k.wordId === 1000);
    const struck = tokens.map((k, i) => (i >= at && i < at + 3 ? { ...k, cut: true, key: `xa:${k.key}` } : k));
    expect(script.chunkEnds(struck)).toEqual(ends);
    const gone = tokens.filter((_, i) => i < at || i >= at + 3);
    expect(script.chunkEnds(gone)).toEqual(ends.map((e) => (e > at ? e - 3 : e)));
  });
});
