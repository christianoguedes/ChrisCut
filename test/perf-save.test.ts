/**
 * Saving must not be felt (work is counted, never milliseconds):
 *
 * - a change of the view (playhead, selection, zoom, panel) saves the editor
 *   state alone: the project is not serialized, sent, validated or echoed;
 * - an edit is one PUT of the project, answered without the project and not
 *   echoed to the window that made it;
 * - the store hands its listeners projects whose unchanged parts are the
 *   same objects as before (what the views rely on to redraw only changes);
 * - events about the files (a preview copy, a caption animation's file…)
 *   carry no project;
 * - and none of that changes who wins when an agent writes the project file
 *   (test/sync.test.ts has the rest of those rules).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { WebSocket } from "ws";
import { makeSample } from "../examples/make-sample.js";
import { contentKey } from "../src/core/content-key.js";
import type { EditorState, Project } from "../src/schema/project.js";
import { startServer, type RunningServer } from "../src/server/server.js";
import type { ProjectSnapshot, ServerEvent } from "../src/server/types.js";
import { freshDir } from "./helpers.js";

/** The page's window as this file uses it: the automation hook (web/src/main.ts) and a few notes of its own. */
interface W {
  chrisCut: {
    perf: { counters(): Record<string, number>; reset(): void };
    booted: Promise<void>;
    engine: { seek(t: number): void; pause(): void };
    seek(t: number): Promise<void>;
    state(): { time: number; clips: number };
    store: {
      project: Project;
      saveState: string;
      canUndo: boolean;
      media: Record<string, { kind: string; proxyReady: boolean }>;
      apply(p: Project): boolean;
      transient(p: Project): void;
      commit(): void;
      undo(): void;
      redo(): void;
      select(sel: unknown): void;
      setView(v: Partial<EditorState>): void;
      on(fn: (reason: string) => void): () => void;
      receive(s: ProjectSnapshot): void;
    };
  };
  received: number;
  moving: boolean;
  before: Project;
}

let dir: string;
let file: string;
let srv: RunningServer;
let browser: Browser;
let page: Page;
/** Another window: everything the server sends to the pages that did not make the change. */
let other: WebSocket;
const events: ServerEvent[] = [];
/** Saves the page sent: [method + path, size of the body, the answer]. */
const saves: { what: string; size: number; answer?: Record<string, unknown> }[] = [];
const errors: string[] = [];

const onDisk = async () => JSON.parse(await readFile(file, "utf8")) as Project;
/** The work of saving counted since reset(): saves of the view alone, saves of the whole project, serializations of the whole project. */
const work = async () => {
  const c = await page.evaluate(() => (window as unknown as W).chrisCut.perf.counters());
  return { view: c["save.view"] ?? 0, full: c["save.full"] ?? 0, stringify: c["store.stringify"] ?? 0 };
};
const saved = () => page.waitForFunction(() => (window as unknown as W).chrisCut.store.saveState === "saved", null, { timeout: 15000 });
const api = async <T = ProjectSnapshot>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(srv.url + url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as T };
};
/** Forgets what was counted and seen so far. */
async function reset(): Promise<void> {
  await saved();
  // Whatever the server still had to say about earlier saves has arrived.
  await new Promise((r) => setTimeout(r, 150));
  events.length = 0;
  saves.length = 0;
  await page.evaluate(() => {
    (window as unknown as W).chrisCut.perf.reset();
    (window as unknown as W).received = 0;
  });
}
/** Projects the page took from the server through store.receive since reset(). */
const received = () => page.evaluate(() => (window as unknown as W).received);

