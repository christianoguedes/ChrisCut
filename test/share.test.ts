/**
 * Structural sharing (src/core/share.ts): the store hands every listener a
 * project whose unchanged parts are the very objects of the previous one.
 */
import { describe, expect, it } from "vitest";
import { stableJson } from "../src/core/content-key.js";
import { parseEdit, sameExcept, share } from "../src/core/share.js";
import { parseProject, ProjectValidationError, type Project } from "../src/schema/project.js";

function sample(): Project {
  return parseProject({
    name: "Share",
    assets: [
      { id: "a", type: "video", path: "media/a.mp4" },
      { id: "logo", type: "image", path: "media/logo.png" },
    ],
    tracks: [{ id: "v1" }, { id: "v2" }],
    clips: [
      { id: "c1", asset: "a", track: "v1", start: 0, in: 0, out: 2 },
      { id: "c2", asset: "a", track: "v1", start: 2, in: 5, out: 8, transform: { scale: 1.2 }, keyframes: { opacity: [{ t: 0, v: 0 }, { t: 1, v: 1 }] } },
      { id: "c3", asset: "logo", track: "v2", start: 0, duration: 4 },
    ],
    subtitles: {
      items: [
        { id: "s1", start: 0, end: 1, text: "one", clip: "c1", words: [{ text: "one", start: 0, end: 1 }] },
        { start: 1, end: 2, text: "two" },
        { id: "s3", start: 2, end: 3, text: "three", clip: "c2" },
      ],
    },
    editor: { playhead: 1 },
  });
}

/** A copy with no object in common (what JSON from the server or zod's output is). */
const fresh = <T>(v: T): T => structuredClone(v);

