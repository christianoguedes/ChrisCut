/**
 * The proof that the journey learns (AI plan 14.2): a scripted person runs journeys through the
 * pure functions only — resolvePlan → the finals the person wants (kept when the proposal
 * matches, else chose) → observationsFor → applyObservations → registerEdit.
 */
import { describe, expect, it } from "vitest";
import { addJourneyRun, forgetNote, learningDefault, registerEdit, styleKey, type JourneyRun, type Learning } from "../src/core/learning.js";
import { fieldHow, JOURNEY_FIELDS, observationsFor, resolvePlan, routineReady, applyObservations, validateProposal, type JourneyContext, type JourneyPlan, type Proposal } from "../src/core/journey.js";
import type { EditFacts, EditKind } from "../src/core/edit-digest.js";
import type { EditDigest } from "../src/schema/project.js";

const T0 = Date.UTC(2026, 11, 1);
const HOUR = 3600_000;
type Persona = Record<string, string>;

const A: Persona = {
  "format.aspect": "9:16",
  "framing.on": "yes",
  "framing.framing": "tight",
  "captions.on": "yes",
  "captions.lines": "two",
  "captions.uppercase": "yes",
  "music.on": "no",
  "text.jumpZoom": "yes",
};
const B: Persona = { "format.aspect": "16:9", "music.on": "yes", "music.duck": "no", "framing.framing": "wide", "captions.lines": "word" };

/** The facts of an edit made the way the persona wants it. */
function factsOf(p: Persona, kind: EditKind): EditFacts {
  const yes = (k: string, d = "no") => (p[k] ?? d) === "yes";
  const [w, h] = (p["format.aspect"] ?? "9:16") === "16:9" ? [1920, 1080] : [1080, 1920];
  return {
    kind,
    format: { aspect: p["format.aspect"] ?? "9:16", width: w, height: h, fps: 30 },
    duration: 45,
    sources: { video: 1, image: 0, audio: 0, animation: 0 },
    cuts: { clips: 10, perMinute: 12, median: 3 },
    captions: yes("captions.on", kind === "talk" ? "yes" : "no")
      ? { count: 20, animation: "palavra", lines: (p["captions.lines"] ?? "two") as "two", font: "Inter", size: 0.033, uppercase: yes("captions.uppercase"), color: "#FFFFFF", highlight: "#FFD400", background: false, y: null }
      : null,
    music: yes("music.on") ? { tracks: 1, share: 1, volume: 0.1, ducked: p["music.duck"] !== "no" } : null,
    narration: null,
    voice: null,
    framing: yes("framing.on", kind === "talk" ? "yes" : "no") ? { clips: 2, follow: "person", framing: (p["framing.framing"] ?? "medium") as "tight", smoothness: 0.5 } : null,
    zooms: { jump: yes("text.jumpZoom", "yes") && kind === "talk" ? 3 : 0, keyframed: 0 },
    animations: { clips: 0, engines: [], names: [], lowerThirds: 0 },
    overlays: { video: 0, image: 0 },
    effects: { chroma: 0, cutout: 0, backdrop: 0, crop: 0, dissolves: 0, fades: 0 },
  };
}

class Sim {
  l: Learning = learningDefault();
  n = 0;
  ctx(kind: EditKind, request = ""): JourneyContext {
    const talk = kind === "talk";
    return {
      now: T0 + this.n * HOUR,
      lang: "en-US",
      scope: "video",
      newVideo: true,
      request,
      chosen: {},
      material: [{ id: "cam", type: "video", name: "a.mp4", seconds: 120, width: 1920, height: 1080, speech: talk ? "yes" : "no", transcript: talk }],
      frame: { aspect: "9:16", width: 1080, height: 1920 },
      facts: null,
      reuse: null,
      example: null,
      memories: [],
      learning: { edits: this.l.edits, obs: this.l.style.obs, runs: this.l.journey.runs, forgotten: this.l.forgotten },
      ready: { assistant: true, reframeModel: true, elevenLabs: "paid", voices: [], ownMusic: false, catalog: true },
    };
  }
  plan(kind: EditKind, asked: Proposal["asked"] = []): JourneyPlan {
    const c = this.ctx(kind, asked.map((a) => a.quote).join(" "));
    const prop: Proposal | null = asked.length ? { kind, asked, memory: [], suggested: [], script: { title: "T", seconds: 30, beats: [{ id: "b1", title: "All", seconds: 30, shows: "", how: "", uses: [] }] }, ask: null } : null;
    return resolvePlan(c, prop ? validateProposal(c, prop) : null);
  }
  /** One edit: plan, the person's finals, the run, the digest, the observations. */
  edit(p: Persona, kind: EditKind, asked: Proposal["asked"] = []): JourneyPlan {
    const plan = this.plan(kind, asked);
    const at = T0 + this.n * HOUR;
    const id = "e" + String(this.n).padStart(8, "0");
    const askedIds = new Set(asked.map((a) => a.field));
    const run: JourneyRun = {
      id: "j" + String(this.n).padStart(8, "0"),
      at,
      project: `/p/${id}.chris`,
      edit: id,
      kind,
      scope: "video",
      text: "",
      model: false,
      state: "built",
      steps: plan.steps.map((s) => {
        const want = p[`${s.id}.on`];
        return { id: s.id, proposed: s.on, final: want === undefined ? s.on : want === "yes" && s.applicable, visited: true, applicable: s.applicable };
      }),
      fields: Object.entries(p).map(([f, final]) => {
        const pf = plan.fields[f];
        return { id: f, proposed: pf?.value, usual: pf?.alternatives?.[0]?.value, source: pf?.source, final, how: fieldHow(pf?.value, final, askedIds.has(f) ? "asked" : "kept") };
      }),
    };
    addJourneyRun(this.l, run);
    const facts = factsOf(p, kind);
    const d: EditDigest = { v: 1, id, key: "k" + this.n, first: at, at, rendered: at, renders: 1, facts };
    expect(registerEdit(this.l, d, run.project, { fileExists: () => true })).toBe(id);
    applyObservations(this.l, id, kind, observationsFor(facts, null, run), at);
    this.n++;
    return plan;
  }
}