beforeAll(async () => {
  dir = await freshDir("perf-save");
  file = await makeSample(dir, { long: false }); // v1: c1 0–2, c2 2–4 · v2: c3 1–3, t1 1.5–2.5 · v3: logo1 0–4
  srv = await startServer({ projectFile: file, port: 0, log: false, recursosDir: path.join(dir, "Recursos") });
  other = new WebSocket(srv.url.replace("http", "ws") + "/api/events?client=other-window");
  other.on("message", (d) => events.push(JSON.parse(String(d)) as ServerEvent));
  await new Promise((r) => other.once("open", r));
  browser = await chromium.launch({ args: ["--enable-blink-features=CanvasDrawElement"] });
  page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (r.method() === "PUT" && (u.pathname === "/api/project" || u.pathname === "/api/editor")) {
      const entry: (typeof saves)[number] = { what: `PUT ${u.pathname}`, size: (r.postData() ?? "").length };
      saves.push(entry);
      void r.response().then(async (res) => (entry.answer = (await res?.json().catch(() => undefined)) as Record<string, unknown>));
    }
  });
  await page.addInitScript(() => localStorage.setItem("chrisCut.chatOpen", "0"));
  await page.goto(srv.url);
  await page.waitForFunction(() => (window as unknown as W).chrisCut?.state().clips > 0);
  await page.evaluate(() => (window as unknown as W).chrisCut.booted);
  await page.evaluate(() => {
    const w = window as unknown as W;
    w.received = 0;
    const store = w.chrisCut.store;
    const receive = store.receive.bind(store);
    store.receive = (s) => {
      w.received++;
      receive(s);
    };
  });
});

afterAll(async () => {
  other?.close();
  await browser?.close();
  await srv?.close();
});

describe("events about the files carry no project", () => {
  it("a finished preview copy is a small `media` event", async () => {
    // The sample's videos get their preview copies right after the server starts.
    await expect.poll(() => events.some((e) => e.type === "media" && e.reason === "proxy" && Object.values(e.state.media).every((m) => m.kind !== "video" || m.proxyReady)), { timeout: 60000 }).toBe(true);
    expect(events.filter((e) => e.type === "project" && e.reason !== "hello")).toEqual([]);
    for (const e of events) if (e.type === "media") expect(e.state).not.toHaveProperty("project");
    // The page follows it without taking a project.
    await expect.poll(() => page.evaluate(() => Object.values((window as unknown as W).chrisCut.store.media).every((m) => m.kind !== "video" || m.proxyReady)), { timeout: 15000 }).toBe(true);
    expect(await received()).toBe(0);
    // The first message of a connection says hello and nothing else.
    expect(events[0]).toEqual({ type: "project", reason: "hello" });
  });
});

