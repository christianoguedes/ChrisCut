import { describe, expect, it } from "vitest";
import { learningDefault, noteAgain, forgetNote, styleKey, type StyleObs, type ObsHow } from "../src/core/learning.js";
import { lastValue, profileLines, styleDefault, STYLE_PROFILE_MAX } from "../src/core/style-profile.js";

const NOW = Date.UTC(2026, 11, 19);
/** Observations newest first, one edit each. */
function obs(rows: [string, ObsHow][], o: { kind?: "talk" | "footage"; field?: string; start?: number } = {}): StyleObs[] {
  return rows.map(([value, how], i) => ({ edit: `e${String(i + (o.start ?? 0)).padStart(8, "0")}`, kind: o.kind ?? "talk", field: o.field ?? "captions.lines", value, how, at: NOW - (i + (o.start ?? 0)) * 1000 }));
}
const opts = { crossKind: false, now: NOW };

describe("styleDefault: the worked examples of 7.2", () => {
  it("two kept, two result, one result → two, support 2, conf 0.75, likely", () => {
    const d = styleDefault(obs([["two", "kept"], ["two", "result"], ["one", "result"]]), "talk", "captions.lines", opts)!;
    expect(d.value).toBe("two");
    expect(d.support).toBe(2);
    expect(d.conf).toBeCloseTo(0.75, 2);
    expect(d.strength).toBe("likely");
  });
  it("a change of habit twice in a row → null, and lastValue gives the new value", () => {
    const o = obs([["one", "chose"], ["one", "chose"], ["two", "kept"], ["two", "kept"], ["two", "kept"]]);
    expect(styleDefault(o, "talk", "captions.lines", opts)).toBeNull();
    expect(lastValue(o, "talk", "captions.lines", opts)!.value).toBe("one");
  });
  it("one kept, one chose ×2, two kept ×3 → one, support 3, conf 0.66, likely", () => {
    const d = styleDefault(obs([["one", "kept"], ["one", "chose"], ["one", "chose"], ["two", "kept"], ["two", "kept"], ["two", "kept"]]), "talk", "captions.lines", opts)!;
    expect(d.value).toBe("one");
    expect(d.support).toBe(3);
    expect(Math.floor(d.conf * 100) / 100).toBe(0.65);
    expect(d.conf).toBeCloseTo(0.659, 2);
    expect(d.strength).toBe("likely");
  });
  it("yes kept ×4 → strong, conf 1", () => {
    const d = styleDefault(obs([["yes", "kept"], ["yes", "kept"], ["yes", "kept"], ["yes", "kept"]]), "talk", "captions.lines", opts)!;
    expect(d).toMatchObject({ value: "yes", support: 4, of: 4, conf: 1, strength: "strong" });
  });
});

describe("styleDefault rules", () => {
  it("a tie goes to the newest; one observation is null but lastValue gives it", () => {
    expect(styleDefault(obs([["a", "kept"], ["b", "kept"]]), "talk", "captions.lines", opts)).toBeNull();
    expect(styleDefault(obs([["a", "kept"]]), "talk", "captions.lines", opts)).toBeNull();
    expect(lastValue(obs([["a", "kept"]]), "talk", "captions.lines", opts)!.value).toBe("a");
  });
  it("crossKind borrows from the other kinds only when asked", () => {
    const o = [...obs([["x", "kept"]], { kind: "talk" }), ...obs([["y", "kept"], ["y", "kept"]], { kind: "footage", start: 1 })];
    expect(styleDefault(o, "talk", "captions.lines", opts)).toBeNull();
    expect(styleDefault(o, "talk", "captions.lines", { ...opts, crossKind: true })!.value).toBe("y");
  });
  it("an observation older than 365 days is ignored", () => {
    const o = obs([["a", "kept"], ["a", "kept"]]).map((x) => ({ ...x, at: NOW - 400 * 86_400_000 }));
    expect(styleDefault(o, "talk", "captions.lines", opts)).toBeNull();
    expect(lastValue(o, "talk", "captions.lines", opts)).toBeNull();
  });
  it("a tombstone hides its value; noteAgain twice brings it back", () => {
    const l = learningDefault();
    l.style.obs = obs([["two", "kept"], ["two", "kept"], ["two", "kept"]]);
    forgetNote(l, { what: "style", key: styleKey("talk", "captions.lines", "two"), at: NOW });
    expect(styleDefault(l.style.obs, "talk", "captions.lines", { ...opts, forgotten: l.forgotten })).toBeNull();
    expect(lastValue(l.style.obs, "talk", "captions.lines", { ...opts, forgotten: l.forgotten })).toBeNull();
    expect(noteAgain(l, "talk", "captions.lines", "two")).toBe(false);
    expect(noteAgain(l, "talk", "captions.lines", "two")).toBe(true);
    expect(styleDefault(l.style.obs, "talk", "captions.lines", { ...opts, forgotten: l.forgotten })!.value).toBe("two");
  });
});

describe("profileLines", () => {
  it("one line per kind with defaults, in the registry's order", () => {
    const l = learningDefault();
    l.style.obs = [
      ...obs([["two", "kept"], ["two", "kept"], ["one", "kept"]], { field: "captions.lines" }),
      ...obs([["yes", "kept"], ["yes", "kept"], ["yes", "kept"]], { field: "captions.on" }),
      ...obs([["yes", "kept"], ["yes", "kept"]], { kind: "footage", field: "music.on" }),
    ];
    l.style.summary = { text: "Short reels with yellow captions.", at: NOW, lang: "en" };
    expect(profileLines(l, NOW, ["captions.on", "captions.lines", "music.on"])).toEqual([
      "talk (3 edits): captions.on yes 3/3 · captions.lines two 2/3",
      "footage (2 edits): music.on yes 2/2",
      "in words: Short reels with yellow captions.",
    ]);
  });
  it("fits its budget with 30 fields", () => {
    const l = learningDefault();
    for (let f = 0; f < 30; f++) l.style.obs.push(...obs([["a-long-value-" + f, "kept"], ["a-long-value-" + f, "kept"], ["a-long-value-" + f, "kept"]], { field: `field.number.${f}` }));
    const lines = profileLines(l, NOW);
    expect(lines.join("\n").length).toBeLessThan(STYLE_PROFILE_MAX);
  });
});