describe("share", () => {
  it("returns the previous value itself when nothing changed", () => {
    const prev = sample();
    expect(share(prev, fresh(prev))).toBe(prev);
    expect(share(prev, prev)).toBe(prev);
  });

  it("keeps unchanged subtrees, replaces the changed ones, and equals next", () => {
    const prev = sample();
    const next = fresh(prev);
    next.clips[1].transform.scale = 2;
    next.subtitles.style.fontSize = (prev.subtitles.style.fontSize ?? 40) + 2;
    const frozen = stableJson(next);
    const out = share(prev, next);

    expect(out).toEqual(next);
    expect(stableJson(out)).toBe(frozen);
    // Neither argument was touched.
    expect(stableJson(next)).toBe(frozen);
    expect(next.clips[0]).not.toBe(prev.clips[0]);

    expect(out).not.toBe(prev);
    expect(out.assets).toBe(prev.assets);
    expect(out.tracks).toBe(prev.tracks);
    expect(out.format).toBe(prev.format);
    expect(out.editor).toBe(prev.editor);
    expect(out.clips).not.toBe(prev.clips);
    expect(out.clips[0]).toBe(prev.clips[0]);
    expect(out.clips[2]).toBe(prev.clips[2]);
    expect(out.clips[1]).not.toBe(prev.clips[1]);
    expect(out.clips[1].transform).not.toBe(prev.clips[1].transform);
    expect(out.clips[1].keyframes).toBe(prev.clips[1].keyframes);
    expect(out.clips[1].audio).toBe(prev.clips[1].audio);
    expect(out.subtitles).not.toBe(prev.subtitles);
    expect(out.subtitles.items).toBe(prev.subtitles.items);
    expect(out.subtitles.style).not.toBe(prev.subtitles.style);
  });

  it("returns next itself when nothing of prev can be reused in a container", () => {
    const prev = { a: [1, 2], b: "x" };
    const next = { a: [3], b: "y" };
    const out = share(prev, next);
    expect(out).toBe(next);
    expect(out.a).toBe(next.a);
  });

  it("an element with an id keeps its identity when others are removed, added or reordered", () => {
    const prev = sample();
    const removed = fresh(prev);
    removed.clips.splice(0, 1);
    removed.subtitles.items.splice(0, 1);
    let out = share(prev, removed);
    expect(out).toEqual(removed);
    expect(out.clips).not.toBe(prev.clips);
    expect(out.clips[0]).toBe(prev.clips[1]);
    expect(out.clips[1]).toBe(prev.clips[2]);
    // Captions: the one with an id is found; the one without is matched by position (another caption sits there now).
    expect(out.subtitles.items[1]).toBe(prev.subtitles.items[2]);
    expect(out.subtitles.items[0]).not.toBe(prev.subtitles.items[1]);
    expect(out.subtitles.items[0]).toEqual(prev.subtitles.items[1]);

    const added = fresh(prev);
    added.clips.unshift({ ...fresh(prev.clips[0]), id: "c0" });
    out = share(prev, added);
    expect(out).toEqual(added);
    expect(out.clips.slice(1).every((c, i) => c === prev.clips[i])).toBe(true);
    expect(out.clips[0]).not.toBe(prev.clips[0]);

    const reordered = fresh(prev);
    reordered.clips.reverse();
    out = share(prev, reordered);
    expect(out).toEqual(reordered);
    expect(out.clips).not.toBe(prev.clips);
    expect(out.clips[0]).toBe(prev.clips[2]);
    expect(out.clips[2]).toBe(prev.clips[0]);
  });

  it("a moved element that also changed shares what it can with its old self", () => {
    const prev = sample();
    const next = fresh(prev);
    next.clips.splice(0, 1);
    next.clips[0].start = 0;
    const out = share(prev, next);
    expect(out.clips[0]).not.toBe(prev.clips[1]);
    expect(out.clips[0].start).toBe(0);
    expect(out.clips[0].transform).toBe(prev.clips[1].transform);
    expect(out.clips[0].keyframes).toBe(prev.clips[1].keyframes);
  });

  it("equal means equal as JSON: key order and undefined keys do not matter", () => {
    const prev = { a: 1, b: { c: [1, 2, { d: null }] } };
    expect(share(prev, { b: { c: [1, 2, { d: null }] }, a: 1 })).toBe(prev);
    expect(share(prev, { a: 1, b: { c: [1, 2, { d: null }] }, e: undefined })).toBe(prev);
    expect(share({ ...prev, e: undefined }, fresh(prev))).toEqual(prev);
    // A missing or an extra key, null against a missing key, an array against an object: different.
    expect(share(prev, { a: 1 })).toEqual({ a: 1 });
    expect(share({ a: 1 }, prev)).toBe(prev);
    expect(share({ a: null }, {})).toEqual({});
    expect(share({ a: null }, {})).not.toBe(undefined);
    const arr: unknown = [1];
    expect(share({ 0: 1 }, arr)).toBe(arr);
    expect(share([1, 2], [1])).toEqual([1]);
    expect(share([1], [1, 2])).toEqual([1, 2]);
    expect(share(null, prev)).toBe(prev);
    expect(share(prev, null)).toBe(null);
    expect(share(1, 1)).toBe(1);
  });

  it("a chain of versions shares memory: each one holds only what its edit changed", () => {
    let p = sample();
    const versions = [p];
    for (let i = 0; i < 5; i++) {
      const edit = fresh(p);
      edit.clips[0].start = i + 1;
      p = share(p, parseProject(edit));
      versions.push(p);
    }
    for (let i = 1; i < versions.length; i++) {
      expect(versions[i].clips[1]).toBe(versions[0].clips[1]);
      expect(versions[i].clips[2]).toBe(versions[0].clips[2]);
      expect(versions[i].subtitles).toBe(versions[0].subtitles);
      expect(versions[i].assets).toBe(versions[0].assets);
      expect(versions[i].clips[0]).not.toBe(versions[i - 1].clips[0]);
      expect(versions[i].clips[0].start).toBe(i);
    }
  });
});

describe("sameExcept", () => {
  it("compares every key but one by identity", () => {
    const a = sample();
    const b = { ...a, editor: { playhead: 9 } };
    expect(sameExcept(a, b, "editor")).toBe(true);
    expect(sameExcept(a, { ...a, clips: [...a.clips] }, "editor")).toBe(false);
    expect(sameExcept(a, { ...a, name: undefined }, "editor")).toBe(false);
    expect(sameExcept({ x: 1 }, { x: 1, y: undefined }, "editor")).toBe(true);
    expect(sameExcept({ x: 1 }, { x: 1, y: 2 }, "y")).toBe(true);
  });
});

/** What a way of validating says about a project: its result, or the issues it found. */
function outcome(run: () => Project): { ok: Project } | { issues: { path: string; message: string }[] } {
  try {
    return { ok: run() };
  } catch (e) {
    if (e instanceof ProjectValidationError) return { issues: e.issues };
    throw e;
  }
}

