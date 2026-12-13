/**
 * Edits cost in proportion to what they change: every edit function of
 * src/core/edit.ts returns a project that shares what it did not touch with
 * its input (the same clip, caption, track objects), never copies the whole
 * project and never writes on its input.
 *
 * The oracle is the previous, clone-everything implementation
 * (test/fixtures/edit-reference.ts): each edit runs through both, on random
 * projects, and must give the same project back.
 */
import { isDeepStrictEqual } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as edit from "../src/core/edit.js";
import * as ref from "./fixtures/edit-reference.js";
import * as script from "../src/core/script.js";
import * as oldScript from "./fixtures/script-reference.js";
import type { Transcript } from "../src/core/transcript.js";
import type { SourceInfo } from "../src/core/timeline.js";
import { KEYFRAME_PROPS, parseProject, type Clip, type KeyProp, type Project, type ProjectInput } from "../src/schema/project.js";

type Edit = typeof edit;
/** The oracle has the same functions (those that existed before). */
const old = ref as unknown as Edit;

// ---------------------------------------------------------------- helpers

/** Any write on the value (or anything inside it) throws from now on: test files are strict mode. */
function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

/** Small seeded generator (mulberry32): the same projects and edits on every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
    chance: (p: number) => next() < p,
    /** A time on a frame, or (sometimes) anywhere. */
    time: (max: number, fps = 30) => (next() < 0.8 ? Math.round(next() * max * fps) / fps : Math.round(next() * max * 1000) / 1000),
  };
}
type Rng = ReturnType<typeof rng>;

const sources = new Map<string, SourceInfo>([
  ["v", { kind: "video", duration: 60, width: 1080, height: 1920, hasAudio: true }],
  ["w", { kind: "video", duration: 30, width: 1920, height: 1080, hasAudio: true }],
  ["a", { kind: "audio", duration: 120, width: 0, height: 0, hasAudio: true }],
  ["img", { kind: "image", duration: 0, width: 400, height: 160, hasAudio: false }],
  // "lost" has no media info: a clip of it without out/duration has no known length.
]);

const PROPS = KEYFRAME_PROPS as readonly KeyProp[];
const EASES = ["linear", "ease", "easeIn", "easeOut", "hold"] as const;

/** A project with a bit of everything the edits look at. */
function randomProject(r: Rng, o: { clips?: number; lost?: boolean } = {}): Project {
  const fps = r.pick([30, 30, 25, 24]);
  const tracks = ["a1", "v1", "v2", "v3"];
  const clips: NonNullable<ProjectInput["clips"]> = [];
  const items: NonNullable<NonNullable<ProjectInput["subtitles"]>["items"]> = [];
  const n = o.clips ?? 6 + r.int(8);
  let tt = 0;
  for (let i = 0; i < n; i++) {
    const asset = r.pick(["v", "v", "v", "w", "a", "img"]);
    const track = asset === "a" ? "a1" : r.pick(["v1", "v1", "v2", "v3"]);
    const len = 1 + r.int(5 * fps) / fps;
    const inn = asset === "img" ? 0 : r.int(20 * fps) / fps;
    // Back to back on v1 most of the time (cuts with neighbours), free elsewhere.
    const start = track === "v1" && r.chance(0.8) ? tt : r.time(40, fps);
    if (track === "v1") tt = start + len;
    const c: (typeof clips)[number] = { id: `c${i}`, asset, track, start, in: inn };
    if (asset === "img" || r.chance(0.2)) c.duration = len;
    else c.out = inn + len;
    if (asset !== "img" && r.chance(0.25)) c.speed = r.pick([0.5, 2, 1.25]);
    if (r.chance(0.3)) c.transform = { x: r.int(1000), y: r.int(1800), scale: 0.5 + r.int(10) / 10 };
    if (r.chance(0.2)) c.crop = { left: 0.1, top: 0, right: 0.2, bottom: 0.05 };
    if (r.chance(0.25)) c.audio = { volume: 0.5, fadeIn: 0.5, ...(asset === "a" && r.chance(0.7) ? { duck: r.chance(0.5) ? {} : { amount: 9, gap: 0.5 } } : {}) };
    if (r.chance(0.2)) c.transitionIn = { duration: 0.5 };
    if (r.chance(0.2)) c.transitionOut = { duration: 0.4, cross: r.chance(0.5) };
    if (r.chance(0.4)) {
      const kf: Record<string, { t: number; v: number; ease?: (typeof EASES)[number] }[]> = {};
      for (const prop of ["x", "y", "opacity", "volume", "scale", "cropLeft"] as const) {
        if (!r.chance(prop === "x" || prop === "y" ? 0.6 : 0.25)) continue;
        const times = [...new Set([0, 1, 2, 3].map(() => r.int(4 * fps) / fps))].sort((x, y) => x - y);
        kf[prop] = times.map((t) => ({ t, v: prop === "opacity" || prop === "cropLeft" ? r.int(10) / 10 : prop === "volume" ? r.int(20) / 10 : prop === "scale" ? 0.5 + r.int(10) / 10 : r.int(1000), ease: r.pick(EASES) }));
      }
      if (Object.keys(kf).length) c.keyframes = kf;
    }
    clips.push(c);
    // Captions of the clip: with word timings, with only a text, without an id, hanging out of the clip…
    if (asset !== "img" && asset !== "a" && r.chance(0.75)) {
      const count = 1 + r.int(3);
      for (let k = 0; k < count; k++) {
        const s = start + (len / count) * k + r.int(3) / 100;
        const e = start + (len / count) * (k + 1) - (r.chance(0.3) ? 0 : 0.05);
        const words = ["one", "two", "three", `four ${i}`];
        const it: (typeof items)[number] = { id: `s${items.length + 1}`, start: r.chance(0.5) ? Math.round(s * 1e3) / 1e3 : s, end: e, text: words.join(" "), clip: `c${i}` };
        if (r.chance(0.7)) it.words = words.map((text, j) => ({ text, start: s + ((e - s) / 4) * j, end: s + ((e - s) / 4) * (j + 1) }));
        if (r.chance(0.1)) delete it.id;
        if (r.chance(0.08)) it.end = e + 2; // hangs past its clip
        if (r.chance(0.05)) it.clip = "gone"; // linked to a clip that is not there
        items.push(it);
      }
    }
  }
  if (o.lost) clips.push({ id: "lost1", asset: "lost", track: "v3", start: 50, in: 0 });
  for (let i = 0; i < 3; i++) {
    const s = r.time(40, fps);
    items.push({ ...(r.chance(0.8) ? { id: `t${i}` } : {}), start: s, end: s + 1 + r.int(20) / 10, text: `loose ${i}`, ...(r.chance(0.3) ? { x: 500, y: 900 } : {}) });
  }
  if (r.chance(0.85)) items.sort((x, y) => x.start - y.start);
  return parseProject({
    format: { fps, aspect: r.pick(["9:16", "16:9"]) },
    assets: [
      { id: "v", type: "video", path: "v.mp4" },
      { id: "w", type: "video", path: "w.mp4" },
      { id: "a", type: "audio", path: "a.mp3" },
      { id: "img", type: "image", path: "logo.png" },
      { id: "lost", type: "video", path: "lost.mp4" },
    ],
    tracks: tracks.map((id, i) => ({ id, name: id, locked: i === 3 && r.chance(0.3), muted: i === 0 && r.chance(0.2) })),
    clips,
    subtitles: { items },
    ...(r.chance(0.2) ? { duration: 70 } : {}),
  } satisfies ProjectInput);
}

