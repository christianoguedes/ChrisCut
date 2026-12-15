import { describe, expect, it } from "vitest";
import {
  briefChecks,
  briefCredits,
  briefPrompt,
  castAfterApproval,
  castToToy,
  fitDurations,
  fitScenesToVoice,
  lockScene,
  mergeSuggestion,
  parseBrief,
  sceneStarts,
  speechSeconds,
  ttsText,
  type AnimBrief,
  type AnimBriefInput,
} from "../src/core/anim-brief.js";
import { CastMemberSchema, parseProject, type CastMember } from "../src/schema/project.js";

const voice = (id: string, extra: Record<string, unknown> = {}) => ({ voiceId: id, name: id, category: "own" as const, ...extra });

function brief(over: Partial<AnimBriefInput> = {}): AnimBrief {
  return parseBrief({
    name: "Savings",
    duration: 10,
    roles: [
      { id: "ana", role: "the saver", member: { id: "ana", name: "Ana", look: { hair: "bun" }, voice: voice("v-clara", { tone: "excited" }) } },
      { id: "leo", role: "the doubter", castId: "leo" },
    ],
    scenes: [
      { id: "s1", dur: 2, line: "Hundred a month?", speaker: "leo", who: ["leo"] },
      { id: "s2", dur: 2, line: "For ten years.", speaker: "ana", who: ["ana"] },
      { id: "s3", dur: 3, line: "", who: ["ana", "leo"], recipe: "count-up" },
      { id: "s4", dur: 1, line: "Wow", speaker: "leo" },
      { id: "s5", dur: 2, line: "Start today.", speaker: "narrator" },
    ],
    voice: { mode: "eleven", narrator: voice("v-rafael") },
    ...over,
  });
}
const cast: CastMember[] = [CastMemberSchema.parse({ id: "leo", name: "Leo", look: { body: "adult", skin: "#7b4a31", hair: "tuft", hairColor: "#1b1b1f", shirt: "#4f86c6", pants: "#2a2f3a", shoes: "#222222" }, voice: { voiceId: "v-rafael", name: "Rafael", category: "own", tone: "skeptical", speed: 0.95, variation: "natural" } })];

describe("anim brief: durations", () => {
  it("fits the free scenes to the target, half seconds, the person's durations untouched", () => {
    const b = brief();
    const scenes = [...b.scenes];
    scenes[2] = lockScene({ ...scenes[2], dur: 4 }, "dur");
    for (const target of [7, 10, 12.5, 15, 30]) {
      const out = fitDurations(scenes, target);
      expect(out.reduce((a, s) => a + s.dur, 0)).toBeCloseTo(target, 6);
      expect(out[2].dur).toBe(4);
      for (const s of out) expect((s.dur * 2) % 1).toBe(0);
      for (const s of out) expect(s.dur).toBeGreaterThanOrEqual(0.5);
    }
  });

  it("leaves the scenes alone when the locked ones alone pass the target, and the check says so", () => {
    const b = brief();
    b.scenes = b.scenes.map((s) => lockScene({ ...s, dur: 3 }, "dur"));
    expect(fitDurations(b.scenes, 10)).toEqual(b.scenes);
    expect(briefChecks(b, { cast: [...cast] }).map((c) => c.id)).toContain("lockedTooLong");
  });

  it("scene starts", () => {
    expect(sceneStarts(brief().scenes)).toEqual([0, 2, 4, 7, 8]);
  });
});

describe("anim brief: voice", () => {
  it("the text sent to text to speech carries the tone tag on the expressive model only", () => {
    expect(ttsText("For ten years.", "excited", "expressive")).toBe("[excited] For ten years.");
    expect(ttsText("For ten years.", "excited", "fast")).toBe("For ten years.");
    expect(ttsText("  ", "calm", "expressive")).toBe("");
    expect(ttsText("[whispers] secret", "laughing", "expressive")).toBe("[laughs] secret");
  });

  it("speech estimate and credits", () => {
    expect(speechSeconds("x".repeat(29))).toBeCloseTo(2, 6);
    expect(speechSeconds("x".repeat(29), 0.8)).toBeCloseTo(2.5, 6);
    const b = brief();
    // s1 leo skeptical (cast default), s2 ana excited, s4 leo skeptical, s5 narrator (no tone).
    const expected = "[skeptical] Hundred a month?".length + "[excited] For ten years.".length + "[skeptical] Wow".length + "Start today.".length;
    expect(briefCredits(b, [...cast])).toBe(expected);
    expect(briefCredits({ ...b, voice: { ...b.voice, model: "fast" } }, [...cast])).toBeLessThan(expected / 2 + 3);
  });

  it("fits the scenes to their voices, spare time on the silent scene", () => {
    const b = brief();
    b.scenes[1] = { ...b.scenes[1], line: "For ten long years, every single month, without missing one." };
    const out = fitScenesToVoice(b, { cast: [...cast] });
    expect(out[1].dur).toBeGreaterThanOrEqual(speechSeconds(b.scenes[1].line));
    const real = fitScenesToVoice(b, { cast: [...cast], voiceSeconds: { s1: 1.2, s2: 1.4, s4: 0.4, s5: 1 } });
    expect(real.reduce((a, s) => a + s.dur, 0)).toBeCloseTo(10, 6);
    expect(real[2].dur).toBeGreaterThan(3);
  });
});