describe("a change of the view saves the editor state alone", () => {
  it("playhead, selection, zoom and panel: no project is serialized, sent or echoed", async () => {
    await reset();
    const before = (await api("GET", "/api/project")).json;
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(1));
    await page.locator('[data-clip="c3"]').click({ position: { x: 4, y: 8 } });
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(2.5));
    await page.keyboard.press("=");
    await page.click('#leftTabs button[data-tab="recursos"]');
    await page.evaluate(() => (window as unknown as W).chrisCut.store.select({ kind: "clip", id: "c2" }));
    await expect.poll(async () => (await onDisk()).editor, { timeout: 10000 }).toMatchObject({ playhead: 2.5, selection: { kind: "clip", id: "c2" }, panel: "recursos" });
    await saved();
    const disk = await onDisk();
    expect(disk.editor!.zoom).toBeGreaterThan(2);
    // The file still holds the same content, with the new editor state.
    expect(contentKey(disk)).toBe(before.key);
    expect(before.key).toBe(contentKey(before.project));

    const w = await work();
    expect(w.view).toBeGreaterThanOrEqual(1);
    expect([w.full, w.stringify]).toEqual([0, 0]);
    expect(saves.length).toBeGreaterThanOrEqual(1);
    await expect.poll(() => saves.every((s) => s.answer)).toBe(true);
    for (const s of saves) {
      expect(s.what).toBe("PUT /api/editor");
      expect(s.size).toBeLessThan(500);
      expect(Object.keys(s.answer ?? {})).toEqual(["key"]);
    }
    // The saving page gets no project back; other windows get the editor state alone.
    expect(await received()).toBe(0);
    await expect.poll(() => events.filter((e) => e.type === "editor").length).toBeGreaterThanOrEqual(1);
    expect(events.filter((e) => e.type === "project")).toEqual([]);
    const last = events.filter((e) => e.type === "editor").pop()!;
    expect(last).toMatchObject({ type: "editor", editor: { playhead: 2.5, selection: { kind: "clip", id: "c2" } }, key: contentKey(disk) });
  });

  it("a scrub is one save, when it ends", async () => {
    await reset();
    // Thirty playhead positions in 1.5 s: longer than the delay of a view save.
    await page.evaluate(async () => {
      (window as unknown as W).chrisCut.engine.pause();
      for (let i = 1; i <= 30; i++) {
        (window as unknown as W).chrisCut.engine.seek(i / 10);
        await new Promise((r) => setTimeout(r, 50));
      }
    });
    await expect.poll(async () => (await onDisk()).editor?.playhead, { timeout: 10000 }).toBe(3);
    await saved();
    expect(await work()).toEqual({ view: 1, full: 0, stringify: 0 });
    expect(saves.map((s) => s.what)).toEqual(["PUT /api/editor"]);
  });

  it("the state of the header changes only when there is something to show", async () => {
    await reset();
    const emitted = await page.evaluate(async () => {
      const seen: string[] = [];
      const off = (window as unknown as W).chrisCut.store.on((r) => r === "save" && seen.push((window as unknown as W).chrisCut.store.saveState));
      for (let i = 1; i <= 10; i++) (window as unknown as W).chrisCut.engine.seek(i / 10);
      await new Promise<void>((done) => {
        const wait = () => ((window as unknown as W).chrisCut.store.saveState === "saved" ? done() : setTimeout(wait, 50));
        wait();
      });
      off();
      return seen;
    });
    // Ten changes, one round: not one "save" per change.
    expect(emitted).toEqual(["pending", "saving", "saved"]);
  });

  it("the editor state of another window moves this one, and nothing is saved back", async () => {
    await reset();
    const { json: s } = await api("GET", "/api/project");
    const r = await api<{ key: string; snapshot?: unknown }>("PUT", "/api/editor", { editor: { ...s.project.editor, playhead: 0.5 } }, { "x-chris-base": s.key!, "x-chris-client": "other-window" });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ key: s.key });
    await expect.poll(() => page.evaluate(() => (window as unknown as W).chrisCut.state().time)).toBeCloseTo(0.5, 2);
    expect((await onDisk()).editor?.playhead).toBe(0.5);
    await saved();
    expect(await work()).toEqual({ view: 0, full: 0, stringify: 0 });
    // The window that saved it is not told again.
    expect(events.filter((e) => e.type === "editor" || e.type === "project")).toEqual([]);
  });

  it("an invalid editor state is refused, the same one is not written again", async () => {
    const { json: s } = await api("GET", "/api/project");
    const bad = await api<{ issues: { path: string }[] }>("PUT", "/api/editor", { editor: { zoom: 1e9 } }, { "x-chris-base": s.key! });
    expect(bad.status).toBe(422);
    expect(bad.json.issues[0].path).toBe("editor.zoom");
    const before = (await stat(file)).mtimeMs;
    const same = await api("PUT", "/api/editor", { editor: s.project.editor ?? null }, { "x-chris-base": s.key! });
    expect(same.status).toBe(200);
    expect((await stat(file)).mtimeMs).toBe(before);
  });
});