/** What a call gave: its value, or the error it threw. */
function outcome<T>(run: () => T): { value?: T; error?: string } {
  try {
    return { value: run() };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

const projectOf = (v: unknown): Project | undefined =>
  v && typeof v === "object" && "project" in v ? (v as { project: Project }).project : v && typeof v === "object" && "clips" in v ? (v as Project) : undefined;

/**
 * Structural sharing of an edit's result with its input: what holds the same
 * content is the same object, except the few things the edit was aimed at
 * (`aimed`: clip ids and caption ids it may have copied without changing).
 */
function expectShared(p: Project, q: Project, name: string, aimed: Set<string>): void {
  if (q === p) return;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const key of Object.keys(q) as (keyof Project)[]) {
    if (key === "clips" || key === "subtitles" || key === "tracks" || key === "duration" || key === "format") continue;
    expect(q[key], `${name}: project.${key} is shared`).toBe(p[key]);
  }
  // (Strictly the same: changeFormat writes `width: undefined` for a preset, which JSON does not show.)
  if (isDeepStrictEqual(q.format, p.format)) expect(q.format, `${name}: format is shared`).toBe(p.format);
  const clips = new Map(p.clips.map((c) => [c.id, c]));
  for (const c of q.clips) {
    const b = clips.get(c.id);
    if (b && b !== c && !aimed.has(c.id) && same(b, c)) throw new Error(`${name}: clip ${c.id} was copied without being changed`);
  }
  const items = new Set(p.subtitles.items);
  const byId = new Map(p.subtitles.items.filter((it) => it.id).map((it) => [it.id!, it]));
  for (const it of q.subtitles.items) {
    if (items.has(it)) continue;
    const b = it.id ? byId.get(it.id) : undefined;
    if (b && !aimed.has(it.id!) && same(b, it)) throw new Error(`${name}: caption ${it.id} was copied without being changed`);
  }
  if (same(q.subtitles.style, p.subtitles.style)) expect(q.subtitles.style, `${name}: caption style is shared`).toBe(p.subtitles.style);
  if (q.subtitles.items.length === p.subtitles.items.length && q.subtitles.items.every((it, i) => it === p.subtitles.items[i]) && same({ ...q.subtitles, items: 0 }, { ...p.subtitles, items: 0 })) {
    expect(q.subtitles, `${name}: untouched captions keep the same subtitles object`).toBe(p.subtitles);
  }
}

/**
 * Runs one edit through the oracle and through the real thing (on a frozen
 * input) and expects the same outcome: same project, key for key, the same
 * error, and "nothing to do" answered the same way (the input itself).
 */
function check(name: string, p: Project, run: (e: Edit) => unknown, aimed: Iterable<string> = []): unknown {
  const want = outcome(() => run(old));
  const got = outcome(() => run(edit));
  expect(got.error, `${name}: error`).toBe(want.error);
  expect(JSON.stringify(got.value), name).toBe(JSON.stringify(want.value));
  expect(got.value, name).toStrictEqual(want.value);
  const q = projectOf(got.value);
  const w = projectOf(want.value);
  if (q && w) {
    expect(q === p, `${name}: returns its input when the old one did`).toBe(w === p);
    expectShared(p, q, name, new Set(aimed));
  }
  return got.value;
}

/** Random calls of every exported edit function on project `p`. */
function calls(r: Rng, p: Project): { name: string; run: (e: Edit) => unknown; aimed?: string[] }[] {
  const fps = p.format.fps;
  const frame = { width: 1080, height: 1920 };
  const clipId = () => (r.chance(0.04) ? "nope" : r.pick(p.clips).id);
  const clip = () => r.pick(p.clips);
  const trackId = () => (r.chance(0.05) ? "nope" : r.pick(p.tracks).id);
  const sub = () => r.int(p.subtitles.items.length);
  const subId = (i: number) => p.subtitles.items[i]?.id ?? "";
  const prop = () => r.pick(PROPS);
  /** A time near one of the clip's own keyframes, or anywhere in it. */
  const keyTime = (c: Clip, pr: KeyProp) => {
    const list = c.keyframes?.[pr];
    return list?.length && r.chance(0.6) ? r.pick(list).t + (r.chance(0.3) ? 0.004 : 0) : r.time(4, fps);
  };
  const inside = (c: Clip) => c.start + r.time(4, fps);
  const out: { name: string; run: (e: Edit) => unknown; aimed?: string[] }[] = [];
  /** `q`: the call's own random numbers, the same each time it runs (the oracle and the real thing get the same arguments). */
  const add = (name: string, run: (e: Edit, q: Rng) => unknown, aimed?: string[]) => {
    const seed = r.int(2 ** 31);
    out.push({ name, run: (e) => run(e, rng(seed)), aimed });
  };

  {
    const o = { assetId: r.chance(0.05) ? "nope" : r.pick(p.assets).id, trackId: trackId(), start: r.time(40, fps) - 1, ...(r.chance(0.4) ? { duration: 1 + r.int(80) / 10 } : {}) };
    add("addClip", (e) => e.addClip(p, sources, o));
  }
  for (let k = 0; k < 3; k++) {
    const id = clipId();
    const start = r.time(40, fps) - 2;
    const track = r.chance(0.4) ? trackId() : undefined;
    add("moveClip", (e) => e.moveClip(p, id, start, track), [id]);
  }
  for (let k = 0; k < 3; k++) {
    const c = clip();
    const at = inside(c) - 1;
    add("trimStart", (e) => e.trimStart(p, sources, c.id, at), [c.id]);
    add("trimEnd", (e) => e.trimEnd(p, sources, c.id, at + 1), [c.id]);
    add("splitClip", (e) => e.splitClip(p, sources, c.id, at + 0.5), [c.id]);
    add("rippleTrim", (e, q) => e.rippleTrim(p, sources, c.id, at + 0.5, q.pick(["start", "end"] as const)), [c.id]);
  }
  {
    const ids = [...new Set([clip().id, clip().id, clip().id])];
    const subs = [...new Set([sub(), sub()])];
    const delta = r.time(10, fps) - 5;
    add("moveGroup", (e) => e.moveGroup(p, ids, subs, delta), [...ids, ...subs.map(subId)]);
    add("moveGroup (clips only)", (e) => e.moveGroup(p, ids, [], delta), ids);
    add("moveGroup (nothing)", (e) => e.moveGroup(p, [], [], delta));
    add("deleteGroup", (e) => e.deleteGroup(p, ids, subs));
    add("deleteGroup (clips only)", (e) => e.deleteGroup(p, ids, []));
    add("unlinkCaptions", (e) => e.unlinkCaptions(p, ids));
  }
  {
    const id = clipId();
    add("deleteClip", (e) => e.deleteClip(p, id));
    add("duplicateClip", (e) => e.duplicateClip(p, sources, id));
    add("nudgeClip", (e, q) => e.nudgeClip(p, id, q.pick([-3, -1, 1, 5])), [id]);
    add("neighbors", (e) => {
      const n = e.neighbors(p, sources, id);
      return [n.prev?.id, n.next?.id];
    });
    add("rippleDelete", (e) => e.rippleDelete(p, sources, id));
    add("hasLinkedCaptions", (e) => e.hasLinkedCaptions(p, id));
    const to = r.chance(0.5) ? trackId() : undefined;
    add("pasteClip", (e, q) => e.pasteClip(p, q.pick(p.clips), 3.21, to));
  }
  add("insertGap", (e, q) => e.insertGap(p, q.time(30, fps), 2.5));
  for (let k = 0; k < 2; k++) {
    const id = clipId();
    const side = r.pick(["in", "out"] as const);
    const d = r.chance(0.3) ? undefined : r.int(30) / 10;
    // It lands on the clip or on the neighbour it touches.
    add("applyDissolve", (e) => e.applyDissolve(p, sources, id, side, d ?? undefined), p.clips.map((c) => c.id));
    add("setTransition", (e) => e.setTransition(p, id, side, d), [id]);
    add("setAudioFade", (e, q) => e.setAudioFade(p, sources, id, side, q.int(40) / 10), [id]);
  }
  add("defaultDissolveTarget", (e, q) => e.defaultDissolveTarget(p, sources, q.time(40, fps), { tolerance: 0.5, preferTrack: q.chance(0.5) ? "v1" : null }));
  for (let k = 0; k < 6; k++) {
    const c = clip();
    const pr = k < 2 ? r.pick(["x", "y"] as const) : prop();
    const tt = keyTime(c, pr);
    const v = pr.startsWith("crop") ? r.int(14) / 10 - 0.2 : r.int(1000) / 10;
    add("propValue", (e) => e.propValue(c, pr, tt, frame));
    add("setPropAt", (e) => e.setPropAt(p, c.id, pr, tt, v), [c.id]);
    add("setAnimated", (e, q) => e.setAnimated(p, c.id, pr, tt, q.chance(0.5), frame), [c.id]);
    add("toggleKeyframe", (e) => e.toggleKeyframe(p, c.id, pr, tt, frame), [c.id]);
    add("setKeyframeEase", (e, q) => e.setKeyframeEase(p, c.id, pr, tt, q.pick(EASES)), [c.id]);
    const to = keyTime(c, pr);
    add("moveKeyframe", (e) => e.moveKeyframe(p, c.id, pr, tt, to), [c.id]);
    add("keyframeTimes", (e, q) => e.keyframeTimes(c, q.chance(0.5) ? pr : undefined));
  }
  add("setPropAt (no clip)", (e) => e.setPropAt(p, "nope", "x", 0, 1));
  for (let k = 0; k < 2; k++) {
    const c = clip();
    const patches: Partial<Clip>[] = [
      { transform: { ...c.transform, scale: 2, x: 10 } },
      { audio: { ...c.audio, muted: !c.audio.muted } },
      { name: "new name", role: undefined },
      { chromaKey: { color: "green", similarity: 0.2, blend: 0.1, enabled: true } },
      { crop: undefined, keyframes: undefined },
      {},
    ];
    const patch = r.pick(patches);
    add("updateClip", (e) => e.updateClip(p, c.id, patch), [c.id]);
    add("setClipDuck", (e, q) => e.setClipDuck(p, c.id, q.pick([undefined, {}, { amount: 6, lead: undefined }])), [c.id]);
    add("lockDuck", (e) => e.lockDuck(p, c.id, [{ t: 0, v: 1, ease: "linear" }, { t: 1, v: 0.3, ease: "linear" }]), [c.id]);
    add("unlockDuck", (e) => e.unlockDuck(p, c.id), [c.id]);
    add("setClipVoice", (e, q) => e.setClipVoice(p, c.id, q.pick([undefined, { engine: "local" as const }, { engine: "elevenlabs" as const, strength: "light" as const }])), [c.id]);
    add("setClipCutout", (e, q) => e.setClipCutout(p, c.id, q.chance(0.5)), [c.id]);
    const speed = r.pick([0.5, 1, 2, 1.25, 0.01, 99]);
    add("setClipSpeed", (e, q) => e.setClipSpeed(p, sources, c.id, speed, q.chance(0.3) ? { ripple: false } : {}), [c.id]);
    add("setClipVariable", (e, q) => e.setClipVariable(p, c.id, q.pick(["title", "color"]), q.pick([undefined, "x", 3, true])), [c.id]);
    add("lengthOf", (e) => e.lengthOf(c, sources, p.assets));
    add("speedOf", (e) => e.speedOf(c, p.assets));
  }
  {
    const id = trackId();
    add("addTrack", (e, q) => e.addTrack(p, q.chance(0.5) ? "Extra" : undefined));
    add("removeTrack", (e) => e.removeTrack(p, id));
    add("moveTrack", (e, q) => e.moveTrack(p, id, q.pick([1, -1] as const)));
    add("updateTrack", (e, q) => e.updateTrack(p, id, q.pick([{ muted: true }, { name: "x", locked: true }, {}])));
  }
  for (let k = 0; k < 3; k++) {
    const i = sub();
    const it = p.subtitles.items[i]!;
    const patch = r.pick([{ start: it.start + 0.31 }, { end: it.start - 1 }, { text: "changed" }, { x: 300, y: undefined }, { clip: undefined }, {}]);
    add("updateSubtitle", (e) => e.updateSubtitle(p, i, patch), [subId(i)]);
    add("moveSubtitle", (e, q) => e.moveSubtitle(p, i, q.time(40, fps) - 1), [subId(i)]);
    add("deleteSubtitle", (e, q) => e.deleteSubtitle(p, q.pick([i, i, -1, 999])));
  }
  add("updateSubtitle (no caption)", (e) => e.updateSubtitle(p, 999, { text: "x" }));
  add("addSubtitle", (e, q) => (q.chance(0.5) ? e.addSubtitle(p, q.time(40, fps), "hi", 1.5) : e.addSubtitle(p, q.time(40, fps))));
  const snapOpts = r.pick([{}, { playhead: 1.234 }, { ignoreClip: clipId() }, { ignoreSubtitle: sub(), playhead: 7 }]);
  add("snapPoints", (e) => e.snapPoints(p, sources, snapOpts));
  add("snapTo", (e) => e.snapTo(3.03, e.snapPoints(p, sources), 0.1));
  // Every clip with a position is scaled (to the same numbers, when the frame only changed the other way).
  add("changeFormat", (e, q) => e.changeFormat(p, q.pick(["9:16", "16:9", "1:1"] as const), q.chance(0.3) ? { width: 1280, height: 720 } : undefined), p.clips.map((c) => c.id));
  add("nextId", (e) => e.nextId("c", p.clips.map((c) => c.id)));
  add("snapFrame", (e) => e.snapFrame(1.2345, fps));
  return out;
}

// ---------------------------------------------------------------- tests

describe("copy-on-write edits give what the cloning ones gave", () => {
  it("every exported edit function, on frozen random projects", () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      const p = deepFreeze(randomProject(r, { lost: seed % 5 === 0 }));
      for (const c of calls(r, p)) {
        seen.add(c.name.replace(/ \(.*/, ""));
        check(`seed ${seed} ${c.name}`, p, c.run, c.aimed);
      }
    }
    // Nothing exported was left out (types and constants aside).
    const fns = Object.entries(edit).filter(([name, v]) => typeof v === "function" && name in ref).map(([name]) => name);
    expect(fns.filter((name) => !seen.has(name) && name !== "syncLinked")).toEqual([]);
  });

  it("edits chained one after the other, each synced with its captions as the editor does", () => {
    for (let seed = 100; seed < 130; seed++) {
      const r = rng(seed);
      let p = deepFreeze(randomProject(r));
      for (let step = 0; step < 25; step++) {
        const list = calls(r, p).filter((c) => !/Track|changeFormat|nextId|snap|neighbors|propValue|keyframeTimes|lengthOf|speedOf|hasLinked|defaultDissolve/.test(c.name));
        const c = r.pick(list);
        const name = `seed ${seed} step ${step} ${c.name}`;
        const q = projectOf(check(name, p, c.run, c.aimed));
        if (!q) continue;
        // The captions follow: same answer, and what did not move is not copied.
        const want = old.syncLinked(p, projectOf(outcome(() => c.run(old)).value)!);
        const got = edit.syncLinked(p, deepFreeze(q));
        expect(JSON.stringify(got), `${name} + syncLinked`).toBe(JSON.stringify(want));
        // A project that did not come from a copy-on-write edit (a clone, a parsed file) syncs the same.
        expect(JSON.stringify(edit.syncLinked(p, deepFreeze(structuredClone(q)))), `${name} + syncLinked of a clone`).toBe(JSON.stringify(old.syncLinked(p, structuredClone(q))));
        expectSyncShared(q, got, name);
        if (outcome(() => parseProject(got)).error) continue; // an edit the editor would refuse
        p = deepFreeze(got);
      }
    }
  });
});