describe("anim brief: checks", () => {
  it("a good brief has only the free plan's licence note", () => {
    const checks = briefChecks(brief(), { cast: [...cast], tier: "free", creditsLeft: 9000 });
    expect(checks.map((c) => c.id)).toEqual(["freeLicense"]);
  });

  it("finds what blocks the approval and what only warns", () => {
    const b = brief();
    b.scenes[0] = { ...b.scenes[0], dur: 0.5, line: "A very long sentence that will never fit in half a second of voice" };
    b.scenes[4] = { ...b.scenes[4], dur: 3.5 };
    b.roles[0] = { ...b.roles[0], member: { ...b.roles[0].member!, voice: { ...b.roles[0].member!.voice!, category: "library" } } };
    const checks = briefChecks(b, { cast: [...cast], tier: "free", creditsLeft: 10, voiceSeconds: { s1: 9 } });
    const ids = checks.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["voiceFit", "libraryOnFree", "credits", "voiceTotal"]));
    expect(checks.find((c) => c.id === "libraryOnFree")?.level).toBe("error");
    expect(checks.find((c) => c.id === "voiceFit")?.scene).toBe(0);
  });

  it("a speaker without a voice, unknown roles and reading speed without voice", () => {
    expect(briefChecks(brief(), { cast: [] }).map((c) => c.id)).toContain("noVoice");
    const b = brief({ voice: { mode: "none" } });
    b.scenes[3] = { ...b.scenes[3], line: "This is far too much text to read in a single second on screen", who: ["zoe"] };
    const ids = briefChecks(b, { cast: [...cast] }).map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["reading", "unknownRole"]));
    expect(ids).not.toContain("voiceFit");
  });

  it("the number check warns", () => {
    const b = brief({ numberCheck: { ok: false, note: "R$100 a month for 10 years at 0.5% is R$16,388" } });
    expect(briefChecks(b, { cast: [...cast] }).find((c) => c.id === "numbers")?.values?.note).toContain("16,388");
  });
});

describe("anim brief: AI suggestions respect the person", () => {
  it("keeps locked fields and scenes, fits the rest", () => {
    const cur = brief();
    cur.scenes[1] = lockScene({ ...cur.scenes[1], line: "My own words." }, "line");
    cur.scenes[2] = lockScene({ ...cur.scenes[2], dur: 4 }, "dur");
    cur.fields = [{ id: "total", label: "Total", value: "R$16.388", source: "typed", locked: true }];
    const sug = brief({
      scenes: [
        { id: "s1", dur: 3, line: "New one", speaker: "leo" },
        { id: "s2", dur: 3, line: "AI rewrite", speaker: "ana", tone: "calm" },
        { id: "s9", dur: 3, line: "Fresh" },
      ],
      fields: [{ id: "total", label: "Total", value: "R$16.500" }],
      roles: [{ id: "ana", castId: null }, { id: "bia", castId: null }],
    });
    const out = mergeSuggestion(cur, sug);
    expect(out.scenes.find((s) => s.id === "s2")?.line).toBe("My own words.");
    expect(out.scenes.find((s) => s.id === "s2")?.tone).toBe("calm");
    expect(out.scenes.find((s) => s.id === "s3")?.dur).toBe(4);
    expect(out.scenes.reduce((a, s) => a + s.dur, 0)).toBeCloseTo(10, 6);
    expect(out.fields[0].value).toBe("R$16.388");
    // Ana was already a cast member: she stays; Leo is played by the project's cast and stays too.
    expect(out.roles.find((r) => r.id === "ana")?.member?.name).toBe("Ana");
    expect(out.roles.map((r) => r.id)).toEqual(expect.arrayContaining(["ana", "bia", "leo"]));
  });
});

describe("anim brief: cast", () => {
  it("maps a cast member to the 3D kit's options", () => {
    const toy = castToToy(cast[0]);
    expect(toy).toEqual({ scale: 1, skin: 0x7b4a31, hair: "tuft", hairColor: 0x1b1b1f, shirt: 0x4f86c6, pants: 0x2a2f3a, shoes: 0x222222 });
  });

  it("approval adds the new members to the project's cast, which the project file keeps", () => {
    const next = castAfterApproval(brief(), [...cast]);
    expect(next.map((c) => c.id)).toEqual(["leo", "ana"]);
    const p = parseProject({ cast: next, narrator: { voiceId: "v-rafael" } });
    expect(p.cast?.[1].look.hair).toBe("bun");
    expect(p.narrator?.speed).toBe(1);
    expect(() => parseProject({ cast: [next[0], next[0]] })).toThrow(/duplicate id/);
  });
});

describe("anim brief: the assistant's message", () => {
  it("says it is approved, the mode, the cast for TOY.character, the scenes and the voice files", () => {
    const b = brief({ dim: "3d", gen: "editable", range: { start: 12, end: 22 } });
    const msg = briefPrompt(b, { folder: "animations/savings", voices: [{ scene: "s2", file: "s2.mp3", seconds: 1.4 }], cast: [...cast] });
    expect(msg).toContain("already approved");
    expect(msg).toContain("EDITABLE");
    expect(msg).toContain(`"skin":${0x7b4a31}`);
    expect(msg).toContain('Ana says: "For ten years."');
    expect(msg).toContain("voice/s2.mp3");
    expect(msg).toContain("from 12s to 22s");
    expect(briefPrompt({ ...b, gen: "ai" }, { folder: "x", voices: [] })).toContain("AI ONLY");
  });
});
