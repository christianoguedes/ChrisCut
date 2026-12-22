/**
 * `learning.json`: what the app remembers of how the person works. The pure part
 * (src/core/learning.ts), the store and its routes (src/server/learning.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebSocket } from "ws";
import { makeSample } from "../examples/make-sample.js";
import {
  addChip,
  addRun,
  candidateLines,
  chipPlacement,
  chipsFor,
  chipStats,
  dropCandidates,
  findChip,
  hasPreferenceMarker,
  lastRunOf,
  learningDefault,
  MAX_CHIPS,
  MAX_RUNS,
  noteCandidate,
  parseLearning,
  recentRequests,
  type LearnedRun,
  type Learning,
} from "../src/core/learning.js";
import { AUTO_EDIT_CHIPS } from "../src/core/auto-edit.js";
import { t } from "../src/i18n/index.js";
import { LearningStore } from "../src/server/learning.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import { fakeAgent } from "./fake-agent.js";
import { freshDir } from "./helpers.js";

const run = (o: Partial<LearnedRun> = {}): LearnedRun => ({ at: 1, project: "/p/a.chris", on: [], shown: AUTO_EDIT_CHIPS.map((c) => c.id), text: "", creativity: 2, style: "auto", refinements: [], ...o });

describe("learning (pure)", () => {
  it("the default; a broken value starts over; a wrong field falls back alone", () => {
    expect(learningDefault()).toEqual({ version: 1, autoEdit: { creativity: 2, style: "auto", runs: [], chips: [] }, memory: {}, candidates: [], edits: [], style: { obs: [], summary: null }, journey: { runs: [] }, asks: [], forgotten: [] });
    expect(parseLearning("nonsense")).toEqual(learningDefault());
    expect(parseLearning(null)).toEqual(learningDefault());
    const l = parseLearning({ version: 1, autoEdit: { creativity: 9, style: "reels", runs: "x", chips: [] }, memory: {}, candidates: [] });
    expect(l.autoEdit).toMatchObject({ creativity: 2, style: "reels", runs: [] });
  });

  it("runs: the oldest goes after MAX_RUNS; the newest of a project; the recent requests", () => {
    const l = learningDefault();
    for (let i = 0; i < MAX_RUNS + 1; i++) addRun(l, run({ at: i, text: i % 2 ? `request ${i}` : "", project: i % 3 ? "/p/a.chris" : "/p/b.chris" }));
    expect(l.autoEdit.runs).toHaveLength(MAX_RUNS);
    expect(l.autoEdit.runs[0].at).toBe(1);
    expect(lastRunOf(l, "/p/b.chris")!.at).toBe(30);
    expect(lastRunOf(l, "/p/none.chris")).toBeUndefined();
    // Newest first, the empty ones left out, at most five.
    expect(recentRequests(l)).toEqual(["request 29", "request 27", "request 25", "request 23", "request 21"]);
    const long = learningDefault();
    addRun(long, run({ text: "x".repeat(500) }));
    expect(long.autoEdit.runs[0].text).toHaveLength(300);
    expect(recentRequests(long)[0]).toHaveLength(160);
  });

  it("custom options: by scope and project, the same label once, at most MAX_CHIPS", () => {
    const l = learningDefault();
    const g = addChip(l, { label: "Logo in the corner", meaning: "the logo top right for the whole video", scope: "global", project: "/p/a.chris", by: "assistant" });
    const p = addChip(l, { label: "Client sting", meaning: "end with the client's sting from the resources", scope: "project", project: "/p/a.chris", by: "person" });
    expect(g.id).toMatch(/^x[a-z0-9]{6}$/);
    expect(g.project).toBeUndefined();
    expect(p.project).toBe("/p/a.chris");
    expect(chipsFor(l, "/p/a.chris").map((c) => c.id)).toEqual([g.id, p.id]);
    expect(chipsFor(l, "/p/b.chris").map((c) => c.id)).toEqual([g.id]);
    expect(findChip(l, "  logo IN the corner ", "global", "/p/b.chris")?.id).toBe(g.id);
    expect(findChip(l, "Client sting", "project", "/p/b.chris")).toBeUndefined();
    for (let i = l.autoEdit.chips.length; i < MAX_CHIPS; i++) addChip(l, { label: `Option ${i}`, meaning: "something to do in every video", scope: "global", project: "", by: "person" });
    expect(() => addChip(l, { label: "One more", meaning: "something to do in every video", scope: "global", project: "", by: "person" })).toThrow(/24 custom options/);
  });

  it("chipStats: how often an option was on in the last 10 runs that showed it", () => {
    const runs = [
      ...Array.from({ length: 12 }, (_, i) => run({ at: i, on: i >= 9 ? ["bestTakes"] : [] })),
      run({ at: 20, shown: ["captions"], on: ["captions"] }),
    ];
    const s = chipStats(runs);
    expect(s.get("bestTakes")).toMatchObject({ uses: 3, shown: 10, rate: 0.3 });
    // The last run did not show "hook": it does not count for it.
    expect(s.get("hook")).toMatchObject({ uses: 0, shown: 10 });
    expect(s.get("captions")).toMatchObject({ uses: 1, shown: 10 });
  });

  it("chipPlacement: by use, never the three fixed ones, and what is on stays in the main row", () => {
    const chips = AUTO_EDIT_CHIPS;
    const builtInMain = chips.filter((c) => !c.more).map((c) => c.id as string);
    // No history: the built-in rows.
    expect(chipPlacement([], chips, []).main).toEqual(builtInMain);
    // On in 3 of the last 10: "bestTakes" (behind "more…") comes to the main row; with 2 it stays.
    const three = Array.from({ length: 10 }, (_, i) => run({ at: i, on: i < 3 ? ["bestTakes"] : [] }));
    expect(chipPlacement(three, chips, []).main).toContain("bestTakes");
    expect(chipPlacement(three.slice(1), chips, []).more).toContain("bestTakes");
    // Shown 8 times and never on: "hook" goes behind "more…"; captions, duration and music never do.
    const eight = Array.from({ length: 8 }, (_, i) => run({ at: i }));
    const placed = chipPlacement(eight, chips, []);
    expect(placed.more).toContain("hook");
    for (const id of ["captions", "duration", "music"]) expect(placed.main, id).toContain(id);
    expect(chipPlacement(eight.slice(1), chips, []).main).toContain("hook");
    // What is on right now is always in the main row.
    expect(chipPlacement(eight, chips, ["hook", "speechZoom"]).main).toEqual(expect.arrayContaining(["hook", "speechZoom"]));
    // The order inside a row is the built-in order.
    const main = chipPlacement(three, chips, []).main;
    expect(main).toEqual(chips.map((c) => c.id as string).filter((id) => main.includes(id)));
  });

  it("candidates: a project preference seen in other projects, listed for a project that has not shown it", () => {
    const l = learningDefault();
    const c = noteCandidate(l, { text: "Captions in capitals, one line at a time.", kind: "style", project: "/p/a.chris", at: 1 });
    expect(c.id).toMatch(/^c[a-z0-9]{6}$/);
    // The same preference in another project is the same candidate.
    expect(noteCandidate(l, { text: "captions in capitals, one line at a time", kind: "style", project: "/p/b.chris", at: 2 }).id).toBe(c.id);
    noteCandidate(l, { text: "No music under interviews", kind: "workflow", project: "/p/a.chris", at: 3 });
    expect(l.candidates).toHaveLength(2);
    expect(l.candidates[0].projects).toEqual(["/p/a.chris", "/p/b.chris"]);
    expect(candidateLines(l, "/p/a.chris")).toEqual([]);
    expect(candidateLines(l, "/p/b.chris")).toEqual([expect.stringMatching(/^- \[c[a-z0-9]{6}\] No music under interviews \(workflow; 1 project\)$/)]);
    expect(candidateLines(l, "/p/c.chris")).toEqual([
      expect.stringMatching(/^- \[c[a-z0-9]{6}\] No music under interviews \(workflow; 1 project\)$/),
      `- [${c.id}] Captions in capitals, one line at a time. (style; 2 projects)`,
    ]);
    dropCandidates(l, { id: c.id });
    dropCandidates(l, { text: "no music under interviews." });
    expect(l.candidates).toEqual([]);
  });

  it("the words of a lasting preference, in the four languages", () => {
    for (const s of ["Always put my logo at the end", "from now on, no dissolves", "Prefiro legendas amarelas", "nunca use música", "De ahora en adelante sin música", "我更喜欢大字幕", "don't use that font again"]) expect(hasPreferenceMarker(s), s).toBe(true);
    for (const s of ["make it shorter", "corta as pausas", "más corto", "换一首音乐"]) expect(hasPreferenceMarker(s), s).toBe(false);
  });
});

describe("the learning store and its routes", () => {
  let srv: RunningServer;
  let dir: string;
  const events: string[] = [];
  const agent = fakeAgent();
  const json = async <T>(method: string, url: string, body?: unknown) => {
    const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, body: (await r.json()) as T };
  };

  beforeAll(async () => {
    dir = await freshDir("learning");
    srv = await startServer({ projectFile: await makeSample(dir, { long: false }), port: 0, log: false, agentQuery: agent.query, agentAuthStatus: async () => ({ loggedIn: true, authMethod: "claude.ai" }) });
    const ws = new WebSocket(srv.url.replace("http", "ws") + "/api/events");
    ws.on("message", (d) => events.push((JSON.parse(String(d)) as { type: string }).type));
    await new Promise((r) => ws.once("open", r));
    afterAll(() => ws.close());
  });
  afterAll(async () => {
    await srv?.close();
  });

  it("a missing file is the default; a broken one starts over; two updates at once both land", async () => {
    const file = path.join(dir, "store", "learning.json");
    let told = 0;
    const store = new LearningStore(
      () => file,
      () => told++,
    );
    expect(await store.read()).toEqual(learningDefault());
    await Promise.all([
      store.update((l) => void (l.autoEdit.creativity = 3)),
      store.update((l) => void (l.autoEdit.style = "vlog")),
      store.update((l) => void addRun(l, run({ text: "x" }))),
    ]);
    const saved = JSON.parse(await readFile(file, "utf8")) as Learning;
    expect(saved.autoEdit).toMatchObject({ creativity: 3, style: "vlog", runs: [{ text: "x" }] });
    expect(told).toBe(3);
    // A change that throws writes nothing, and the next one still works.
    await expect(store.update(() => { throw new Error("no"); })).rejects.toThrow("no");
    expect((await store.read()).autoEdit.creativity).toBe(3);
    await writeFile(file, "{ broken", "utf8");
    expect(await store.read()).toEqual(learningDefault());
    expect((await store.update((l) => void (l.autoEdit.creativity = 4))).autoEdit.creativity).toBe(4);
  });

  it("GET gives it all; PATCH saves the level, the style and the last marks, and tells every window", async () => {
    expect((await json<Learning>("GET", "/api/learning")).body).toEqual(learningDefault());
    const last = { on: ["captions", "music", "hook"], duration: 40, seconds: 40, reframeTarget: "9:16", more: true };
    const r = await json<Learning>("PATCH", "/api/learning/auto-edit", { creativity: 3, style: "reels", last });
    expect(r.status).toBe(200);
    expect(r.body.autoEdit).toMatchObject({ creativity: 3, style: "reels", last });
    expect((await json<Learning>("GET", "/api/learning")).body.autoEdit.last).toEqual(last);
    await expect.poll(() => events.includes("learning")).toBe(true);
    // Only what is given changes.
    expect((await json<Learning>("PATCH", "/api/learning/auto-edit", { style: "auto" })).body.autoEdit).toMatchObject({ creativity: 3, style: "auto", last });
  });

  it("a wrong value is refused whole", async () => {
    const tooMany = { on: Array.from({ length: 61 }, (_, i) => `id${i}`), duration: null, seconds: 30, more: false };
    for (const body of [{ last: tooMany }, { creativity: 5 }, { style: "nope" }, { last: { on: ["x".repeat(41)], duration: null, seconds: 30, more: false } }, { other: 1 }]) {
      const r = await json<{ error: string }>("PATCH", "/api/learning/auto-edit", body);
      expect(r.status, JSON.stringify(body).slice(0, 40)).toBe(400);
      expect(r.body.error).toBeTruthy();
    }
    expect((await json<Learning>("GET", "/api/learning")).body.autoEdit).toMatchObject({ creativity: 3, style: "auto" });
  });

  it("the person's own options: added, not twice, removed", async () => {
    const chip = { label: "Logo in the corner", meaning: "my logo top right for the whole video", scope: "global" };
    const a = await json<Learning>("POST", "/api/learning/chips", chip);
    expect(a.status).toBe(201);
    expect(a.body.autoEdit.chips).toEqual([expect.objectContaining({ ...chip, by: "person" })]);
    expect((await json<Learning>("POST", "/api/learning/chips", { ...chip, label: "logo in the CORNER" })).body.autoEdit.chips).toHaveLength(1);
    // A project's own option carries the project file.
    const b = await json<Learning>("POST", "/api/learning/chips", { ...chip, label: "Client sting", scope: "project" });
    expect(b.body.autoEdit.chips[1].project).toBe(path.join(dir, "Exemplo.chris"));
    expect((await json("POST", "/api/learning/chips", { label: "x", meaning: "short", scope: "global" })).status).toBe(400);
    const gone = await json<Learning>("DELETE", `/api/learning/chips/${a.body.autoEdit.chips[0].id}`);
    expect(gone.body.autoEdit.chips.map((c) => c.label)).toEqual(["Client sting"]);
    // At most 24: one more is refused, in the person's language, and nothing is written.
    for (let i = 1; i < 24; i++) expect((await json("POST", "/api/learning/chips", { ...chip, label: `Option ${i}` })).status).toBe(201);
    const full = await json<{ error: string }>("POST", "/api/learning/chips", { ...chip, label: "One too many" });
    expect(full.status).toBe(409);
    expect(full.body.error).toBe(t("autoEdit.chipsFull", { max: 24 }));
    expect((await json<Learning>("GET", "/api/learning")).body.autoEdit.chips).toHaveLength(24);
    // One that already exists is still answered as it is.
    expect((await json("POST", "/api/learning/chips", { ...chip, label: "option 5" })).status).toBe(201);
  });
});

describe("learning: the index of edits (7.1), observations, tombstones", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const dig = (id: string, rendered: number, o: Partial<import("../src/schema/project.js").EditDigest> = {}) => ({ v: 1 as const, id, key: "k", first: 1, at: rendered, rendered, renders: 1, title: "T " + id, kind: "talk" as const, line: "line", ...o });

  it("registerEdit: replace, copy, move, the 3 newest whole, the 31st dropped with its observations", async () => {
    const { registerEdit, setObs, EDITS_FULL, MAX_EDITS } = await import("../src/core/learning.js");
    const l = learningDefault();
    const exists = new Set<string>(["/a.chris"]);
    const o = { fileExists: (f: string) => exists.has(f) };
    expect(registerEdit(l, dig("e00000001", 10), "/a.chris", o)).toBe("e00000001");
    expect(registerEdit(l, dig("e00000001", 20, { title: "again" }), "/a.chris", o)).toBe("e00000001");
    expect(l.edits).toHaveLength(1);
    expect(l.edits[0].title).toBe("again");
    // Same id, another file, the old one still there: a copy gets a new id.
    const copy = registerEdit(l, dig("e00000001", 30), "/b.chris", { ...o, newId: () => "e0000copy" });
    expect(copy).toBe("e0000copy");
    expect(l.edits.map((e) => e.file).sort()).toEqual(["/a.chris", "/b.chris"]);
    // Same id, another file, the old one gone: the entry follows the file.
    exists.delete("/a.chris");
    expect(registerEdit(l, dig("e00000001", 40), "/c.chris", o)).toBe("e00000001");
    expect(l.edits.find((e) => e.id === "e00000001")!.file).toBe("/c.chris");
    for (let i = 0; i < 4; i++) registerEdit(l, dig(`e1000000${i}`, 100 + i), `/x${i}.chris`, o);
    expect(l.edits.slice(0, EDITS_FULL).every((e) => !!e.digest)).toBe(true);
    expect(l.edits.slice(EDITS_FULL).every((e) => !e.digest && e.reuse)).toBe(true);
    // The 31st is dropped, with its observations.
    const m = learningDefault();
    for (let i = 0; i < MAX_EDITS; i++) {
      const id = `e2${String(i).padStart(7, "0")}`;
      registerEdit(m, dig(id, 1000 + i), `/m${i}.chris`, o);
      setObs(m, id, "talk", [{ field: "captions.on", value: "yes", how: "kept" }], Date.now());
    }
    registerEdit(m, dig("e2newest0", 5000), "/new.chris", o);
    expect(m.edits).toHaveLength(MAX_EDITS);
    expect(m.edits.some((e) => e.id === "e20000000")).toBe(false);
    expect(m.style.obs.some((x) => x.edit === "e20000000")).toBe(false);
  });

  it("resetAt and edit tombstones keep a digest out; off removes the entry", async () => {
    const { registerEdit, forgetNote } = await import("../src/core/learning.js");
    const l = learningDefault();
    const o = { fileExists: () => true };
    l.resetAt = 50;
    expect(registerEdit(l, dig("e00000001", 40), "/a.chris", o)).toBeNull();
    expect(registerEdit(l, dig("e00000001", 60), "/a.chris", o)).toBe("e00000001");
    forgetNote(l, { what: "edit", key: "e00000002", at: 1 });
    expect(registerEdit(l, dig("e00000002", 70), "/b.chris", o)).toBeNull();
    expect(registerEdit(l, dig("e00000001", 80, { off: true }), "/a.chris", o)).toBeNull();
    expect(l.edits).toHaveLength(0);
  });

  it("setObs replaces an edit's observations and caps 12 per kind and field", async () => {
    const { setObs, MAX_OBS_PER_FIELD } = await import("../src/core/learning.js");
    const l = learningDefault();
    const now = Date.now();
    for (let i = 0; i < 20; i++) setObs(l, `e${String(i).padStart(8, "0")}`, "talk", [{ field: "captions.on", value: "yes", how: "kept" }], now + i);
    expect(l.style.obs).toHaveLength(MAX_OBS_PER_FIELD);
    setObs(l, "e00000019", "talk", [{ field: "captions.on", value: "no", how: "chose" }, { field: "music.on", value: "no", how: "result" }], now + 30);
    expect(l.style.obs.filter((x) => x.edit === "e00000019").map((x) => x.value)).toEqual(["no", "no"]);
  });

  it("an old learning.json parses with the new defaults; a broken edits field resets alone", () => {
    const old = parseLearning({ version: 1, autoEdit: { creativity: 3, style: "auto", runs: [], chips: [] }, memory: {}, candidates: [] });
    expect(old.edits).toEqual([]);
    expect(old.style).toEqual({ obs: [], summary: null });
    expect(old.journey).toEqual({ runs: [] });
    expect(old.forgotten).toEqual([]);
    const broken = parseLearning({ version: 1, autoEdit: { creativity: 3, style: "auto", runs: [], chips: [] }, edits: "nope", forgotten: [{ what: "memory", key: "x", at: 1 }] });
    expect(broken.edits).toEqual([]);
    expect(broken.autoEdit.creativity).toBe(3);
    expect(broken.forgotten).toHaveLength(1);
  });
});