/** After syncLinked: captions that did not change are the same objects, and so is `subtitles` when none did. */
function expectSyncShared(after: Project, synced: Project, name: string): void {
  const before = new Set(after.subtitles.items);
  const byId = new Map(after.subtitles.items.filter((it) => it.id).map((it) => [it.id!, it]));
  let changed = synced.subtitles.items.length !== after.subtitles.items.length;
  for (const it of synced.subtitles.items) {
    if (before.has(it)) continue;
    changed = true;
    const b = it.id ? byId.get(it.id) : undefined;
    if (b && JSON.stringify(b) === JSON.stringify(it)) throw new Error(`${name}: syncLinked copied caption ${it.id} without changing it`);
  }
  if (!changed && JSON.stringify(synced.clips) === JSON.stringify(after.clips)) expect(synced, `${name}: nothing to sync gives the project back`).toBe(after);
}

/**
 * A project as it is after a couple of edits in the editor: syncLinked also tidies captions that hang out
 * of their clips (it always did, on whatever edit came first), so let that happen before looking at what one edit copies.
 */
function settled(p: Project): Project {
  for (let i = 0; i < 5; i++) {
    const touched = edit.updateTrack(p, "v2", { name: `b-roll ${i}` });
    const q = edit.syncLinked(p, touched);
    if (q === touched) return deepFreeze(q);
    p = deepFreeze(q);
  }
  throw new Error("captions never settle");
}