const right = (plan: JourneyPlan, p: Persona) => Object.entries(p).filter(([f, v]) => plan.fields[f]?.value === v).length / Object.keys(p).length;

describe("the journey learns (simulated person)", () => {
  it("persona A, five talk edits from an empty store", () => {
    const s = new Sim();
    const defaults = Object.entries(A).filter(([f, v]) => s.plan("talk").fields[f]?.value === v).map(([f]) => f);
    const shares = [1, 2, 3, 4, 5].map(() => right(s.edit(A, "talk"), A));
    expect(shares[0]).toBe(defaults.length / Object.keys(A).length);
    expect(shares[0]).toBeLessThan(1);
    expect(shares[1]).toBeGreaterThanOrEqual(0.8);
    expect(shares.slice(2)).toEqual([1, 1, 1]);
  });

  it("music added by hand in edit 1: offered from the next one on, never put in unasked", () => {
    const s = new Sim();
    const A2 = { ...A, "music.on": "yes" };
    expect(s.edit(A2, "talk").fields["music.on"].value).toBe("no");
    expect(s.edit(A2, "talk").fields["music.on"]).toMatchObject({ value: "no", alternatives: [{ value: "yes", source: "last-edit" }] });
    expect(s.edit(A2, "talk").fields["music.on"]).toMatchObject({ value: "no", alternatives: [{ value: "yes", source: "profile" }] });
    // Taking the offer up every time is the usual: the shortcut is still earned.
    s.edit(A2, "talk");
    expect(routineReady(s.l.journey.runs, "talk")).toBe(true);
  });

  it("a change of habit: last edit at once, the profile later; the routine follows", () => {
    const s = new Sim();
    for (let i = 1; i <= 3; i++) s.edit(A, "talk");
    expect(routineReady(s.l.journey.runs, "talk")).toBe(false); // edit 1 was mostly chosen by hand
    s.edit(A, "talk");
    expect(routineReady(s.l.journey.runs, "talk")).toBe(true); // edits 2–4 clean
    s.edit(A, "talk");
    const A1 = { ...A, "captions.lines": "one" };
    expect(s.edit(A1, "talk").fields["captions.lines"].value).toBe("two"); // edit 6: changed by hand
    expect(routineReady(s.l.journey.runs, "talk")).toBe(false);
    // Edit 7: the change of mind leads at once, until "one" becomes the habit.
    expect(s.edit(A1, "talk").fields["captions.lines"]).toMatchObject({ value: "one", source: "last-edit" });
    expect(s.edit(A1, "talk").fields["captions.lines"]).toMatchObject({ value: "one", source: "last-edit" }); // edit 8
    expect(routineReady(s.l.journey.runs, "talk")).toBe(false);
    expect(s.edit(A1, "talk").fields["captions.lines"]).toMatchObject({ value: "one", source: "last-edit" }); // edit 9
    expect(routineReady(s.l.journey.runs, "talk")).toBe(true); // edits 7–9 clean
    expect(s.plan("talk").fields["captions.lines"]).toMatchObject({ value: "one", source: "profile" }); // edit 10
  });

  it("a request against a habit is an exception: the habit is still proposed next time", () => {
    const s = new Sim();
    const A2 = { ...A, "music.on": "yes" };
    for (let i = 0; i < 3; i++) s.edit(A2, "talk");
    s.edit({ ...A2, "music.on": "no" }, "talk", [{ field: "music.on", value: "no", quote: "no music this time" }]);
    expect(s.plan("talk").fields["music.on"]).toMatchObject({ value: "no", alternatives: [{ value: "yes", source: "profile" }] });
  });

  it("a forgotten value is never proposed until chosen by hand twice", () => {
    const s = new Sim();
    for (let i = 0; i < 5; i++) s.edit(A, "talk");
    forgetNote(s.l, { what: "style", key: styleKey("talk", "captions.lines", "two"), at: T0 + 5 * HOUR });
    const p6 = s.edit(A, "talk");
    expect(p6.fields["captions.lines"]?.value).not.toBe("two");
    const p7 = s.edit(A, "talk");
    expect(p7.fields["captions.lines"]?.value).not.toBe("two");
    expect(s.plan("talk").fields["captions.lines"]?.value).toBe("two");
  });

  it("kinds do not leak, except cross-kind fields with no observation of that kind", () => {
    const only = new Sim();
    const mixed = new Sim();
    for (let i = 0; i < 3; i++) {
      only.edit(A, "talk");
      only.n++;
      only.n++;
      mixed.edit(A, "talk");
      mixed.edit(B, "footage");
      mixed.edit(B, "footage");
    }
    const a = only.plan("talk");
    const m = mixed.plan("talk");
    for (const f of JOURNEY_FIELDS) {
      const talkObs = mixed.l.style.obs.filter((o) => o.kind === "talk" && o.field === f.id).length;
      if (!f.crossKind || talkObs >= 2) expect(m.fields[f.id]?.value, f.id).toBe(a.fields[f.id]?.value);
    }
    // music.duck is cross-kind and the talk edits never had music: B's habit shows through.
    expect(m.fields["music.duck"]).toMatchObject({ value: "no", source: "profile" });
    expect(a.fields["music.duck"]).toMatchObject({ value: "yes", source: "default" });
  });
});