/** Both ways of validating must agree on every edit: same result or same issues. */
function agree(valid: Project, edit: unknown, label: string): { ok: Project } | { issues: unknown } {
  const whole = outcome(() => parseProject(edit));
  const part = outcome(() => parseEdit(valid, edit as Project));
  expect(part, label).toEqual(whole);
  if ("ok" in whole && "ok" in part) expect(stableJson(part.ok), label).toBe(stableJson(whole.ok));
  return part;
}

describe("parseEdit: validating only what an edit changed", () => {
  it("gives parseProject's result, keeping the objects of everything the edit left alone", () => {
    const valid = sample();
    const edit = fresh(valid);
    edit.clips[1].start = 2.5;
    edit.subtitles.items[1].text = "dois";
    const r = agree(valid, edit, "edit") as { ok: Project };
    expect(r.ok.clips[0]).toBe(valid.clips[0]);
    expect(r.ok.clips[2]).toBe(valid.clips[2]);
    expect(r.ok.clips[1]).not.toBe(valid.clips[1]);
    expect(r.ok.clips[1].keyframes).toBe(valid.clips[1].keyframes);
    expect(r.ok.subtitles.items[0]).toBe(valid.subtitles.items[0]);
    expect(r.ok.subtitles.style).toBe(valid.subtitles.style);
    expect(r.ok.assets).toBe(valid.assets);
    expect(r.ok.format).toBe(valid.format);
    // Nothing changed: the valid project itself.
    expect(parseEdit(valid, fresh(valid))).toBe(valid);
  });

  it("fills defaults and drops unknown keys of what changed, as the whole validation does", () => {
    const valid = sample();
    const edit = fresh(valid) as Project & { clips: Record<string, unknown>[] };
    edit.clips.push({ id: "c9", asset: "a", track: "v2", start: 5, in: 0, out: 1, extra: true });
    const r = agree(valid, edit, "new clip") as { ok: Project };
    expect(r.ok.clips[3]).toMatchObject({ id: "c9", transform: { scale: 1 } });
    expect(r.ok.clips[3]).not.toHaveProperty("extra");
    expect(r.ok.clips.slice(0, 3).every((c, i) => c === valid.clips[i])).toBe(true);
  });

  it("refuses what the whole validation refuses, with the same issues", () => {
    const valid = sample();
    const cases: Record<string, (p: Project) => void> = {
      "unknown asset": (p) => void (p.clips[0].asset = "nope"),
      "unknown track": (p) => void (p.clips[1].track = "nope"),
      "out before in": (p) => void (p.clips[0].out = -1),
      "out and duration": (p) => void (p.clips[0].duration = 2),
      "image without duration": (p) => void delete p.clips[2].duration,
      "keyframes out of order": (p) => void (p.clips[1].keyframes!.opacity![1].t = 0),
      "opacity keyframe out of range": (p) => void (p.clips[1].keyframes!.opacity![1].v = 2),
      "cutout on an animation": (p) => {
        p.assets.push({ id: "hf", type: "hyperframes", path: "anim/index.html" } as Project["assets"][number]);
        p.clips.push({ ...fresh(p.clips[2]), id: "h1", asset: "hf", cutout: {} } as Project["clips"][number]);
      },
      "a changed clip takes the id of an unchanged one": (p) => void (p.clips[1].id = "c1"),
      "a new clip repeats an id": (p) => void p.clips.push({ ...fresh(p.clips[0]), start: 9 }),
      "the same clip twice": (p) => void p.clips.push(p.clips[0]),
      "a removed asset still used": (p) => void p.assets.splice(1, 1),
      "a removed track still used": (p) => void p.tracks.splice(1, 1),
      "a renamed track": (p) => void (p.tracks[0].id = "base"),
      "a repeated asset id": (p) => void p.assets.push(fresh(p.assets[0])),
      "caption ends before it starts": (p) => void (p.subtitles.items[2].end = 1),
      "negative start": (p) => void (p.clips[0].start = -1),
      "a bad color": (p) => void (p.subtitles.style.highlightColor = "orange"),
      "a bad frame rate": (p) => void (p.format.fps = 0),
      "a bad editor state": (p) => void (p.editor = { zoom: 1e9 }),
      "a clip that is not an object": (p) => void ((p.clips as unknown[])[1] = 7),
    };
    for (const [label, change] of Object.entries(cases)) {
      const edit = fresh(valid);
      change(edit);
      const r = agree(valid, edit, label);
      expect("issues" in r, label).toBe(true);
    }
  });

  it("agrees with the whole validation over many random edits, valid and invalid", () => {
    // A small fixed-seed generator: the same edits on every run.
    let seed = 20261213;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)];
    const number = () => pick([-1, 0, 0.5, 1, 2, 2.5, 3, 5, 8, 100]);
    const id = () => pick(["c1", "c2", "c3", "a", "logo", "v1", "v2", "s1", "new", "nope"]);
    const changes: ((p: Project) => void)[] = [
      (p) => p.clips.length && (pick(p.clips).start = number()),
      (p) => p.clips.length && (pick(p.clips).in = number()),
      (p) => p.clips.length && (pick(p.clips).out = pick([undefined, number()])),
      (p) => p.clips.length && (pick(p.clips).duration = pick([undefined, number()])),
      (p) => p.clips.length && (pick(p.clips).id = id()),
      (p) => p.clips.length && (pick(p.clips).asset = id()),
      (p) => p.clips.length && (pick(p.clips).track = id()),
      (p) => p.clips.length && (pick(p.clips).transform.scale = number()),
      (p) => p.clips.length && (pick(p.clips).speed = pick([undefined, number()])),
      (p) => p.clips.length && (pick(p.clips).keyframes = pick([undefined, { opacity: [{ t: number(), v: number(), ease: "linear" as const }, { t: number(), v: number(), ease: "linear" as const }] }])),
      (p) => p.clips.length && (pick(p.clips).cutout = pick([undefined, {}]) as Project["clips"][number]["cutout"]),
      (p) => p.clips.length && p.clips.splice(Math.floor(rnd() * p.clips.length), 1),
      (p) => p.clips.length && p.clips.push({ ...fresh(pick(p.clips)), id: id(), start: number() }),
      (p) => p.clips.reverse(),
      (p) => p.subtitles.items.length && (pick(p.subtitles.items).start = number()),
      (p) => p.subtitles.items.length && (pick(p.subtitles.items).end = number()),
      (p) => p.subtitles.items.length && (pick(p.subtitles.items).clip = pick([undefined, id()])),
      (p) => p.subtitles.items.length && (pick(p.subtitles.items).text = pick(["", "x", "two words"])),
      (p) => p.subtitles.items.length && p.subtitles.items.splice(Math.floor(rnd() * p.subtitles.items.length), 1),
      (p) => p.subtitles.items.push({ start: number(), end: number(), text: "new" } as Project["subtitles"]["items"][number]),
      (p) => (p.subtitles.style.fontSize = number()),
      (p) => (p.subtitles.hidden = rnd() < 0.5),
      (p) => p.tracks.length && (pick(p.tracks).id = id()),
      (p) => p.tracks.length > 1 && p.tracks.splice(Math.floor(rnd() * p.tracks.length), 1),
      (p) => p.assets.length && (pick(p.assets).id = id()),
      (p) => p.assets.length && (pick(p.assets).type = pick(["video", "image", "audio", "hyperframes"] as const)),
      (p) => p.assets.length > 1 && p.assets.splice(Math.floor(rnd() * p.assets.length), 1),
      (p) => (p.format.fps = pick([24, 30, 60, 0])),
      (p) => (p.duration = pick([undefined, number()])),
      (p) => (p.editor = pick([undefined, { playhead: number() }, { zoom: number() }])),
    ];
    let valid = sample();
    let accepted = 0;
    let refused = 0;
    for (let i = 0; i < 1500; i++) {
      const edit = fresh(valid);
      const n = 1 + Math.floor(rnd() * 3);
      for (let k = 0; k < n; k++) pick(changes)(edit);
      const r = agree(valid, edit, `edit ${i}`);
      if ("ok" in r) {
        accepted++;
        // Go on from the accepted edit now and then, so the edits pile up as in a session.
        if (rnd() < 0.3) valid = r.ok;
      } else refused++;
      // Start again from the sample before the project degenerates.
      if (i % 100 === 99) valid = sample();
    }
    // Both kinds really happened.
    expect(accepted).toBeGreaterThan(200);
    expect(refused).toBeGreaterThan(200);
  });
});