describe("captions follow their clip (syncLinked)", () => {
  it("a drag: many positions from the same starting project", () => {
    for (let seed = 200; seed < 230; seed++) {
      const r = rng(seed);
      const base = deepFreeze(randomProject(r));
      const c = r.pick(base.clips);
      const i = r.int(base.subtitles.items.length);
      for (let step = 0; step < 12; step++) {
        const drags: ((e: Edit) => Project)[] = [
          (e) => e.moveClip(base, c.id, c.start + step * 0.21 - 1),
          (e) => e.trimEnd(base, sources, c.id, c.start + 0.5 + step * 0.1),
          (e) => e.trimStart(base, sources, c.id, c.start - 0.5 + step * 0.1),
          (e) => e.setPropAt(base, c.id, "x", 0, 100 + step),
          (e) => e.moveSubtitle(base, i, base.subtitles.items[i]!.start + step * 0.1 - 0.4),
          (e) => e.updateSubtitle(base, i, { end: base.subtitles.items[i]!.end + step * 0.1 }),
          (e) => e.setClipSpeed(base, sources, c.id, 0.5 + step / 8),
        ];
        const k = r.int(drags.length);
        const want = outcome(() => old.syncLinked(base, drags[k]!(old)));
        const got = outcome(() => edit.syncLinked(base, deepFreeze(drags[k]!(edit))));
        // Two equal crashes are not an agreement: where the old code ran out of stack (a caption of a clip
        // at 0 dragged left, see the next test) the new one gives a project.
        if (want.error && /call stack/.test(want.error)) {
          expect(got.error, `seed ${seed} step ${step} drag ${k}`).toBeUndefined();
          expect(outcome(() => parseProject(got.value)).error).toBeUndefined();
        } else expect(JSON.stringify(got), `seed ${seed} step ${step} drag ${k}`).toBe(JSON.stringify(want));
      }
    }
  });

  it("a caption of a clip at 0 dragged left: the clip stays at 0, its captions move, nothing loops", () => {
    const make = (start: number) =>
      deepFreeze(
        parseProject({
          assets: [{ id: "v", type: "video", path: "v.mp4" }],
          tracks: [{ id: "v1", name: "v1" }],
          clips: [{ id: "c1", asset: "v", track: "v1", start, in: 0, out: 10 }],
          subtitles: {
            items: [
              { id: "s1", start: start + 2, end: start + 4, text: "one", clip: "c1" },
              { id: "s2", start: start + 5, end: start + 6, text: "two", clip: "c1", words: [{ text: "two", start: start + 5, end: start + 6 }] },
              { id: "t1", start: 8, end: 9, text: "loose" },
            ],
          },
        } satisfies ProjectInput),
      );
    const times = (q: Project) => q.subtitles.items.map((it) => [it.start, it.end]);
    const p = make(0);
    const q = edit.syncLinked(p, deepFreeze(edit.moveSubtitle(p, 0, 1)));
    expect(q.clips[0]!.start).toBe(0);
    expect(times(q)).toEqual([[1, 3], [4, 5], [8, 9]]);
    expect(q.subtitles.items[1]!.words).toEqual([{ text: "two", start: 4, end: 5 }]);
    expect(q.subtitles.items[2]).toBe(p.subtitles.items[2]);
    // The same as a clip that stops at 0 on the way (which always worked): the captions keep going with the drag.
    const near = make(0.5);
    const stopped = edit.syncLinked(near, deepFreeze(edit.moveSubtitle(near, 0, 1.5)));
    expect(JSON.stringify(stopped)).toBe(JSON.stringify(old.syncLinked(near, old.moveSubtitle(near, 0, 1.5))));
    expect(stopped.clips[0]!.start).toBe(0);
    expect(times(stopped)).toEqual([[1.5, 3.5], [4.5, 5.5], [8, 9]]);
    // Dragged right, the clip at 0 goes along as ever.
    const right = edit.syncLinked(p, deepFreeze(edit.moveSubtitle(p, 0, 3)));
    expect(JSON.stringify(right)).toBe(JSON.stringify(old.syncLinked(p, old.moveSubtitle(p, 0, 3))));
    expect(right.clips[0]!.start).toBe(1);
    // The old code never came back from this one.
    expect(() => old.syncLinked(p, old.moveSubtitle(p, 0, 1))).toThrow(RangeError);
  });

  it("does nothing, and gives the same project back, when no clip with captions changed", () => {
    const r = rng(7);
    const base = deepFreeze(randomProject(r, { clips: 40 }));
    const p = settled(base);
    const img = p.clips.find((c) => c.asset === "img")!;
    for (const after of [edit.setPropAt(p, img.id, "scale", 0, 0.7), edit.moveClip(p, img.id, img.start + 1), edit.updateTrack(p, "v1", { muted: true }), edit.setTransition(p, p.clips[0]!.id, "in", 0.5)]) {
      const synced = edit.syncLinked(p, after);
      expect(synced).toBe(after);
      expect(synced.subtitles).toBe(p.subtitles);
    }
  });

  it("moves only the captions of the clip that moved: the others are the same objects", () => {
    const r = rng(11);
    const base = deepFreeze(randomProject(r, { clips: 40 }));
    const p = settled(base);
    const linked = p.subtitles.items.find((it) => it.clip && it.id && p.clips.some((c) => c.id === it.clip))!;
    const c = p.clips.find((x) => x.id === linked.clip)!;
    const synced = edit.syncLinked(p, edit.moveClip(p, c.id, c.start + 100));
    expect(JSON.stringify(synced)).toBe(JSON.stringify(old.syncLinked(p, old.moveClip(p, c.id, c.start + 100))));
    const moved = synced.subtitles.items.filter((it) => !p.subtitles.items.includes(it));
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.every((it) => it.clip === c.id)).toBe(true);
    expect(synced.subtitles.items.length).toBe(p.subtitles.items.length);
    expect(synced.subtitles.style).toBe(p.subtitles.style);
  });
});