describe("an edit is one save of the project", () => {
  it("one PUT, answered without the project, not echoed to the page; other windows get it", async () => {
    await reset();
    await page.evaluate(() => {
      const store = (window as unknown as W).chrisCut.store;
      const p = store.project;
      store.apply({ ...p, clips: p.clips.map((c) => (c.id === "c1" ? { ...c, name: "Renamed" } : c)) });
      // The view changes with it: it goes along in the same save.
      store.setView({ in: 0.25 });
    });
    await expect.poll(async () => (await onDisk()).clips.find((c) => c.id === "c1")?.name, { timeout: 10000 }).toBe("Renamed");
    await saved();
    expect((await onDisk()).editor?.in).toBe(0.25);
    expect(await work()).toEqual({ view: 0, full: 1, stringify: 1 });
    expect(saves.map((s) => s.what)).toEqual(["PUT /api/project"]);
    await expect.poll(() => !!saves[0].answer).toBe(true);
    expect(saves[0].answer).not.toHaveProperty("project");
    expect(saves[0].answer!.key).toBe(contentKey(await onDisk()));
    expect(await received()).toBe(0);
    await expect.poll(() => events.filter((e) => e.type === "project").length).toBe(1);
    const put = events.find((e) => e.type === "project")!;
    expect(put).toMatchObject({ reason: "put", snapshot: { key: contentKey(await onDisk()) } });
    // The next change of the view alone is light again: the page knows what the server has without asking.
    await reset();
    await page.evaluate(() => (window as unknown as W).chrisCut.store.setView({ in: 0.5 }));
    await expect.poll(async () => (await onDisk()).editor?.in, { timeout: 10000 }).toBe(0.5);
    await saved();
    expect(await work()).toEqual({ view: 1, full: 0, stringify: 0 });
  });

  it("a view change neither postpones nor drops a pending edit", async () => {
    await reset();
    // The edit, then the playhead keeps moving for 2 s (every 100 ms).
    await page.evaluate(() => {
      const store = (window as unknown as W).chrisCut.store;
      const p = store.project;
      store.apply({ ...p, clips: p.clips.map((c) => (c.id === "c2" ? { ...c, name: "Kept" } : c)) });
      const w = window as unknown as W;
      w.moving = true;
      let i = 0;
      const tick = () => {
        if (++i > 20) return void (w.moving = false);
        store.setView({ playhead: 1 + i / 100 });
        setTimeout(tick, 100);
      };
      tick();
    });
    await expect.poll(async () => (await onDisk()).clips.find((c) => c.id === "c2")?.name, { timeout: 10000, interval: 50 }).toBe("Kept");
    // The edit reached the file while the view was still changing.
    expect(await page.evaluate(() => (window as unknown as W).moving)).toBe(true);
    await page.waitForFunction(() => !(window as unknown as W).moving);
    await expect.poll(async () => (await onDisk()).editor?.playhead, { timeout: 10000 }).toBe(1.2);
    await saved();
    expect((await work()).full).toBe(1);
    expect((await onDisk()).clips.find((c) => c.id === "c2")?.name).toBe("Kept");
  });

  it("another window's playhead arriving while an edit is being saved does not turn the save into a conflict", async () => {
    await reset();
    const { json: s } = await api("GET", "/api/project");
    const statuses: number[] = [];
    const onResponse = (r: { url(): string; status(): number; request(): { method(): string } }) => {
      if (r.request().method() === "PUT" && new URL(r.url()).pathname === "/api/project") statuses.push(r.status());
    };
    page.on("response", onResponse);
    // The page's save is held on its way out until the other window's playhead (saved first, for the version the page edited from) has reached the page.
    let held = false;
    await page.route("**/api/project", async (route) => {
      if (route.request().method() !== "PUT" || held) return route.continue();
      held = true;
      const r = await api("PUT", "/api/editor", { editor: { ...s.project.editor, playhead: 0.75 } }, { "x-chris-base": s.key!, "x-chris-client": "other-window" });
      expect(r.status).toBe(200);
      await expect.poll(() => page.evaluate(() => (window as unknown as W).chrisCut.state().time)).toBeCloseTo(0.75, 2);
      await route.continue();
    });
    try {
      await page.evaluate(() => {
        const store = (window as unknown as W).chrisCut.store;
        const p = store.project;
        store.apply({ ...p, clips: p.clips.map((c) => (c.id === "c1" ? { ...c, name: "While saving" } : c)) });
      });
      await expect.poll(() => held, { timeout: 10000 }).toBe(true);
      await expect.poll(async () => (await onDisk()).clips.find((c) => c.id === "c1")?.name, { timeout: 10000 }).toBe("While saving");
      await saved();
      // Whatever the page still had to send has gone (a second save of the project would have left by now).
      await new Promise((r) => setTimeout(r, 1500));
      await saved();
      // One save of the project, taken; the page's playhead (the other window's) follows as a view save.
      expect(statuses).toEqual([200]);
      expect((await work()).full).toBe(1);
      // Only the other window's editor state was taken from the server: no project was read back.
      expect(await received()).toBe(1);
      expect((await onDisk()).editor?.playhead).toBe(0.75);
      // The page knows the version the server has: the next edit is taken too, and nothing of it is replaced.
      await page.evaluate(() => {
        const store = (window as unknown as W).chrisCut.store;
        const p = store.project;
        store.apply({ ...p, clips: p.clips.map((c) => (c.id === "c1" ? { ...c, name: "After saving" } : c)) });
      });
      await expect.poll(async () => (await onDisk()).clips.find((c) => c.id === "c1")?.name, { timeout: 10000 }).toBe("After saving");
      await saved();
      expect(statuses).toEqual([200, 200]);
      expect(await page.evaluate(() => (window as unknown as W).chrisCut.store.project.clips.find((c) => c.id === "c1")?.name)).toBe("After saving");
    } finally {
      page.off("response", onResponse);
      await page.unroute("**/api/project");
    }
  });

  it("unchanged parts of the project stay the same objects (edit, drag, undo, redo, a project from the server)", async () => {
    await reset();
    const same = await page.evaluate(() => {
      const store = (window as unknown as W).chrisCut.store;
      const before = store.project;
      const out: Record<string, boolean | number> = {};
      const report = (name: string, p: typeof before, changed: string | null) => {
        out[`${name}: other clips`] = p.clips.every((c, i) => c.id === changed || c === before.clips[i]);
        out[`${name}: the clip`] = changed ? p.clips.find((c) => c.id === changed) !== before.clips.find((c) => c.id === changed) : true;
        out[`${name}: rest`] = p.subtitles === before.subtitles && p.assets === before.assets && p.tracks === before.tracks && p.format === before.format;
      };
      // An edit (validated: every object is new until the store gives the old ones back).
      store.apply({ ...before, clips: before.clips.map((c) => (c.id === "c3" ? { ...c, start: c.start + 0.1 } : c)) });
      report("edit", store.project, "c3");
      store.undo();
      report("undo", store.project, null);
      out["undo: clips"] = store.project.clips === before.clips;
      store.redo();
      report("redo", store.project, "c3");
      store.undo();
      // A drag: every step is a whole copy, as the edit functions make them.
      const steps = out;
      for (let i = 1; i <= 5; i++) {
        const next = structuredClone(store.project);
        next.clips.find((c) => c.id === "c3")!.transform.scale = 1 + i / 10;
        store.transient(next);
        report(`drag ${i}`, store.project, "c3");
      }
      // Back where it started: the project's content is the base's own objects, and commit makes no undo step.
      const back = structuredClone(store.project);
      back.clips.find((c) => c.id === "c3")!.transform.scale = before.clips.find((c) => c.id === "c3")!.transform.scale;
      store.transient(back);
      steps["drag back: clips"] = store.project.clips === before.clips;
      const undoable = store.canUndo;
      store.commit();
      steps["drag back: no undo step"] = store.canUndo === undoable && store.project.clips === before.clips;
      // A caption edit keeps the clips and the other captions.
      const p = store.project;
      store.apply({ ...p, subtitles: { ...p.subtitles, items: p.subtitles.items.map((it, i) => (i === 0 ? { ...it, text: "Changed" } : it)) } });
      steps["caption: clips"] = store.project.clips === before.clips;
      steps["caption: other items"] = store.project.subtitles.items.every((it, i) => i === 0 || it === before.subtitles.items[i]);
      steps["caption: style"] = store.project.subtitles.style === before.subtitles.style;
      steps["caption: the item"] = store.project.subtitles.items[0] !== before.subtitles.items[0];
      store.undo();
      steps["serializations"] = (window as unknown as W).chrisCut.perf.counters()["store.stringify"] ?? 0;
      return steps;
    });
    for (const [k, v] of Object.entries(same)) expect(v, k).toBe(k === "serializations" ? 0 : true);
    await saved();

    // A project written by someone else: what it did not change is still the same objects.
    await reset();
    await page.evaluate(() => ((window as unknown as W).before = (window as unknown as W).chrisCut.store.project));
    const p = await onDisk();
    p.clips.find((c) => c.id === "c1")!.name = "By the agent";
    await writeFile(file, JSON.stringify(p, null, 2));
    await page.waitForFunction(() => (window as unknown as W).chrisCut.store.project.clips.find((c) => c.id === "c1")?.name === "By the agent", null, { timeout: 15000 });
    const kept = await page.evaluate(() => {
      const before = (window as unknown as W).before;
      const now = (window as unknown as W).chrisCut.store.project;
      return {
        others: now.clips.every((c, i) => c.id === "c1" || c === before.clips[i]),
        changed: now.clips[0] !== before.clips[0],
        rest: now.subtitles === before.subtitles && now.assets === before.assets && now.tracks === before.tracks,
      };
    });
    expect(kept).toEqual({ others: true, changed: true, rest: true });
    // Taking it cost no serialization: the server sends the project's key.
    expect((await work()).stringify).toBe(0);
    expect(await received()).toBe(1);
  });
});