describe("one gesture step is one edit (setPropsAt)", () => {
  it("gives what chaining setPropAt gives, with and without keyframes", () => {
    for (let seed = 300; seed < 340; seed++) {
      const r = rng(seed);
      const p = deepFreeze(randomProject(r));
      for (let k = 0; k < 20; k++) {
        const c = r.pick(p.clips);
        const tt = r.time(4, p.format.fps);
        const sets: [KeyProp, number][] = r.pick([
          [["cropLeft", 0.1], ["cropRight", 0.2], ["cropTop", 0], ["cropBottom", 0.3], ["x", 500.5], ["y", 320]],
          [["x", r.int(1000)], ["y", r.int(1000)]],
          [["y", 12], ["x", 34], ["scale", 1.5]],
          [["volume", 0.4]],
          [],
        ] as [KeyProp, number][][]);
        const want = sets.reduce((q, [prop, v]) => old.setPropAt(q, c.id, prop, tt, v), p);
        const got = edit.setPropsAt(p, c.id, Object.fromEntries(sets), tt);
        expect(JSON.stringify(got), `seed ${seed} ${c.id} ${JSON.stringify(sets)}`).toBe(JSON.stringify(want));
        if (sets.length) expectShared(p, got, "setPropsAt", new Set([c.id]));
        else expect(got).toBe(p);
      }
    }
    const p = randomProject(rng(1));
    expect(() => edit.setPropsAt(p, "nope", { x: 1 }, 0)).toThrow();
  });
});

describe("an edit does not cost more on a long project", () => {
  /** 1,000 clips back to back, each with two word-timed captions. */
  function long(): Project {
    const clips: NonNullable<ProjectInput["clips"]> = [];
    const items: NonNullable<NonNullable<ProjectInput["subtitles"]>["items"]> = [];
    for (let i = 0; i < 1000; i++) {
      clips.push({ id: `c${i}`, asset: "v", track: "v1", start: i * 3, in: (i * 7) % 50, out: ((i * 7) % 50) + 3, ...(i % 50 === 0 ? { keyframes: { x: [{ t: 0, v: 1 }, { t: 1, v: 5 }], y: [{ t: 0, v: 1 }] } } : {}) });
      for (let k = 0; k < 2; k++) {
        const s = i * 3 + k * 1.5;
        items.push({ id: `s${i * 2 + k + 1}`, start: s, end: s + 1.5, text: "a b c", clip: `c${i}`, words: ["a", "b", "c"].map((text, j) => ({ text, start: s + j * 0.5, end: s + j * 0.5 + 0.5 })) });
      }
    }
    return deepFreeze(parseProject({ format: { fps: 30 }, assets: [{ id: "v", type: "video", path: "v.mp4" }], tracks: [{ id: "v1" }, { id: "v2" }], clips, subtitles: { items } }));
  }

  afterEach(() => vi.restoreAllMocks());

  it("moving one of 1,000 clips copies that clip: no clone of the project, everything else shared", () => {
    const p = long();
    const spy = vi.spyOn(globalThis, "structuredClone");
    const q = edit.moveClip(p, "c500", 1234.5);
    expect(spy).toHaveBeenCalledTimes(0);
    expect(q.clips[500]).toEqual({ ...p.clips[500], start: 1234.5 });
    expect(q.clips.filter((c, i) => c !== p.clips[i]).length).toBe(1);
    expect(q.subtitles).toBe(p.subtitles);
    expect(q.assets).toBe(p.assets);
    expect(q.tracks).toBe(p.tracks);
    expect(q.format).toBe(p.format);
  });

  it("what a pointer move reaches never clones the project, and copies only what it changes", () => {
    const p = long();
    const cloned: unknown[] = [];
    const real = globalThis.structuredClone;
    vi.spyOn(globalThis, "structuredClone").mockImplementation(((v: unknown, o?: StructuredSerializeOptions) => {
      cloned.push(v);
      return real(v, o);
    }) as typeof structuredClone);
    const steps: [string, () => Project, number][] = [
      ["moveClip", () => edit.moveClip(p, "c500", 10, "v2"), 1],
      ["trimStart", () => edit.trimStart(p, sources, "c500", 1500.5), 1],
      ["trimEnd", () => edit.trimEnd(p, sources, "c500", 1502), 1],
      ["moveGroup", () => edit.moveGroup(p, ["c1", "c2", "c3"], [10, 11], 0.5), 3],
      ["rippleTrim", () => edit.rippleTrim(p, sources, "c998", 2995, "end"), 2],
      ["setPropAt", () => edit.setPropAt(p, "c500", "x", 0.5, 300), 1],
      ["setPropAt (static)", () => edit.setPropAt(p, "c501", "scale", 0, 2), 1],
      ["setPropsAt", () => edit.setPropsAt(p, "c500", { cropLeft: 0.1, cropTop: 0.1, x: 400, y: 800 }, 0.5), 1],
      ["updateClip", () => edit.updateClip(p, "c500", { transform: { ...p.clips[500]!.transform, opacity: 0.5 } }), 1],
      ["updateSubtitle", () => edit.updateSubtitle(p, 40, { end: 62 }), 0],
      ["moveSubtitle", () => edit.moveSubtitle(p, 40, 61), 0],
      ["setAudioFade", () => edit.setAudioFade(p, sources, "c500", "in", 1), 1],
      ["setTransition", () => edit.setTransition(p, "c500", "in", 0.8), 1],
      ["moveKeyframe", () => edit.moveKeyframe(p, "c500", "x", 1, 2), 1],
      ["setClipSpeed", () => edit.setClipSpeed(p, sources, "c998", 2), 2],
    ];
    for (const [name, run, clipsCopied] of steps) {
      const q = run();
      expect(q, name).not.toBe(p);
      expect(q.clips.filter((c, i) => c !== p.clips[i]).length, `${name}: clips copied`).toBe(clipsCopied);
      if (clipsCopied && name !== "moveGroup") expect(q.subtitles, `${name}: captions shared`).toBe(p.subtitles);
      else expect(q.subtitles.items.filter((it, i) => it !== p.subtitles.items[i]).length, `${name}: captions copied`).toBeLessThanOrEqual(2);
      expect(q.assets, name).toBe(p.assets);
      // The captions follow the clip (as store.transient does): only the clip's own two are new.
      const synced = edit.syncLinked(p, q);
      // (By object, not by place: captions that moved are sorted to where they now start.)
      const had = new Set(p.subtitles.items);
      expect(synced.subtitles.items.filter((it) => !had.has(it)).length, `${name}: captions copied by syncLinked`).toBeLessThanOrEqual(name === "moveGroup" ? 8 : 4);
      expect(synced.subtitles.style, name).toBe(p.subtitles.style);
    }
    // Small pieces may be cloned (a clip, a caption): never something holding the clips or the captions.
    const whole = cloned.filter((v) => v && typeof v === "object" && ("clips" in v || "subtitles" in v || "items" in v || Array.isArray(v)));
    expect(whole).toEqual([]);
  });

  it("lookups are indexed: assets and linked captions are found without scanning", () => {
    const p = long();
    const assets = edit.assetIndex(p.assets);
    expect(assets.get("v")).toBe(p.assets[0]);
    expect(edit.assetIndex(p.assets)).toBe(assets);
    const linked = edit.linkedClipIds(p.subtitles.items);
    expect(linked.size).toBe(1000);
    expect(edit.linkedClipIds(p.subtitles.items)).toBe(linked);
    expect(edit.hasLinkedCaptions(p, "c7")).toBe(true);
    expect(edit.hasLinkedCaptions(edit.unlinkCaptions(p, ["c7"]), "c7")).toBe(false);
    // The same answers as the scans they replace, also right after the list changed.
    const more = [...p.assets, { ...p.assets[0]!, id: "img2", type: "image" as const }];
    const c = { ...p.clips[0]!, asset: "img2", speed: 2, duration: 4 };
    expect(edit.speedOf(c, more)).toBe(1);
    expect(edit.speedOf({ ...c, asset: "v" }, more)).toBe(2);
    expect(edit.lengthOf({ ...p.clips[3]! }, sources, p.assets)).toBe(3);
    // Snap points of a drag: worked out once per project, the dragged clip's own edges left out per call.
    const all = old.snapPoints(p, sources, { playhead: 12.34, ignoreClip: "c500" });
    expect(edit.snapPoints(p, sources, { playhead: 12.34, ignoreClip: "c500" })).toEqual(all);
    expect(edit.snapPoints(p, sources, { ignoreSubtitle: 3 })).toEqual(old.snapPoints(p, sources, { ignoreSubtitle: 3 }));
  });

  it("snap points kept for a drag are worked out again when anything they depend on changed", () => {
    const p = deepFreeze(randomProject(rng(5), { lost: true }));
    const src0 = new Map(sources);
    const opts = [{}, { playhead: 3.21 }, { ignoreClip: p.clips[2]!.id }, { ignoreSubtitle: 1, playhead: 7 }];
    const same = (q: Project, s: Map<string, SourceInfo>, name: string) => {
      for (const o of opts) expect(edit.snapPoints(q, s, o), `${name} ${JSON.stringify(o)}`).toEqual(old.snapPoints(q, s, o));
    };
    same(p, src0, "first");
    // The same clips list with other captions (a caption drag's transient project).
    const i = p.subtitles.items.findIndex((it) => !it.clip);
    const moved = edit.moveSubtitle(p, i, p.subtitles.items[i]!.start + 33.3);
    expect(moved.clips).toBe(p.clips);
    expect(edit.snapPoints(moved, src0)).not.toEqual(edit.snapPoints(p, src0));
    same(moved, src0, "other captions");
    same(p, src0, "back to the first captions");
    // The same clips with other assets: the video became an image, so its speed no longer counts.
    const fast = deepFreeze({ ...p, clips: [...p.clips, { ...p.clips[0]!, id: "fast", asset: "w", start: 61.1, in: 0, out: 4, speed: 2 }] });
    same(fast, src0, "fast clip");
    const still = { ...fast, assets: fast.assets.map((a) => (a.id === "w" ? { ...a, type: "image" as const } : a)) };
    expect(still.clips).toBe(fast.clips);
    expect(edit.snapPoints(still, src0)).not.toEqual(edit.snapPoints(fast, src0));
    same(still, src0, "other assets");
    // Media info that arrives later, in the same Map: the clip without out/duration gets an end.
    expect(edit.snapPoints(p, src0)).not.toContain(57.5);
    src0.set("lost", { kind: "video", duration: 7.5, width: 100, height: 100, hasAudio: false });
    expect(edit.snapPoints(p, src0)).toContain(57.5);
    same(p, src0, "source arrived");
    src0.set("lost", { kind: "video", duration: 9.25, width: 100, height: 100, hasAudio: false });
    expect(edit.snapPoints(p, src0)).toContain(59.25);
    same(p, src0, "source changed");
    // Another sources object altogether.
    const other = new Map(src0);
    other.set("v", { ...src0.get("v")!, duration: 61 });
    other.delete("lost");
    expect(edit.snapPoints(p, other)).not.toContain(59.25);
    same(p, other, "other sources");
    same(p, src0, "back to the first sources");
  });

  it("a list that grew after it was indexed is indexed again", () => {
    const p = randomProject(rng(9));
    const img = { ...p.clips[0]!, id: "late", asset: "late", speed: 2, in: 0, out: 4, duration: undefined };
    // Indexed without the asset: no speed, no known kind.
    expect(edit.speedOf(img, p.assets)).toBe(1);
    expect(edit.lengthOf(img, sources, p.assets)).toBe(4);
    p.assets.push({ ...p.assets[0]!, id: "late" });
    expect(edit.assetIndex(p.assets).get("late")).toBe(p.assets.at(-1));
    expect(edit.speedOf(img, p.assets)).toBe(2);
    expect(edit.lengthOf(img, sources, p.assets)).toBe(2);
    expect(edit.clipIndex(p.clips).has("late")).toBe(false);
    expect(edit.hasLinkedCaptions(p, "late")).toBe(false);
    p.clips.push(img);
    expect(edit.clipIndex(p.clips).get("late")).toBe(img);
    expect(edit.snapPoints(p, sources, { ignoreClip: "late" })).toEqual(old.snapPoints(p, sources, { ignoreClip: "late" }));
    expect(edit.snapPoints(p, sources)).toEqual(old.snapPoints(p, sources));
    p.subtitles.items.push({ id: "late1", start: 1, end: 2, text: "late", clip: "late" });
    expect(edit.hasLinkedCaptions(p, "late")).toBe(true);
    expect(edit.linkedClipIds(p.subtitles.items).has("late")).toBe(true);
  });
});