describe("an agent writes the project file while the editor has a different playhead", () => {
  it("its content wins, and the playhead it wrote back (the one it read) does not move the one the person moved since", async () => {
    await reset();
    // What the agent reads: the playhead is at 2.
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(2));
    await expect.poll(async () => (await onDisk()).editor?.playhead, { timeout: 10000 }).toBe(2);
    await saved();
    const agent = await onDisk();
    await reset();
    // The person moves on; before that is saved, the agent writes its edit with the playhead it read.
    await page.evaluate(() => (window as unknown as W).chrisCut.seek(3.5));
    agent.subtitles.items[0].text = "Agente";
    await writeFile(file, JSON.stringify(agent, null, 2));
    await page.waitForFunction(() => (window as unknown as W).chrisCut.store.project.subtitles.items[0].text === "Agente", null, { timeout: 15000 });
    expect(await page.evaluate(() => (window as unknown as W).chrisCut.state().time)).toBeCloseTo(3.5, 2);
    // The file ends with the agent's content and the person's playhead.
    await expect.poll(async () => (await onDisk()).editor?.playhead, { timeout: 10000 }).toBe(3.5);
    await saved();
    expect((await onDisk()).subtitles.items[0].text).toBe("Agente");
    expect(await page.evaluate(() => (window as unknown as W).chrisCut.state().time)).toBeCloseTo(3.5, 2);
    // The agent's edit is one undo step; nothing of the project was serialized or sent to follow it.
    const w = await work();
    expect([w.full, w.stringify]).toEqual([0, 0]);
    expect(w.view).toBeGreaterThanOrEqual(1);
    await page.evaluate(() => (window as unknown as W).chrisCut.store.undo());
    expect(await page.evaluate(() => (window as unknown as W).chrisCut.store.project.subtitles.items[0].text)).not.toBe("Agente");
    expect(await page.evaluate(() => (window as unknown as W).chrisCut.state().time)).toBeCloseTo(3.5, 2);
    await page.evaluate(() => (window as unknown as W).chrisCut.store.redo());
    await expect.poll(async () => (await onDisk()).subtitles.items[0].text, { timeout: 10000 }).toBe("Agente");
    await saved();
  });

  it("a playhead the agent did change moves the editor", async () => {
    await reset();
    const agent = await onDisk();
    agent.editor = { ...agent.editor, playhead: 0.75 };
    await writeFile(file, JSON.stringify(agent, null, 2));
    await expect.poll(() => page.evaluate(() => (window as unknown as W).chrisCut.state().time), { timeout: 15000 }).toBeCloseTo(0.75, 2);
    await saved();
    expect((await onDisk()).editor?.playhead).toBe(0.75);
    expect((await work()).full).toBe(0);
  });

  it("the editor state saved on an older version is merged into the agent's, which comes back whole", async () => {
    await saved();
    const { json: old } = await api("GET", "/api/project");
    const agent = structuredClone(old.project);
    agent.subtitles.items[0].text = "Outra vez";
    await writeFile(file, JSON.stringify(agent, null, 2));
    // Right away (before the file watcher): only the editor state, based on the old version.
    const r = await api<{ key: string; snapshot?: ProjectSnapshot }>("PUT", "/api/editor", { editor: { ...old.project.editor, playhead: 1.25 } }, { "x-chris-base": old.key! });
    expect(r.status).toBe(200);
    expect(r.json.key).not.toBe(old.key);
    expect(r.json.snapshot!.project.subtitles.items[0].text).toBe("Outra vez");
    expect(r.json.snapshot!.project.editor?.playhead).toBe(1.25);
    expect(r.json.snapshot!.key).toBe(r.json.key);
    const disk = await onDisk();
    expect(disk.subtitles.items[0].text).toBe("Outra vez");
    expect(disk.editor?.playhead).toBe(1.25);
    await expect.poll(() => page.evaluate(() => (window as unknown as W).chrisCut.store.project.subtitles.items[0].text), { timeout: 15000 }).toBe("Outra vez");
    await saved();
  });
});