describe("text edits cut on shared projects (src/core/script.ts)", () => {
  const WORDS = 400;
  /** A word every 0.5 s (0.4 s long), with a 2 s silence after every tenth. */
  const transcript: Transcript = {
    assetId: "v",
    language: "en",
    duration: 60 + WORDS * 0.7,
    model: "test",
    createdAt: "2026-01-01",
    words: Array.from({ length: WORDS }, (_, i) => {
      const start = 0.5 + i * 0.5 + Math.floor(i / 10) * 2;
      return { id: i, text: `w${i}`, start, end: start + 0.4, type: "word" as const };
    }),
  };
  const scripts: script.ScriptSources = new Map([["v", { transcript, analysis: null }]]);
  const media = new Map<string, SourceInfo>([
    ["v", { kind: "video", duration: transcript.duration, width: 1080, height: 1920, hasAudio: true }],
    ["a", { kind: "audio", duration: 600, width: 0, height: 0, hasAudio: true }],
  ]);
  /** The file in a few clips one after the other (some at another speed), music under it, a title over it, loose captions. */
  function talk(r: Rng): Project {
    const clips: NonNullable<ProjectInput["clips"]> = [];
    let at = 0;
    let src = 0;
    const n = 2 + r.int(5);
    for (let i = 0; i < n; i++) {
      const len = 20 + r.int(40);
      const speed = r.chance(0.2) ? 2 : 1;
      clips.push({ id: `c${i + 1}`, asset: "v", track: "v1", start: at, in: src, out: src + len, ...(speed === 1 ? {} : { speed }), ...(r.chance(0.3) ? { keyframes: { opacity: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } } : {}) });
      at += len / speed;
      src += len + (r.chance(0.3) ? 5 : 0);
    }
    clips.push({ id: "m", asset: "a", track: "a1", start: 0, in: 0, out: at });
    clips.push({ id: "t", asset: "a", track: "g", start: r.int(Math.floor(at)), in: 0, out: 2 });
    const items = [0, 1, 2].map((i) => ({ id: `x${i}`, start: r.int(Math.floor(at)), end: 0, text: `loose ${i}` })).map((it) => ({ ...it, end: it.start + 1.5 }));
    return parseProject({
      format: { fps: 30 },
      assets: [{ id: "v", type: "video", path: "v.mp4" }, { id: "a", type: "audio", path: "a.mp3" }],
      tracks: [{ id: "v1" }, { id: "a1" }, { id: "g" }],
      clips,
      subtitles: { items: items.sort((x, y) => x.start - y.start) },
      ...(r.chance(0.3) ? { duration: at + 5 } : {}),
    });
  }

  afterEach(() => vi.restoreAllMocks());

  it("deleting, moving and captioning words give what they gave, on frozen projects", () => {
    const done: Record<string, number> = {};
    for (let seed = 400; seed < 440; seed++) {
      const r = rng(seed);
      let p = deepFreeze(talk(r));
      for (let step = 0; step < 8; step++) {
        const doc = script.buildScript(p, media, scripts);
        const played = doc.tokens.filter((k) => !k.cut);
        if (played.length < 4) break;
        // A few runs of neighbouring words (and the pauses between them), anywhere in the text.
        const keys: string[] = [];
        for (let k = 0; k < 1 + r.int(6); k++) {
          const i = r.int(played.length);
          for (const tok of played.slice(i, i + 1 + r.int(5))) keys.push(tok.key);
        }
        const target = r.pick(played).key;
        const before = r.chance(0.5);
        const some = r.chance(0.5) ? [...new Set(played.slice(0, 30).map((k) => k.clipId))].slice(0, 1) : undefined;
        const edits: [string, (s: typeof script) => Project][] = [
          ["deleteTokens", (s) => s.deleteTokens(p, media, doc, keys)],
          ["moveTokens", (s) => s.moveTokens(p, media, doc, keys, target, before)],
          ["captionsFromScript", (s) => s.captionsFromScript(p, media, doc, some)],
          ["cutSource", (s) => s.cutSource(p, media, played[0]!.clipId, played[0]!.srcStart, played[Math.min(3, played.length - 1)]!.srcEnd)],
        ];
        const [name, run] = edits[step === 0 ? 2 : r.int(edits.length)]!;
        const want = outcome(() => run(oldScript as unknown as typeof script));
        const got = outcome(() => run(script));
        expect(got.error, `seed ${seed} step ${step} ${name}`).toBe(want.error);
        expect(JSON.stringify(got.value), `seed ${seed} step ${step} ${name}`).toBe(JSON.stringify(want.value));
        expect(got.value === p, `seed ${seed} step ${step} ${name}: nothing to do`).toBe(want.value === p);
        if (!got.value || outcome(() => parseProject(got.value)).error) continue;
        if (got.value !== p) done[name] = (done[name] ?? 0) + 1;
        p = deepFreeze(got.value);
      }
    }
    // The comparison is about real edits, not about "nothing to do".
    for (const name of ["deleteTokens", "moveTokens", "captionsFromScript", "cutSource"]) expect(done[name] ?? 0, name).toBeGreaterThan(15);
  });

  it("cutting many runs of words copies the project not once; clips that do not move are shared", () => {
    const r = rng(5);
    const p = deepFreeze(talk(r));
    const doc = script.buildScript(p, media, scripts);
    const captioned = deepFreeze(script.captionsFromScript(p, media, doc));
    const doc2 = script.buildScript(captioned, media, scripts);
    const pauses = doc2.tokens.filter((k) => k.kind === "pause" && !k.cut).map((k) => k.key);
    expect(pauses.length).toBeGreaterThan(5);
    const cloned: unknown[] = [];
    const real = globalThis.structuredClone;
    vi.spyOn(globalThis, "structuredClone").mockImplementation(((v: unknown, o?: StructuredSerializeOptions) => {
      cloned.push(v);
      return real(v, o);
    }) as typeof structuredClone);
    const next = script.deleteTokens(captioned, media, doc2, pauses);
    vi.restoreAllMocks();
    expect(cloned.filter((v) => v && typeof v === "object" && ("clips" in v || "subtitles" in v || "items" in v || Array.isArray(v)))).toEqual([]);
    expect(JSON.stringify(next)).toBe(JSON.stringify(oldScript.deleteTokens(captioned, media, doc2, pauses)));
    expect(next.assets).toBe(captioned.assets);
    expect(next.tracks).toBe(captioned.tracks);
    expect(next.subtitles.style).toBe(captioned.subtitles.style);
    // The music starts at 0: it is not moved by any cut, so it is the same clip object.
    expect(next.clips.find((c) => c.id === "m")).toBe(captioned.clips.find((c) => c.id === "m"));
  });

  it("captions made from the text: the new ids are the ones made one by one, and the look can be set on the result", () => {
    const p = deepFreeze(talk(rng(9)));
    const doc = script.buildScript(p, media, scripts);
    const next = script.captionsFromScript(p, media, doc);
    const made = next.subtitles.items.filter((it) => it.clip);
    expect(made.length).toBeGreaterThan(20);
    expect(new Set(next.subtitles.items.map((it) => it.id)).size).toBe(next.subtitles.items.length);
    expect(next.clips).toBe(p.clips);
    // The Text screen writes the look on what it gets: that must never reach the project it came from.
    next.subtitles.style.animation = "palavra";
    next.subtitles.hidden = false;
    expect(p.subtitles.style.animation).toBe("none");
    // idMaker: what nextId gives, asked again and again with the ids given so far.
    const taken = ["s1", "s3", "", "x", "s4"];
    const make = edit.idMaker("s", taken);
    const one: string[] = [];
    const all = [...taken];
    for (let i = 0; i < 6; i++) {
      const id = edit.nextId("s", all);
      all.push(id);
      one.push(make());
      expect(one[i]).toBe(id);
    }
    expect(one).toEqual(["s2", "s5", "s6", "s7", "s8", "s9"]);
  });
});