describe("the server reads the file again only when someone else wrote it", () => {
  /** Asks the server to look at the file (a save of the same editor state writes nothing). */
  const look = async () => {
    const { json: s } = await api("GET", "/api/project");
    await api("PUT", "/api/editor", { editor: s.project.editor ?? null }, { "x-chris-base": s.key! });
    return s;
  };

  it("a write of the same size at the same file time, right after ours, is still seen", async () => {
    await saved();
    const s = await look();
    // Our own write…
    const mine = { ...s.project, name: "Nome A" };
    expect((await api("PUT", "/api/project", mine)).status).toBe(200);
    // …whose file time is made a whole second, so that the next write can be given the very same one.
    const t = Math.floor(Date.now() / 1000);
    await utimes(file, t, t);
    await look();
    const before = await stat(file);
    const text = await readFile(file, "utf8");
    // Someone else writes in place: same size, same time, same inode. Only the bytes differ.
    await writeFile(file, text.replace('"Nome A"', '"Nome B"'));
    await utimes(file, t, t);
    const after = await stat(file);
    expect([after.size, after.mtimeMs, after.ino]).toEqual([before.size, before.mtimeMs, before.ino]);
    await expect.poll(async () => (await look()).project.name, { timeout: 10000 }).toBe("Nome B");
    await expect.poll(() => page.evaluate(() => (window as unknown as W).chrisCut.store.project.name), { timeout: 15000 }).toBe("Nome B");
  });

  it("long after our write, an agent's write is seen by its signature", async () => {
    const s = await look();
    expect((await api("PUT", "/api/project", { ...s.project, name: "Nome C" })).status).toBe(200);
    // Past the window in which the bytes are compared: two looks, the second one is a single stat.
    await new Promise((r) => setTimeout(r, 2700));
    await look();
    await look();
    const p = await onDisk();
    p.name = "Nome D";
    await writeFile(file, JSON.stringify(p, null, 2));
    await expect.poll(async () => (await look()).project.name, { timeout: 10000 }).toBe("Nome D");
    // And the file put back exactly as we wrote it is seen too.
    p.name = "Nome C";
    await writeFile(file, JSON.stringify(p, null, 2) + "\n");
    await expect.poll(async () => (await look()).project.name, { timeout: 10000 }).toBe("Nome C");
    await expect.poll(() => page.evaluate(() => (window as unknown as W).chrisCut.store.project.name), { timeout: 15000 }).toBe("Nome C");
  });

  it("a change in a caption animation's folder is a `media` event, not a project", async () => {
    await saved();
    const folder = path.join(dir, "anim");
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "mine.js"), "function draw(w, u) {}\n");
    const { json: s } = await api("GET", "/api/project");
    const withCustom = { ...s.project, subtitles: { ...s.project.subtitles, style: { ...s.project.subtitles.style, custom: { name: "Mine", path: "anim/mine.js" } } } };
    expect((await api("PUT", "/api/project", withCustom)).status).toBe(200);
    await api("GET", "/api/project");
    await page.waitForFunction(() => (window as unknown as W).chrisCut.store.project.subtitles.style.custom?.name === "Mine", null, { timeout: 15000 });
    await reset();
    await writeFile(path.join(folder, "mine.js"), "function draw(w, u) { /* edited */ }\n");
    await expect.poll(() => events.some((e) => e.type === "media" && e.reason === "caption-animation"), { timeout: 10000 }).toBe(true);
    expect(events.filter((e) => e.type === "project")).toEqual([]);
    expect(await received()).toBe(0);
  });

  it("a save asks again for a preview copy that is missing (one that failed or was cancelled), whatever it saves", async () => {
    await saved();
    const proxies = path.join(dir, ".chris-cache", "proxies");
    const made = (await readdir(proxies)).filter((f) => f.endsWith(".mp4")).sort();
    expect(made.length).toBeGreaterThan(0);
    const lose = async () => {
      // No preview copy is being made: the ones there are whole.
      await expect.poll(async () => (await api<{ type: string; status: string }[]>("GET", "/api/jobs")).json.some((j) => j.type === "proxy" && (j.status === "running" || j.status === "queued")), { timeout: 60000 }).toBe(false);
      for (const f of made) await rm(path.join(proxies, f));
    };
    const back = () => expect.poll(async () => (await readdir(proxies)).filter((f) => f.endsWith(".mp4")).sort(), { timeout: 60000 }).toEqual(made);
    // A save of the editor state alone…
    await lose();
    const { json: s } = await api("GET", "/api/project");
    expect((await api("PUT", "/api/editor", { editor: { ...s.project.editor, playhead: 0.3 } }, { "x-chris-base": s.key! })).status).toBe(200);
    await back();
    // …and an edit that leaves the files alone.
    await lose();
    const { json: s2 } = await api("GET", "/api/project");
    expect((await api("PUT", "/api/project", { ...s2.project, name: "Nome E" })).status).toBe(200);
    await back();
    await lose();
    const { json: s3 } = await api("GET", "/api/project");
    expect((await api("PUT", "/api/project", { ...s3.project, editor: { ...s3.project.editor, playhead: 0.4 } })).status).toBe(200);
    await back();
    await expect.poll(async () => (await api<{ type: string; status: string }[]>("GET", "/api/jobs")).json.some((j) => j.type === "proxy" && (j.status === "running" || j.status === "queued")), { timeout: 60000 }).toBe(false);
    await expect.poll(() => page.evaluate(() => (window as unknown as W).chrisCut.store.project.name), { timeout: 15000 }).toBe("Nome E");
  });

  it("no errors in the page", () => {
    expect(errors).toEqual([]);
  });
});
